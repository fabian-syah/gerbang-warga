mod admin;
mod booth;
mod face;

use std::{
    convert::Infallible,
    net::SocketAddr,
    sync::Arc,
    time::Duration,
};

use axum::{
    extract::{ConnectInfo, DefaultBodyLimit, Multipart, Path, Query, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Json,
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
    crypto::{decode_hex_key, decrypt_aes_gcm, encrypt_aes_gcm, hash_nik},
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
    cors::CorsLayer,
    timeout::TimeoutLayer,
    trace::TraceLayer,
};
use tracing::{error, info, warn};
use uuid::Uuid;

const MAX_IMAGE_BYTES: usize = 30 * 1024 * 1024;
const MAX_FACE_DATAURL_BYTES: usize = 4 * 1024 * 1024;
const PETUGAS_SESSION_TTL_SECS: u64 = 12 * 60 * 60;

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
    retention_days: i64,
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
    pub(crate) booth_id: Option<Uuid>,
    #[serde(default)]
    pub(crate) booth_nama: Option<String>,
}

pub(crate) async fn require_petugas(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<(String, PetugasSession), (StatusCode, Json<ErrorBody>)> {
    let auth = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let token = auth
        .strip_prefix("Bearer ")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| api_error(StatusCode::UNAUTHORIZED, "Silakan login petugas terlebih dahulu"))?;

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
    Ok((token.to_string(), session))
}

pub(crate) async fn require_admin(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<(String, PetugasSession), (StatusCode, Json<ErrorBody>)> {
    let (token, session) = require_petugas(state, headers).await?;
    if session.role != "admin" {
        return Err(api_error(
            StatusCode::FORBIDDEN,
            "Akses khusus Admin",
        ));
    }
    Ok((token, session))
}

async fn create_ocr_job(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    mut multipart: Multipart,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    state
        .http_requests
        .with_label_values(&["POST", "/api/v1/ocr/jobs"])
        .inc();

    let rl_key = format!("rl:ip:{}", addr.ip());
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
    #[serde(flatten)]
    extra: serde_json::Value,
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

    let mut face_enc: Option<Vec<u8>> = None;
    let mut face_thumb_enc: Option<Vec<u8>> = None;
    let mut face_embedding: Option<Vec<u8>> = None;
    let mut ktp_enc: Option<Vec<u8>> = None;

    if let Some(raw_ktp) = body.ktp_base64.as_deref() {
        let trimmed = raw_ktp.trim();
        if !trimmed.is_empty() && trimmed.starts_with("data:image/") && trimmed.len() <= MAX_FACE_DATAURL_BYTES {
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
                let res = tokio::task::spawn_blocking(move || {
                    emb_arc.validate_and_embed_data_url(&data_owned, true)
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
                        return Err(api_error_coded(
                            StatusCode::BAD_REQUEST,
                            "FACE_VALIDATION_FAILED",
                            err.to_string(),
                        ));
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

    // Check ban match before saving (enforced above).
    sqlx::query(
        "INSERT INTO residents (id, kind, qr_token, nik_hash, nik_enc, nama_enc, payload_enc, face_enc, face_thumb_enc, face_embedding, ktp_enc, edited_after_ocr, edited_fields, liveness_challenge, registered_by, consent_at) \
         VALUES ($1, 'dewasa', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)",
    )
    .bind(id)
    .bind(&qr_token)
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
    .bind(Utc::now())
    .execute(&state.db)
    .await
    .map_err(|e| {
        error!("db insert error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal simpan data")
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

    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({
            "id": id,
            "qr_token": qr_token,
            "nama": nama,
            "nik_masked": mask_nik(nik),
        })),
    ))
}

async fn public_config(State(state): State<AppState>) -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "require_head_turn": state.require_head_turn,
    }))
}

