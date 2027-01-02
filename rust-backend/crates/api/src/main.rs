mod admin;
mod face;

use std::{
    convert::Infallible,
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::Duration,
};

use axum::{
    extract::{ConnectInfo, DefaultBodyLimit, Multipart, Path, Query, Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Json, Response,
    },
    routing::{delete, get, post, put},
    Router,
};
use chrono::{DateTime, Utc};
use face::{
    bytes_to_embedding, cosine_similarity, embedding_to_bytes, thumbnail_from_data_url,
    FaceEmbedder,
};
use futures::stream::Stream;
use gerbang_core::{
    crypto::{decode_hex_key, decrypt_aes_gcm, encrypt_aes_gcm, hash_child_key, hash_nik},
    nik::validate_nik,
    types::{JobResponse, JobStatus},
};
use prometheus::{Encoder, IntCounterVec, IntGauge, Opts, Registry, TextEncoder};
use redis::AsyncCommands;
use serde::{Deserialize, Serialize};
use sqlx::{postgres::PgPoolOptions, PgPool, Row};
use tokio::signal;
use std::sync::atomic::{AtomicI64, Ordering};
use tower_http::{
    compression::CompressionLayer,
    cors::{AllowOrigin, CorsLayer},
    timeout::TimeoutLayer,
    trace::TraceLayer,
};
use tracing::{error, info, warn};
use uuid::Uuid;

const MAX_IMAGE_BYTES: usize = 30 * 1024 * 1024;
const MAX_FACE_DATAURL_BYTES: usize = 4 * 1024 * 1024;
const PETUGAS_SESSION_TTL_SECS: u64 = 24 * 60 * 60;

#[derive(Clone)]
pub(crate) struct CachedEmbedding {
    pub(crate) id: Uuid,
    pub(crate) is_banned: bool,
    pub(crate) embedding: Vec<f32>,
}

#[derive(Clone)]
pub(crate) struct AppState {
    db: PgPool,
    redis: redis::Client,
    pepper: [u8; 32],
    enc_key: [u8; 32],
    admin_token: String,
    rate_ip_per_min: i64,
    rate_nik_per_min: i64,
    face_match_threshold: f32,
    require_head_turn: bool,
    require_face_detection: bool,
    quota_dewasa: i64,
    quota_anak: i64,
    quota_since: Option<DateTime<Utc>>,
    qr_ttl_hours: i64,
    retention_days: i64,
    cookie_secure: bool,
    allow_query_token: bool,
    allowed_origins: Arc<Vec<String>>,
    trusted_proxy_cidrs: Arc<Vec<(IpAddr, u8)>>,
    dummy_password_hash: String,
    face_embedder: Option<Arc<FaceEmbedder>>,
    face_semaphore: Arc<tokio::sync::Semaphore>,
    embedding_cache: Arc<tokio::sync::RwLock<Vec<CachedEmbedding>>>,
    sse_connections: Arc<AtomicI64>,
    max_sse_connections: i64,
    sse_gauge: IntGauge,
    registry: Arc<Registry>,
    http_requests: IntCounterVec,
    tx_events: tokio::sync::broadcast::Sender<String>,
}

pub(crate) fn emit_event(state: &AppState, event_type: &str) {
    let payload = serde_json::json!({
        "type": event_type,
        "ts": Utc::now().to_rfc3339(),
    })
    .to_string();
    let _ = state.tx_events.send(payload);
}

#[derive(Serialize)]
pub(crate) struct ErrorBody {
    detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    matched_by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    similarity: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ban_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    banned_at: Option<DateTime<Utc>>,
}

pub(crate) fn api_error(status: StatusCode, msg: impl Into<String>) -> (StatusCode, Json<ErrorBody>) {
    (
        status,
        Json(ErrorBody {
            detail: msg.into(),
            code: None,
            message: None,
            matched_by: None,
            similarity: None,
            ban_reason: None,
            banned_at: None,
        }),
    )
}

pub(crate) fn api_error_coded(
    status: StatusCode,
    code: impl Into<String>,
    msg: impl Into<String>,
) -> (StatusCode, Json<ErrorBody>) {
    let m = msg.into();
    (
        status,
        Json(ErrorBody {
            detail: m.clone(),
            code: Some(code.into()),
            message: Some(m),
            matched_by: None,
            similarity: None,
            ban_reason: None,
            banned_at: None,
        }),
    )
}

pub(crate) fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn hex_preview(bytes: &[u8]) -> String {
    bytes.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

fn mask_nik(nik: &str) -> String {
    if nik.len() >= 10 {
        format!("{}******{}", &nik[..6], &nik[nik.len() - 4..])
    } else {
        "****".to_string()
    }
}

fn is_valid_image_magic(bytes: &[u8]) -> bool {
    let is_jpeg = bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF;
    let is_png = bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n";
    let is_webp = bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP";
    is_jpeg || is_png || is_webp
}

async fn check_rate_limit(
    state: &AppState,
    key: &str,
    limit: i64,
) -> Result<(), (StatusCode, Json<ErrorBody>)> {
    let mut conn = state
        .redis
        .get_multiplexed_async_connection()
        .await
        .map_err(|_| api_error(StatusCode::SERVICE_UNAVAILABLE, "Redis tidak tersedia"))?;
    let count: i64 = conn
        .incr(key, 1)
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal cek rate limit"))?;
    if count == 1 {
        let _: Result<bool, _> = conn.expire(key, 60).await;
    }
    if count > limit {
        return Err(api_error(
            StatusCode::TOO_MANY_REQUESTS,
            "Terlalu banyak permintaan, coba lagi 1 menit",
        ));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct PetugasSession {
    pub(crate) id: Uuid,
    pub(crate) username: String,
    pub(crate) nama: String,
    pub(crate) role: String,
    #[serde(default)]
    pub(crate) booth_name: Option<String>,
}

fn parse_cidr(s: &str) -> Option<(IpAddr, u8)> {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some((ip_str, prefix_str)) = trimmed.split_once('/') {
        let ip: IpAddr = ip_str.trim().parse().ok()?;
        let prefix: u8 = prefix_str.trim().parse().ok()?;
        let max = match ip {
            IpAddr::V4(_) => 32,
            IpAddr::V6(_) => 128,
        };
        if prefix <= max {
            Some((ip, prefix))
        } else {
            None
        }
    } else {
        let ip: IpAddr = trimmed.parse().ok()?;
        let prefix = match ip {
            IpAddr::V4(_) => 32,
            IpAddr::V6(_) => 128,
        };
        Some((ip, prefix))
    }
}

fn ip_in_cidr(ip: IpAddr, net: IpAddr, prefix: u8) -> bool {
    match (ip, net) {
        (IpAddr::V4(a), IpAddr::V4(b)) => {
            if prefix == 0 {
                return true;
            }
            let mask = u32::MAX << (32 - prefix);
            (u32::from(a) & mask) == (u32::from(b) & mask)
        }
        (IpAddr::V6(a), IpAddr::V6(b)) => {
            if prefix == 0 {
                return true;
            }
            let mask = u128::MAX << (128 - prefix);
            (u128::from(a) & mask) == (u128::from(b) & mask)
        }
        _ => false,
    }
}

fn is_trusted_proxy(ip: IpAddr, cidrs: &[(IpAddr, u8)]) -> bool {
    cidrs.iter().any(|&(net, prefix)| ip_in_cidr(ip, net, prefix))
}

fn extract_client_ip(peer_ip: IpAddr, headers: &HeaderMap, cidrs: &[(IpAddr, u8)]) -> IpAddr {
    if !is_trusted_proxy(peer_ip, cidrs) {
        return peer_ip;
    }
    if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        for part in xff.rsplit(',') {
            if let Ok(candidate) = part.trim().parse::<IpAddr>() {
                if !is_trusted_proxy(candidate, cidrs) {
                    return candidate;
                }
            }
        }
    }
    if let Some(xri) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        if let Ok(candidate) = xri.trim().parse::<IpAddr>() {
            return candidate;
        }
    }
    peer_ip
}

fn build_session_cookie(token: &str, max_age_secs: u64, secure: bool) -> String {
    if secure {
        format!(
            "gw_petugas_token={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age_secs}; Secure"
        )
    } else {
        format!("gw_petugas_token={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age_secs}")
    }
}

fn login_backoff_secs(fail_count: i64) -> u64 {
    match fail_count {
        0..=2 => 0,
        3 => 2,
        4 => 5,
        5 => 10,
        6 => 30,
        _ => 60,
    }
}

async fn csrf_origin_check(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    let method = req.method();
    if method != Method::GET && method != Method::HEAD && method != Method::OPTIONS {
        if let Some(origin) = req.headers().get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
            let norm = origin.trim().trim_end_matches('/').to_lowercase();
            let allowed = state
                .allowed_origins
                .iter()
                .any(|o| o.trim_end_matches('/').to_lowercase() == norm);
            if !allowed {
                return api_error(StatusCode::FORBIDDEN, "Origin tidak diizinkan").into_response();
            }
        }
    }
    next.run(req).await
}

fn format_wib_hhmm(ts: DateTime<Utc>) -> String {
    let wib = ts + chrono::Duration::hours(7);
    wib.format("%H.%M").to_string()
}

fn request_hostname(headers: &HeaderMap) -> String {
    let raw = headers
        .get("x-forwarded-host")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| headers.get(header::HOST).and_then(|v| v.to_str().ok()))
        .unwrap_or("");
    raw.trim()
        .split(':')
        .next()
        .unwrap_or("")
        .trim()
        .to_lowercase()
}

fn portal_name_for_role(role: &str) -> (&'static str, &'static str) {
    match role {
        "admin" => ("Admin", "admin.cekwarga.my.id"),
        "petugas" => ("Petugas", "petugas.cekwarga.my.id"),
        "booth" => ("Booth", "booth.cekwarga.my.id"),
        _ => ("terkait", "cekwarga.my.id"),
    }
}

fn required_role_for_host(
    headers: &HeaderMap,
) -> Result<Option<&'static str>, (StatusCode, Json<ErrorBody>)> {
    let host = request_hostname(headers);
    if host.starts_with("admin.") {
        return Ok(Some("admin"));
    }
    if host.starts_with("petugas.") {
        return Ok(Some("petugas"));
    }
    if host.starts_with("booth.") {
        return Ok(Some("booth"));
    }

    let strict_env = std::env::var("STRICT_HOST_ROLE").ok();
    let strict_norm = strict_env.as_deref().map(|v| v.trim().to_lowercase());
    let force_strict = matches!(strict_norm.as_deref(), Some("true") | Some("1") | Some("yes"));
    let force_off = matches!(strict_norm.as_deref(), Some("false") | Some("0") | Some("no"));

    if force_off {
        return Ok(None);
    }
    if !force_strict && (host == "localhost" || host == "127.0.0.1") {
        return Ok(None);
    }

    Err(api_error_coded(
        StatusCode::FORBIDDEN,
        "ROLE_HOST_MISMATCH",
        "Portal tidak dikenali. Gunakan subdomain admin.cekwarga.my.id, petugas.cekwarga.my.id, atau booth.cekwarga.my.id.",
    ))
}

fn ensure_role_matches_host(
    headers: &HeaderMap,
    user_role: &str,
) -> Result<(), (StatusCode, Json<ErrorBody>)> {
    if let Some(expected_role) = required_role_for_host(headers)? {
        if user_role != expected_role {
            let (user_label, user_domain) = portal_name_for_role(user_role);
            let (portal_label, _) = portal_name_for_role(expected_role);
            return Err(api_error_coded(
                StatusCode::FORBIDDEN,
                "ROLE_HOST_MISMATCH",
                format!(
                    "Akun {user_label} tidak bisa login/mengakses di portal {portal_label}. Gunakan {user_domain}."
                ),
            ));
        }
    }
    Ok(())
}

async fn require_any_session_raw(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<(String, PetugasSession), (StatusCode, Json<ErrorBody>)> {
    let auth_bearer = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let token = auth_bearer
        .or_else(|| extract_token_from_cookie(headers))
        .ok_or_else(|| api_error(StatusCode::UNAUTHORIZED, "Silakan login terlebih dahulu"))?;

    let mut conn = state
        .redis
        .get_multiplexed_async_connection()
        .await
        .map_err(|_| api_error(StatusCode::SERVICE_UNAVAILABLE, "Redis tidak tersedia"))?;
    let raw: Option<String> = conn
        .get(format!("petugas:sess:{token}"))
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal membaca sesi"))?;
    let raw = raw.ok_or_else(|| api_error(StatusCode::UNAUTHORIZED, "Sesi habis, silakan login ulang"))?;
    let session: PetugasSession = serde_json::from_str(&raw)
        .map_err(|_| api_error(StatusCode::UNAUTHORIZED, "Sesi tidak valid"))?;
    Ok((token, session))
}

pub(crate) async fn require_any_session(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<(String, PetugasSession), (StatusCode, Json<ErrorBody>)> {
    let (token, session) = require_any_session_raw(state, headers).await?;
    ensure_role_matches_host(headers, &session.role)?;
    Ok((token, session))
}

pub(crate) async fn require_petugas(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<(String, PetugasSession), (StatusCode, Json<ErrorBody>)> {
    let (token, session) = require_any_session(state, headers).await?;
    if session.role != "petugas" {
        return Err(api_error_coded(
            StatusCode::FORBIDDEN,
            "ROLE_HOST_MISMATCH",
            "Akses khusus akun Petugas di portal petugas.cekwarga.my.id.",
        ));
    }
    Ok((token, session))
}

pub(crate) async fn require_booth(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<(String, PetugasSession), (StatusCode, Json<ErrorBody>)> {
    let (token, session) = require_any_session(state, headers).await?;
    if session.role != "booth" {
        return Err(api_error_coded(
            StatusCode::FORBIDDEN,
            "ROLE_HOST_MISMATCH",
            "Akses khusus akun Booth di portal booth.cekwarga.my.id.",
        ));
    }
    Ok((token, session))
}

pub(crate) async fn require_admin(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<(String, PetugasSession), (StatusCode, Json<ErrorBody>)> {
    let (token, session) = require_any_session(state, headers).await?;
    if session.role != "admin" {
        return Err(api_error_coded(
            StatusCode::FORBIDDEN,
            "ROLE_HOST_MISMATCH",
            "Akses khusus akun Admin di portal admin.cekwarga.my.id.",
        ));
    }
    Ok((token, session))
}

async fn check_ktp_not_selfie(
    state: &AppState,
    img_bytes: Vec<u8>,
) -> Result<(), (StatusCode, Json<ErrorBody>)> {
    let Some(embedder) = &state.face_embedder else {
        return Ok(());
    };
    if !embedder.has_detector() {
        return Ok(());
    }
    let _permit = state
        .face_semaphore
        .acquire()
        .await
        .map_err(|_| api_error(StatusCode::SERVICE_UNAVAILABLE, "Server sibuk"))?;
    let emb_arc = Arc::clone(embedder);
    let is_selfie = tokio::task::spawn_blocking(move || {
        let Ok(img) = image::load_from_memory(&img_bytes) else {
            return false;
        };
        let rgb = img.to_rgb8();
        let img_w = rgb.width() as f32;
        let img_h = rgb.height() as f32;
        let img_area = (img_w * img_h).max(1.0);
        let faces = emb_arc.detect_faces(&rgb);
        faces.into_iter().any(|f| {
            let fw = f.x2.saturating_sub(f.x1) as f32;
            let fh = f.y2.saturating_sub(f.y1) as f32;
            let area_ratio = (fw * fh) / img_area;
            let height_ratio = fh / img_h.max(1.0);
            area_ratio > 0.20 || height_ratio > 0.42
        })
    })
    .await
    .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memvalidasi foto e-KTP"))?;

    if is_selfie {
        return Err(api_error_coded(
            StatusCode::BAD_REQUEST,
            "KTP_IS_SELFIE",
            "Foto terdeteksi sebagai foto wajah/selfie, bukan e-KTP. Silakan unggah foto kartu e-KTP asli.",
        ));
    }
    Ok(())
}

async fn create_ocr_job(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    state
        .http_requests
        .with_label_values(&["POST", "/api/v1/ocr/jobs"])
        .inc();

    let client_ip = extract_client_ip(addr.ip(), &headers, &state.trusted_proxy_cidrs);
    let rl_key = format!("rl:ip:{}", client_ip);
    check_rate_limit(&state, &rl_key, state.rate_ip_per_min).await?;

    let mut image_bytes: Option<Vec<u8>> = None;
    let mut consent = false;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| api_error(StatusCode::BAD_REQUEST, "Multipart tidak valid"))?
    {
        match field.name() {
            Some("image") => {
                let data = field
                    .bytes()
                    .await
                    .map_err(|_| api_error(StatusCode::BAD_REQUEST, "Gagal baca gambar"))?;
                if data.len() > MAX_IMAGE_BYTES {
                    return Err(api_error(
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "Ukuran gambar maksimal 30 MB",
                    ));
                }
                image_bytes = Some(data.to_vec());
            }
            Some("consent") => {
                let txt = field.text().await.unwrap_or_default();
                consent = txt.trim().eq_ignore_ascii_case("true");
            }
            _ => {}
        }
    }

    if !consent {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Persetujuan UU PDP (consent=true) wajib diisi",
        ));
    }
    let bytes =
        image_bytes.ok_or_else(|| api_error(StatusCode::BAD_REQUEST, "Gambar wajib diisi"))?;
    if !is_valid_image_magic(&bytes) {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Format gambar harus JPEG, PNG, atau WebP",
        ));
    }

    // Reject obvious selfie / close-up face photos uploaded as e-KTP
    check_ktp_not_selfie(&state, bytes.clone()).await?;

    let job_id = Uuid::new_v4().to_string();
    let mut conn = state
        .redis
        .get_multiplexed_async_connection()
        .await
        .map_err(|_| api_error(StatusCode::SERVICE_UNAVAILABLE, "Redis tidak tersedia"))?;

    let initial = JobResponse {
        job_id: job_id.clone(),
        status: JobStatus::Pending,
        result: None,
        error: None,
    };
    let initial_json = serde_json::to_string(&initial)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal serialisasi"))?;

    let _: () = conn
        .set_ex(format!("ocr:img:{job_id}"), bytes, 600)
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal simpan gambar"))?;
    let _: () = conn
        .set_ex(format!("ocr:job:{job_id}"), initial_json, 900)
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal simpan status"))?;
    let _: String = conn
        .xadd("ocr:jobs", "*", &[("job_id", job_id.as_str())])
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal antrekan job"))?;

    Ok((
        StatusCode::ACCEPTED,
        Json(serde_json::json!({ "job_id": job_id })),
    ))
}