#[derive(Deserialize)]
struct AnakReq {
    nama: String,
    usia: i16,
    consent_guardian: bool,
    #[serde(default)]
    guardian_name: Option<String>,
    face_base64: String,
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
    if !(1..=17).contains(&body.usia) {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Usia anak harus antara 1 sampai 17 tahun",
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

    let face_enc = encrypt_aes_gcm(trimmed_face.as_bytes(), &state.enc_key)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal enkripsi foto wajah"))?;

    let mut face_embedding_bytes: Option<Vec<u8>> = None;
    let mut new_emb_vec: Option<Vec<f32>> = None;
    let mut face_thumb_enc: Option<Vec<u8>> = None;

    if let Some(embedder) = &state.face_embedder {
        let _permit = state
            .face_semaphore
            .acquire()
            .await
            .map_err(|_| api_error(StatusCode::SERVICE_UNAVAILABLE, "Server sibuk"))?;
        let emb_arc = Arc::clone(embedder);
        let data_owned = trimmed_face.to_string();
        let res = tokio::task::spawn_blocking(move || {
            emb_arc.validate_and_embed_data_url(&data_owned, true)
        })
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memproses wajah"))?;
        match res {
            Ok((vec, thumb_opt)) => {
                face_embedding_bytes = Some(embedding_to_bytes(&vec));
                new_emb_vec = Some(vec);
                if let Some(thumb) = thumb_opt {
                    face_thumb_enc = encrypt_aes_gcm(thumb.as_bytes(), &state.enc_key).ok();
                }
            }
            Err(err) => {
                return Err(api_error_coded(
                    StatusCode::BAD_REQUEST,
                    "FACE_VALIDATION_FAILED",
                    err.to_string(),
                ));
            }
        }
    } else if let Some(thumb) = thumbnail_from_data_url(trimmed_face) {
        face_thumb_enc = encrypt_aes_gcm(thumb.as_bytes(), &state.enc_key).ok();
    }

    // Check banned & duplicate residents against in-memory embedding cache (never logs embeddings)
    if let Some(ce) = &new_emb_vec {
        let hit: Option<(bool, f32, Uuid)> = {
            let cache = state.embedding_cache.read().await;
            let mut found = None;
            for entry in cache.iter() {
                let sim = cosine_similarity(ce, &entry.embedding);
                if sim >= state.face_match_threshold {
                    found = Some((entry.is_banned, sim, entry.id));
                    if entry.is_banned {
                        break;
                    }
                }
            }
            found
        };

        if let Some((is_banned, sim, matched_id)) = hit {
            if is_banned {
                let ban_row = sqlx::query("SELECT ban_reason, banned_at FROM residents WHERE id = $1")
                    .bind(matched_id)
                    .fetch_optional(&state.db)
                    .await
                    .ok()
                    .flatten();
                let reason: Option<String> = ban_row.as_ref().and_then(|r| r.get("ban_reason"));
                let banned_at: Option<DateTime<Utc>> = ban_row.as_ref().and_then(|r| r.get("banned_at"));
                let msg = format!(
                    "Pendaftaran ditolak karena wajah terdaftar dalam daftar ban. Alasan: {}",
                    reason.as_deref().unwrap_or("-")
                );
                return Err((
                    StatusCode::FORBIDDEN,
                    Json(ErrorBody {
                        detail: msg.clone(),
                        code: Some("WARGA_BANNED".to_string()),
                        message: Some(msg),
                        matched_by: Some("face".to_string()),
                        similarity: Some(sim),
                        ban_reason: reason,
                        banned_at,
                    }),
                ));
            }
            return Err(api_error_coded(
                StatusCode::CONFLICT,
                "FACE_ALREADY_REGISTERED",
                "Anak/wajah ini sudah terdaftar, silakan tanyakan ke petugas.",
            ));
        }
    }

    let nama_enc = encrypt_aes_gcm(nama.as_bytes(), &state.enc_key)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal enkripsi nama"))?;
    let guardian_name_enc = body
        .guardian_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| encrypt_aes_gcm(s.as_bytes(), &state.enc_key).ok());
    let payload_bytes = serde_json::to_vec(&serde_json::json!({
        "usia": body.usia,
        "kind": "anak",
    }))
    .unwrap_or_else(|_| b"{}".to_vec());
    let payload_enc = encrypt_aes_gcm(&payload_bytes, &state.enc_key)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal enkripsi data"))?;