async fn get_ocr_job(
    State(state): State<AppState>,
    Path(job_id): Path<String>,
) -> Result<Json<JobResponse>, (StatusCode, Json<ErrorBody>)> {
    let mut conn = state
        .redis
        .get_multiplexed_async_connection()
        .await
        .map_err(|_| api_error(StatusCode::SERVICE_UNAVAILABLE, "Redis tidak tersedia"))?;
    let raw: Option<String> = conn
        .get(format!("ocr:job:{job_id}"))
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal baca status"))?;
    let raw = raw.ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Job tidak ditemukan"))?;
    let job: JobResponse = serde_json::from_str(&raw)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Data job rusak"))?;
    Ok(Json(job))
}

async fn stream_ocr_job(
    State(state): State<AppState>,
    Path(job_id): Path<String>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let stream = async_stream_poll(state, job_id);
    Sse::new(stream).keep_alive(KeepAlive::default())
}

fn async_stream_poll(
    state: AppState,
    job_id: String,
) -> impl Stream<Item = Result<Event, Infallible>> {
    futures::stream::unfold((state, job_id, false), |(state, job_id, done)| async move {
        if done {
            return None;
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
        if let Ok(mut conn) = state.redis.get_multiplexed_async_connection().await {
            if let Ok(Some(raw)) = conn
                .get::<_, Option<String>>(format!("ocr:job:{job_id}"))
                .await
            {
                let is_end = raw.contains("\"done\"") || raw.contains("\"failed\"");
                return Some((Ok(Event::default().data(raw)), (state, job_id, is_end)));
            }
        }
        Some((
            Ok(Event::default().data("{\"status\":\"pending\"}")),
            (state, job_id, false),
        ))
    })
}

#[derive(Deserialize)]
struct ResidentReq {
    nik: String,
    nama: String,
    #[serde(default)]
    consent: bool,
    #[serde(default)]
    face_base64: Option<String>,
    #[serde(default)]
    ktp_base64: Option<String>,
    #[serde(default)]
    edited_after_ocr: bool,
    #[serde(default)]
    edited_fields: Vec<String>,
    #[serde(default)]
    liveness_challenge: Option<String>,
    #[serde(default)]
    reg_latitude: Option<f64>,
    #[serde(default)]
    reg_longitude: Option<f64>,
    #[serde(default)]
    reg_accuracy: Option<f64>,
    #[serde(default)]
    reg_location_label: Option<String>,
    #[serde(flatten)]
    extra: serde_json::Value,
}

fn validate_and_normalize_geo(
    lat: Option<f64>,
    lng: Option<f64>,
    acc: Option<f64>,
    label: Option<String>,
    required: bool,
) -> Result<(Option<f64>, Option<f64>, Option<f64>, Option<String>), (StatusCode, Json<ErrorBody>)> {
    match (lat, lng) {
        (Some(la), Some(lo)) => {
            if !la.is_finite() || !lo.is_finite() || !(-90.0..=90.0).contains(&la) || !(-180.0..=180.0).contains(&lo) {
                return Err(api_error(
                    StatusCode::BAD_REQUEST,
                    "Koordinat lokasi tidak valid. Pastikan izin lokasi/GPS perangkat aktif.",
                ));
            }
            let clean_acc = acc.filter(|a| a.is_finite() && *a >= 0.0);
            let clean_label = label
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .or_else(|| Some(format!("{la:.5}, {lo:.5}")));
            Ok((Some(la), Some(lo), clean_acc, clean_label))
        }
        _ if required => Err(api_error(
            StatusCode::BAD_REQUEST,
            "Izin lokasi (GPS) wajib diberikan sebelum mendaftar.",
        )),
        _ => Ok((None, None, None, None)),
    }
}

pub(crate) fn is_qr_expired(qr_expires_at: Option<DateTime<Utc>>) -> bool {
    matches!(qr_expires_at, Some(exp) if Utc::now() > exp)
}

pub(crate) fn qr_expired_error() -> (StatusCode, Json<ErrorBody>) {
    api_error_coded(
        StatusCode::GONE,
        "QR_EXPIRED",
        "QR code sudah kedaluwarsa (berlaku 24 jam). Silakan daftar ulang hari ini.",
    )
}

/// Operational date in WIB (Asia/Jakarta), rolling over at 05:00 WIB to match daily-reset.sh.
pub(crate) fn operational_date_wib(now: DateTime<Utc>) -> chrono::NaiveDate {
    (now + chrono::Duration::hours(2)).date_naive()
}

fn format_date_id(d: chrono::NaiveDate) -> String {
    d.format("%d-%m-%Y").to_string()
}

async fn check_weekly_participation_limit(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    op_date: chrono::NaiveDate,
    kind: &str,
    nik_hash_hex: Option<&str>,
    child_key_hash: Option<&str>,
) -> Result<(), (StatusCode, Json<ErrorBody>)> {
    let window_start = op_date - chrono::Duration::days(6);
    let yesterday = op_date - chrono::Duration::days(1);

    let dates: Vec<chrono::NaiveDate> = if kind == "anak" {
        sqlx::query_scalar(
            "SELECT DISTINCT event_date FROM riwayat_partisipasi \
             WHERE event_date >= $1 AND event_date <= $2 \
               AND ( \
                 ($3::text IS NOT NULL AND child_key_hash = $3) \
                 OR ($4::text IS NOT NULL AND nik_hash = $4) \
               ) \
             ORDER BY event_date ASC",
        )
        .bind(window_start)
        .bind(op_date)
        .bind(child_key_hash)
        .bind(nik_hash_hex)
        .fetch_all(&mut **tx)
        .await
    } else {
        sqlx::query_scalar(
            "SELECT DISTINCT event_date FROM riwayat_partisipasi \
             WHERE event_date >= $1 AND event_date <= $2 \
               AND $3::text IS NOT NULL AND nik_hash = $3 \
             ORDER BY event_date ASC",
        )
        .bind(window_start)
        .bind(op_date)
        .bind(nik_hash_hex)
        .fetch_all(&mut **tx)
        .await
    }
    .map_err(|e| {
        error!("check weekly participation error: {}", e);
        api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Gagal memeriksa riwayat kunjungan mingguan",
        )
    })?;

    if dates.contains(&yesterday) {
        let boleh = op_date + chrono::Duration::days(1);
        return Err(api_error_coded(
            StatusCode::CONFLICT,
            "CONSECUTIVE_DAY_BLOCKED",
            format!(
                "Warga ini sudah terdaftar kemarin ({}). Tidak diperbolehkan mendaftar 2 hari berturut-turut — dapat mendaftar kembali mulai {}.",
                format_date_id(yesterday),
                format_date_id(boleh),
            ),
        ));
    }

    if dates.len() >= 2 {
        let list_str = dates
            .iter()
            .map(|d| format_date_id(*d))
            .collect::<Vec<_>>()
            .join(", ");
        let oldest = dates[0];
        let boleh = oldest + chrono::Duration::days(7);
        return Err(api_error_coded(
            StatusCode::CONFLICT,
            "WEEKLY_LIMIT_REACHED",
            format!(
                "Batas maksimal 2x kunjungan dalam 7 hari sudah tercapai (tercatat pada {}). Dapat mendaftar kembali mulai {}.",
                list_str,
                format_date_id(boleh),
            ),
        ));
    }

    Ok(())
}

async fn record_participation(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    op_date: chrono::NaiveDate,
    kind: &str,
    nik_hash_hex: Option<&str>,
    child_key_hash: Option<&str>,
    resident_id: Uuid,
    nama_display: &str,
) -> Result<(), (StatusCode, Json<ErrorBody>)> {
    sqlx::query(
        "INSERT INTO riwayat_partisipasi (event_date, kind, nik_hash, child_key_hash, resident_id, nama_display) \
         VALUES ($1, $2, $3, $4, $5, $6) \
         ON CONFLICT DO NOTHING",
    )
    .bind(op_date)
    .bind(kind)
    .bind(nik_hash_hex)
    .bind(child_key_hash)
    .bind(resident_id)
    .bind(nama_display)
    .execute(&mut **tx)
    .await
    .map_err(|e| {
        error!("insert riwayat_partisipasi error: {}", e);
        api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Gagal mencatat riwayat partisipasi",
        )
    })?;
    Ok(())
}

pub(crate) async fn write_audit_log(
    db: &PgPool,
    session: &PetugasSession,
    action: &str,
    target_type: &str,
    target_id: &str,
    detail: Option<String>,
) {
    let _ = sqlx::query(
        "INSERT INTO audit_logs (id, actor_id, actor_username, action, target_type, target_id, detail) \
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(Uuid::new_v4())
    .bind(session.id)
    .bind(&session.username)
    .bind(action)
    .bind(target_type)
    .bind(target_id)
    .bind(detail)
    .execute(db)
    .await;
}

fn parse_dob_flexible(raw: &str) -> Option<chrono::NaiveDate> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    for fmt in ["%d-%m-%Y", "%d/%m/%Y", "%Y-%m-%d", "%Y/%m/%d"] {
        if let Ok(d) = chrono::NaiveDate::parse_from_str(s, fmt) {
            return Some(d);
        }
    }
    None
}

fn validate_adult_age_wib(extra: &serde_json::Value) -> Result<i32, (StatusCode, Json<ErrorBody>)> {
    use chrono::Datelike;

    let raw_dob = extra
        .get("tanggal_lahir")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("");

    if raw_dob.is_empty() {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Tanggal lahir wajib diisi (format DD-MM-YYYY) untuk verifikasi usia 17–60 tahun.",
        ));
    }

    let dob = parse_dob_flexible(raw_dob).ok_or_else(|| {
        api_error(
            StatusCode::BAD_REQUEST,
            "Format tanggal lahir tidak valid. Gunakan DD-MM-YYYY (contoh: 14-01-2002).",
        )
    })?;

    let today_wib = (Utc::now() + chrono::Duration::hours(7)).date_naive();
    let mut age = today_wib.year() - dob.year();
    if (today_wib.month(), today_wib.day()) < (dob.month(), dob.day()) {
        age -= 1;
    }

    if age < 0 {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Tanggal lahir tidak boleh melebihi tanggal hari ini.",
        ));
    }

    if !(17..=60).contains(&age) {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            format!(
                "Pendaftaran khusus untuk usia 17 sampai 60 tahun. Usia terdeteksi: {age} tahun."
            ),
        ));
    }

    Ok(age)
}

async fn insert_resident_inner(
    state: &AppState,
    body: ResidentReq,
    registered_by: Option<Uuid>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    if !body.consent {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Persetujuan penggunaan data wajib dicentang",
        ));
    }
    let nik = body.nik.trim();
    let nama = body.nama.trim();
    if nama.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "Nama wajib diisi"));
    }
    validate_nik(nik).map_err(|e| api_error(StatusCode::BAD_REQUEST, e.to_string()))?;

    // Enforce adult age 17–60 years (WIB / UTC+7) on public registration endpoint
    if registered_by.is_none() {
        let _age = validate_adult_age_wib(&body.extra)?;
    }

    let (reg_lat, reg_lng, reg_acc, reg_label) = validate_and_normalize_geo(
        body.reg_latitude,
        body.reg_longitude,
        body.reg_accuracy,
        body.reg_location_label.clone(),
        registered_by.is_none(),
    )?;

    let mut face_enc: Option<Vec<u8>> = None;
    let mut face_thumb_enc: Option<Vec<u8>> = None;
    let mut face_embedding: Option<Vec<u8>> = None;
    let mut ktp_enc: Option<Vec<u8>> = None;

    if let Some(raw_ktp) = body.ktp_base64.as_deref() {
        let trimmed = raw_ktp.trim();
        if !trimmed.is_empty() && trimmed.starts_with("data:image/") && trimmed.len() <= MAX_FACE_DATAURL_BYTES {
            // Re-validate anti-selfie on registration submit so it cannot be bypassed
            if let Ok(decoded_img) = face::decode_data_url(trimmed) {
                if let Some(embedder) = &state.face_embedder {
                    if embedder.has_detector() {
                        let _permit = state
                            .face_semaphore
                            .acquire()
                            .await
                            .map_err(|_| api_error(StatusCode::SERVICE_UNAVAILABLE, "Server sibuk"))?;
                        let emb_arc = Arc::clone(embedder);
                        let is_selfie = tokio::task::spawn_blocking(move || {
                            let rgb = decoded_img.to_rgb8();
                            let img_w = rgb.width() as f32;
                            let img_h = rgb.height() as f32;
                            let img_area = (img_w * img_h).max(1.0);
                            emb_arc.detect_faces(&rgb).into_iter().any(|f| {
                                let fw = f.x2.saturating_sub(f.x1) as f32;
                                let fh = f.y2.saturating_sub(f.y1) as f32;
                                (fw * fh) / img_area > 0.20 || fh / img_h.max(1.0) > 0.42
                            })
                        })
                        .await
                        .map_err(|_| {
                            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memvalidasi foto e-KTP")
                        })?;
                        if is_selfie {
                            return Err(api_error_coded(
                                StatusCode::BAD_REQUEST,
                                "KTP_IS_SELFIE",
                                "Foto terdeteksi sebagai foto wajah/selfie, bukan e-KTP. Silakan unggah foto kartu e-KTP asli.",
                            ));
                        }
                    }
                }
            }
            ktp_enc = encrypt_aes_gcm(trimmed.as_bytes(), &state.enc_key).ok();
        }
    }

    let edited_fields_json =
        serde_json::to_string(&body.edited_fields).unwrap_or_else(|_| "[]".to_string());
    let liveness_challenge = body
        .liveness_challenge
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if let Some(raw_face) = body.face_base64.as_deref() {
        let trimmed = raw_face.trim();
        if !trimmed.is_empty() {
            if !trimmed.starts_with("data:image/") {
                return Err(api_error(
                    StatusCode::BAD_REQUEST,
                    "Format foto wajah harus data URL gambar",
                ));
            }
            if trimmed.len() > MAX_FACE_DATAURL_BYTES {
                return Err(api_error(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "Ukuran foto wajah terlalu besar",
                ));
            }
            face_enc = Some(
                encrypt_aes_gcm(trimmed.as_bytes(), &state.enc_key).map_err(|_| {
                    api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal enkripsi foto wajah")
                })?,
            );
            if let Some(embedder) = &state.face_embedder {
                let _permit = state
                    .face_semaphore
                    .acquire()
                    .await
                    .map_err(|_| api_error(StatusCode::SERVICE_UNAVAILABLE, "Server sibuk"))?;
                let emb_arc = Arc::clone(embedder);
                let data_owned = trimmed.to_string();
                let require_det = state.require_face_detection;
                let res = tokio::task::spawn_blocking(move || {
                    emb_arc.validate_and_embed_data_url(&data_owned, require_det)
                })
                .await
                .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memproses wajah"))?;
                match res {
                    Ok((vec, thumb_opt)) => {
                        face_embedding = Some(embedding_to_bytes(&vec));
                        if let Some(thumb) = thumb_opt {
                            face_thumb_enc = encrypt_aes_gcm(thumb.as_bytes(), &state.enc_key).ok();
                        }
                    }
                    Err(err) => {
                        if require_det {
                            return Err(api_error_coded(
                                StatusCode::BAD_REQUEST,
                                "FACE_VALIDATION_FAILED",
                                err.to_string(),
                            ));
                        }
                        warn!("Validasi wajah dewasa dilewati (REQUIRE_FACE_DETECTION=false): {}", err);
                        if let Some(thumb) = thumbnail_from_data_url(trimmed) {
                            face_thumb_enc = encrypt_aes_gcm(thumb.as_bytes(), &state.enc_key).ok();
                        }
                    }
                }
            } else if let Some(thumb) = thumbnail_from_data_url(trimmed) {
                face_thumb_enc = encrypt_aes_gcm(thumb.as_bytes(), &state.enc_key).ok();
            }
        }
    }

    let nik_hash = hash_nik(nik, &state.pepper)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal hash NIK"))?;
    let rl_key = format!("rl:nik:{}", hex_preview(&nik_hash));
    check_rate_limit(state, &rl_key, state.rate_nik_per_min).await?;

    // Check if NIK or face matches ANY banned resident BEFORE creating row / QR token.
    let mut new_emb_vec: Option<Vec<f32>> = None;
    if let Some(ref b) = face_embedding {
        new_emb_vec = Some(bytes_to_embedding(b));
    }
    let banned_rows = sqlx::query(
        "SELECT id, nik_hash, face_embedding, ban_reason, banned_at FROM residents WHERE is_banned = TRUE",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| {
        error!("registration ban check error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memeriksa status ban")
    })?;

    for b in banned_rows {
        let b_nik_hash: Option<Vec<u8>> = b.get("nik_hash");
        let b_emb_bytes: Option<Vec<u8>> = b.get("face_embedding");
        let nik_hit = b_nik_hash.as_deref() == Some(nik_hash.as_slice());
        let sim_opt: Option<f32> = match (&new_emb_vec, &b_emb_bytes) {
            (Some(ce), Some(bb)) => Some(cosine_similarity(ce, &bytes_to_embedding(bb))),
            _ => None,
        };
        let face_hit = sim_opt.is_some_and(|s| s >= state.face_match_threshold);

        if nik_hit || face_hit {
            let reason: Option<String> = b.get("ban_reason");
            let banned_at: Option<DateTime<Utc>> = b.get("banned_at");
            let matched_by = if nik_hit && face_hit {
                "both"
            } else if nik_hit {
                "nik"
            } else {
                "face"
            };
            let msg = format!(
                "Pendaftaran ditolak karena warga sedang di-ban. Alasan: {}",
                reason.as_deref().unwrap_or("-")
            );
            return Err((
                StatusCode::FORBIDDEN,
                Json(ErrorBody {
                    detail: msg.clone(),
                    code: Some("WARGA_BANNED".to_string()),
                    message: Some(msg),
                    matched_by: Some(matched_by.to_string()),
                    similarity: sim_opt,
                    ban_reason: reason,
                    banned_at,
                }),
            ));
        }
    }

    // Check duplicate NIK before saving.
    let exists: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM residents WHERE nik_hash = $1)")
            .bind(&nik_hash)
            .fetch_one(&state.db)
            .await
            .map_err(|e| {
                error!("nik duplicate check error: {}", e);
                api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memeriksa NIK")
            })?;
    if exists {
        return Err(api_error_coded(
            StatusCode::CONFLICT,
            "NIK_ALREADY_REGISTERED",
            "NIK ini sudah terdaftar. Silakan gunakan menu Cek QR via NIK untuk mengambil kembali kartu QR Anda.",
        ));
    }

    let nik_enc = encrypt_aes_gcm(nik.as_bytes(), &state.enc_key)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal enkripsi"))?;
    let nama_enc = encrypt_aes_gcm(nama.as_bytes(), &state.enc_key)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal enkripsi"))?;
    let payload_bytes = serde_json::to_vec(&body.extra)
        .map_err(|_| api_error(StatusCode::BAD_REQUEST, "Payload tidak valid"))?;
    let payload_enc = encrypt_aes_gcm(&payload_bytes, &state.enc_key)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal enkripsi"))?;

    let id = Uuid::new_v4();
    let qr_token = format!("GW-{}", Uuid::new_v4().simple());
    let qr_issued_at = Utc::now();
    let qr_expires_at = qr_issued_at + chrono::Duration::hours(state.qr_ttl_hours);

    // Atomic quota check + sequential quota_number assignment inside PostgreSQL transaction
    let mut tx = state.db.begin().await.map_err(|e| {
        error!("dewasa begin tx error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memulai transaksi pendaftaran")
    })?;
    sqlx::query("SELECT pg_advisory_xact_lock(72026001)")
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            error!("dewasa quota lock error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal mengunci kuota pendaftaran")
        })?;
    let counts = sqlx::query(
        "SELECT \
            COUNT(*) FILTER (WHERE kind = 'dewasa') AS dewasa_count, \
            COUNT(*) FILTER (WHERE kind = 'anak') AS anak_count \
         FROM residents \
         WHERE ($1::timestamptz IS NULL OR created_at >= $1)",
    )
    .bind(state.quota_since)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| {
        error!("dewasa quota count error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memeriksa kuota pendaftaran")
    })?;
    let dewasa_count: i64 = counts.get("dewasa_count");
    let anak_count: i64 = counts.get("anak_count");
    let total_count = dewasa_count + anak_count;
    let total_limit = state.quota_dewasa + state.quota_anak;

    if total_count >= total_limit {
        return Err(api_error_coded(
            StatusCode::CONFLICT,
            "QUOTA_FULL",
            format!(
                "Pendaftaran ditutup — kuota pendaftaran telah terpenuhi ({total_limit}/{total_limit})."
            ),
        ));
    }
    if dewasa_count >= state.quota_dewasa {
        return Err(api_error_coded(
            StatusCode::CONFLICT,
            "QUOTA_FULL",
            format!(
                "Kuota pendaftaran warga dewasa sudah penuh ({}/{}).",
                state.quota_dewasa, state.quota_dewasa
            ),
        ));
    }
    let quota_number = (dewasa_count + 1) as i32;
    let op_date = operational_date_wib(qr_issued_at);
    let nik_hash_hex = to_hex(&nik_hash);
    check_weekly_participation_limit(&mut tx, op_date, "dewasa", Some(&nik_hash_hex), None).await?;

    // Check ban match before saving (enforced above).
    sqlx::query(
        "INSERT INTO residents (id, kind, quota_number, qr_token, qr_issued_at, qr_expires_at, nik_hash, nik_enc, nama_enc, payload_enc, face_enc, face_thumb_enc, face_embedding, ktp_enc, edited_after_ocr, edited_fields, liveness_challenge, registered_by, consent_at, reg_latitude, reg_longitude, reg_accuracy, reg_location_label) \
         VALUES ($1, 'dewasa', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)",
    )
    .bind(id)
    .bind(quota_number)
    .bind(&qr_token)
    .bind(qr_issued_at)
    .bind(qr_expires_at)
    .bind(&nik_hash)
    .bind(&nik_enc)
    .bind(&nama_enc)
    .bind(&payload_enc)
    .bind(&face_enc)
    .bind(&face_thumb_enc)
    .bind(&face_embedding)
    .bind(&ktp_enc)
    .bind(body.edited_after_ocr)
    .bind(&edited_fields_json)
    .bind(&liveness_challenge)
    .bind(registered_by)
    .bind(qr_issued_at)
    .bind(reg_lat)
    .bind(reg_lng)
    .bind(reg_acc)
    .bind(&reg_label)
    .execute(&mut *tx)
    .await
    .map_err(|e| {
        error!("db insert error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal simpan data")
    })?;

    record_participation(&mut tx, op_date, "dewasa", Some(&nik_hash_hex), None, id, nama).await?;

    tx.commit().await.map_err(|e| {
        error!("dewasa commit tx error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menyelesaikan pendaftaran")
    })?;

    if let Some(emb) = new_emb_vec {
        let mut cache = state.embedding_cache.write().await;
        cache.push(CachedEmbedding {
            id,
            is_banned: false,
            embedding: emb,
        });
    }

    emit_event(state, "warga_registered");
    emit_event(state, "quota_updated");

    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({
            "id": id,
            "qr_token": qr_token,
            "qr_issued_at": qr_issued_at,
            "qr_expires_at": qr_expires_at,
            "nama": nama,
            "kind": "dewasa",
            "quota_number": quota_number,
            "quota_limit": state.quota_dewasa,
            "nik_masked": mask_nik(nik),
            "reg_latitude": reg_lat,
            "reg_longitude": reg_lng,
            "reg_accuracy": reg_acc,
            "reg_location_label": reg_label,
        })),
    ))
}

async fn get_quota_status(
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ErrorBody>)> {
    let row = sqlx::query(
        "SELECT \
            COUNT(*) FILTER (WHERE kind = 'dewasa') AS dewasa_count, \
            COUNT(*) FILTER (WHERE kind = 'anak') AS anak_count \
         FROM residents \
         WHERE ($1::timestamptz IS NULL OR created_at >= $1)",
    )
    .bind(state.quota_since)
    .fetch_one(&state.db)
    .await
    .map_err(|e| {
        error!("quota status db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memuat status kuota")
    })?;

    let dewasa_count: i64 = row.get("dewasa_count");
    let anak_count: i64 = row.get("anak_count");
    let total_count = dewasa_count + anak_count;
    let total_limit = state.quota_dewasa + state.quota_anak;
    let dewasa_remaining = (state.quota_dewasa - dewasa_count).max(0);
    let anak_remaining = (state.quota_anak - anak_count).max(0);
    let all_closed = total_count >= total_limit;
    let dewasa_closed = all_closed || dewasa_count >= state.quota_dewasa;
    let anak_closed = all_closed || anak_count >= state.quota_anak;

    Ok(Json(serde_json::json!({
        "dewasa_count": dewasa_count,
        "dewasa_limit": state.quota_dewasa,
        "dewasa_remaining": dewasa_remaining,
        "dewasa_closed": dewasa_closed,
        "anak_count": anak_count,
        "anak_limit": state.quota_anak,
        "anak_remaining": anak_remaining,
        "anak_closed": anak_closed,
        "total_count": total_count,
        "total_limit": total_limit,
        "all_closed": all_closed,
    })))
}

async fn public_config(State(state): State<AppState>) -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "require_head_turn": state.require_head_turn,
        "qr_ttl_hours": state.qr_ttl_hours,
    }))
}

#[derive(Deserialize)]
struct AnakReq {
    nama: String,
    usia: i16,
    #[serde(default)]
    nama_ibu: Option<String>,
    #[serde(default)]
    tanggal_lahir: Option<String>,
    consent_guardian: bool,
    #[serde(default)]
    guardian_name: Option<String>,
    face_base64: String,
    #[serde(default, alias = "kia_image")]
    kia_base64: Option<String>,
    #[serde(default)]
    reg_latitude: Option<f64>,
    #[serde(default)]
    reg_longitude: Option<f64>,
    #[serde(default)]
    reg_accuracy: Option<f64>,
    #[serde(default)]
    reg_location_label: Option<String>,
}