    let id = Uuid::new_v4();
    let qr_token = format!("GW-{}", Uuid::new_v4().simple());
    let now = Utc::now();

    sqlx::query(
        "INSERT INTO residents \
         (id, kind, qr_token, nik_hash, nik_enc, nama_enc, age_years, guardian_name_enc, consent_guardian_at, \
          payload_enc, face_enc, face_thumb_enc, face_embedding, registered_by, consent_at) \
         VALUES ($1, 'anak', $2, NULL, NULL, $3, $4, $5, $6, $7, $8, $9, $10, $11, $6)",
    )
    .bind(id)
    .bind(&qr_token)
    .bind(&nama_enc)
    .bind(body.usia)
    .bind(&guardian_name_enc)
    .bind(now)
    .bind(&payload_enc)
    .bind(&face_enc)
    .bind(&face_thumb_enc)
    .bind(&face_embedding_bytes)
    .bind(registered_by)
    .execute(&state.db)
    .await
    .map_err(|e| {
        error!("anak insert db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menyimpan pendaftaran anak")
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

    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({
            "id": id,
            "qr_token": qr_token,
            "nama": nama,
            "kind": "anak",
            "age_years": body.usia,
            "nik_masked": "-",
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
    Json(body): Json<PetugasLoginReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let rl_key = format!("rl:petugas_login:{}", addr.ip());
    check_rate_limit(&state, &rl_key, 20).await?;

    let username = body.username.trim().to_lowercase();
    if username.is_empty() || body.password.is_empty() {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Username dan password wajib diisi",
        ));
    }

    let row = sqlx::query("SELECT id, username, password_hash, nama, role FROM petugas WHERE username = $1")
        .bind(&username)
        .fetch_optional(&state.db)
        .await
        .map_err(|e| {
            error!("petugas login db error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memeriksa akun")
        })?;

    let row = row.ok_or_else(|| api_error(StatusCode::UNAUTHORIZED, "Username atau password salah"))?;
    let stored_hash: String = row.get("password_hash");
    let computed_hash = to_hex(
        &hash_nik(&body.password, &state.pepper)
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal verifikasi password"))?,
    );

    if stored_hash != computed_hash {
        return Err(api_error(
            StatusCode::UNAUTHORIZED,
            "Username atau password salah",
        ));
    }

    let session = PetugasSession {
        id: row.get("id"),
        username: row.get("username"),
        nama: row.get("nama"),
        role: row.get("role"),
        booth_id: None,
        booth_nama: None,
    };
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let sess_json = serde_json::to_string(&session)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal membuat sesi"))?;

    let mut conn = state
        .redis
        .get_multiplexed_async_connection()
        .await
        .map_err(|_| api_error(StatusCode::SERVICE_UNAVAILABLE, "Redis tidak tersedia"))?;
    let _: () = conn
        .set_ex(
            format!("petugas:sess:{token}"),
            sess_json,
            PETUGAS_SESSION_TTL_SECS,
        )
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menyimpan sesi"))?;

    Ok(Json(serde_json::json!({
        "token": token,
        "petugas": session,
    })))
}

async fn petugas_logout(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    if let Ok((token, _)) = require_petugas(&state, &headers).await {
        if let Ok(mut conn) = state.redis.get_multiplexed_async_connection().await {
            let _: Result<usize, _> = conn.del(format!("petugas:sess:{token}")).await;
        }
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn petugas_me(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<PetugasSession>, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_petugas(&state, &headers).await?;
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
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let is_nik = key.len() == 16 && key.bytes().all(|b| b.is_ascii_digit());
    let row = if let Ok(uuid_val) = Uuid::parse_str(key) {
        sqlx::query(
            "SELECT id, kind, age_years, guardian_name_enc, qr_token, nik_hash, nik_enc, nama_enc, payload_enc, face_enc, ktp_enc, face_embedding, \
                    edited_after_ocr, edited_fields, liveness_challenge, is_banned, ban_reason, banned_at, created_at \
             FROM residents WHERE id = $1 OR qr_token = $2",
        )
        .bind(uuid_val)
        .bind(key)
        .fetch_optional(&state.db)
        .await
    } else if is_nik {
        let nik_hash = hash_nik(key, &state.pepper)
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memproses NIK"))?;
        sqlx::query(
            "SELECT id, kind, age_years, guardian_name_enc, qr_token, nik_hash, nik_enc, nama_enc, payload_enc, face_enc, ktp_enc, face_embedding, \
                    edited_after_ocr, edited_fields, liveness_challenge, is_banned, ban_reason, banned_at, created_at \
             FROM residents WHERE nik_hash = $1 ORDER BY created_at DESC LIMIT 1",
        )
        .bind(&nik_hash)
        .fetch_optional(&state.db)
        .await
    } else {
        sqlx::query(
            "SELECT id, kind, age_years, guardian_name_enc, qr_token, nik_hash, nik_enc, nama_enc, payload_enc, face_enc, ktp_enc, face_embedding, \
                    edited_after_ocr, edited_fields, liveness_challenge, is_banned, ban_reason, banned_at, created_at \
             FROM residents WHERE qr_token = $1",
        )
        .bind(key)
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
    let age_years: Option<i16> = row.get("age_years");
    let guardian_name_enc: Option<Vec<u8>> = row.get("guardian_name_enc");
    let qr_token: Option<String> = row.get("qr_token");
    let nik_hash: Option<Vec<u8>> = row.get("nik_hash");
    let nik_enc: Option<Vec<u8>> = row.get("nik_enc");
    let nama_enc: Vec<u8> = row.get("nama_enc");
    let payload_enc: Vec<u8> = row.get("payload_enc");
    let face_enc: Option<Vec<u8>> = row.get("face_enc");
    let ktp_enc: Option<Vec<u8>> = row.get("ktp_enc");
    let face_emb_bytes: Option<Vec<u8>> = row.get("face_embedding");
    let edited_after_ocr: bool = row.get("edited_after_ocr");
    let edited_fields_raw: String = row.get("edited_fields");
    let edited_fields: Vec<String> = serde_json::from_str(&edited_fields_raw).unwrap_or_default();
    let liveness_challenge: Option<String> = row.get("liveness_challenge");
    let is_banned: bool = row.get("is_banned");
    let ban_reason: Option<String> = row.get("ban_reason");
    let banned_at: Option<DateTime<Utc>> = row.get("banned_at");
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
    let ktp_photo: Option<String> = ktp_enc
        .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
        .and_then(|b| String::from_utf8(b).ok());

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

    Ok(Json(serde_json::json!({
        "id": warga_id,
        "kind": kind,
        "age_years": age_years,
        "guardian_name": guardian_name,
        "qr_token": qr_token,
        "nik": nik,
        "nama": nama,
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
        "checked_in_today_at": serde_json::Value::Null,
        "created_at": created_at,
        "total_kunjungan": total_kunjungan,
        "total_ditolak": total_ditolak,
        "riwayat_kunjungan": riwayat,
    })))
}

async fn petugas_lookup_warga(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(qr_or_id): Path<String>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_petugas(&state, &headers).await?;
    lookup_warga_inner(&state, qr_or_id.trim()).await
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

    let nomor_undian = if status == "diterima" {
        nomor_undian
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
    } else {
        None
    };

    let id = Uuid::new_v4();
    let now = Utc::now();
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
    .bind(&nomor_undian)
    .execute(&state.db)
    .await
    .map_err(|e| {
        if let sqlx::Error::Database(db_err) = &e {
            if db_err.code().as_deref() == Some("23505") {
                return api_error_coded(
                    StatusCode::CONFLICT,
                    "DUPLICATE_NOMOR_UNDIAN",
                    "Nomor undian sudah digunakan oleh warga lain",
                );
            }
        }
        error!("insert kunjungan db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal mencatat kunjungan")
    })?;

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
            "nomor_undian": nomor_undian,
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

    // Block only if resident is banned (daily anti-passback removed)
    let ban_row = sqlx::query("SELECT is_banned, ban_reason FROM residents WHERE id = $1")
        .bind(id)
        .fetch_optional(&state.db)
        .await
        .map_err(|e| {
            error!("checkin ban check db error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memeriksa status warga")
        })?;
    let ban_row = ban_row.ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Warga tidak ditemukan"))?;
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
        .or_else(|| query.token.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()))
        .or_else(|| extract_token_from_cookie(&headers))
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
    let _: PetugasSession = serde_json::from_str(&raw)
        .map_err(|_| api_error(StatusCode::UNAUTHORIZED, "Sesi tidak valid"))?;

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
        loop {
            match rx.recv().await {
                Ok(msg) => {
                    return Some((Ok::<Event, Infallible>(Event::default().data(msg)), (rx, None, guard)));
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    let sync_msg = serde_json::json!({
                        "type": "resync",
                        "ts": Utc::now().to_rfc3339(),
                    })
                    .to_string();
                    return Some((Ok::<Event, Infallible>(Event::default().data(sync_msg)), (rx, None, guard)));
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => return None,
            }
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
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_kunjungan_nomor_undian_unique \
         ON kunjungan (nomor_undian) \
         WHERE nomor_undian IS NOT NULL AND nomor_undian <> ''",
    )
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

    // 008_booth_golden.sql schema updates (idempotent)
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS booths ( \
           id UUID PRIMARY KEY, \
           kode TEXT NOT NULL UNIQUE, \
           nama TEXT NOT NULL, \
           aktif BOOLEAN NOT NULL DEFAULT TRUE, \
           created_at TIMESTAMPTZ NOT NULL DEFAULT NOW() \
         )",
    )
    .execute(db)
    .await?;

    let _ = sqlx::query(
        "ALTER TABLE petugas ADD COLUMN IF NOT EXISTS booth_id UUID REFERENCES booths(id) ON DELETE SET NULL",
    )
    .execute(db)
    .await;

    sqlx::query(
        "ALTER TABLE residents \
         ADD COLUMN IF NOT EXISTS golden_status TEXT NOT NULL DEFAULT 'belum_dicek', \
         ADD COLUMN IF NOT EXISTS golden_assigned_at TIMESTAMPTZ, \
         ADD COLUMN IF NOT EXISTS golden_redeemed_at TIMESTAMPTZ, \
         ADD COLUMN IF NOT EXISTS golden_redeemed_booth_id UUID REFERENCES booths(id) ON DELETE SET NULL, \
         ADD COLUMN IF NOT EXISTS golden_redeemed_by UUID REFERENCES petugas(id) ON DELETE SET NULL",
    )
    .execute(db)
    .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS settings ( \
           key TEXT PRIMARY KEY, \
           value TEXT NOT NULL, \
           updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW() \
         )",
    )
    .execute(db)
    .await?;

    sqlx::query(
        "INSERT INTO settings (key, value) VALUES \
         ('golden_probability', '0.05'), \
         ('golden_quota', '100'), \
         ('golden_given', '0') \
         ON CONFLICT (key) DO NOTHING",
    )
    .execute(db)
    .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS booth_scans ( \
           id UUID PRIMARY KEY, \
           resident_id UUID NOT NULL REFERENCES residents(id) ON DELETE CASCADE, \
           booth_id UUID REFERENCES booths(id) ON DELETE SET NULL, \
           petugas_id UUID REFERENCES petugas(id) ON DELETE SET NULL, \
           result TEXT NOT NULL, \
           at TIMESTAMPTZ NOT NULL DEFAULT NOW() \
         )",
    )
    .execute(db)
    .await?;

    let _ = sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_residents_golden_status ON residents (golden_status)",
    )
    .execute(db)
    .await;
    let _ = sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_booth_scans_resident_id ON booth_scans (resident_id, at DESC)",
    )
    .execute(db)
    .await;