async fn insert_anak_inner(
    state: &AppState,
    body: AnakReq,
    registered_by: Option<Uuid>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    if !body.consent_guardian {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Persetujuan orang tua/wali wajib dicentang",
        ));
    }
    let nama = body.nama.trim();
    if nama.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "Nama anak wajib diisi"));
    }
    if !(3..=16).contains(&body.usia) {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Pendaftaran anak hanya berlaku untuk usia 3 sampai 16 tahun.",
        ));
    }
    let nama_ibu_raw = body
        .nama_ibu
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            body.guardian_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .unwrap_or("");
    if nama_ibu_raw.chars().count() < 2 {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Nama ibu wajib diisi (minimal 2 karakter).",
        ));
    }

    let trimmed_face = body.face_base64.trim();
    if trimmed_face.is_empty() || !trimmed_face.starts_with("data:image/") {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Selfie anak wajib diambil langsung dari kamera",
        ));
    }
    if trimmed_face.len() > MAX_FACE_DATAURL_BYTES {
        return Err(api_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Ukuran foto wajah terlalu besar",
        ));
    }

    // Validate image bytes can actually be decoded without running any ML/ONNX model.
    if face::decode_data_url(trimmed_face).is_err() {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "File foto wajah tidak valid atau rusak. Silakan ambil ulang.",
        ));
    }

    let face_enc = encrypt_aes_gcm(trimmed_face.as_bytes(), &state.enc_key)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal enkripsi foto wajah"))?;

    let face_thumb_enc: Option<Vec<u8>> = thumbnail_from_data_url(trimmed_face)
        .and_then(|thumb| encrypt_aes_gcm(thumb.as_bytes(), &state.enc_key).ok());
    let face_embedding_bytes: Option<Vec<u8>> = None;

    let mut kia_enc: Option<Vec<u8>> = None;
    if let Some(raw_kia) = body.kia_base64.as_deref() {
        let trimmed_kia = raw_kia.trim();
        if !trimmed_kia.is_empty() {
            if !trimmed_kia.starts_with("data:image/") {
                return Err(api_error(
                    StatusCode::BAD_REQUEST,
                    "Format foto KIA / Kartu Pelajar harus data URL gambar",
                ));
            }
            if trimmed_kia.len() > MAX_FACE_DATAURL_BYTES {
                return Err(api_error(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "Ukuran foto KIA / Kartu Pelajar terlalu besar",
                ));
            }
            if face::decode_data_url(trimmed_kia).is_err() {
                return Err(api_error(
                    StatusCode::BAD_REQUEST,
                    "File foto KIA / Kartu Pelajar tidak valid atau rusak.",
                ));
            }
            kia_enc = Some(
                encrypt_aes_gcm(trimmed_kia.as_bytes(), &state.enc_key).map_err(|_| {
                    api_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Gagal enkripsi foto KIA / Kartu Pelajar",
                    )
                })?,
            );
        }
    }

    let nama_enc = encrypt_aes_gcm(nama.as_bytes(), &state.enc_key)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal enkripsi nama"))?;
    let guardian_name_enc = Some(
        encrypt_aes_gcm(nama_ibu_raw.as_bytes(), &state.enc_key)
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal enkripsi nama ibu"))?,
    );
    let payload_bytes = serde_json::to_vec(&serde_json::json!({
        "usia": body.usia,
        "kind": "anak",
        "nama_ibu": nama_ibu_raw,
    }))
    .unwrap_or_else(|_| b"{}".to_vec());
    let payload_enc = encrypt_aes_gcm(&payload_bytes, &state.enc_key)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal enkripsi data"))?;

    let id = Uuid::new_v4();
    let qr_token = format!("GW-{}", Uuid::new_v4().simple());
    let now = Utc::now();
    let qr_expires_at = now + chrono::Duration::hours(state.qr_ttl_hours);

    let (reg_lat, reg_lng, reg_acc, reg_label) = validate_and_normalize_geo(
        body.reg_latitude,
        body.reg_longitude,
        body.reg_accuracy,
        body.reg_location_label.clone(),
        registered_by.is_none(),
    )?;

    // Atomic quota check + sequential quota_number assignment inside PostgreSQL transaction
    let mut tx = state.db.begin().await.map_err(|e| {
        error!("anak begin tx error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memulai transaksi pendaftaran anak")
    })?;
    sqlx::query("SELECT pg_advisory_xact_lock(72026001)")
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            error!("anak quota lock error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal mengunci kuota pendaftaran")
        })?;
    let counts = sqlx::query(
        "SELECT \
            COUNT(*) FILTER (WHERE kind = 'dewasa') AS dewasa_count, \
            COUNT(*) FILTER (WHERE kind = 'anak') AS anak_count \
         FROM residents \
         WHERE ($1::timestamptz IS NULL OR created_at >= $1)",
    )
    .bind(state.quota_since)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| {
        error!("anak quota count error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memeriksa kuota pendaftaran")
    })?;
    let dewasa_count: i64 = counts.get("dewasa_count");
    let anak_count: i64 = counts.get("anak_count");
    let total_count = dewasa_count + anak_count;
    let total_limit = state.quota_dewasa + state.quota_anak;

    if total_count >= total_limit {
        return Err(api_error_coded(
            StatusCode::CONFLICT,
            "QUOTA_FULL",
            format!(
                "Pendaftaran ditutup — kuota pendaftaran telah terpenuhi ({total_limit}/{total_limit})."
            ),
        ));
    }
    if anak_count >= state.quota_anak {
        return Err(api_error_coded(
            StatusCode::CONFLICT,
            "QUOTA_FULL",
            format!(
                "Kuota pendaftaran warga anak sudah penuh ({}/{}).",
                state.quota_anak, state.quota_anak
            ),
        ));
    }
    let quota_number = (anak_count + 1) as i32;
    let op_date = operational_date_wib(now);
    let child_key = hash_child_key(nama, body.usia as i32, nama_ibu_raw);
    check_weekly_participation_limit(&mut tx, op_date, "anak", None, Some(&child_key)).await?;

    sqlx::query(
        "INSERT INTO residents \
         (id, kind, quota_number, qr_token, qr_issued_at, qr_expires_at, nik_hash, nik_enc, nama_enc, age_years, guardian_name_enc, consent_guardian_at, \
          payload_enc, face_enc, face_thumb_enc, face_embedding, kia_enc, registered_by, consent_at, reg_latitude, reg_longitude, reg_accuracy, reg_location_label) \
         VALUES ($1, 'anak', $2, $3, $4, $5, NULL, NULL, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $9, $16, $17, $18, $19)",
    )
    .bind(id)
    .bind(quota_number)
    .bind(&qr_token)
    .bind(now)
    .bind(qr_expires_at)
    .bind(&nama_enc)
    .bind(body.usia)
    .bind(&guardian_name_enc)
    .bind(now)
    .bind(&payload_enc)
    .bind(&face_enc)
    .bind(&face_thumb_enc)
    .bind(&face_embedding_bytes)
    .bind(&kia_enc)
    .bind(registered_by)
    .bind(reg_lat)
    .bind(reg_lng)
    .bind(reg_acc)
    .bind(&reg_label)
    .execute(&mut *tx)
    .await
    .map_err(|e| {
        error!("anak insert db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menyimpan pendaftaran anak")
    })?;

    record_participation(&mut tx, op_date, "anak", None, Some(&child_key), id, nama).await?;

    tx.commit().await.map_err(|e| {
        error!("anak commit tx error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menyelesaikan pendaftaran anak")
    })?;

    emit_event(state, "warga_registered");
    emit_event(state, "quota_updated");

    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({
            "id": id,
            "qr_token": qr_token,
            "qr_issued_at": now,
            "qr_expires_at": qr_expires_at,
            "nama": nama,
            "kind": "anak",
            "age_years": body.usia,
            "quota_number": quota_number,
            "quota_limit": state.quota_anak,
            "nik_masked": "-",
            "reg_latitude": reg_lat,
            "reg_longitude": reg_lng,
            "reg_accuracy": reg_acc,
            "reg_location_label": reg_label,
        })),
    ))
}

async fn create_anak(
    State(state): State<AppState>,
    Json(body): Json<AnakReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    insert_anak_inner(&state, body, None).await
}

async fn petugas_daftar_anak_langsung(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<AnakReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_petugas(&state, &headers).await?;
    insert_anak_inner(&state, body, Some(session.id)).await
}

async fn create_resident(
    State(state): State<AppState>,
    Json(body): Json<ResidentReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    insert_resident_inner(&state, body, None).await
}

async fn petugas_daftar_langsung(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ResidentReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_petugas(&state, &headers).await?;
    insert_resident_inner(&state, body, Some(session.id)).await
}

async fn delete_resident(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let auth = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let expected = format!("Bearer {}", state.admin_token);
    if auth != expected {
        return Err(api_error(StatusCode::UNAUTHORIZED, "Akses ditolak"));
    }
    let res = sqlx::query("DELETE FROM residents WHERE id = $1")
        .bind(id)
        .execute(&state.db)
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal hapus data"))?;
    if res.rows_affected() == 0 {
        return Err(api_error(StatusCode::NOT_FOUND, "Data tidak ditemukan"));
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
struct PetugasLoginReq {
    username: String,
    password: String,
}

async fn petugas_login(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<PetugasLoginReq>,
) -> Result<Response, (StatusCode, Json<ErrorBody>)> {
    let client_ip = extract_client_ip(addr.ip(), &headers, &state.trusted_proxy_cidrs);
    // Loose per-IP limit (safe for 20-50+ devices sharing 1 venue WiFi NAT)
    let rl_ip_key = format!("rl:petugas_login_ip:{client_ip}");
    check_rate_limit(&state, &rl_ip_key, 400).await?;

    let username = body.username.trim().to_lowercase();
    if username.is_empty() || body.password.is_empty() {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Username dan password wajib diisi",
        ));
    }

    let mut conn = state
        .redis
        .get_multiplexed_async_connection()
        .await
        .map_err(|_| api_error(StatusCode::SERVICE_UNAVAILABLE, "Redis tidak tersedia"))?;

    // Progressive backoff per (username, ip) without hard-locking the account
    let fail_key = format!("rl:login_fail:{username}:{client_ip}");
    let cd_key = format!("rl:login_cd:{username}:{client_ip}");
    let cd_ttl: i64 = conn.ttl(&cd_key).await.unwrap_or(-2);
    if cd_ttl > 0 {
        let mut resp = api_error(
            StatusCode::TOO_MANY_REQUESTS,
            format!("Terlalu banyak percobaan login gagal. Coba lagi dalam {cd_ttl} detik."),
        )
        .into_response();
        if let Ok(hv) = HeaderValue::from_str(&cd_ttl.to_string()) {
            resp.headers_mut().insert(header::RETRY_AFTER, hv);
        }
        return Ok(resp);
    }

    let row = sqlx::query(
        "SELECT id, username, password_hash, nama, role, booth_name FROM petugas WHERE username = $1",
    )
        .bind(&username)
        .fetch_optional(&state.db)
        .await
        .map_err(|e| {
            error!("petugas login db error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memeriksa akun")
        })?;

    // Always run hash computation even if user does not exist (timing equalization)
    let computed_hash = to_hex(
        &hash_nik(&body.password, &state.pepper)
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal verifikasi password"))?,
    );

    let (stored_hash, row_opt) = match row {
        Some(r) => {
            let h: String = r.get("password_hash");
            (h, Some(r))
        }
        None => (state.dummy_password_hash.clone(), None),
    };

    let matched = row_opt.is_some() && stored_hash == computed_hash;
    if !matched {
        let fails: i64 = conn.incr(&fail_key, 1).await.unwrap_or(1);
        let _: Result<bool, _> = conn.expire(&fail_key, 900).await;
        let delay = login_backoff_secs(fails);
        if delay > 0 {
            let _: Result<(), _> = conn.set_ex(&cd_key, "1", delay).await;
        }
        return Err(api_error(
            StatusCode::UNAUTHORIZED,
            "Username atau password salah",
        ));
    }

    let _: Result<usize, _> = conn.del(&fail_key).await;
    let _: Result<usize, _> = conn.del(&cd_key).await;

    let row = row_opt.unwrap();
    let user_role: String = row.get("role");
    ensure_role_matches_host(&headers, &user_role)?;

    let session = PetugasSession {
        id: row.get("id"),
        username: row.get("username"),
        nama: row.get("nama"),
        role: user_role,
        booth_name: row.get("booth_name"),
    };
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let sess_json = serde_json::to_string(&session)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal membuat sesi"))?;

    let _: () = conn
        .set_ex(
            format!("petugas:sess:{token}"),
            sess_json,
            PETUGAS_SESSION_TTL_SECS,
        )
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menyimpan sesi"))?;

    let cookie = build_session_cookie(&token, PETUGAS_SESSION_TTL_SECS, state.cookie_secure);
    let mut resp = Json(serde_json::json!({
        "petugas": session,
    }))
    .into_response();
    if let Ok(hv) = HeaderValue::from_str(&cookie) {
        resp.headers_mut().append(header::SET_COOKIE, hv);
    }
    Ok(resp)
}

async fn petugas_logout(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, (StatusCode, Json<ErrorBody>)> {
    if let Ok((token, _)) = require_any_session_raw(&state, &headers).await {
        if let Ok(mut conn) = state.redis.get_multiplexed_async_connection().await {
            let _: Result<usize, _> = conn.del(format!("petugas:sess:{token}")).await;
        }
    }
    let clear_cookie = build_session_cookie("", 0, state.cookie_secure);
    let mut resp = Json(serde_json::json!({ "ok": true })).into_response();
    if let Ok(hv) = HeaderValue::from_str(&clear_cookie) {
        resp.headers_mut().append(header::SET_COOKIE, hv);
    }
    Ok(resp)
}

async fn petugas_me(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<PetugasSession>, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_any_session(&state, &headers).await?;
    Ok(Json(session))
}

#[derive(Serialize)]
struct KunjunganItem {
    id: Uuid,
    waktu_masuk: DateTime<Utc>,
    status: String,
    catatan: Option<String>,
    nomor_undian: Option<String>,
    petugas_nama: Option<String>,
}

async fn lookup_warga_inner(
    state: &AppState,
    key: &str,
    include_ktp_photo: bool,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let is_nik = key.len() == 16 && key.bytes().all(|b| b.is_ascii_digit());
    let row = if let Ok(uuid_val) = Uuid::parse_str(key) {
        sqlx::query(
            "SELECT id, kind, quota_number, age_years, guardian_name_enc, qr_token, qr_issued_at, qr_expires_at, reg_latitude, reg_longitude, reg_accuracy, reg_location_label, nik_hash, nik_enc, nama_enc, payload_enc, face_enc, face_thumb_enc, CASE WHEN $3 THEN ktp_enc ELSE NULL END AS ktp_enc, face_embedding, \
                    edited_after_ocr, edited_fields, liveness_challenge, is_banned, ban_reason, banned_at, golden_ticket, golden_ticket_at, golden_ticket_by, created_at \
             FROM residents WHERE id = $1 OR qr_token = $2",
        )
        .bind(uuid_val)
        .bind(key)
        .bind(include_ktp_photo)
        .fetch_optional(&state.db)
        .await
    } else if is_nik {
        let nik_hash = hash_nik(key, &state.pepper)
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memproses NIK"))?;
        sqlx::query(
            "SELECT id, kind, quota_number, age_years, guardian_name_enc, qr_token, qr_issued_at, qr_expires_at, reg_latitude, reg_longitude, reg_accuracy, reg_location_label, nik_hash, nik_enc, nama_enc, payload_enc, face_enc, face_thumb_enc, CASE WHEN $2 THEN ktp_enc ELSE NULL END AS ktp_enc, face_embedding, \
                    edited_after_ocr, edited_fields, liveness_challenge, is_banned, ban_reason, banned_at, golden_ticket, golden_ticket_at, golden_ticket_by, created_at \
             FROM residents WHERE nik_hash = $1 ORDER BY created_at DESC LIMIT 1",
        )
        .bind(&nik_hash)
        .bind(include_ktp_photo)
        .fetch_optional(&state.db)
        .await
    } else {
        sqlx::query(
            "SELECT id, kind, quota_number, age_years, guardian_name_enc, qr_token, qr_issued_at, qr_expires_at, reg_latitude, reg_longitude, reg_accuracy, reg_location_label, nik_hash, nik_enc, nama_enc, payload_enc, face_enc, face_thumb_enc, CASE WHEN $2 THEN ktp_enc ELSE NULL END AS ktp_enc, face_embedding, \
                    edited_after_ocr, edited_fields, liveness_challenge, is_banned, ban_reason, banned_at, golden_ticket, golden_ticket_at, golden_ticket_by, created_at \
             FROM residents WHERE qr_token = $1",
        )
        .bind(key)
        .bind(include_ktp_photo)
        .fetch_optional(&state.db)
        .await
    }
    .map_err(|e| {
        error!("lookup warga db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal mencari data warga")
    })?;

    let row =
        row.ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Tiket QR warga tidak ditemukan"))?;

    let warga_id: Uuid = row.get("id");
    let kind: String = row.get("kind");
    let quota_number: Option<i32> = row.get("quota_number");
    let age_years: Option<i16> = row.get("age_years");
    let guardian_name_enc: Option<Vec<u8>> = row.get("guardian_name_enc");
    let qr_token: Option<String> = row.get("qr_token");
    let qr_issued_at: Option<DateTime<Utc>> = row.get("qr_issued_at");
    let qr_expires_at: Option<DateTime<Utc>> = row.get("qr_expires_at");
    let qr_expired = is_qr_expired(qr_expires_at);
    if !include_ktp_photo && qr_expired {
        return Err(qr_expired_error());
    }
    let reg_latitude: Option<f64> = row.get("reg_latitude");
    let reg_longitude: Option<f64> = row.get("reg_longitude");
    let reg_accuracy: Option<f64> = row.get("reg_accuracy");
    let reg_location_label: Option<String> = row.get("reg_location_label");
    let nik_hash: Option<Vec<u8>> = row.get("nik_hash");
    let nik_enc: Option<Vec<u8>> = row.get("nik_enc");
    let nama_enc: Vec<u8> = row.get("nama_enc");
    let payload_enc: Vec<u8> = row.get("payload_enc");
    let face_enc: Option<Vec<u8>> = row.get("face_enc");
    let face_thumb_enc: Option<Vec<u8>> = row.get("face_thumb_enc");
    let ktp_enc: Option<Vec<u8>> = row.get("ktp_enc");
    let face_emb_bytes: Option<Vec<u8>> = row.get("face_embedding");
    let edited_after_ocr: bool = row.get("edited_after_ocr");
    let edited_fields_raw: String = row.get("edited_fields");
    let edited_fields: Vec<String> = serde_json::from_str(&edited_fields_raw).unwrap_or_default();
    let liveness_challenge: Option<String> = row.get("liveness_challenge");
    let is_banned: bool = row.get("is_banned");
    let ban_reason: Option<String> = row.get("ban_reason");
    let banned_at: Option<DateTime<Utc>> = row.get("banned_at");
    let golden_ticket: bool = row.get("golden_ticket");
    let golden_ticket_at: Option<DateTime<Utc>> = row.get("golden_ticket_at");
    let golden_ticket_by: Option<String> = row.get("golden_ticket_by");
    let created_at: DateTime<Utc> = row.get("created_at");

    let nik: String = nik_enc
        .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
        .and_then(|b| String::from_utf8(b).ok())
        .unwrap_or_default();
    let guardian_name: Option<String> = guardian_name_enc
        .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
        .and_then(|b| String::from_utf8(b).ok());
    let nama = String::from_utf8(
        decrypt_aes_gcm(&nama_enc, &state.enc_key)
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal dekripsi nama"))?,
    )
    .unwrap_or_default();
    let payload_raw = decrypt_aes_gcm(&payload_enc, &state.enc_key)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal dekripsi biodata"))?;
    let extra: serde_json::Value =
        serde_json::from_slice(&payload_raw).unwrap_or_else(|_| serde_json::json!({}));

    let face_photo: Option<String> = face_enc
        .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
        .and_then(|b| String::from_utf8(b).ok());
    let thumbnail_url: Option<String> = face_thumb_enc
        .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
        .and_then(|b| String::from_utf8(b).ok());
    let ktp_photo: Option<String> = if include_ktp_photo {
        ktp_enc
            .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
            .and_then(|b| String::from_utf8(b).ok())
    } else {
        None
    };

    let current_emb: Option<Vec<f32>> = face_emb_bytes.as_deref().map(bytes_to_embedding);

    // Check against ALL banned residents by NIK and by face embedding cosine similarity
    let banned_rows = sqlx::query(
        "SELECT id, nik_hash, nik_enc, nama_enc, face_enc, face_embedding, ban_reason, banned_at \
         FROM residents WHERE is_banned = TRUE",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| {
        error!("banned query db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memeriksa daftar ban")
    })?;

    let mut ban_match: serde_json::Value = serde_json::Value::Null;
    let mut best_sim: f32 = -1.0;

    for b in banned_rows {
        let b_id: Uuid = b.get("id");
        let b_nik_hash: Option<Vec<u8>> = b.get("nik_hash");
        let b_emb_bytes: Option<Vec<u8>> = b.get("face_embedding");

        let nik_hit = b_id == warga_id
            || (nik_hash.is_some() && b_nik_hash.is_some() && b_nik_hash == nik_hash);
        let sim_opt: Option<f32> = match (&current_emb, &b_emb_bytes) {
            (Some(ce), Some(bb)) => {
                let be = bytes_to_embedding(bb);
                let sim = cosine_similarity(ce, &be);
                Some(sim)
            }
            _ => None,
        };
        let face_hit = sim_opt.is_some_and(|s| s >= state.face_match_threshold);

        if nik_hit || face_hit {
            let score_for_rank = if nik_hit && face_hit {
                sim_opt.unwrap_or(1.0) + 2.0
            } else if nik_hit {
                2.0
            } else {
                sim_opt.unwrap_or(0.0)
            };

            if score_for_rank > best_sim {
                best_sim = score_for_rank;
                let b_nik_enc: Option<Vec<u8>> = b.get("nik_enc");
                let b_nama_enc: Vec<u8> = b.get("nama_enc");
                let b_face_enc: Option<Vec<u8>> = b.get("face_enc");
                let b_reason: Option<String> = b.get("ban_reason");
                let b_banned_at: Option<DateTime<Utc>> = b.get("banned_at");

                let b_nik = b_nik_enc
                    .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
                    .and_then(|v| String::from_utf8(v).ok())
                    .unwrap_or_default();
                let b_nama = decrypt_aes_gcm(&b_nama_enc, &state.enc_key)
                    .ok()
                    .and_then(|v| String::from_utf8(v).ok())
                    .unwrap_or_default();
                let b_face_photo = b_face_enc
                    .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
                    .and_then(|v| String::from_utf8(v).ok());

                let matched_by = if nik_hit && face_hit {
                    "both"
                } else if nik_hit {
                    "nik"
                } else {
                    "face"
                };

                ban_match = serde_json::json!({
                    "matched_by": matched_by,
                    "similarity": sim_opt,
                    "matched_warga": {
                        "id": b_id,
                        "nama": b_nama,
                        "nik": b_nik,
                        "face_photo": b_face_photo,
                        "ban_reason": b_reason,
                        "banned_at": b_banned_at,
                    }
                });
            }
        }
    }

    // Check duplicate face match against active (non-banned) residents with different NIK
    let mut duplicate_face_match: serde_json::Value = serde_json::Value::Null;
    if let Some(ce) = &current_emb {
        if let Ok(active_rows) = sqlx::query(
            "SELECT id, nik_hash, nik_enc, nama_enc, face_enc, face_embedding \
             FROM residents \
             WHERE is_banned = FALSE AND id <> $1 AND face_embedding IS NOT NULL",
        )
        .bind(warga_id)
        .fetch_all(&state.db)
        .await
        {
            let mut best_dup_sim: f32 = state.face_match_threshold - 1e-6;
            for r in active_rows {
                let r_nik_hash: Option<Vec<u8>> = r.get("nik_hash");
                if nik_hash.is_some() && r_nik_hash == nik_hash {
                    continue;
                }
                let r_emb_bytes: Vec<u8> = r.get("face_embedding");
                let r_emb = bytes_to_embedding(&r_emb_bytes);
                let sim = cosine_similarity(ce, &r_emb);
                if sim >= state.face_match_threshold && sim > best_dup_sim {
                    best_dup_sim = sim;
                    let r_id: Uuid = r.get("id");
                    let r_nik_enc: Option<Vec<u8>> = r.get("nik_enc");
                    let r_nama_enc: Vec<u8> = r.get("nama_enc");
                    let r_face_enc: Option<Vec<u8>> = r.get("face_enc");
                    let r_nik = r_nik_enc
                        .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
                        .and_then(|v| String::from_utf8(v).ok())
                        .unwrap_or_default();
                    let r_nama = decrypt_aes_gcm(&r_nama_enc, &state.enc_key)
                        .ok()
                        .and_then(|v| String::from_utf8(v).ok())
                        .unwrap_or_default();
                    let r_face_photo = r_face_enc
                        .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
                        .and_then(|v| String::from_utf8(v).ok());
                    duplicate_face_match = serde_json::json!({
                        "id": r_id,
                        "nama": r_nama,
                        "nik": r_nik,
                        "similarity": sim,
                        "foto_wajah_url": r_face_photo,
                    });
                }
            }
        }
    }

    let visit_rows = sqlx::query(
        "SELECT k.id, k.waktu_masuk, k.status, k.catatan, k.nomor_undian, p.nama AS petugas_nama \
         FROM kunjungan k \
         LEFT JOIN petugas p ON p.id = k.petugas_id \
         WHERE k.warga_id = $1 \
         ORDER BY k.waktu_masuk DESC \
         LIMIT 50",
    )
    .bind(warga_id)
    .fetch_all(&state.db)
    .await
    .map_err(|e| {
        error!("kunjungan history db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal membaca riwayat kunjungan")
    })?;

    let mut total_kunjungan: i64 = 0;
    let mut total_ditolak: i64 = 0;
    let riwayat: Vec<KunjunganItem> = visit_rows
        .into_iter()
        .map(|r| {
            let status: String = r.get("status");
            if status == "diterima" {
                total_kunjungan += 1;
            } else {
                total_ditolak += 1;
            }
            KunjunganItem {
                id: r.get("id"),
                waktu_masuk: r.get("waktu_masuk"),
                status,
                catatan: r.get("catatan"),
                nomor_undian: r.get("nomor_undian"),
                petugas_nama: r.get("petugas_nama"),
            }
        })
        .collect();

    let last_checkin_today_at: Option<DateTime<Utc>> = sqlx::query_scalar(
        "SELECT waktu_masuk FROM kunjungan \
         WHERE warga_id = $1 \
           AND status = 'diterima' \
           AND (waktu_masuk AT TIME ZONE 'Asia/Jakarta')::date = (NOW() AT TIME ZONE 'Asia/Jakarta')::date \
         ORDER BY waktu_masuk DESC \
         LIMIT 1",
    )
    .bind(warga_id)
    .fetch_optional(&state.db)
    .await
    .map_err(|e| {
        error!("lookup checked_in_today db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memeriksa status check-in hari ini")
    })?;
    let checked_in_today = last_checkin_today_at.is_some();

    Ok(Json(serde_json::json!({
        "id": warga_id,
        "kind": kind,
        "quota_number": quota_number,
        "age_years": age_years,
        "usia": age_years,
        "guardian_name": guardian_name,
        "qr_token": qr_token,
        "qr_issued_at": qr_issued_at,
        "qr_expires_at": qr_expires_at,
        "qr_expired": qr_expired,
        "reg_latitude": reg_latitude,
        "reg_longitude": reg_longitude,
        "reg_accuracy": reg_accuracy,
        "reg_location_label": reg_location_label,
        "nik": nik,
        "nama": nama,
        "thumbnail_url": thumbnail_url,
        "golden_ticket": golden_ticket,
        "golden_ticket_at": golden_ticket_at,
        "golden_ticket_by": golden_ticket_by,
        "biodata": extra,
        "face_photo": face_photo,
        "ktp_photo": ktp_photo,
        "edited_after_ocr": edited_after_ocr,
        "edited_fields": edited_fields,
        "liveness_challenge": liveness_challenge,
        "is_banned": is_banned,
        "ban_reason": ban_reason,
        "banned_at": banned_at,
        "ban_match": ban_match,
        "duplicate_face_match": duplicate_face_match,
        "checked_in_today": checked_in_today,
        "last_checkin_today_at": last_checkin_today_at,
        "checked_in_today_at": last_checkin_today_at,
        "created_at": created_at,
        "total_kunjungan": total_kunjungan,
        "total_ditolak": total_ditolak,
        "riwayat_kunjungan": riwayat,
    })))
}

#[derive(Deserialize)]
struct FastCheckinReq {
    qr_or_id: String,
    #[serde(default)]
    catatan: Option<String>,
    #[serde(default)]
    nomor_undian: Option<String>,
}

/// Atomic single-round-trip Fast Check-In for high-throughput gate lanes (3,000+ / 2h).
/// Looks up by QR token, UUID, or 16-digit NIK hash; checks ban + 1x/day WIB limit;
/// inserts kunjungan inside one PostgreSQL transaction WITHOUT decrypting KTP/KIA/face photos.
async fn petugas_checkin_fast(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<FastCheckinReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_petugas(&state, &headers).await?;
    let key = body.qr_or_id.trim();
    if key.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "Kode QR / NIK wajib diisi"));
    }

    let is_nik = key.len() == 16 && key.bytes().all(|b| b.is_ascii_digit());
    let mut tx = state.db.begin().await.map_err(|e| {
        error!("fast checkin begin tx error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memulai transaksi check-in cepat")
    })?;

    let row = if let Ok(uuid_val) = Uuid::parse_str(key) {
        sqlx::query(
            "SELECT id, kind, quota_number, qr_expires_at, nama_enc, is_banned, ban_reason \
             FROM residents WHERE id = $1 OR qr_token = $2 FOR UPDATE",
        )
        .bind(uuid_val)
        .bind(key)
        .fetch_optional(&mut *tx)
        .await
    } else if is_nik {
        let nik_hash = hash_nik(key, &state.pepper)
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memproses NIK"))?;
        sqlx::query(
            "SELECT id, kind, quota_number, qr_expires_at, nama_enc, is_banned, ban_reason \
             FROM residents WHERE nik_hash = $1 ORDER BY created_at DESC LIMIT 1 FOR UPDATE",
        )
        .bind(&nik_hash)
        .fetch_optional(&mut *tx)
        .await
    } else {
        sqlx::query(
            "SELECT id, kind, quota_number, qr_expires_at, nama_enc, is_banned, ban_reason \
             FROM residents WHERE qr_token = $1 FOR UPDATE",
        )
        .bind(key)
        .fetch_optional(&mut *tx)
        .await
    }
    .map_err(|e| {
        error!("fast checkin lookup error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal mencari data warga")
    })?;

    let Some(row) = row else {
        return Err(api_error(StatusCode::NOT_FOUND, "Tiket QR / NIK warga tidak ditemukan"));
    };

    let warga_id: Uuid = row.get("id");
    let kind: String = row.get("kind");
    let quota_number: Option<i32> = row.get("quota_number");
    let qr_expires_at: Option<DateTime<Utc>> = row.get("qr_expires_at");
    if is_qr_expired(qr_expires_at) {
        return Err(qr_expired_error());
    }
    let nama_enc: Vec<u8> = row.get("nama_enc");
    let nama = decrypt_aes_gcm(&nama_enc, &state.enc_key)
        .ok()
        .and_then(|b| String::from_utf8(b).ok())
        .unwrap_or_default();
    let is_banned: bool = row.get("is_banned");
    if is_banned {
        let ban_reason: Option<String> = row.get("ban_reason");
        return Err((
            StatusCode::FORBIDDEN,
            Json(ErrorBody {
                detail: format!(
                    "DIBLOKIR / BAN: {nama}{}",
                    ban_reason
                        .as_deref()
                        .map(|r| format!(" — {r}"))
                        .unwrap_or_default()
                ),
                code: Some("WARGA_BANNED".to_string()),
                message: Some("Warga ini sedang di-ban dan tidak diizinkan check-in.".to_string()),
                matched_by: Some("nik".to_string()),
                similarity: None,
                ban_reason,
                banned_at: None,
            }),
        ));
    }

    let prev_checkin: Option<DateTime<Utc>> = sqlx::query_scalar(
        "SELECT waktu_masuk \
         FROM kunjungan \
         WHERE warga_id = $1 \
           AND status = 'diterima' \
           AND (waktu_masuk AT TIME ZONE 'Asia/Jakarta')::date = (NOW() AT TIME ZONE 'Asia/Jakarta')::date \
         ORDER BY waktu_masuk DESC \
         LIMIT 1",
    )
    .bind(warga_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| {
        error!("fast checkin daily check error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memeriksa check-in hari ini")
    })?;

    if let Some(prev_ts) = prev_checkin {
        let jam_wib = format_wib_hhmm(prev_ts);
        return Err(api_error_coded(
            StatusCode::CONFLICT,
            "ALREADY_CHECKED_IN_TODAY",
            format!(
                "{nama} sudah check-in hari ini pukul {jam_wib} WIB. Check-in ulang baru bisa setelah 00.00 WIB."
            ),
        ));
    }

    let catatan = body.catatan.map(|c| c.trim().to_string()).filter(|c| !c.is_empty());
    let manual_nomor_undian = body
        .nomor_undian
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty());
    let nomor_undian = match manual_nomor_undian {
        Some(n) => n,
        None => next_auto_nomor_undian(&mut tx, &kind).await?,
    };

    let visit_id = Uuid::new_v4();
    let now = Utc::now();
    sqlx::query(
        "INSERT INTO kunjungan (id, warga_id, petugas_id, waktu_masuk, status, catatan, nomor_undian) \
         VALUES ($1, $2, $3, $4, 'diterima', $5, $6)",
    )
    .bind(visit_id)
    .bind(warga_id)
    .bind(session.id)
    .bind(now)
    .bind(&catatan)
    .bind(&nomor_undian)
    .execute(&mut *tx)
    .await
    .map_err(|e| {
        error!("fast checkin insert error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal mencatat check-in")
    })?;

    tx.commit().await.map_err(|e| {
        error!("fast checkin commit error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menyelesaikan check-in")
    })?;

    emit_event(&state, "checkin");

    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({
            "ok": true,
            "id": visit_id,
            "warga_id": warga_id,
            "nama": nama,
            "kind": kind,
            "quota_number": quota_number,
            "status": "diterima",
            "waktu_masuk": now,
            "nomor_undian": nomor_undian,
            "petugas_nama": session.nama,
        })),
    ))
}