    let default_user = std::env::var("PETUGAS_DEFAULT_USER")
        .unwrap_or_else(|_| "petugas".into())
        .trim()
        .to_lowercase();
    let default_pass = std::env::var("PETUGAS_DEFAULT_PASS").unwrap_or_else(|_| "gerbang123".into());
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
    let retention_days: i64 = std::env::var("RETENTION_DAYS")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|&d| d > 0)
        .unwrap_or(30);

    let face_embedder = FaceEmbedder::from_env().map(Arc::new);

    let db = PgPoolOptions::new()
        .max_connections(20)
        .connect(&db_url)
        .await?;
    run_migrations_and_seed(&db, &pepper).await?;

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
        retention_days,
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

    let cors = CorsLayer::new()
        .allow_origin(cors_origin.parse::<HeaderValue>()?)
        .allow_methods([Method::GET, Method::POST, Method::PUT, Method::DELETE, Method::OPTIONS])
        .allow_headers([header::CONTENT_TYPE, header::AUTHORIZATION])
        .allow_credentials(true);

    let app = Router::new()
        .route("/api/v1/config/public", get(public_config))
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
        .route("/api/v1/petugas/warga/:id/checkin", post(petugas_checkin_warga))
        .route("/api/v1/petugas/warga/:id/tolak", post(petugas_tolak_warga))
        .route("/api/v1/petugas/warga/:id/verify-face", post(petugas_verify_face))
        .route("/api/v1/petugas/warga/:id/ban", post(petugas_ban_warga))
        .route("/api/v1/petugas/warga/:id/unban", post(petugas_unban_warga))
        .route("/api/v1/petugas/kunjungan", post(petugas_create_kunjungan))
        .route("/api/v1/events/stream", get(stream_events))
        .route("/api/v1/booths", get(booth::list_active_booths))
        .route("/api/v1/petugas/booth", post(booth::select_petugas_booth))
        .route("/api/v1/booth/scan", post(booth::booth_scan))
        .route("/api/v1/booth/redeem", post(booth::booth_redeem))
        .route("/api/v1/admin/golden", get(booth::admin_golden_overview))
        .route("/api/v1/admin/golden/settings", put(booth::admin_golden_update_settings))
        .route("/api/v1/admin/golden/:id/set", post(booth::admin_golden_set_manual))
        .route("/api/v1/admin/booths", get(booth::admin_list_booths).post(booth::admin_create_booth))
        .route("/api/v1/admin/booths/:id", put(booth::admin_update_booth).delete(booth::admin_delete_booth))
        .route("/api/v1/admin/stats", get(admin::admin_stats))
        .route("/api/v1/admin/undian", get(admin::admin_undian_list))
        .route("/api/v1/admin/undian/draw", post(admin::admin_undian_draw))
        .route("/api/v1/admin/undian/winners/:id", delete(admin::admin_undian_delete_winner))
        .route("/api/v1/admin/undian/reset", post(admin::admin_undian_reset))
        .route("/api/v1/admin/audit-logs", get(admin::admin_list_audit_logs))
        .route("/api/v1/admin/petugas", get(admin::admin_list_petugas).post(admin::admin_create_petugas))
        .route("/api/v1/admin/petugas/:id", put(admin::admin_update_petugas).delete(admin::admin_delete_petugas))
        .route("/api/v1/admin/warga", get(admin::admin_list_warga))
        .route("/api/v1/admin/warga/:id", put(admin::admin_update_warga).delete(admin::admin_delete_warga))
        .route("/api/v1/admin/warga/:id/ban", post(admin::admin_ban_warga))
        .route("/api/v1/admin/warga/:id/unban", post(admin::admin_unban_warga))
        .route("/api/v1/admin/bans", get(admin::admin_list_bans))
        .route("/api/v1/admin/logs", get(admin::admin_list_logs))
        .route("/api/v1/admin/logs/:id", delete(admin::admin_delete_log))
        .route("/healthz", get(healthz))
        .route("/readyz", get(readyz))
        .route("/metrics", get(metrics))
        .with_state(state)
        .layer(DefaultBodyLimit::max(32 * 1024 * 1024))
        .layer(CompressionLayer::new())
        .layer(TimeoutLayer::new(Duration::from_secs(15)))
        .layer(TraceLayer::new_for_http())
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