async fn petugas_lookup_warga(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(qr_or_id): Path<String>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_petugas(&state, &headers).await?;
    lookup_warga_inner(&state, qr_or_id.trim(), false).await
}

async fn next_auto_nomor_undian(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    kind: &str,
) -> Result<String, (StatusCode, Json<ErrorBody>)> {
    let is_anak = kind.eq_ignore_ascii_case("anak");
    let seq_query = if is_anak {
        "SELECT nextval('nomor_undian_anak_seq')"
    } else {
        "SELECT nextval('nomor_undian_dewasa_seq')"
    };
    let seq: i64 = sqlx::query_scalar(seq_query)
        .fetch_one(&mut **tx)
        .await
        .map_err(|e| {
            error!("nextval nomor_undian error (kind={kind}): {}", e);
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Gagal membuat nomor undian otomatis",
            )
        })?;
    let prefix = if is_anak { "A" } else { "D" };
    Ok(format!("{prefix}-{seq:04}"))
}

#[derive(Deserialize)]
struct CreateKunjunganReq {
    warga_id: Uuid,
    status: String,
    #[serde(default)]
    catatan: Option<String>,
    #[serde(default)]
    nomor_undian: Option<String>,
}

async fn record_visit_inner(
    state: &AppState,
    session: &PetugasSession,
    warga_id: Uuid,
    status: &str,
    catatan: Option<String>,
    nomor_undian: Option<String>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let status = status.trim().to_lowercase();
    if status != "diterima" && status != "ditolak" {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Status harus 'diterima' atau 'ditolak'",
        ));
    }

    let catatan = catatan
        .map(|c| c.trim().to_string())
        .filter(|c| !c.is_empty());

    let manual_nomor_undian = if status == "diterima" {
        nomor_undian
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
    } else {
        None
    };

    let id = Uuid::new_v4();
    let now = Utc::now();
    let mut final_nomor_undian: Option<String> = None;

    if status == "diterima" {
        let mut tx = state.db.begin().await.map_err(|e| {
            error!("checkin begin tx error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memulai transaksi check-in")
        })?;

        // Lock resident row to prevent double-click / concurrent check-in race conditions
        let ban_row = sqlx::query(
            "SELECT id, kind, qr_expires_at, is_banned, ban_reason FROM residents WHERE id = $1 FOR UPDATE",
        )
        .bind(warga_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            error!("checkin lock resident db error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memeriksa status warga")
        })?;
        let ban_row = ban_row
            .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Warga tidak ditemukan"))?;
        let resident_kind: String = ban_row.get("kind");
        let qr_expires_at: Option<DateTime<Utc>> = ban_row.get("qr_expires_at");
        if is_qr_expired(qr_expires_at) {
            return Err(qr_expired_error());
        }
        let is_banned: bool = ban_row.get("is_banned");
        if is_banned {
            let ban_reason: Option<String> = ban_row.get("ban_reason");
            return Err((
                StatusCode::FORBIDDEN,
                Json(ErrorBody {
                    detail: "Warga ini sedang di-ban dan tidak diizinkan check-in.".to_string(),
                    code: Some("WARGA_BANNED".to_string()),
                    message: Some("Warga ini sedang di-ban dan tidak diizinkan check-in.".to_string()),
                    matched_by: Some("nik".to_string()),
                    similarity: None,
                    ban_reason,
                    banned_at: None,
                }),
            ));
        }

        // Enforce 1x check-in per calendar day (Asia/Jakarta, reset 00:00 WIB)
        let prev_checkin: Option<DateTime<Utc>> = sqlx::query_scalar(
            "SELECT waktu_masuk \
             FROM kunjungan \
             WHERE warga_id = $1 \
               AND status = 'diterima' \
               AND (waktu_masuk AT TIME ZONE 'Asia/Jakarta')::date = (NOW() AT TIME ZONE 'Asia/Jakarta')::date \
             ORDER BY waktu_masuk DESC \
             LIMIT 1",
        )
        .bind(warga_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            error!("checkin daily limit query error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memeriksa riwayat check-in hari ini")
        })?;

        if let Some(prev_ts) = prev_checkin {
            let jam_wib = format_wib_hhmm(prev_ts);
            return Err(api_error_coded(
                StatusCode::CONFLICT,
                "ALREADY_CHECKED_IN_TODAY",
                format!(
                    "Warga sudah check-in hari ini pukul {jam_wib} WIB. Check-in ulang baru bisa setelah pukul 00.00 WIB (ganti hari)."
                ),
            ));
        }

        let assigned_nomor = match manual_nomor_undian {
            Some(n) => n,
            None => next_auto_nomor_undian(&mut tx, &resident_kind).await?,
        };
        final_nomor_undian = Some(assigned_nomor.clone());

        sqlx::query(
            "INSERT INTO kunjungan (id, warga_id, petugas_id, waktu_masuk, status, catatan, nomor_undian) \
             VALUES ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(id)
        .bind(warga_id)
        .bind(session.id)
        .bind(now)
        .bind(&status)
        .bind(&catatan)
        .bind(&assigned_nomor)
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            error!("insert kunjungan db error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal mencatat kunjungan")
        })?;

        tx.commit().await.map_err(|e| {
            error!("checkin commit tx error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menyimpan check-in")
        })?;
    } else {
        sqlx::query(
            "INSERT INTO kunjungan (id, warga_id, petugas_id, waktu_masuk, status, catatan, nomor_undian) \
             VALUES ($1, $2, $3, $4, $5, $6, NULL)",
        )
        .bind(id)
        .bind(warga_id)
        .bind(session.id)
        .bind(now)
        .bind(&status)
        .bind(&catatan)
        .execute(&state.db)
        .await
        .map_err(|e| {
            error!("insert kunjungan (ditolak) db error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal mencatat penolakan kunjungan")
        })?;
    }

    emit_event(
        state,
        if status == "diterima" { "checkin" } else { "tolak" },
    );

    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({
            "id": id,
            "warga_id": warga_id,
            "status": status,
            "catatan": catatan,
            "nomor_undian": final_nomor_undian,
            "waktu_masuk": now,
            "petugas_nama": session.nama,
        })),
    ))
}

async fn petugas_create_kunjungan(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateKunjunganReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_petugas(&state, &headers).await?;
    record_visit_inner(
        &state,
        &session,
        body.warga_id,
        &body.status,
        body.catatan,
        body.nomor_undian,
    )
    .await
}

#[derive(Deserialize, Default)]
struct OptionalNoteReq {
    #[serde(default)]
    catatan: Option<String>,
}

#[derive(Deserialize, Default)]
struct CheckinReq {
    #[serde(default)]
    catatan: Option<String>,
    #[serde(default)]
    nomor_undian: Option<String>,
}

async fn petugas_checkin_warga(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    body: Option<Json<CheckinReq>>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_petugas(&state, &headers).await?;
    let (note, nomor_undian) = match body {
        Some(Json(b)) => (b.catatan, b.nomor_undian),
        None => (None, None),
    };

    record_visit_inner(&state, &session, id, "diterima", note, nomor_undian).await
}

#[derive(Deserialize)]
struct VerifyFaceReq {
    face_base64: String,
}

async fn petugas_verify_face(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<VerifyFaceReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_petugas(&state, &headers).await?;

    let embedder = state.face_embedder.as_ref().ok_or_else(|| {
        api_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Model face recognition SFace belum tersedia di server",
        )
    })?;

    let emb_bytes: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT face_embedding FROM residents WHERE id = $1")
            .bind(id)
            .fetch_optional(&state.db)
            .await
            .map_err(|e| {
                error!("verify face db error: {}", e);
                api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal membaca embedding wajah")
            })?
            .flatten();

    let stored_bytes = emb_bytes.ok_or_else(|| {
        api_error(
            StatusCode::BAD_REQUEST,
            "Warga ini belum memiliki data embedding wajah",
        )
    })?;

    let live_emb = embedder
        .embed_from_data_url(body.face_base64.trim())
        .map_err(|e| api_error(StatusCode::BAD_REQUEST, format!("Gagal memproses foto wajah: {e}")))?;
    let stored_emb = bytes_to_embedding(&stored_bytes);
    let similarity = cosine_similarity(&live_emb, &stored_emb);
    let matched = similarity >= state.face_match_threshold;

    Ok(Json(serde_json::json!({
        "matched": matched,
        "similarity": similarity,
        "threshold": state.face_match_threshold,
    })))
}

async fn petugas_tolak_warga(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    body: Option<Json<OptionalNoteReq>>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_petugas(&state, &headers).await?;
    let note = body.and_then(|Json(b)| b.catatan);
    record_visit_inner(&state, &session, id, "ditolak", note, None).await
}

#[derive(Deserialize)]
struct BanReq {
    reason: String,
}

async fn petugas_ban_warga(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<BanReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_petugas(&state, &headers).await?;
    let reason = body.reason.trim();
    if reason.is_empty() {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Alasan ban wajib diisi",
        ));
    }

    let now = Utc::now();
    let res = sqlx::query(
        "UPDATE residents SET is_banned = TRUE, ban_reason = $1, banned_at = $2, banned_by = $3 WHERE id = $4",
    )
    .bind(reason)
    .bind(now)
    .bind(session.id)
    .bind(id)
    .execute(&state.db)
    .await
    .map_err(|e| {
        error!("ban warga db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal mem-ban warga")
    })?;

    if res.rows_affected() == 0 {
        return Err(api_error(StatusCode::NOT_FOUND, "Warga tidak ditemukan"));
    }

    write_audit_log(
        &state.db,
        &session,
        "BAN_WARGA",
        "warga",
        &id.to_string(),
        Some(format!("Alasan: {reason}")),
    )
    .await;

    emit_event(&state, "warga_banned");

    Ok(Json(serde_json::json!({
        "ok": true,
        "id": id,
        "is_banned": true,
        "ban_reason": reason,
        "banned_at": now,
    })))
}

async fn petugas_unban_warga(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_petugas(&state, &headers).await?;

    let res = sqlx::query(
        "UPDATE residents SET is_banned = FALSE, ban_reason = NULL, banned_at = NULL, banned_by = NULL WHERE id = $1",
    )
    .bind(id)
    .execute(&state.db)
    .await
    .map_err(|e| {
        error!("unban warga db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal mencabut ban")
    })?;

    if res.rows_affected() == 0 {
        return Err(api_error(StatusCode::NOT_FOUND, "Warga tidak ditemukan"));
    }

    write_audit_log(
        &state.db,
        &session,
        "UNBAN_WARGA",
        "warga",
        &id.to_string(),
        Some("Cabut ban oleh petugas".to_string()),
    )
    .await;

    emit_event(&state, "warga_unbanned");

    Ok(Json(serde_json::json!({
        "ok": true,
        "id": id,
        "is_banned": false,
    })))
}

#[derive(Deserialize, Default)]
struct EventsQuery {
    #[serde(default)]
    token: Option<String>,
}

fn extract_token_from_cookie(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in raw.split(';') {
        let trimmed = part.trim();
        if let Some(val) = trimmed.strip_prefix("gw_petugas_token=") {
            let t = val.trim();
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
    }
    None
}

async fn stream_events(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<EventsQuery>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let auth_token = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| extract_token_from_cookie(&headers))
        .or_else(|| {
            if state.allow_query_token {
                query.token.map(|t| t.trim().to_string()).filter(|t| !t.is_empty())
            } else {
                None
            }
        })
        .ok_or_else(|| api_error(StatusCode::UNAUTHORIZED, "Silakan login petugas terlebih dahulu"))?;

    let mut conn = state
        .redis
        .get_multiplexed_async_connection()
        .await
        .map_err(|_| api_error(StatusCode::SERVICE_UNAVAILABLE, "Redis tidak tersedia"))?;
    let raw: Option<String> = conn
        .get(format!("petugas:sess:{auth_token}"))
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal membaca sesi"))?;
    let raw = raw.ok_or_else(|| api_error(StatusCode::UNAUTHORIZED, "Sesi habis, silakan login ulang"))?;
    let session: PetugasSession = serde_json::from_str(&raw)
        .map_err(|_| api_error(StatusCode::UNAUTHORIZED, "Sesi tidak valid"))?;
    ensure_role_matches_host(&headers, &session.role)?;

    let prev = state.sse_connections.fetch_add(1, Ordering::SeqCst);
    if prev >= state.max_sse_connections {
        state.sse_connections.fetch_sub(1, Ordering::SeqCst);
        return Err(api_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Koneksi realtime sedang penuh, coba lagi sebentar",
        ));
    }
    state.sse_gauge.set(prev + 1);

    struct SseConnGuard {
        counter: Arc<AtomicI64>,
        gauge: IntGauge,
    }
    impl Drop for SseConnGuard {
        fn drop(&mut self) {
            let left = self.counter.fetch_sub(1, Ordering::SeqCst) - 1;
            self.gauge.set(left.max(0));
        }
    }
    let guard = SseConnGuard {
        counter: Arc::clone(&state.sse_connections),
        gauge: state.sse_gauge.clone(),
    };

    let rx = state.tx_events.subscribe();
    let initial = serde_json::json!({
        "type": "connected",
        "ts": Utc::now().to_rfc3339(),
    })
    .to_string();

    let stream = futures::stream::unfold((rx, Some(initial), guard), |(mut rx, first, guard)| async move {
        if let Some(data) = first {
            return Some((Ok::<Event, Infallible>(Event::default().data(data)), (rx, None, guard)));
        }
        match rx.recv().await {
            Ok(msg) => {
                Some((Ok::<Event, Infallible>(Event::default().data(msg)), (rx, None, guard)))
            }
            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                let sync_msg = serde_json::json!({
                    "type": "resync",
                    "ts": Utc::now().to_rfc3339(),
                })
                .to_string();
                Some((Ok::<Event, Infallible>(Event::default().data(sync_msg)), (rx, None, guard)))
            }
            Err(tokio::sync::broadcast::error::RecvError::Closed) => None,
        }
    });

    let sse = Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("keep-alive"),
    );

    let mut resp_headers = HeaderMap::new();
    resp_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    resp_headers.insert("X-Accel-Buffering", HeaderValue::from_static("no"));

    Ok((resp_headers, sse))
}

async fn run_migrations_and_seed(db: &PgPool, pepper: &[u8; 32]) -> anyhow::Result<()> {
    sqlx::query(
        "ALTER TABLE residents \
         ADD COLUMN IF NOT EXISTS qr_token TEXT UNIQUE, \
         ADD COLUMN IF NOT EXISTS face_enc BYTEA, \
         ADD COLUMN IF NOT EXISTS face_embedding BYTEA, \
         ADD COLUMN IF NOT EXISTS is_banned BOOLEAN NOT NULL DEFAULT FALSE, \
         ADD COLUMN IF NOT EXISTS ban_reason TEXT, \
         ADD COLUMN IF NOT EXISTS banned_at TIMESTAMPTZ",
    )
    .execute(db)
    .await?;

    // Ensure unique index on nik_hash when no duplicate rows exist.
    let dup_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM (SELECT nik_hash FROM residents GROUP BY nik_hash HAVING COUNT(*) > 1) t",
    )
    .fetch_one(db)
    .await
    .unwrap_or(0);
    if dup_count == 0 {
        let _ = sqlx::query(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_residents_nik_hash_unique ON residents (nik_hash)",
        )
        .execute(db)
        .await;
    } else {
        warn!(
            "Ditemukan {} NIK duplikat di residents; lewati pembuatan unique index otomatis",
            dup_count
        );
    }

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS petugas ( \
           id UUID PRIMARY KEY, \
           username TEXT UNIQUE NOT NULL, \
           password_hash TEXT NOT NULL, \
           nama TEXT NOT NULL, \
           role TEXT NOT NULL DEFAULT 'petugas' CHECK (role IN ('petugas', 'admin')), \
           created_at TIMESTAMPTZ NOT NULL DEFAULT NOW() \
         )",
    )
    .execute(db)
    .await?;

    sqlx::query(
        "ALTER TABLE petugas ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'petugas'",
    )
    .execute(db)
    .await?;

    sqlx::query(
        "ALTER TABLE residents \
         ADD COLUMN IF NOT EXISTS banned_by UUID REFERENCES petugas(id) ON DELETE SET NULL, \
         ADD COLUMN IF NOT EXISTS registered_by UUID REFERENCES petugas(id) ON DELETE SET NULL, \
         ADD COLUMN IF NOT EXISTS ktp_enc BYTEA, \
         ADD COLUMN IF NOT EXISTS edited_after_ocr BOOLEAN NOT NULL DEFAULT FALSE, \
         ADD COLUMN IF NOT EXISTS edited_fields TEXT NOT NULL DEFAULT '[]', \
         ADD COLUMN IF NOT EXISTS liveness_challenge TEXT",
    )
    .execute(db)
    .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS audit_logs ( \
           id UUID PRIMARY KEY, \
           actor_id UUID REFERENCES petugas(id) ON DELETE SET NULL, \
           actor_username TEXT NOT NULL, \
           action TEXT NOT NULL, \
           target_type TEXT NOT NULL, \
           target_id TEXT NOT NULL, \
           detail TEXT, \
           created_at TIMESTAMPTZ NOT NULL DEFAULT NOW() \
         )",
    )
    .execute(db)
    .await?;

    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs (created_at DESC)",
    )
    .execute(db)
    .await?;

    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_residents_registered_by ON residents (registered_by)",
    )
    .execute(db)
    .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS kunjungan ( \
           id UUID PRIMARY KEY, \
           warga_id UUID NOT NULL REFERENCES residents(id) ON DELETE CASCADE, \
           petugas_id UUID REFERENCES petugas(id) ON DELETE SET NULL, \
           waktu_masuk TIMESTAMPTZ NOT NULL DEFAULT NOW(), \
           status TEXT NOT NULL CHECK (status IN ('diterima', 'ditolak')), \
           catatan TEXT \
         )",
    )
    .execute(db)
    .await?;

    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_kunjungan_warga_id ON kunjungan (warga_id, waktu_masuk DESC)",
    )
    .execute(db)
    .await?;

    sqlx::query("ALTER TABLE kunjungan ADD COLUMN IF NOT EXISTS nomor_undian TEXT")
        .execute(db)
        .await?;

    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_kunjungan_nomor_undian \
         ON kunjungan (nomor_undian) \
         WHERE nomor_undian IS NOT NULL AND nomor_undian <> ''",
    )
    .execute(db)
    .await?;

    sqlx::query("CREATE SEQUENCE IF NOT EXISTS nomor_undian_seq START WITH 1 INCREMENT BY 1")
        .execute(db)
        .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS undian_pemenang ( \
           id UUID PRIMARY KEY, \
           kunjungan_id UUID NOT NULL UNIQUE REFERENCES kunjungan(id) ON DELETE CASCADE, \
           warga_id UUID NOT NULL REFERENCES residents(id) ON DELETE CASCADE, \
           nomor_undian TEXT NOT NULL, \
           hadiah TEXT, \
           drawn_by TEXT NOT NULL, \
           drawn_at TIMESTAMPTZ NOT NULL DEFAULT NOW() \
         )",
    )
    .execute(db)
    .await?;

    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_residents_qr_token ON residents (qr_token)",
    )
    .execute(db)
    .await?;

    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_residents_is_banned ON residents (is_banned) WHERE is_banned = TRUE",
    )
    .execute(db)
    .await?;

    // 007_anak.sql schema updates (idempotent)
    sqlx::query(
        "ALTER TABLE residents \
         ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'dewasa', \
         ADD COLUMN IF NOT EXISTS age_years SMALLINT, \
         ADD COLUMN IF NOT EXISTS guardian_name_enc BYTEA, \
         ADD COLUMN IF NOT EXISTS consent_guardian_at TIMESTAMPTZ, \
         ADD COLUMN IF NOT EXISTS face_thumb_enc BYTEA",
    )
    .execute(db)
    .await?;
    let _ = sqlx::query("ALTER TABLE residents ALTER COLUMN nik_hash DROP NOT NULL")
        .execute(db)
        .await;
    let _ = sqlx::query("ALTER TABLE residents ALTER COLUMN nik_enc DROP NOT NULL")
        .execute(db)
        .await;
    let _ = sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_residents_kind ON residents (kind)",
    )
    .execute(db)
    .await;

    // 008_golden_ticket.sql schema updates (idempotent manual checklist, no booth/gacha)
    sqlx::query(
        "ALTER TABLE residents \
         ADD COLUMN IF NOT EXISTS golden_ticket BOOLEAN NOT NULL DEFAULT FALSE, \
         ADD COLUMN IF NOT EXISTS golden_ticket_at TIMESTAMPTZ NULL, \
         ADD COLUMN IF NOT EXISTS golden_ticket_by TEXT NULL",
    )
    .execute(db)
    .await?;

    let _ = sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_residents_golden_ticket \
         ON residents (id) WHERE golden_ticket = TRUE",
    )
    .execute(db)
    .await;

    // 009_booth_role_and_golden_attribution.sql schema updates (idempotent)
    let _ = sqlx::query("ALTER TABLE petugas ADD COLUMN IF NOT EXISTS booth_name TEXT NULL")
        .execute(db)
        .await;
    let _ = sqlx::query("ALTER TABLE petugas DROP CONSTRAINT IF EXISTS petugas_role_check")
        .execute(db)
        .await;
    let _ = sqlx::query(
        "ALTER TABLE petugas ADD CONSTRAINT petugas_role_check CHECK (role IN ('petugas', 'admin', 'booth'))",
    )
    .execute(db)
    .await;
    let _ = sqlx::query(
        "ALTER TABLE residents \
         ADD COLUMN IF NOT EXISTS golden_ticket_by_id UUID NULL REFERENCES petugas(id) ON DELETE SET NULL, \
         ADD COLUMN IF NOT EXISTS golden_ticket_by_name TEXT NULL, \
         ADD COLUMN IF NOT EXISTS golden_ticket_by_role TEXT NULL, \
         ADD COLUMN IF NOT EXISTS golden_ticket_booth_name TEXT NULL",
    )
    .execute(db)
    .await;

    // 010_anak_kia.sql schema update (idempotent)
    let _ = sqlx::query("ALTER TABLE residents ADD COLUMN IF NOT EXISTS kia_enc BYTEA")
        .execute(db)
        .await;

    // 011_quota_number.sql schema update (idempotent)
    let _ = sqlx::query("ALTER TABLE residents ADD COLUMN IF NOT EXISTS quota_number INTEGER")
        .execute(db)
        .await;
    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_residents_kind_created_at ON residents (kind, created_at)",
    )
    .execute(db)
    .await?;

    // 012_qr_expiry_undian_geo.sql schema update (idempotent)
    let _ = sqlx::query("ALTER TABLE residents ADD COLUMN IF NOT EXISTS qr_issued_at TIMESTAMPTZ")
        .execute(db)
        .await;
    let _ = sqlx::query("ALTER TABLE residents ADD COLUMN IF NOT EXISTS qr_expires_at TIMESTAMPTZ")
        .execute(db)
        .await;
    let _ = sqlx::query("ALTER TABLE residents ADD COLUMN IF NOT EXISTS reg_latitude DOUBLE PRECISION")
        .execute(db)
        .await;
    let _ = sqlx::query("ALTER TABLE residents ADD COLUMN IF NOT EXISTS reg_longitude DOUBLE PRECISION")
        .execute(db)
        .await;
    let _ = sqlx::query("ALTER TABLE residents ADD COLUMN IF NOT EXISTS reg_accuracy DOUBLE PRECISION")
        .execute(db)
        .await;
    let _ = sqlx::query("ALTER TABLE residents ADD COLUMN IF NOT EXISTS reg_location_label TEXT")
        .execute(db)
        .await;
    let _ = sqlx::query(
        "UPDATE residents \
         SET qr_issued_at = COALESCE(qr_issued_at, created_at), \
             qr_expires_at = COALESCE(qr_expires_at, created_at + INTERVAL '24 hours') \
         WHERE qr_expires_at IS NULL",
    )
    .execute(db)
    .await;
    let _ = sqlx::query("DROP INDEX IF EXISTS idx_kunjungan_nomor_undian_unique")
        .execute(db)
        .await;
    let _ = sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_kunjungan_nomor_undian \
         ON kunjungan (nomor_undian) \
         WHERE nomor_undian IS NOT NULL AND nomor_undian <> ''",
    )
    .execute(db)
    .await;
    let _ = sqlx::query("CREATE SEQUENCE IF NOT EXISTS nomor_undian_anak_seq START WITH 1 INCREMENT BY 1")
        .execute(db)
        .await;
    let _ = sqlx::query("CREATE SEQUENCE IF NOT EXISTS nomor_undian_dewasa_seq START WITH 1 INCREMENT BY 1")
        .execute(db)
        .await;

    // 013_riwayat_partisipasi.sql (permanent participation history, NOT truncated at 05:00 WIB)
    let _ = sqlx::query(
        "CREATE TABLE IF NOT EXISTS riwayat_partisipasi ( \
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(), \
            event_date DATE NOT NULL, \
            kind TEXT NOT NULL CHECK (kind IN ('dewasa', 'anak')), \
            nik_hash TEXT, \
            child_key_hash TEXT, \
            resident_id UUID, \
            nama_display TEXT, \
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW() \
        )",
    )
    .execute(db)
    .await;
    let _ = sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_riwayat_partisipasi_nik_date ON riwayat_partisipasi (nik_hash, event_date)",
    )
    .execute(db)
    .await;
    let _ = sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_riwayat_partisipasi_child_date ON riwayat_partisipasi (child_key_hash, event_date)",
    )
    .execute(db)
    .await;
    let _ = sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_riwayat_partisipasi_event_date ON riwayat_partisipasi (event_date)",
    )
    .execute(db)
    .await;
    let _ = sqlx::query(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_riwayat_partisipasi_nik_unique_day \
         ON riwayat_partisipasi (nik_hash, event_date) \
         WHERE nik_hash IS NOT NULL AND nik_hash <> ''",
    )
    .execute(db)
    .await;
    let _ = sqlx::query(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_riwayat_partisipasi_child_unique_day \
         ON riwayat_partisipasi (child_key_hash, event_date) \
         WHERE child_key_hash IS NOT NULL AND child_key_hash <> ''",
    )
    .execute(db)
    .await;

    // Idempotent backfill from residents >= 2026-12-31 WIB
    let _ = sqlx::query(
        "INSERT INTO riwayat_partisipasi (event_date, kind, nik_hash, child_key_hash, resident_id, created_at) \
         SELECT ((created_at AT TIME ZONE 'Asia/Jakarta') - INTERVAL '5 hours')::date, \
                kind, \
                CASE WHEN nik_hash IS NOT NULL THEN encode(nik_hash, 'hex') ELSE NULL END, \
                NULL, \
                id, \
                created_at \
         FROM residents \
         WHERE (created_at AT TIME ZONE 'Asia/Jakarta')::date >= DATE '2026-12-31' \
           AND kind = 'dewasa' \
         ON CONFLICT DO NOTHING",
    )
    .execute(db)
    .await;

    let default_user = std::env::var("PETUGAS_DEFAULT_USER")
        .unwrap_or_else(|_| "petugas".into())
        .trim()
        .to_lowercase();
    let default_pass = std::env::var("PETUGAS_DEFAULT_PASS").unwrap_or_else(|_| "gerbang123".into());
    if default_pass == "gerbang123" || default_pass == "change-me-petugas" || default_pass.len() < 8 {
        warn!("PERINGATAN KEAMANAN: PETUGAS_DEFAULT_PASS masih memakai nilai default atau terlalu lemah! Segera ganti di .env.");
    }
    let default_name =
        std::env::var("PETUGAS_DEFAULT_NAME").unwrap_or_else(|_| "Petugas Gerbang".into());

    let pw_hash = to_hex(&hash_nik(&default_pass, pepper)?);
    sqlx::query(
        "INSERT INTO petugas (id, username, password_hash, nama, role) \
         VALUES ($1, $2, $3, $4, 'petugas') \
         ON CONFLICT (username) DO NOTHING",
    )
    .bind(Uuid::new_v4())
    .bind(&default_user)
    .bind(&pw_hash)
    .bind(&default_name)
    .execute(db)
    .await?;

    let admin_user = std::env::var("ADMIN_USERNAME")
        .unwrap_or_else(|_| "admin".into())
        .trim()
        .to_lowercase();
    let admin_pass = std::env::var("ADMIN_PASSWORD").unwrap_or_else(|_| "admin123".into());
    if admin_pass == "admin123" || admin_pass == "change-me-admin" || admin_pass.len() < 8 {
        warn!("PERINGATAN KEAMANAN: ADMIN_PASSWORD masih memakai nilai default atau terlalu lemah! Segera ganti di .env.");
    }
    let admin_name = std::env::var("ADMIN_NAME").unwrap_or_else(|_| "Administrator".into());
    let admin_pw_hash = to_hex(&hash_nik(&admin_pass, pepper)?);
    sqlx::query(
        "INSERT INTO petugas (id, username, password_hash, nama, role) \
         VALUES ($1, $2, $3, $4, 'admin') \
         ON CONFLICT (username) DO NOTHING",
    )
    .bind(Uuid::new_v4())
    .bind(&admin_user)
    .bind(&admin_pw_hash)
    .bind(&admin_name)
    .execute(db)
    .await?;

    info!(
        "Schema siap & akun default petugas='{}', admin='{}' dipastikan ada",
        default_user, admin_user
    );
    Ok(())
}

async fn healthz() -> &'static str {
    "ok"
}

async fn readyz(State(state): State<AppState>) -> Result<&'static str, StatusCode> {
    sqlx::query("SELECT 1")
        .execute(&state.db)
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let mut conn = state
        .redis
        .get_multiplexed_async_connection()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let _: String = redis::cmd("PING")
        .query_async(&mut conn)
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok("ready")
}

async fn metrics(State(state): State<AppState>) -> impl IntoResponse {
    let encoder = TextEncoder::new();
    let mf = state.registry.gather();
    let mut buf = Vec::new();
    let _ = encoder.encode(&mf, &mut buf);
    (
        StatusCode::OK,
        [(
            axum::http::header::CONTENT_TYPE,
            encoder.format_type().to_string(),
        )],
        buf,
    )
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            std::env::var("RUST_LOG").unwrap_or_else(|_| "gerbang_api=info,tower_http=warn".into()),
        )
        .init();

    let db_url = std::env::var("DATABASE_URL")?;
    let redis_url = std::env::var("REDIS_URL")?;
    let bind_addr: SocketAddr = std::env::var("API_BIND")
        .unwrap_or_else(|_| "0.0.0.0:8080".into())
        .parse()?;
    let cors_origin =
        std::env::var("CORS_ORIGIN").unwrap_or_else(|_| "http://localhost:3000".into());
    let pepper = decode_hex_key(&std::env::var("NIK_HMAC_PEPPER")?)?;
    let enc_key = decode_hex_key(&std::env::var("DATA_ENC_KEY")?)?;
    let admin_token = std::env::var("ADMIN_API_TOKEN")?;
    let rate_ip_per_min: i64 = std::env::var("RATE_LIMIT_IP_PER_MIN")
        .unwrap_or_else(|_| "600".into())
        .parse()?;
    let max_sse_connections: i64 = std::env::var("MAX_SSE_CONNECTIONS")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|&n| n > 0)
        .unwrap_or(200);
    let face_max_concurrency: usize = std::env::var("FACE_MAX_CONCURRENCY")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|&n| n > 0)
        .unwrap_or_else(|| std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2));
    let rate_nik_per_min: i64 = std::env::var("RATE_LIMIT_NIK_PER_MIN")
        .unwrap_or_else(|_| "5".into())
        .parse()?;
    let face_match_threshold: f32 = std::env::var("FACE_MATCH_THRESHOLD")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(0.363);
    let require_head_turn = matches!(
        std::env::var("REQUIRE_HEAD_TURN")
            .unwrap_or_else(|_| "false".into())
            .trim()
            .to_lowercase()
            .as_str(),
        "1" | "true" | "yes"
    );
    let require_face_detection = matches!(
        std::env::var("REQUIRE_FACE_DETECTION")
            .unwrap_or_else(|_| "false".into())
            .trim()
            .to_lowercase()
            .as_str(),
        "1" | "true" | "yes"
    );
    let quota_dewasa: i64 = std::env::var("QUOTA_DEWASA")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|&n| n > 0)
        .unwrap_or(1000);
    let quota_anak: i64 = std::env::var("QUOTA_ANAK")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|&n| n > 0)
        .unwrap_or(1000);
    let quota_since: Option<DateTime<Utc>> = std::env::var("QUOTA_SINCE")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .and_then(|s| DateTime::parse_from_rfc3339(&s).ok())
        .map(|dt| dt.with_timezone(&Utc));
    let qr_ttl_hours: i64 = std::env::var("QR_TTL_HOURS")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|&h| h > 0)
        .unwrap_or(24);
    let retention_days: i64 = std::env::var("RETENTION_DAYS")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|&d| d > 0)
        .unwrap_or(30);
    let cookie_secure = matches!(
        std::env::var("COOKIE_SECURE")
            .unwrap_or_else(|_| "true".into())
            .trim()
            .to_lowercase()
            .as_str(),
        "1" | "true" | "yes"
    );
    let allow_query_token = matches!(
        std::env::var("ALLOW_QUERY_TOKEN")
            .unwrap_or_else(|_| "false".into())
            .trim()
            .to_lowercase()
            .as_str(),
        "1" | "true" | "yes"
    );
    let allowed_origins_raw = std::env::var("ALLOWED_ORIGINS").unwrap_or_else(|_| {
        format!(
            "{cors_origin},https://cekwarga.my.id,https://www.cekwarga.my.id,https://anak.cekwarga.my.id,https://petugas.cekwarga.my.id,https://admin.cekwarga.my.id,https://booth.cekwarga.my.id,http://localhost:3000"
        )
    });
    let allowed_origins: Vec<String> = allowed_origins_raw
        .split(',')
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let trusted_proxy_raw = std::env::var("TRUSTED_PROXY_CIDRS")
        .unwrap_or_else(|_| "127.0.0.1/32,::1/128,172.16.0.0/12,10.0.0.0/8,192.168.0.0/16".into());
    let trusted_proxy_cidrs: Vec<(IpAddr, u8)> = trusted_proxy_raw
        .split(',')
        .filter_map(parse_cidr)
        .collect();
    let dummy_password_hash = to_hex(&hash_nik("dummy-timing-equalizer-v2", &pepper)?);

    let face_embedder = FaceEmbedder::from_env().map(Arc::new);

    let db = PgPoolOptions::new()
        .max_connections(20)
        .connect(&db_url)
        .await?;
    run_migrations_and_seed(&db, &pepper).await?;

    // Optional idempotent backfill for existing child rows (>= 2026-12-31 WIB) that have guardian_name_enc
    if let Ok(anak_rows) = sqlx::query(
        "SELECT id, nama_enc, age_years, guardian_name_enc, created_at \
         FROM residents \
         WHERE kind = 'anak' \
           AND guardian_name_enc IS NOT NULL \
           AND age_years IS NOT NULL \
           AND (created_at AT TIME ZONE 'Asia/Jakarta')::date >= DATE '2026-12-31'",
    )
    .fetch_all(&db)
    .await
    {
        for r in anak_rows {
            let id: Uuid = r.get("id");
            let nama_enc: Vec<u8> = r.get("nama_enc");
            let age_years: i16 = r.get("age_years");
            let guardian_enc: Vec<u8> = r.get("guardian_name_enc");
            let created_at: DateTime<Utc> = r.get("created_at");
            let nama_opt = decrypt_aes_gcm(&nama_enc, &enc_key)
                .ok()
                .and_then(|b| String::from_utf8(b).ok());
            let ibu_opt = decrypt_aes_gcm(&guardian_enc, &enc_key)
                .ok()
                .and_then(|b| String::from_utf8(b).ok());
            if let (Some(n), Some(ibu)) = (nama_opt, ibu_opt) {
                let n_trim = n.trim();
                let ibu_trim = ibu.trim();
                if !n_trim.is_empty() && ibu_trim.chars().count() >= 2 {
                    let child_key = hash_child_key(n_trim, age_years as i32, ibu_trim);
                    let op_date = operational_date_wib(created_at);
                    let _ = sqlx::query(
                        "INSERT INTO riwayat_partisipasi (event_date, kind, nik_hash, child_key_hash, resident_id, nama_display, created_at) \
                         VALUES ($1, 'anak', NULL, $2, $3, $4, $5) \
                         ON CONFLICT DO NOTHING",
                    )
                    .bind(op_date)
                    .bind(&child_key)
                    .bind(id)
                    .bind(n_trim)
                    .bind(created_at)
                    .execute(&db)
                    .await;
                }
            }
        }
    }

    let redis = redis::Client::open(redis_url)?;

    let registry = Arc::new(Registry::new());
    let http_requests = IntCounterVec::new(
        Opts::new("http_requests_total", "Total HTTP requests"),
        &["method", "path"],
    )?;
    registry.register(Box::new(http_requests.clone()))?;
    let sse_gauge = IntGauge::new("sse_active_connections", "Active SSE connections")?;
    registry.register(Box::new(sse_gauge.clone()))?;

    // Warm in-memory embedding cache for fast O(N) duplicate/ban checks without decrypting rows
    let initial_cache: Vec<CachedEmbedding> = sqlx::query(
        "SELECT id, is_banned, face_embedding FROM residents WHERE face_embedding IS NOT NULL",
    )
    .fetch_all(&db)
    .await
    .unwrap_or_default()
    .into_iter()
    .map(|r| {
        let id: Uuid = r.get("id");
        let is_banned: bool = r.get("is_banned");
        let raw: Vec<u8> = r.get("face_embedding");
        CachedEmbedding {
            id,
            is_banned,
            embedding: bytes_to_embedding(&raw),
        }
    })
    .collect();
    info!("Embedding cache loaded: {} entries", initial_cache.len());

    let (tx_events, _) = tokio::sync::broadcast::channel::<String>(256);

    let state = AppState {
        db,
        redis,
        pepper,
        enc_key,
        admin_token,
        rate_ip_per_min,
        rate_nik_per_min,
        face_match_threshold,
        require_head_turn,
        require_face_detection,
        quota_dewasa,
        quota_anak,
        quota_since,
        qr_ttl_hours,
        retention_days,
        cookie_secure,
        allow_query_token,
        allowed_origins: Arc::new(allowed_origins.clone()),
        trusted_proxy_cidrs: Arc::new(trusted_proxy_cidrs),
        dummy_password_hash,
        face_embedder,
        face_semaphore: Arc::new(tokio::sync::Semaphore::new(face_max_concurrency)),
        embedding_cache: Arc::new(tokio::sync::RwLock::new(initial_cache)),
        sse_connections: Arc::new(AtomicI64::new(0)),
        max_sse_connections,
        sse_gauge,
        registry,
        http_requests,
        tx_events,
    };

    // UU PDP child selfie retention cleanup task
    {
        let cleanup_db = state.db.clone();
        let days = state.retention_days;
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(6 * 60 * 60));
            loop {
                interval.tick().await;
                let res = sqlx::query(
                    "UPDATE residents \
                     SET face_enc = NULL, face_thumb_enc = NULL \
                     WHERE kind = 'anak' \
                       AND (face_enc IS NOT NULL OR face_thumb_enc IS NOT NULL) \
                       AND created_at < NOW() - ($1::bigint * INTERVAL '1 day')",
                )
                .bind(days)
                .execute(&cleanup_db)
                .await;
                if let Ok(r) = res {
                    if r.rows_affected() > 0 {
                        info!("Retensi selfie anak: {} foto dihapus (> {} hari)", r.rows_affected(), days);
                    }
                }
            }
        });
    }

    let cors_origins: Vec<HeaderValue> = allowed_origins
        .iter()
        .filter_map(|o| o.parse::<HeaderValue>().ok())
        .collect();
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list(cors_origins))
        .allow_methods([Method::GET, Method::POST, Method::PUT, Method::DELETE, Method::OPTIONS])
        .allow_headers([header::CONTENT_TYPE, header::AUTHORIZATION])
        .allow_credentials(true);

    let trace_layer = TraceLayer::new_for_http().make_span_with(|req: &Request| {
        tracing::info_span!(
            "http_request",
            method = %req.method(),
            path = %req.uri().path(),
        )
    });

    let app = Router::new()
        .route("/api/v1/config/public", get(public_config))
        .route("/api/v1/quota", get(get_quota_status))
        .route("/api/v1/ocr/jobs", post(create_ocr_job))
        .route("/api/v1/ocr/jobs/:job_id", get(get_ocr_job))
        .route("/api/v1/ocr/jobs/:job_id/events", get(stream_ocr_job))
        .route("/api/v1/residents", post(create_resident))
        .route("/api/v1/warga/daftar", post(create_resident))
        .route("/api/v1/warga/anak/daftar", post(create_anak))
        .route("/api/v1/warga/qr-by-nik/:nik", get(admin::public_qr_by_nik))
        .route("/api/v1/residents/:id", delete(delete_resident))
        .route("/api/v1/petugas/login", post(petugas_login))
        .route("/api/v1/petugas/logout", post(petugas_logout))
        .route("/api/v1/petugas/me", get(petugas_me))
        .route("/api/v1/petugas/scan/:qr_or_id", get(petugas_lookup_warga))
        .route("/api/v1/petugas/warga/:qr_or_id", get(petugas_lookup_warga))
        .route("/api/v1/petugas/my-warga", get(admin::petugas_my_warga))
        .route("/api/v1/petugas/my-warga/:id", get(admin::petugas_my_warga_detail))
        .route("/api/v1/petugas/warga/daftar-langsung", post(petugas_daftar_langsung))
        .route("/api/v1/petugas/warga/anak/daftar-langsung", post(petugas_daftar_anak_langsung))
        .route("/api/v1/petugas/checkin-fast", post(petugas_checkin_fast))
        .route("/api/v1/petugas/warga/:id/checkin", post(petugas_checkin_warga))
        .route("/api/v1/petugas/warga/:id/tolak", post(petugas_tolak_warga))
        .route("/api/v1/petugas/warga/:id/verify-face", post(petugas_verify_face))
        .route("/api/v1/petugas/warga/:id/ban", post(petugas_ban_warga))
        .route("/api/v1/petugas/warga/:id/unban", post(petugas_unban_warga))
        .route("/api/v1/petugas/kunjungan", post(petugas_create_kunjungan))
        .route("/api/v1/events/stream", get(stream_events))
        .route("/api/v1/booth/lookup/:qr_or_id", get(admin::booth_lookup_warga))
        .route("/api/v1/booth/warga/:id/golden", put(admin::booth_set_golden_ticket))
        .route("/api/v1/admin/golden", get(admin::admin_golden_overview))
        .route("/api/v1/admin/warga/:id/golden", put(admin::admin_set_golden_ticket))
        .route("/api/v1/admin/stats", get(admin::admin_stats))
        .route("/api/v1/admin/analytics/locations", get(admin::admin_location_analytics))
        .route("/api/v1/admin/analytics/locations/cache", put(admin::admin_cache_location_labels))
        .route("/api/v1/admin/undian", get(admin::admin_undian_list))
        .route("/api/v1/admin/undian/draw", post(admin::admin_undian_draw))
        .route("/api/v1/admin/undian/winners/:id", delete(admin::admin_undian_delete_winner))
        .route("/api/v1/admin/undian/reset", post(admin::admin_undian_reset))
        .route("/api/v1/admin/audit-logs", get(admin::admin_list_audit_logs))
        .route("/api/v1/admin/petugas", get(admin::admin_list_petugas).post(admin::admin_create_petugas))
        .route("/api/v1/admin/petugas/:id", put(admin::admin_update_petugas).delete(admin::admin_delete_petugas))
        .route("/api/v1/admin/warga", get(admin::admin_list_warga))
        .route("/api/v1/admin/warga/bulk-delete", post(admin::admin_bulk_delete_warga))
        .route("/api/v1/admin/warga/:id/detail", get(admin::admin_get_warga_detail))
        .route("/api/v1/admin/warga/:id", put(admin::admin_update_warga).delete(admin::admin_delete_warga))
        .route("/api/v1/admin/warga/:id/ban", post(admin::admin_ban_warga))
        .route("/api/v1/admin/warga/:id/unban", post(admin::admin_unban_warga))
        .route("/api/v1/admin/bans", get(admin::admin_list_bans))
        .route("/api/v1/admin/logs", get(admin::admin_list_logs))
        .route("/api/v1/admin/logs/:id", delete(admin::admin_delete_log))
        .route("/healthz", get(healthz))
        .route("/readyz", get(readyz))
        .route("/metrics", get(metrics))
        .layer(middleware::from_fn_with_state(state.clone(), csrf_origin_check))
        .with_state(state)
        .layer(DefaultBodyLimit::max(32 * 1024 * 1024))
        .layer(CompressionLayer::new())
        .layer(TimeoutLayer::new(Duration::from_secs(15)))
        .layer(trace_layer)
        .layer(cors);

    info!("API listening on {}", bind_addr);
    let listener = tokio::net::TcpListener::bind(bind_addr).await?;
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async {
        let _ = signal::ctrl_c().await;
    })
    .await?;

    Ok(())
}

#[cfg(test)]
mod security_tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn test_cidr_and_xff_rightmost_untrusted() {
        let cidrs = vec![
            parse_cidr("127.0.0.1/32").unwrap(),
            parse_cidr("172.16.0.0/12").unwrap(),
        ];
        let mut headers = HeaderMap::new();
        // Attacker spoofed "1.2.3.4", real client is "203.0.113.9", internal proxy is "172.18.0.5"
        headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static("1.2.3.4, 203.0.113.9, 172.18.0.5"),
        );
        let peer: IpAddr = "127.0.0.1".parse().unwrap();
        let resolved = extract_client_ip(peer, &headers, &cidrs);
        assert_eq!(resolved, "203.0.113.9".parse::<IpAddr>().unwrap());

        // Untrusted peer cannot spoof XFF
        let untrusted_peer: IpAddr = "198.51.100.7".parse().unwrap();
        assert_eq!(extract_client_ip(untrusted_peer, &headers, &cidrs), untrusted_peer);
    }

    #[test]
    fn test_cookie_is_host_only() {
        let c_prod = build_session_cookie("abc", 3600, true);
        assert!(c_prod.contains("HttpOnly"));
        assert!(c_prod.contains("SameSite=Lax"));
        assert!(c_prod.contains("Path=/"));
        assert!(c_prod.contains("Secure"));
        assert!(!c_prod.contains("Domain="));

        let c_dev = build_session_cookie("abc", 0, false);
        assert!(!c_dev.contains("Secure"));
        assert!(c_dev.contains("Max-Age=0"));
    }

    #[test]
    fn test_login_backoff_progression() {
        assert_eq!(login_backoff_secs(1), 0);
        assert_eq!(login_backoff_secs(2), 0);
        assert_eq!(login_backoff_secs(3), 2);
        assert_eq!(login_backoff_secs(4), 5);
        assert_eq!(login_backoff_secs(7), 60);
    }
}
