use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    Json,
};
use chrono::{DateTime, NaiveDate, Utc};
use gerbang_core::{
    crypto::{decrypt_aes_gcm, encrypt_aes_gcm, hash_nik},
    nik::validate_nik,
};
use serde::Deserialize;
use sqlx::Row;
use tracing::error;
use uuid::Uuid;

use crate::{
    api_error, api_error_coded, emit_event, is_qr_expired, lookup_warga_inner,
    operational_date_wib, qr_expired_error, require_admin, require_booth, require_petugas, to_hex,
    write_audit_log, AppState, ErrorBody,
};

pub(crate) fn mask_name(name: &str) -> String {
    name.split_whitespace()
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                None => String::new(),
                Some(first) => {
                    let rest_len = chars.count();
                    if rest_len == 0 {
                        first.to_string()
                    } else {
                        format!("{}{}", first, "*".repeat(rest_len.min(4)))
                    }
                }
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Public endpoint: look up QR token by 16-digit NIK.
/// Returns ONLY `qr_token` and `nama_masked` (never address, photo, full NIK, or ban status).
pub(crate) async fn public_qr_by_nik(
    State(state): State<AppState>,
    Path(nik_raw): Path<String>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let nik = nik_raw.trim();
    validate_nik(nik).map_err(|_| api_error(StatusCode::BAD_REQUEST, "NIK harus 16 digit angka yang valid"))?;

    let nik_hash = hash_nik(nik, &state.pepper)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memproses NIK"))?;

    let row = sqlx::query(
        "SELECT qr_token, qr_issued_at, qr_expires_at, nama_enc FROM residents \
         WHERE kind = 'dewasa' AND nik_hash = $1 AND qr_token IS NOT NULL \
         ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&nik_hash)
    .fetch_optional(&state.db)
    .await
    .map_err(|e| {
        error!("qr-by-nik db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal mencari data QR")
    })?;

    let row = row.ok_or_else(|| api_error(StatusCode::NOT_FOUND, "NIK belum terdaftar"))?;
    let qr_token: String = row.get("qr_token");
    let qr_issued_at: Option<DateTime<Utc>> = row.get("qr_issued_at");
    let qr_expires_at: Option<DateTime<Utc>> = row.get("qr_expires_at");
    let qr_expired = is_qr_expired(qr_expires_at);
    let nama_enc: Vec<u8> = row.get("nama_enc");
    let nama = decrypt_aes_gcm(&nama_enc, &state.enc_key)
        .ok()
        .and_then(|b| String::from_utf8(b).ok())
        .unwrap_or_default();

    Ok(Json(serde_json::json!({
        "qr_token": qr_token,
        "qr_issued_at": qr_issued_at,
        "qr_expires_at": qr_expires_at,
        "is_expired": qr_expired,
        "nama_masked": mask_name(&nama),
    })))
}

pub(crate) async fn admin_stats(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_admin(&state, &headers).await?;

    let total_warga: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM residents")
        .fetch_one(&state.db)
        .await
        .unwrap_or(0);
    let total_dewasa: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM residents WHERE kind = 'dewasa'")
            .fetch_one(&state.db)
            .await
            .unwrap_or(0);
    let total_anak: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM residents WHERE kind = 'anak'")
            .fetch_one(&state.db)
            .await
            .unwrap_or(0);
    let total_banned: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM residents WHERE is_banned = TRUE")
            .fetch_one(&state.db)
            .await
            .unwrap_or(0);
    let total_petugas: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM petugas")
        .fetch_one(&state.db)
        .await
        .unwrap_or(0);
    let kunjungan_hari_ini: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM kunjungan WHERE waktu_masuk >= date_trunc('day', NOW())",
    )
    .fetch_one(&state.db)
    .await
    .unwrap_or(0);

    Ok(Json(serde_json::json!({
        "total_warga": total_warga,
        "total_dewasa": total_dewasa,
        "total_anak": total_anak,
        "kunjungan_hari_ini": kunjungan_hari_ini,
        "total_banned": total_banned,
        "total_petugas": total_petugas,
    })))
}

// --- CRUD Petugas ---

pub(crate) async fn admin_list_petugas(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_admin(&state, &headers).await?;

    let rows = sqlx::query(
        "SELECT p.id, p.username, p.nama, p.role, p.booth_name, p.created_at, \
                (SELECT COUNT(*) FROM residents r WHERE r.registered_by = p.id) AS total_didaftarkan, \
                (SELECT COUNT(DISTINCT k.warga_id) FROM kunjungan k WHERE k.petugas_id = p.id) AS total_discan \
         FROM petugas p \
         ORDER BY p.created_at ASC",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| {
        error!("admin list petugas error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memuat daftar petugas")
    })?;

    let items: Vec<serde_json::Value> = rows
        .into_iter()
        .map(|r| {
            let id: Uuid = r.get("id");
            let username: String = r.get("username");
            let nama: String = r.get("nama");
            let role: String = r.get("role");
            let booth_name: Option<String> = r.get("booth_name");
            let created_at: DateTime<Utc> = r.get("created_at");
            let total_didaftarkan: i64 = r.get("total_didaftarkan");
            let total_discan: i64 = r.get("total_discan");
            serde_json::json!({
                "id": id,
                "username": username,
                "nama": nama,
                "role": role,
                "booth_name": booth_name,
                "created_at": created_at,
                "total_didaftarkan": total_didaftarkan,
                "total_discan": total_discan,
            })
        })
        .collect();

    Ok(Json(serde_json::json!({ "items": items })))
}

#[derive(Deserialize)]
pub(crate) struct CreatePetugasReq {
    username: String,
    nama: String,
    password: String,
    #[serde(default = "default_role")]
    role: String,
    #[serde(default)]
    booth_name: Option<String>,
}

fn default_role() -> String {
    "petugas".to_string()
}

pub(crate) async fn admin_create_petugas(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreatePetugasReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_admin(&state, &headers).await?;

    let username = body.username.trim().to_lowercase();
    let nama = body.nama.trim();
    let role = body.role.trim().to_lowercase();
    let booth_name: Option<String> = body
        .booth_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    if username.is_empty() || nama.is_empty() || body.password.len() < 4 {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Username, nama, dan password (minimal 4 karakter) wajib diisi",
        ));
    }
    if role != "petugas" && role != "admin" && role != "booth" {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Role harus 'petugas', 'booth', atau 'admin'",
        ));
    }

    let pw_hash = to_hex(
        &hash_nik(&body.password, &state.pepper)
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal hash password"))?,
    );
    let id = Uuid::new_v4();

    let res = sqlx::query(
        "INSERT INTO petugas (id, username, password_hash, nama, role, booth_name) VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(id)
    .bind(&username)
    .bind(&pw_hash)
    .bind(nama)
    .bind(&role)
    .bind(&booth_name)
    .execute(&state.db)
    .await;

    match res {
        Ok(_) => Ok((
            StatusCode::CREATED,
            Json(serde_json::json!({
                "id": id,
                "username": username,
                "nama": nama,
                "role": role,
                "booth_name": booth_name,
            })),
        )),
        Err(sqlx::Error::Database(db_err)) if db_err.is_unique_violation() => {
            Err(api_error(StatusCode::CONFLICT, "Username sudah digunakan"))
        }
        Err(e) => {
            error!("admin create petugas error: {}", e);
            Err(api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menambah petugas"))
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct UpdatePetugasReq {
    #[serde(default)]
    username: Option<String>,
    nama: String,
    role: String,
    #[serde(default)]
    booth_name: Option<String>,
    #[serde(default)]
    password: Option<String>,
}

pub(crate) async fn admin_update_petugas(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdatePetugasReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_admin(&state, &headers).await?;

    let username: Option<String> = body
        .username
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let nama = body.nama.trim();
    let role = body.role.trim().to_lowercase();
    let booth_name: Option<String> = body
        .booth_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    if nama.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "Nama wajib diisi"));
    }
    if role != "petugas" && role != "admin" && role != "booth" {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Role harus 'petugas', 'booth', atau 'admin'",
        ));
    }

    let res = if let Some(pw) = body.password.as_deref().filter(|s| !s.trim().is_empty()) {
        if pw.len() < 4 {
            return Err(api_error(
                StatusCode::BAD_REQUEST,
                "Password baru minimal 4 karakter",
            ));
        }
        let pw_hash = to_hex(
            &hash_nik(pw, &state.pepper)
                .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal hash password"))?,
        );
        sqlx::query(
            "UPDATE petugas SET username = COALESCE($1, username), nama = $2, role = $3, booth_name = $4, password_hash = $5 WHERE id = $6",
        )
            .bind(&username)
            .bind(nama)
            .bind(&role)
            .bind(&booth_name)
            .bind(&pw_hash)
            .bind(id)
            .execute(&state.db)
            .await
    } else {
        sqlx::query(
            "UPDATE petugas SET username = COALESCE($1, username), nama = $2, role = $3, booth_name = $4 WHERE id = $5",
        )
            .bind(&username)
            .bind(nama)
            .bind(&role)
            .bind(&booth_name)
            .bind(id)
            .execute(&state.db)
            .await
    };

    let res = match res {
        Ok(r) => r,
        Err(sqlx::Error::Database(db_err)) if db_err.is_unique_violation() => {
            return Err(api_error(StatusCode::CONFLICT, "Username sudah digunakan"));
        }
        Err(e) => {
            error!("admin update petugas error: {}", e);
            return Err(api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Gagal memperbarui petugas",
            ));
        }
    };

    if res.rows_affected() == 0 {
        return Err(api_error(StatusCode::NOT_FOUND, "Petugas tidak ditemukan"));
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub(crate) async fn admin_delete_petugas(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_admin(&state, &headers).await?;
    if session.id == id {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Tidak dapat menghapus akun admin yang sedang digunakan",
        ));
    }

    let res = sqlx::query("DELETE FROM petugas WHERE id = $1")
        .bind(id)
        .execute(&state.db)
        .await
        .map_err(|e| {
            error!("admin delete petugas error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menghapus petugas")
        })?;

    if res.rows_affected() == 0 {
        return Err(api_error(StatusCode::NOT_FOUND, "Petugas tidak ditemukan"));
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

// --- CRUD Warga ---

#[derive(Deserialize)]
pub(crate) struct WargaListQuery {
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    banned: Option<bool>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    golden: Option<bool>,
    #[serde(default = "default_page")]
    page: usize,
    #[serde(default = "default_limit")]
    limit: usize,
}

fn default_page() -> usize {
    1
}
fn default_limit() -> usize {
    20
}

fn map_admin_warga_row(
    r: &sqlx::postgres::PgRow,
    enc_key: &[u8; 32],
    nik: String,
    nama: String,
    guardian_name: Option<String>,
) -> serde_json::Value {
    let payload_enc: Vec<u8> = r.get("payload_enc");
    let extra: serde_json::Value = decrypt_aes_gcm(&payload_enc, enc_key)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_else(|| serde_json::json!({}));

    let id: Uuid = r.get("id");
    let kind: String = r.get("kind");
    let quota_number: Option<i32> = r.get("quota_number");
    let age_years: Option<i16> = r.get("age_years");
    let qr_token: Option<String> = r.get("qr_token");
    let qr_issued_at: Option<DateTime<Utc>> = r.get("qr_issued_at");
    let qr_expires_at: Option<DateTime<Utc>> = r.get("qr_expires_at");
    let qr_expired = is_qr_expired(qr_expires_at);
    let reg_latitude: Option<f64> = r.get("reg_latitude");
    let reg_longitude: Option<f64> = r.get("reg_longitude");
    let reg_accuracy: Option<f64> = r.get("reg_accuracy");
    let reg_location_label: Option<String> = r.get("reg_location_label");
    let is_banned: bool = r.get("is_banned");
    let ban_reason: Option<String> = r.get("ban_reason");
    let banned_at: Option<DateTime<Utc>> = r.get("banned_at");
    let golden_ticket: bool = r.get("golden_ticket");
    let golden_ticket_at: Option<DateTime<Utc>> = r.get("golden_ticket_at");
    let golden_ticket_by: Option<String> = r.get("golden_ticket_by");
    let created_at: DateTime<Utc> = r.get("created_at");

    serde_json::json!({
        "id": id,
        "kind": kind,
        "quota_number": quota_number,
        "age_years": age_years,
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
        "biodata": extra,
        "is_banned": is_banned,
        "ban_reason": ban_reason,
        "banned_at": banned_at,
        "golden_ticket": golden_ticket,
        "golden_ticket_at": golden_ticket_at,
        "golden_ticket_by": golden_ticket_by,
        "created_at": created_at,
    })
}

pub(crate) async fn admin_list_warga(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<WargaListQuery>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_admin(&state, &headers).await?;

    let q_trimmed = query
        .q
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let kind_filter: Option<String> = query
        .kind
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| s == "dewasa" || s == "anak");
    let banned_filter: Option<bool> = query.banned;
    let golden_filter: Option<bool> = query.golden;

    let page = query.page.max(1);
    let limit = query.limit.clamp(1, 100);
    let offset = (page - 1) * limit;

    // Fast Path A: No search text -> true SQL COUNT(*) + LIMIT/OFFSET (O(limit) decryption, zero N+1)
    let (total, items): (usize, Vec<serde_json::Value>) = if q_trimmed.is_none() {
        let total_i64: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM residents \
             WHERE ($1::text IS NULL OR kind = $1) \
               AND ($2::boolean IS NULL OR is_banned = $2) \
               AND ($3::boolean IS NULL OR golden_ticket = $3)",
        )
        .bind(&kind_filter)
        .bind(banned_filter)
        .bind(golden_filter)
        .fetch_one(&state.db)
        .await
        .map_err(|e| {
            error!("admin list warga count error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menghitung data warga")
        })?;

        let rows = sqlx::query(
            "SELECT id, kind, quota_number, age_years, guardian_name_enc, qr_token, qr_issued_at, qr_expires_at, reg_latitude, reg_longitude, reg_accuracy, reg_location_label, nik_enc, nama_enc, payload_enc, \
                    is_banned, ban_reason, banned_at, golden_ticket, golden_ticket_at, golden_ticket_by, created_at \
             FROM residents \
             WHERE ($1::text IS NULL OR kind = $1) \
               AND ($2::boolean IS NULL OR is_banned = $2) \
               AND ($3::boolean IS NULL OR golden_ticket = $3) \
             ORDER BY created_at DESC \
             LIMIT $4 OFFSET $5",
        )
        .bind(&kind_filter)
        .bind(banned_filter)
        .bind(golden_filter)
        .bind(limit as i64)
        .bind(offset as i64)
        .fetch_all(&state.db)
        .await
        .map_err(|e| {
            error!("admin list warga page error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memuat data warga")
        })?;

        let items = rows
            .iter()
            .map(|r| {
                let nik_enc: Option<Vec<u8>> = r.get("nik_enc");
                let nama_enc: Vec<u8> = r.get("nama_enc");
                let guardian_name_enc: Option<Vec<u8>> = r.get("guardian_name_enc");
                let nik = nik_enc
                    .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
                    .and_then(|b| String::from_utf8(b).ok())
                    .unwrap_or_default();
                let nama = decrypt_aes_gcm(&nama_enc, &state.enc_key)
                    .ok()
                    .and_then(|b| String::from_utf8(b).ok())
                    .unwrap_or_default();
                let guardian_name = guardian_name_enc
                    .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
                    .and_then(|b| String::from_utf8(b).ok());
                map_admin_warga_row(r, &state.enc_key, nik, nama, guardian_name)
            })
            .collect();

        (total_i64.max(0) as usize, items)
    } else if let Some(q_raw) = q_trimmed.filter(|s| s.len() == 16 && s.bytes().all(|b| b.is_ascii_digit())) {
        // Fast Path B: Exact 16-digit NIK -> indexed `nik_hash` lookup (O(1))
        let nik_hash = hash_nik(q_raw, &state.pepper)
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memproses NIK"))?;
        let rows = sqlx::query(
            "SELECT id, kind, quota_number, age_years, guardian_name_enc, qr_token, qr_issued_at, qr_expires_at, reg_latitude, reg_longitude, reg_accuracy, reg_location_label, nik_enc, nama_enc, payload_enc, \
                    is_banned, ban_reason, banned_at, golden_ticket, golden_ticket_at, golden_ticket_by, created_at \
             FROM residents \
             WHERE nik_hash = $1 \
               AND ($2::text IS NULL OR kind = $2) \
               AND ($3::boolean IS NULL OR is_banned = $3) \
               AND ($4::boolean IS NULL OR golden_ticket = $4) \
             ORDER BY created_at DESC",
        )
        .bind(&nik_hash)
        .bind(&kind_filter)
        .bind(banned_filter)
        .bind(golden_filter)
        .fetch_all(&state.db)
        .await
        .map_err(|e| {
            error!("admin list warga nik search error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal mencari data warga")
        })?;

        let total = rows.len();
        let items = rows
            .iter()
            .skip(offset)
            .take(limit)
            .map(|r| {
                let nik_enc: Option<Vec<u8>> = r.get("nik_enc");
                let nama_enc: Vec<u8> = r.get("nama_enc");
                let guardian_name_enc: Option<Vec<u8>> = r.get("guardian_name_enc");
                let nik = nik_enc
                    .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
                    .and_then(|b| String::from_utf8(b).ok())
                    .unwrap_or_default();
                let nama = decrypt_aes_gcm(&nama_enc, &state.enc_key)
                    .ok()
                    .and_then(|b| String::from_utf8(b).ok())
                    .unwrap_or_default();
                let guardian_name = guardian_name_enc
                    .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
                    .and_then(|b| String::from_utf8(b).ok());
                map_admin_warga_row(r, &state.enc_key, nik, nama, guardian_name)
            })
            .collect();

        (total, items)
    } else {
        // Path C: Partial name/NIK search (single SQL query with WHERE filters, decrypt only nama/nik before slicing)
        let q_lower = q_trimmed.unwrap_or("").to_lowercase();
        let rows = sqlx::query(
            "SELECT id, kind, quota_number, age_years, guardian_name_enc, qr_token, qr_issued_at, qr_expires_at, reg_latitude, reg_longitude, reg_accuracy, reg_location_label, nik_enc, nama_enc, payload_enc, \
                    is_banned, ban_reason, banned_at, golden_ticket, golden_ticket_at, golden_ticket_by, created_at \
             FROM residents \
             WHERE ($1::text IS NULL OR kind = $1) \
               AND ($2::boolean IS NULL OR is_banned = $2) \
               AND ($3::boolean IS NULL OR golden_ticket = $3) \
             ORDER BY created_at DESC",
        )
        .bind(&kind_filter)
        .bind(banned_filter)
        .bind(golden_filter)
        .fetch_all(&state.db)
        .await
        .map_err(|e| {
            error!("admin list warga search error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memuat data warga")
        })?;

        let mut matched_idx: Vec<(usize, String, String)> = Vec::new();
        for (idx, r) in rows.iter().enumerate() {
            let nik_enc: Option<Vec<u8>> = r.get("nik_enc");
            let nama_enc: Vec<u8> = r.get("nama_enc");
            let nik = nik_enc
                .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
                .and_then(|b| String::from_utf8(b).ok())
                .unwrap_or_default();
            let nama = decrypt_aes_gcm(&nama_enc, &state.enc_key)
                .ok()
                .and_then(|b| String::from_utf8(b).ok())
                .unwrap_or_default();
            if nik.to_lowercase().contains(&q_lower) || nama.to_lowercase().contains(&q_lower) {
                matched_idx.push((idx, nik, nama));
            }
        }

        let total = matched_idx.len();
        let items = matched_idx
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(|(idx, nik, nama)| {
                let r = &rows[idx];
                let guardian_name_enc: Option<Vec<u8>> = r.get("guardian_name_enc");
                let guardian_name = guardian_name_enc
                    .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
                    .and_then(|b| String::from_utf8(b).ok());
                map_admin_warga_row(r, &state.enc_key, nik, nama, guardian_name)
            })
            .collect();

        (total, items)
    };

    let total_pages = if total == 0 {
        1
    } else {
        (total + limit - 1) / limit
    };

    Ok(Json(serde_json::json!({
        "total": total,
        "page": page,
        "limit": limit,
        "total_pages": total_pages,
        "items": items,
    })))
}

/// Fetch decrypted photos (face & KTP) for a single resident in Admin Detail modal.
/// Kept separate from `admin_list_warga` so list pagination stays fast and lightweight.
pub(crate) async fn admin_get_warga_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_admin(&state, &headers).await?;

    let row = sqlx::query(
        "SELECT id, kind, face_enc, face_thumb_enc, ktp_enc, kia_enc FROM residents WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await
    .map_err(|e| {
        error!("admin get warga detail db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memuat foto warga")
    })?;

    let Some(row) = row else {
        return Err(api_error(StatusCode::NOT_FOUND, "Warga tidak ditemukan"));
    };

    let kind: String = row.get("kind");
    let face_enc: Option<Vec<u8>> = row.get("face_enc");
    let face_thumb_enc: Option<Vec<u8>> = row.get("face_thumb_enc");
    let ktp_enc: Option<Vec<u8>> = row.get("ktp_enc");
    let kia_enc: Option<Vec<u8>> = row.get("kia_enc");

    let face_photo: Option<String> = face_enc
        .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
        .and_then(|b| String::from_utf8(b).ok());
    let thumbnail_url: Option<String> = face_thumb_enc
        .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
        .and_then(|b| String::from_utf8(b).ok());
    let ktp_photo: Option<String> = ktp_enc
        .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
        .and_then(|b| String::from_utf8(b).ok());
    let kia_photo: Option<String> = kia_enc
        .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
        .and_then(|b| String::from_utf8(b).ok());

    Ok(Json(serde_json::json!({
        "id": id,
        "kind": kind,
        "face_photo": face_photo,
        "thumbnail_url": thumbnail_url,
        "ktp_photo": ktp_photo,
        "kia_photo": kia_photo,
    })))
}

#[derive(Deserialize)]
pub(crate) struct UpdateWargaReq {
    nik: String,
    nama: String,
    #[serde(flatten)]
    extra: serde_json::Value,
}

pub(crate) async fn admin_update_warga(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateWargaReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_admin(&state, &headers).await?;

    let nik = body.nik.trim();
    let nama = body.nama.trim();
    validate_nik(nik).map_err(|e| api_error(StatusCode::BAD_REQUEST, e.to_string()))?;
    if nama.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "Nama wajib diisi"));
    }

    let nik_hash = hash_nik(nik, &state.pepper)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal hash NIK"))?;

    let conflict: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM residents WHERE nik_hash = $1 AND id <> $2)",
    )
    .bind(&nik_hash)
    .bind(id)
    .fetch_one(&state.db)
    .await
    .map_err(|e| {
        error!("admin update warga dup check error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memeriksa NIK")
    })?;
    if conflict {
        return Err(api_error_coded(
            StatusCode::CONFLICT,
            "NIK_ALREADY_REGISTERED",
            "NIK ini sudah digunakan oleh warga lain.",
        ));
    }
    let nik_enc = encrypt_aes_gcm(nik.as_bytes(), &state.enc_key)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal enkripsi NIK"))?;
    let nama_enc = encrypt_aes_gcm(nama.as_bytes(), &state.enc_key)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal enkripsi nama"))?;
    let payload_bytes = serde_json::to_vec(&body.extra)
        .map_err(|_| api_error(StatusCode::BAD_REQUEST, "Biodata tidak valid"))?;
    let payload_enc = encrypt_aes_gcm(&payload_bytes, &state.enc_key)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal enkripsi biodata"))?;

    let res = sqlx::query(
        "UPDATE residents SET nik_hash = $1, nik_enc = $2, nama_enc = $3, payload_enc = $4 WHERE id = $5",
    )
    .bind(&nik_hash)
    .bind(&nik_enc)
    .bind(&nama_enc)
    .bind(&payload_enc)
    .bind(id)
    .execute(&state.db)
    .await
    .map_err(|e| {
        error!("admin update warga error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memperbarui data warga")
    })?;

    if res.rows_affected() == 0 {
        return Err(api_error(StatusCode::NOT_FOUND, "Warga tidak ditemukan"));
    }
    write_audit_log(
        &state.db,
        &session,
        "EDIT_WARGA",
        "warga",
        &id.to_string(),
        Some(format!("Edit biodata warga {nama}")),
    )
    .await;
    emit_event(&state, "warga_updated");
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub(crate) async fn admin_delete_warga(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_admin(&state, &headers).await?;

    let res = sqlx::query("DELETE FROM residents WHERE id = $1")
        .bind(id)
        .execute(&state.db)
        .await
        .map_err(|e| {
            error!("admin delete warga error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menghapus warga")
        })?;

    if res.rows_affected() == 0 {
        return Err(api_error(StatusCode::NOT_FOUND, "Warga tidak ditemukan"));
    }
    let op_date = operational_date_wib(Utc::now());
    let _ = sqlx::query(
        "DELETE FROM riwayat_partisipasi WHERE resident_id = $1 AND event_date = $2",
    )
    .bind(id)
    .bind(op_date)
    .execute(&state.db)
    .await;
    write_audit_log(
        &state.db,
        &session,
        "DELETE_WARGA",
        "warga",
        &id.to_string(),
        Some("Hapus permanen data warga".to_string()),
    )
    .await;
    emit_event(&state, "warga_deleted");
    emit_event(&state, "quota_updated");
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
pub(crate) struct BulkDeleteWargaReq {
    ids: Vec<Uuid>,
}

pub(crate) async fn admin_bulk_delete_warga(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<BulkDeleteWargaReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_admin(&state, &headers).await?;
    if body.ids.is_empty() {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Pilih minimal 1 warga untuk dihapus.",
        ));
    }

    let mut tx = state.db.begin().await.map_err(|e| {
        error!("bulk delete begin tx error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memulai transaksi hapus massal")
    })?;

    let res = sqlx::query("DELETE FROM residents WHERE id = ANY($1)")
        .bind(&body.ids)
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            error!("admin bulk delete warga error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menghapus data warga terpilih")
        })?;

    let op_date = operational_date_wib(Utc::now());
    let _ = sqlx::query(
        "DELETE FROM riwayat_partisipasi WHERE resident_id = ANY($1) AND event_date = $2",
    )
    .bind(&body.ids)
    .bind(op_date)
    .execute(&mut *tx)
    .await;

    tx.commit().await.map_err(|e| {
        error!("bulk delete commit tx error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menyelesaikan hapus massal")
    })?;

    let deleted = res.rows_affected();
    write_audit_log(
        &state.db,
        &session,
        "BULK_DELETE_WARGA",
        "warga",
        &format!("batch:{}", deleted),
        Some(format!("Hapus massal {deleted} data warga")),
    )
    .await;
    emit_event(&state, "warga_deleted");
    emit_event(&state, "quota_updated");
    Ok(Json(serde_json::json!({ "ok": true, "deleted": deleted })))
}

// --- Bans ---

pub(crate) async fn admin_list_bans(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_admin(&state, &headers).await?;

    let rows = sqlx::query(
        "SELECT r.id, r.qr_token, r.nik_enc, r.nama_enc, r.ban_reason, r.banned_at, p.nama AS banned_by_nama \
         FROM residents r \
         LEFT JOIN petugas p ON p.id = r.banned_by \
         WHERE r.is_banned = TRUE \
         ORDER BY r.banned_at DESC NULLS LAST",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| {
        error!("admin list bans error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memuat daftar ban")
    })?;

    let items: Vec<serde_json::Value> = rows
        .into_iter()
        .map(|r| {
            let nik_enc: Option<Vec<u8>> = r.get("nik_enc");
            let nama_enc: Vec<u8> = r.get("nama_enc");
            let nik = nik_enc
                .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
                .and_then(|b| String::from_utf8(b).ok())
                .unwrap_or_default();
            let nama = decrypt_aes_gcm(&nama_enc, &state.enc_key)
                .ok()
                .and_then(|b| String::from_utf8(b).ok())
                .unwrap_or_default();
            let id: Uuid = r.get("id");
            let qr_token: Option<String> = r.get("qr_token");
            let ban_reason: Option<String> = r.get("ban_reason");
            let banned_at: Option<DateTime<Utc>> = r.get("banned_at");
            let banned_by_nama: Option<String> = r.get("banned_by_nama");
            serde_json::json!({
                "id": id,
                "qr_token": qr_token,
                "nik": nik,
                "nama": nama,
                "ban_reason": ban_reason,
                "banned_at": banned_at,
                "banned_by_nama": banned_by_nama,
            })
        })
        .collect();

    Ok(Json(serde_json::json!({ "items": items })))
}

// --- Logs ---

#[derive(Deserialize)]
pub(crate) struct LogsQuery {
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    date: Option<String>,
}

pub(crate) async fn admin_list_logs(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<LogsQuery>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_admin(&state, &headers).await?;

    let rows = sqlx::query(
        "SELECT k.id, k.warga_id, k.waktu_masuk, k.status, k.catatan, \
                r.nik_enc, r.nama_enc, p.nama AS petugas_nama \
         FROM kunjungan k \
         JOIN residents r ON r.id = k.warga_id \
         LEFT JOIN petugas p ON p.id = k.petugas_id \
         ORDER BY k.waktu_masuk DESC \
         LIMIT 200",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| {
        error!("admin list logs error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memuat log kunjungan")
    })?;

    let status_filter = query
        .status
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| s == "diterima" || s == "ditolak");
    let date_filter: Option<NaiveDate> = query
        .date
        .as_deref()
        .and_then(|s| NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").ok());

    let mut items = Vec::new();
    for r in rows {
        let status: String = r.get("status");
        if let Some(sf) = &status_filter {
            if &status != sf {
                continue;
            }
        }
        let waktu_masuk: DateTime<Utc> = r.get("waktu_masuk");
        if let Some(df) = date_filter {
            if waktu_masuk.date_naive() != df {
                continue;
            }
        }
        let nik_enc: Option<Vec<u8>> = r.get("nik_enc");
        let nama_enc: Vec<u8> = r.get("nama_enc");
        let nik = nik_enc
            .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
            .and_then(|b| String::from_utf8(b).ok())
            .unwrap_or_default();
        let nama = decrypt_aes_gcm(&nama_enc, &state.enc_key)
            .ok()
            .and_then(|b| String::from_utf8(b).ok())
            .unwrap_or_default();

        let id: Uuid = r.get("id");
        let warga_id: Uuid = r.get("warga_id");
        let catatan: Option<String> = r.get("catatan");
        let petugas_nama: Option<String> = r.get("petugas_nama");

        items.push(serde_json::json!({
            "id": id,
            "warga_id": warga_id,
            "waktu_masuk": waktu_masuk,
            "warga_nama": nama,
            "warga_nik": nik,
            "status": status,
            "catatan": catatan,
            "petugas_nama": petugas_nama,
        }));
    }

    Ok(Json(serde_json::json!({ "items": items })))
}

pub(crate) async fn admin_delete_log(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_admin(&state, &headers).await?;

    let res = sqlx::query("DELETE FROM kunjungan WHERE id = $1")
        .bind(id)
        .execute(&state.db)
        .await
        .map_err(|e| {
            error!("admin delete log error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menghapus log kunjungan")
        })?;

    if res.rows_affected() == 0 {
        return Err(api_error(StatusCode::NOT_FOUND, "Log tidak ditemukan"));
    }
    write_audit_log(
        &state.db,
        &session,
        "DELETE_LOG",
        "kunjungan",
        &id.to_string(),
        Some("Hapus log kunjungan".to_string()),
    )
    .await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// Append-only read-only endpoint for admin audit logs (no DELETE/PUT endpoints).
pub(crate) async fn admin_list_audit_logs(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_admin(&state, &headers).await?;

    let rows = sqlx::query(
        "SELECT id, actor_id, actor_username, action, target_type, target_id, detail, created_at \
         FROM audit_logs \
         ORDER BY created_at DESC \
         LIMIT 200",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| {
        error!("admin list audit logs error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memuat audit log")
    })?;

    let items: Vec<serde_json::Value> = rows
        .into_iter()
        .map(|r| {
            let id: Uuid = r.get("id");
            let actor_id: Option<Uuid> = r.get("actor_id");
            let actor_username: String = r.get("actor_username");
            let action: String = r.get("action");
            let target_type: String = r.get("target_type");
            let target_id: String = r.get("target_id");
            let detail: Option<String> = r.get("detail");
            let created_at: DateTime<Utc> = r.get("created_at");
            serde_json::json!({
                "id": id,
                "actor_id": actor_id,
                "actor_username": actor_username,
                "action": action,
                "target_type": target_type,
                "target_id": target_id,
                "detail": detail,
                "created_at": created_at,
            })
        })
        .collect();

    Ok(Json(serde_json::json!({ "items": items })))
}

#[derive(Deserialize)]
pub(crate) struct AdminBanReq {
    reason: String,
}

pub(crate) async fn admin_ban_warga(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<AdminBanReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_admin(&state, &headers).await?;
    let reason = body.reason.trim();
    if reason.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "Alasan ban wajib diisi"));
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
        error!("admin ban warga error: {}", e);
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
    Ok(Json(serde_json::json!({ "ok": true, "id": id, "is_banned": true })))
}

pub(crate) async fn admin_unban_warga(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_admin(&state, &headers).await?;
    let res = sqlx::query(
        "UPDATE residents SET is_banned = FALSE, ban_reason = NULL, banned_at = NULL, banned_by = NULL WHERE id = $1",
    )
    .bind(id)
    .execute(&state.db)
    .await
    .map_err(|e| {
        error!("admin unban warga error: {}", e);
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
        Some("Cabut ban oleh admin".to_string()),
    )
    .await;
    emit_event(&state, "warga_unbanned");
    Ok(Json(serde_json::json!({ "ok": true, "id": id, "is_banned": false })))
}

// --- Petugas: Warga Saya ---

#[derive(Deserialize)]
pub(crate) struct MyWargaQuery {
    #[serde(default)]
    search: Option<String>,
    #[serde(default)]
    filter: Option<String>,
}

pub(crate) async fn petugas_my_warga(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<MyWargaQuery>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_petugas(&state, &headers).await?;

    let rows = sqlx::query(
        "SELECT r.id, r.kind, r.quota_number, r.qr_token, r.nik_enc, r.nama_enc, r.face_enc, \
                r.is_banned, r.ban_reason, r.registered_by, r.created_at, \
                (SELECT COUNT(*) FROM kunjungan k WHERE k.warga_id = r.id AND k.petugas_id = $1) AS total_by_me, \
                (SELECT k.waktu_masuk FROM kunjungan k WHERE k.warga_id = r.id AND k.petugas_id = $1 ORDER BY k.waktu_masuk DESC LIMIT 1) AS last_visit_at, \
                (SELECT k.status FROM kunjungan k WHERE k.warga_id = r.id AND k.petugas_id = $1 ORDER BY k.waktu_masuk DESC LIMIT 1) AS last_status \
         FROM residents r \
         WHERE r.registered_by = $1 \
            OR EXISTS (SELECT 1 FROM kunjungan k WHERE k.warga_id = r.id AND k.petugas_id = $1) \
         ORDER BY GREATEST( \
            r.created_at, \
            COALESCE((SELECT MAX(k.waktu_masuk) FROM kunjungan k WHERE k.warga_id = r.id AND k.petugas_id = $1), r.created_at) \
         ) DESC",
    )
    .bind(session.id)
    .fetch_all(&state.db)
    .await
    .map_err(|e| {
        error!("petugas my-warga db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memuat daftar warga saya")
    })?;

    let search_lower = query
        .search
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let filter_mode = query
        .filter
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_else(|| "semua".to_string());

    let mut items = Vec::new();
    for r in rows {
        let registered_by: Option<Uuid> = r.get("registered_by");
        let total_by_me: i64 = r.get("total_by_me");
        let is_registered_by_me = registered_by == Some(session.id);
        let is_scanned_by_me = total_by_me > 0;
        let is_banned: bool = r.get("is_banned");

        let sumber = match (is_registered_by_me, is_scanned_by_me) {
            (true, true) => "keduanya",
            (true, false) => "didaftarkan",
            _ => "discan",
        };

        match filter_mode.as_str() {
            "didaftarkan" if !is_registered_by_me => continue,
            "discan" if !is_scanned_by_me => continue,
            "diban" if !is_banned => continue,
            _ => {}
        }

        let nik_enc: Option<Vec<u8>> = r.get("nik_enc");
        let nama_enc: Vec<u8> = r.get("nama_enc");
        let nik = nik_enc
            .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
            .and_then(|b| String::from_utf8(b).ok())
            .unwrap_or_default();
        let nama = decrypt_aes_gcm(&nama_enc, &state.enc_key)
            .ok()
            .and_then(|b| String::from_utf8(b).ok())
            .unwrap_or_default();

        if let Some(q) = &search_lower {
            if !nik.to_lowercase().contains(q) && !nama.to_lowercase().contains(q) {
                continue;
            }
        }

        let face_enc: Option<Vec<u8>> = r.get("face_enc");
        let face_photo: Option<String> = face_enc
            .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
            .and_then(|b| String::from_utf8(b).ok());

        let id: Uuid = r.get("id");
        let kind: String = r.get("kind");
        let quota_number: Option<i32> = r.get("quota_number");
        let qr_token: Option<String> = r.get("qr_token");
        let ban_reason: Option<String> = r.get("ban_reason");
        let created_at: DateTime<Utc> = r.get("created_at");
        let last_visit_at: Option<DateTime<Utc>> = r.get("last_visit_at");
        let last_status: Option<String> = r.get("last_status");
        let last_action_at = last_visit_at.unwrap_or(created_at);

        items.push(serde_json::json!({
            "id": id,
            "kind": kind,
            "quota_number": quota_number,
            "qr_token": qr_token,
            "nama": nama,
            "nik": nik,
            "foto_wajah_url": face_photo,
            "is_banned": is_banned,
            "ban_reason": ban_reason,
            "sumber": sumber,
            "last_action_at": last_action_at,
            "last_status": last_status,
            "total_kunjungan_oleh_saya": total_by_me,
        }));
    }

    Ok(Json(serde_json::json!({ "items": items })))
}

pub(crate) async fn petugas_my_warga_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_petugas(&state, &headers).await?;

    if session.role != "admin" {
        let allowed: bool = sqlx::query_scalar(
            "SELECT EXISTS( \
                SELECT 1 FROM residents r \
                WHERE r.id = $1 AND ( \
                    r.registered_by = $2 \
                    OR EXISTS (SELECT 1 FROM kunjungan k WHERE k.warga_id = r.id AND k.petugas_id = $2) \
                ) \
             )",
        )
        .bind(id)
        .bind(session.id)
        .fetch_one(&state.db)
        .await
        .map_err(|e| {
            error!("my-warga auth check error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memeriksa akses")
        })?;

        if !allowed {
            return Err(api_error(
                StatusCode::FORBIDDEN,
                "Warga ini belum pernah Anda daftarkan atau scan",
            ));
        }
    }

    lookup_warga_inner(&state, &id.to_string(), true).await
}

// --- Admin: Undian ---

#[derive(Deserialize, Default)]
pub(crate) struct DrawUndianReq {
    #[serde(default)]
    hadiah: Option<String>,
}

pub(crate) async fn admin_undian_list(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_admin(&state, &headers).await?;

    let rows = sqlx::query(
        "SELECT k.id AS kunjungan_id, k.warga_id, k.nomor_undian, k.waktu_masuk, \
                r.nama_enc, r.nik_enc, r.is_banned, \
                u.id AS winner_id, u.hadiah, u.drawn_by, u.drawn_at \
         FROM kunjungan k \
         JOIN residents r ON r.id = k.warga_id \
         LEFT JOIN undian_pemenang u ON u.kunjungan_id = k.id \
         WHERE k.nomor_undian IS NOT NULL AND k.nomor_undian <> '' AND k.status = 'diterima' \
         ORDER BY k.waktu_masuk DESC",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| {
        error!("admin undian list db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memuat data undian")
    })?;

    let mut nomor_counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for r in &rows {
        let num: String = r.get("nomor_undian");
        *nomor_counts.entry(num).or_insert(0) += 1;
    }

    let mut peserta = Vec::new();
    let mut pemenang = Vec::new();
    let mut total_peserta: i64 = 0;
    let mut sudah_menang: i64 = 0;
    let mut sisa_peserta: i64 = 0;

    for r in rows {
        let kunjungan_id: Uuid = r.get("kunjungan_id");
        let warga_id: Uuid = r.get("warga_id");
        let nomor_undian: String = r.get("nomor_undian");
        let waktu_masuk: DateTime<Utc> = r.get("waktu_masuk");
        let is_banned: bool = r.get("is_banned");
        let nama_enc: Vec<u8> = r.get("nama_enc");
        let nik_enc: Option<Vec<u8>> = r.get("nik_enc");
        let nama = decrypt_aes_gcm(&nama_enc, &state.enc_key)
            .ok()
            .and_then(|b| String::from_utf8(b).ok())
            .unwrap_or_default();
        let nik = nik_enc
            .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
            .and_then(|b| String::from_utf8(b).ok())
            .unwrap_or_default();

        let winner_id: Option<Uuid> = r.get("winner_id");
        let hadiah: Option<String> = r.get("hadiah");
        let drawn_by: Option<String> = r.get("drawn_by");
        let drawn_at: Option<DateTime<Utc>> = r.get("drawn_at");
        let is_winner = winner_id.is_some();

        total_peserta += 1;
        if is_winner {
            sudah_menang += 1;
        } else if !is_banned {
            sisa_peserta += 1;
        }

        let is_duplicate = nomor_counts.get(&nomor_undian).copied().unwrap_or(0) > 1;
        peserta.push(serde_json::json!({
            "kunjungan_id": kunjungan_id,
            "warga_id": warga_id,
            "nama": nama,
            "nik": nik,
            "nomor_undian": nomor_undian,
            "is_duplicate": is_duplicate,
            "waktu_masuk": waktu_masuk,
            "is_banned": is_banned,
            "sudah_menang": is_winner,
            "hadiah": hadiah,
        }));

        if let Some(wid) = winner_id {
            pemenang.push(serde_json::json!({
                "id": wid,
                "kunjungan_id": kunjungan_id,
                "warga_id": warga_id,
                "nama": nama,
                "nik": nik,
                "nomor_undian": nomor_undian,
                "hadiah": hadiah,
                "drawn_by": drawn_by,
                "drawn_at": drawn_at,
            }));
        }
    }

    pemenang.sort_by(|a, b| {
        let da = a["drawn_at"].as_str().unwrap_or("");
        let db = b["drawn_at"].as_str().unwrap_or("");
        db.cmp(da)
    });

    Ok(Json(serde_json::json!({
        "total_peserta": total_peserta,
        "sudah_menang": sudah_menang,
        "sisa_peserta": sisa_peserta,
        "peserta": peserta,
        "pemenang": pemenang,
    })))
}

pub(crate) async fn admin_undian_draw(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Option<Json<DrawUndianReq>>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_admin(&state, &headers).await?;
    let hadiah = body
        .and_then(|Json(b)| b.hadiah)
        .map(|h| h.trim().to_string())
        .filter(|h| !h.is_empty());

    let row = sqlx::query(
        "SELECT k.id AS kunjungan_id, k.warga_id, k.nomor_undian, r.nama_enc, r.nik_enc \
         FROM kunjungan k \
         JOIN residents r ON r.id = k.warga_id \
         WHERE k.nomor_undian IS NOT NULL AND k.nomor_undian <> '' \
           AND k.status = 'diterima' \
           AND r.is_banned = FALSE \
           AND NOT EXISTS (SELECT 1 FROM undian_pemenang u WHERE u.kunjungan_id = k.id) \
         ORDER BY random() \
         LIMIT 1",
    )
    .fetch_optional(&state.db)
    .await
    .map_err(|e| {
        error!("admin undian draw query error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal mengocok undian")
    })?;

    let row = row.ok_or_else(|| {
        api_error(
            StatusCode::BAD_REQUEST,
            "Tidak ada peserta undian yang tersisa untuk dikocok",
        )
    })?;

    let winner_id = Uuid::new_v4();
    let kunjungan_id: Uuid = row.get("kunjungan_id");
    let warga_id: Uuid = row.get("warga_id");
    let nomor_undian: String = row.get("nomor_undian");
    let nama_enc: Vec<u8> = row.get("nama_enc");
    let nik_enc: Option<Vec<u8>> = row.get("nik_enc");
    let nama = decrypt_aes_gcm(&nama_enc, &state.enc_key)
        .ok()
        .and_then(|b| String::from_utf8(b).ok())
        .unwrap_or_default();
    let nik = nik_enc
        .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
        .and_then(|b| String::from_utf8(b).ok())
        .unwrap_or_default();
    let drawn_at = Utc::now();

    sqlx::query(
        "INSERT INTO undian_pemenang (id, kunjungan_id, warga_id, nomor_undian, hadiah, drawn_by, drawn_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(winner_id)
    .bind(kunjungan_id)
    .bind(warga_id)
    .bind(&nomor_undian)
    .bind(&hadiah)
    .bind(&session.username)
    .bind(drawn_at)
    .execute(&state.db)
    .await
    .map_err(|e| {
        error!("admin undian draw insert error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menyimpan pemenang undian")
    })?;

    write_audit_log(
        &state.db,
        &session,
        "UNDIAN_DRAW",
        "undian",
        &winner_id.to_string(),
        Some(format!(
            "Pemenang nomor {nomor_undian} ({nama}){}",
            hadiah.as_deref().map(|h| format!(" - Hadiah: {h}")).unwrap_or_default()
        )),
    )
    .await;

    emit_event(&state, "undian_drawn");

    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({
            "id": winner_id,
            "kunjungan_id": kunjungan_id,
            "warga_id": warga_id,
            "nama": nama,
            "nik": nik,
            "nomor_undian": nomor_undian,
            "hadiah": hadiah,
            "drawn_by": session.username,
            "drawn_at": drawn_at,
        })),
    ))
}

pub(crate) async fn admin_undian_delete_winner(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_admin(&state, &headers).await?;

    let row = sqlx::query("DELETE FROM undian_pemenang WHERE id = $1 RETURNING nomor_undian")
        .bind(id)
        .fetch_optional(&state.db)
        .await
        .map_err(|e| {
            error!("admin undian delete winner error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menghapus pemenang undian")
        })?;

    let row = row.ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Data pemenang tidak ditemukan"))?;
    let nomor_undian: String = row.get("nomor_undian");

    write_audit_log(
        &state.db,
        &session,
        "UNDIAN_DELETE_WINNER",
        "undian",
        &id.to_string(),
        Some(format!("Hapus pemenang nomor {nomor_undian}")),
    )
    .await;

    emit_event(&state, "undian_updated");

    Ok(Json(serde_json::json!({ "ok": true, "id": id })))
}

pub(crate) async fn admin_undian_reset(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_admin(&state, &headers).await?;

    let res = sqlx::query("DELETE FROM undian_pemenang")
        .execute(&state.db)
        .await
        .map_err(|e| {
            error!("admin undian reset error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal mereset pemenang undian")
        })?;

    write_audit_log(
        &state.db,
        &session,
        "UNDIAN_RESET",
        "undian",
        "all",
        Some(format!("Reset {} pemenang undian", res.rows_affected())),
    )
    .await;

    emit_event(&state, "undian_reset");

    Ok(Json(serde_json::json!({
        "ok": true,
        "deleted": res.rows_affected(),
    })))
}

// --- Booth & Admin: Manual Golden Ticket Checklist ---

#[derive(Deserialize)]
pub(crate) struct SetGoldenTicketReq {
    #[serde(alias = "is_golden_ticket")]
    golden_ticket: bool,
}

fn golden_audit_action(enabled: bool) -> &'static str {
    if enabled {
        "GOLDEN_TICKET_GRANT"
    } else {
        "GOLDEN_TICKET_REVOKE"
    }
}

fn effective_booth_name(session: &crate::PetugasSession) -> String {
    session
        .booth_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| {
            if session.role == "admin" {
                "Admin".to_string()
            } else {
                session.nama.clone()
            }
        })
}

/// Strictly isolated read-only lookup for `booth` (and `admin`).
/// Never returns raw NIK, KTP photo, ban status, or admin-only fields.
/// Safe when `face_embedding` is NULL (e.g. child registrations).
pub(crate) async fn booth_lookup_warga(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(key_raw): Path<String>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_booth(&state, &headers).await?;
    let key = key_raw.trim();
    if key.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "Kode QR wajib diisi"));
    }

    let is_nik = key.len() == 16 && key.bytes().all(|b| b.is_ascii_digit());
    let row = if let Ok(uuid_val) = Uuid::parse_str(key) {
        sqlx::query(
            "SELECT id, kind, qr_expires_at, age_years, guardian_name_enc, nama_enc, payload_enc, face_enc, face_thumb_enc, \
                    golden_ticket, golden_ticket_at, golden_ticket_by, \
                    golden_ticket_by_id, golden_ticket_by_name, golden_ticket_by_role, golden_ticket_booth_name, \
                    created_at \
             FROM residents WHERE id = $1 OR qr_token = $2",
        )
        .bind(uuid_val)
        .bind(key)
        .fetch_optional(&state.db)
        .await
    } else if is_nik {
        let nik_hash = hash_nik(key, &state.pepper)
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memproses pencarian"))?;
        sqlx::query(
            "SELECT id, kind, qr_expires_at, age_years, guardian_name_enc, nama_enc, payload_enc, face_enc, face_thumb_enc, \
                    golden_ticket, golden_ticket_at, golden_ticket_by, \
                    golden_ticket_by_id, golden_ticket_by_name, golden_ticket_by_role, golden_ticket_booth_name, \
                    created_at \
             FROM residents WHERE nik_hash = $1 ORDER BY created_at DESC LIMIT 1",
        )
        .bind(&nik_hash)
        .fetch_optional(&state.db)
        .await
    } else {
        sqlx::query(
            "SELECT id, kind, qr_expires_at, age_years, guardian_name_enc, nama_enc, payload_enc, face_enc, face_thumb_enc, \
                    golden_ticket, golden_ticket_at, golden_ticket_by, \
                    golden_ticket_by_id, golden_ticket_by_name, golden_ticket_by_role, golden_ticket_booth_name, \
                    created_at \
             FROM residents WHERE qr_token = $1",
        )
        .bind(key)
        .fetch_optional(&state.db)
        .await
    }
    .map_err(|e| {
        error!("booth lookup db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal mencari data warga")
    })?;

    let row = row.ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Tiket QR warga tidak ditemukan"))?;

    let warga_id: Uuid = row.get("id");
    let kind: String = row.get("kind");
    let qr_expires_at: Option<DateTime<Utc>> = row.get("qr_expires_at");
    if is_qr_expired(qr_expires_at) {
        return Err(qr_expired_error());
    }
    let age_years: Option<i16> = row.get("age_years");
    let guardian_name_enc: Option<Vec<u8>> = row.get("guardian_name_enc");
    let nama_enc: Vec<u8> = row.get("nama_enc");
    let payload_enc: Vec<u8> = row.get("payload_enc");
    let face_enc: Option<Vec<u8>> = row.get("face_enc");
    let face_thumb_enc: Option<Vec<u8>> = row.get("face_thumb_enc");
    let golden_ticket: bool = row.get("golden_ticket");
    let golden_ticket_at: Option<DateTime<Utc>> = row.get("golden_ticket_at");
    let golden_ticket_by: Option<String> = row.get("golden_ticket_by");
    let golden_ticket_by_id: Option<Uuid> = row.get("golden_ticket_by_id");
    let golden_ticket_by_name: Option<String> = row.get("golden_ticket_by_name");
    let golden_ticket_by_role: Option<String> = row.get("golden_ticket_by_role");
    let golden_ticket_booth_name: Option<String> = row.get("golden_ticket_booth_name");
    let created_at: DateTime<Utc> = row.get("created_at");

    let guardian_name: Option<String> = guardian_name_enc
        .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
        .and_then(|b| String::from_utf8(b).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let nama = decrypt_aes_gcm(&nama_enc, &state.enc_key)
        .ok()
        .and_then(|b| String::from_utf8(b).ok())
        .unwrap_or_default();

    let extra: serde_json::Value = decrypt_aes_gcm(&payload_enc, &state.enc_key)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_else(|| serde_json::json!({}));

    let alamat = extra
        .get("alamat")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let rt_rw = extra
        .get("rt_rw")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let alamat_ringkas: Option<String> = match (alamat, rt_rw) {
        (Some(a), Some(r)) => Some(format!("{a}, RT/RW {r}")),
        (Some(a), None) => Some(a.to_string()),
        (None, Some(r)) => Some(format!("RT/RW {r}")),
        (None, None) => None,
    };

    let foto_wajah: Option<String> = face_enc
        .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
        .and_then(|b| String::from_utf8(b).ok());
    let thumbnail_url: Option<String> = face_thumb_enc
        .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
        .and_then(|b| String::from_utf8(b).ok());

    // Fetch latest Nomor Undian from `kunjungan.nomor_undian` (status = 'diterima')
    let undian_row = sqlx::query(
        "SELECT nomor_undian, waktu_masuk \
         FROM kunjungan \
         WHERE warga_id = $1 AND status = 'diterima' AND nomor_undian IS NOT NULL AND nomor_undian <> '' \
         ORDER BY waktu_masuk DESC \
         LIMIT 1",
    )
    .bind(warga_id)
    .fetch_optional(&state.db)
    .await
    .map_err(|e| {
        error!("booth lookup undian db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal membaca nomor undian")
    })?;

    let (nomor_undian, undian_checkin_at): (Option<String>, Option<DateTime<Utc>>) = match undian_row {
        Some(r) => (r.get("nomor_undian"), r.get("waktu_masuk")),
        None => (None, None),
    };

    // Fetch last check-in timestamp even if no nomor_undian was recorded
    let last_checkin_at: Option<DateTime<Utc>> = match undian_checkin_at {
        Some(ts) => Some(ts),
        None => sqlx::query_scalar(
            "SELECT waktu_masuk FROM kunjungan WHERE warga_id = $1 AND status = 'diterima' ORDER BY waktu_masuk DESC LIMIT 1",
        )
        .bind(warga_id)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten(),
    };

    Ok(Json(serde_json::json!({
        "id": warga_id,
        "kind": kind,
        "age_years": age_years,
        "guardian_name": guardian_name,
        "created_at": created_at,
        "nama": nama,
        "alamat_ringkas": alamat_ringkas,
        "rt_rw": rt_rw,
        "foto_wajah": foto_wajah,
        "thumbnail_url": thumbnail_url,
        "nomor_undian": nomor_undian,
        "last_checkin_at": last_checkin_at,
        "is_golden_ticket": golden_ticket,
        "golden_ticket": golden_ticket,
        "golden_ticket_at": golden_ticket_at,
        "golden_ticket_by": golden_ticket_by,
        "golden_ticket_by_id": golden_ticket_by_id,
        "golden_ticket_by_name": golden_ticket_by_name,
        "golden_ticket_by_role": golden_ticket_by_role,
        "golden_ticket_booth_name": golden_ticket_booth_name,
    })))
}

/// Strictly isolated Golden Ticket update for `booth` (and `admin`).
/// Server automatically fills attribution from session and writes Audit Log.
/// Blocks accidental overwrites by another booth/user with 409 Conflict.
pub(crate) async fn booth_set_golden_ticket(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<SetGoldenTicketReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_booth(&state, &headers).await?;

    let existing = sqlx::query(
        "SELECT golden_ticket, golden_ticket_by_id, golden_ticket_by_name, \
                golden_ticket_by_role, golden_ticket_booth_name, golden_ticket_at \
         FROM residents WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await
    .map_err(|e| {
        error!("booth golden fetch db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal membaca status Golden Ticket")
    })?;

    let Some(existing) = existing else {
        return Err(api_error(StatusCode::NOT_FOUND, "Warga tidak ditemukan"));
    };

    let current_golden: bool = existing.get("golden_ticket");
    let current_by_name: Option<String> = existing.get("golden_ticket_by_name");
    let current_booth_name: Option<String> = existing.get("golden_ticket_booth_name");

    if session.role == "booth" {
        if !body.golden_ticket {
            return Err(api_error(
                StatusCode::FORBIDDEN,
                "Pencabutan Golden Ticket hanya dapat dilakukan oleh Admin.",
            ));
        }
        if current_golden {
            let who = current_by_name.unwrap_or_else(|| "petugas/admin lain".to_string());
            let where_booth = current_booth_name
                .map(|b| format!(" ({b})"))
                .unwrap_or_default();
            return Err(api_error_coded(
                StatusCode::CONFLICT,
                "GOLDEN_TICKET_ALREADY_GRANTED",
                format!("Sudah dapat Golden Ticket dari {who}{where_booth}."),
            ));
        }
    }

    let booth_name = effective_booth_name(&session);
    let row = if body.golden_ticket {
        sqlx::query(
            "UPDATE residents \
             SET golden_ticket = TRUE, \
                 golden_ticket_at = NOW(), \
                 golden_ticket_by = $1, \
                 golden_ticket_by_id = $2, \
                 golden_ticket_by_name = $3, \
                 golden_ticket_by_role = $4, \
                 golden_ticket_booth_name = $5 \
             WHERE id = $6 \
             RETURNING id, golden_ticket, golden_ticket_at, golden_ticket_by, \
                       golden_ticket_by_id, golden_ticket_by_name, golden_ticket_by_role, golden_ticket_booth_name",
        )
        .bind(&session.username)
        .bind(session.id)
        .bind(&session.nama)
        .bind(&session.role)
        .bind(&booth_name)
        .bind(id)
        .fetch_optional(&state.db)
        .await
    } else {
        sqlx::query(
            "UPDATE residents \
             SET golden_ticket = FALSE, \
                 golden_ticket_at = NULL, \
                 golden_ticket_by = NULL, \
                 golden_ticket_by_id = NULL, \
                 golden_ticket_by_name = NULL, \
                 golden_ticket_by_role = NULL, \
                 golden_ticket_booth_name = NULL \
             WHERE id = $1 \
             RETURNING id, golden_ticket, golden_ticket_at, golden_ticket_by, \
                       golden_ticket_by_id, golden_ticket_by_name, golden_ticket_by_role, golden_ticket_booth_name",
        )
        .bind(id)
        .fetch_optional(&state.db)
        .await
    }
    .map_err(|e| {
        error!("booth set golden ticket db error: {}", e);
        api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Gagal memperbarui status Golden Ticket",
        )
    })?;

    let Some(row) = row else {
        return Err(api_error(StatusCode::NOT_FOUND, "Warga tidak ditemukan"));
    };

    let golden_ticket: bool = row.get("golden_ticket");
    let golden_ticket_at: Option<DateTime<Utc>> = row.get("golden_ticket_at");
    let golden_ticket_by: Option<String> = row.get("golden_ticket_by");
    let golden_ticket_by_id: Option<Uuid> = row.get("golden_ticket_by_id");
    let golden_ticket_by_name: Option<String> = row.get("golden_ticket_by_name");
    let golden_ticket_by_role: Option<String> = row.get("golden_ticket_by_role");
    let golden_ticket_booth_name: Option<String> = row.get("golden_ticket_booth_name");

    write_audit_log(
        &state.db,
        &session,
        golden_audit_action(golden_ticket),
        "warga",
        &id.to_string(),
        Some(format!(
            "golden_ticket={golden_ticket}; by_name={}; by_role={}; booth_name={booth_name}",
            session.nama, session.role
        )),
    )
    .await;

    emit_event(&state, "golden_ticket_updated");

    Ok(Json(serde_json::json!({
        "ok": true,
        "id": id,
        "is_golden_ticket": golden_ticket,
        "golden_ticket": golden_ticket,
        "golden_ticket_at": golden_ticket_at,
        "golden_ticket_by": golden_ticket_by,
        "golden_ticket_by_id": golden_ticket_by_id,
        "golden_ticket_by_name": golden_ticket_by_name,
        "golden_ticket_by_role": golden_ticket_by_role,
        "golden_ticket_booth_name": golden_ticket_booth_name,
    })))
}

pub(crate) async fn admin_set_golden_ticket(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<SetGoldenTicketReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_admin(&state, &headers).await?;
    let booth_name = effective_booth_name(&session);

    let row = if body.golden_ticket {
        sqlx::query(
            "UPDATE residents \
             SET golden_ticket = TRUE, \
                 golden_ticket_at = NOW(), \
                 golden_ticket_by = $1, \
                 golden_ticket_by_id = $2, \
                 golden_ticket_by_name = $3, \
                 golden_ticket_by_role = $4, \
                 golden_ticket_booth_name = $5 \
             WHERE id = $6 \
             RETURNING id, golden_ticket, golden_ticket_at, golden_ticket_by, \
                       golden_ticket_by_id, golden_ticket_by_name, golden_ticket_by_role, golden_ticket_booth_name",
        )
        .bind(&session.username)
        .bind(session.id)
        .bind(&session.nama)
        .bind(&session.role)
        .bind(&booth_name)
        .bind(id)
        .fetch_optional(&state.db)
        .await
    } else {
        sqlx::query(
            "UPDATE residents \
             SET golden_ticket = FALSE, \
                 golden_ticket_at = NULL, \
                 golden_ticket_by = NULL, \
                 golden_ticket_by_id = NULL, \
                 golden_ticket_by_name = NULL, \
                 golden_ticket_by_role = NULL, \
                 golden_ticket_booth_name = NULL \
             WHERE id = $1 \
             RETURNING id, golden_ticket, golden_ticket_at, golden_ticket_by, \
                       golden_ticket_by_id, golden_ticket_by_name, golden_ticket_by_role, golden_ticket_booth_name",
        )
        .bind(id)
        .fetch_optional(&state.db)
        .await
    }
    .map_err(|e| {
        error!("admin set golden ticket db error: {}", e);
        api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Gagal memperbarui status Golden Ticket",
        )
    })?;

    let Some(row) = row else {
        return Err(api_error(StatusCode::NOT_FOUND, "Warga tidak ditemukan"));
    };

    let golden_ticket: bool = row.get("golden_ticket");
    let golden_ticket_at: Option<DateTime<Utc>> = row.get("golden_ticket_at");
    let golden_ticket_by: Option<String> = row.get("golden_ticket_by");
    let golden_ticket_by_id: Option<Uuid> = row.get("golden_ticket_by_id");
    let golden_ticket_by_name: Option<String> = row.get("golden_ticket_by_name");
    let golden_ticket_by_role: Option<String> = row.get("golden_ticket_by_role");
    let golden_ticket_booth_name: Option<String> = row.get("golden_ticket_booth_name");

    write_audit_log(
        &state.db,
        &session,
        golden_audit_action(golden_ticket),
        "warga",
        &id.to_string(),
        Some(format!(
            "golden_ticket={golden_ticket}; by_name={}; by_role={}; booth_name={booth_name}",
            session.nama, session.role
        )),
    )
    .await;

    emit_event(&state, "golden_ticket_updated");

    Ok(Json(serde_json::json!({
        "ok": true,
        "id": id,
        "is_golden_ticket": golden_ticket,
        "golden_ticket": golden_ticket,
        "golden_ticket_at": golden_ticket_at,
        "golden_ticket_by": golden_ticket_by,
        "golden_ticket_by_id": golden_ticket_by_id,
        "golden_ticket_by_name": golden_ticket_by_name,
        "golden_ticket_by_role": golden_ticket_by_role,
        "golden_ticket_booth_name": golden_ticket_booth_name,
    })))
}

pub(crate) async fn admin_golden_overview(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_admin(&state, &headers).await?;

    let rows = sqlx::query(
        "SELECT id, kind, age_years, qr_token, nik_enc, nama_enc, \
                golden_ticket, golden_ticket_at, golden_ticket_by, \
                golden_ticket_by_id, golden_ticket_by_name, golden_ticket_by_role, golden_ticket_booth_name \
         FROM residents \
         WHERE golden_ticket = TRUE \
         ORDER BY golden_ticket_at DESC NULLS LAST",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| {
        error!("admin golden overview db error: {}", e);
        api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Gagal memuat daftar penerima Golden Ticket",
        )
    })?;

    let mut total_dewasa: i64 = 0;
    let mut total_anak: i64 = 0;
    let mut items = Vec::with_capacity(rows.len());

    for r in rows {
        let id: Uuid = r.get("id");
        let kind: String = r.get("kind");
        if kind == "anak" {
            total_anak += 1;
        } else {
            total_dewasa += 1;
        }
        let age_years: Option<i16> = r.get("age_years");
        let qr_token: Option<String> = r.get("qr_token");
        let nik_enc: Option<Vec<u8>> = r.get("nik_enc");
        let nama_enc: Vec<u8> = r.get("nama_enc");
        let nik = nik_enc
            .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
            .and_then(|b| String::from_utf8(b).ok())
            .unwrap_or_default();
        let nama = decrypt_aes_gcm(&nama_enc, &state.enc_key)
            .ok()
            .and_then(|b| String::from_utf8(b).ok())
            .unwrap_or_default();
        let golden_ticket_at: Option<DateTime<Utc>> = r.get("golden_ticket_at");
        let golden_ticket_by: Option<String> = r.get("golden_ticket_by");
        let golden_ticket_by_id: Option<Uuid> = r.get("golden_ticket_by_id");
        let golden_ticket_by_name: Option<String> = r.get("golden_ticket_by_name");
        let golden_ticket_by_role: Option<String> = r.get("golden_ticket_by_role");
        let golden_ticket_booth_name: Option<String> = r.get("golden_ticket_booth_name");

        items.push(serde_json::json!({
            "id": id,
            "kind": kind,
            "age_years": age_years,
            "qr_token": qr_token,
            "nik": nik,
            "nama": nama,
            "golden_ticket": true,
            "golden_ticket_at": golden_ticket_at,
            "golden_ticket_by": golden_ticket_by,
            "golden_ticket_by_id": golden_ticket_by_id,
            "golden_ticket_by_name": golden_ticket_by_name,
            "golden_ticket_by_role": golden_ticket_by_role,
            "golden_ticket_booth_name": golden_ticket_booth_name,
        }));
    }

    let total_golden = total_dewasa + total_anak;

    Ok(Json(serde_json::json!({
        "total_golden": total_golden,
        "total_dewasa": total_dewasa,
        "total_anak": total_anak,
        "items": items,
    })))
}

fn is_raw_coord_label(label: &str) -> bool {
    let trimmed = label.trim();
    if trimmed.is_empty() {
        return true;
    }
    let parts: Vec<&str> = trimmed.split(',').collect();
    if parts.len() != 2 {
        return false;
    }
    parts[0].trim().parse::<f64>().is_ok() && parts[1].trim().parse::<f64>().is_ok()
}

const DEFAULT_EVENT_NAME: &str = "Lapangan Bola Kp Tengah";
const DEFAULT_EVENT_LAT: f64 = -6.2887145;
const DEFAULT_EVENT_LNG: f64 = 106.8555204;
const DEFAULT_EVENT_ADDRESS: &str =
    "Jl. Batu Alam Jaya No.35, RT.7/RW.3, Batu Ampar, Kec. Kramat Jati, Jakarta Timur 13520";

fn haversine_meters(lat1: f64, lng1: f64, lat2: f64, lng2: f64) -> i64 {
    let earth_radius_m = 6_371_000.0_f64;
    let d_lat = (lat2 - lat1).to_radians();
    let d_lng = (lng2 - lng1).to_radians();
    let a = (d_lat / 2.0).sin().powi(2)
        + lat1.to_radians().cos() * lat2.to_radians().cos() * (d_lng / 2.0).sin().powi(2);
    let c = 2.0 * a.sqrt().atan2((1.0 - a).sqrt());
    (earth_radius_m * c).round() as i64
}

fn format_distance_label(meters: i64) -> String {
    if meters < 1000 {
        format!("{meters} m")
    } else {
        format!("{:.1} km", (meters as f64) / 1000.0)
    }
}

pub(crate) async fn admin_location_analytics(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_admin(&state, &headers).await?;

    let venue_name = std::env::var("EVENT_LOCATION_NAME")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_EVENT_NAME.to_string());
    let venue_lat = std::env::var("EVENT_LAT")
        .ok()
        .and_then(|v| v.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite() && (-90.0..=90.0).contains(v))
        .unwrap_or(DEFAULT_EVENT_LAT);
    let venue_lng = std::env::var("EVENT_LNG")
        .ok()
        .and_then(|v| v.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite() && (-180.0..=180.0).contains(v))
        .unwrap_or(DEFAULT_EVENT_LNG);
    let venue_address = std::env::var("EVENT_LOCATION_ADDRESS")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_EVENT_ADDRESS.to_string());

    let rows = sqlx::query(
        "SELECT id, kind, reg_latitude, reg_longitude, reg_location_label FROM residents",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| {
        error!("location analytics query error: {}", e);
        api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Gagal memuat analisa lokasi warga",
        )
    })?;

    use std::collections::HashMap;
    // (count, sum_lat, sum_lng, sum_dist_m)
    let mut dewasa_areas: HashMap<String, (usize, f64, f64, i64)> = HashMap::new();
    let mut anak_areas: HashMap<String, (usize, f64, f64, i64)> = HashMap::new();
    let mut dewasa_dists: Vec<i64> = Vec::new();
    let mut anak_dists: Vec<i64> = Vec::new();
    let mut dewasa_with_geo: usize = 0;
    let mut dewasa_without_geo: usize = 0;
    let mut anak_with_geo: usize = 0;
    let mut anak_without_geo: usize = 0;

    // Group uncached coordinates and ALL coordinates by rounded ~1.1km grid cell
    let mut uncached_map: HashMap<String, (f64, f64, Vec<Uuid>)> = HashMap::new();
    let mut all_map: HashMap<String, (f64, f64, Vec<Uuid>)> = HashMap::new();

    for r in rows {
        let id: Uuid = r.get("id");
        let kind: String = r.get("kind");
        let lat: Option<f64> = r.get("reg_latitude");
        let lng: Option<f64> = r.get("reg_longitude");
        let label_opt: Option<String> = r.get("reg_location_label");
        let is_anak = kind == "anak";

        if let (Some(la), Some(lo)) = (lat, lng) {
            let dist_m = haversine_meters(la, lo, venue_lat, venue_lng);
            if is_anak {
                anak_with_geo += 1;
                anak_dists.push(dist_m);
            } else {
                dewasa_with_geo += 1;
                dewasa_dists.push(dist_m);
            }
            let g_lat = (la * 100.0).round() / 100.0;
            let g_lng = (lo * 100.0).round() / 100.0;
            let key = format!("{g_lat:.2},{g_lng:.2}");
            all_map
                .entry(key.clone())
                .or_insert_with(|| (la, lo, Vec::new()))
                .2
                .push(id);
            let raw_label = label_opt.unwrap_or_default();
            let area_label = if is_raw_coord_label(&raw_label) {
                uncached_map
                    .entry(key)
                    .or_insert_with(|| (la, lo, Vec::new()))
                    .2
                    .push(id);
                if raw_label.trim().is_empty() {
                    format!("{g_lat:.2}, {g_lng:.2}")
                } else {
                    raw_label.trim().to_string()
                }
            } else {
                raw_label.trim().to_string()
            };

            let target = if is_anak {
                &mut anak_areas
            } else {
                &mut dewasa_areas
            };
            let entry = target.entry(area_label).or_insert((0, 0.0, 0.0, 0));
            entry.0 += 1;
            entry.1 += la;
            entry.2 += lo;
            entry.3 += dist_m;
        } else if is_anak {
            anak_without_geo += 1;
        } else {
            dewasa_without_geo += 1;
        }
    }

    let build_areas =
        |map: HashMap<String, (usize, f64, f64, i64)>, total_geo: usize| -> Vec<serde_json::Value> {
            let mut list: Vec<(String, usize, f64, f64, i64)> = map
                .into_iter()
                .map(|(area, (count, sum_lat, sum_lng, sum_dist))| {
                    let avg_lat = sum_lat / (count as f64);
                    let avg_lng = sum_lng / (count as f64);
                    let avg_dist = ((sum_dist as f64) / (count as f64)).round() as i64;
                    (area, count, avg_lat, avg_lng, avg_dist)
                })
                .collect();
            list.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.4.cmp(&b.4)));
            list.into_iter()
                .map(|(area, count, avg_lat, avg_lng, distance_meters)| {
                    let percent = if total_geo == 0 {
                        0.0
                    } else {
                        ((count as f64 / total_geo as f64) * 1000.0).round() / 10.0
                    };
                    serde_json::json!({
                        "area": area,
                        "count": count,
                        "percent": percent,
                        "lat": avg_lat,
                        "lng": avg_lng,
                        "distance_meters": distance_meters,
                        "distance_label": format_distance_label(distance_meters),
                    })
                })
                .collect()
        };

    let build_distance_stats = |dists: &[i64]| -> serde_json::Value {
        if dists.is_empty() {
            return serde_json::json!({
                "avg_meters": null,
                "avg_label": "-",
                "min_meters": null,
                "min_label": "-",
                "max_meters": null,
                "max_label": "-",
                "radius_buckets": {
                    "lt_200": 0,
                    "b_200_500": 0,
                    "b_500_1000": 0,
                    "gt_1000": 0,
                }
            });
        }
        let sum: i64 = dists.iter().sum();
        let avg_m = ((sum as f64) / (dists.len() as f64)).round() as i64;
        let min_m = *dists.iter().min().unwrap_or(&0);
        let max_m = *dists.iter().max().unwrap_or(&0);
        let mut lt_200 = 0usize;
        let mut b_200_500 = 0usize;
        let mut b_500_1000 = 0usize;
        let mut gt_1000 = 0usize;
        for &d in dists {
            if d < 200 {
                lt_200 += 1;
            } else if d < 500 {
                b_200_500 += 1;
            } else if d <= 1000 {
                b_500_1000 += 1;
            } else {
                gt_1000 += 1;
            }
        }
        serde_json::json!({
            "avg_meters": avg_m,
            "avg_label": format_distance_label(avg_m),
            "min_meters": min_m,
            "min_label": format_distance_label(min_m),
            "max_meters": max_m,
            "max_label": format_distance_label(max_m),
            "radius_buckets": {
                "lt_200": lt_200,
                "b_200_500": b_200_500,
                "b_500_1000": b_500_1000,
                "gt_1000": gt_1000,
            }
        })
    };

    let mut uncached_clusters: Vec<serde_json::Value> = uncached_map
        .into_iter()
        .map(|(grid_key, (lat, lng, ids))| {
            serde_json::json!({
                "grid_key": grid_key,
                "lat": lat,
                "lng": lng,
                "count": ids.len(),
                "ids": ids,
            })
        })
        .collect();
    uncached_clusters.sort_by(|a, b| {
        b["count"]
            .as_u64()
            .unwrap_or(0)
            .cmp(&a["count"].as_u64().unwrap_or(0))
    });

    let mut all_clusters: Vec<serde_json::Value> = all_map
        .into_iter()
        .map(|(grid_key, (lat, lng, ids))| {
            serde_json::json!({
                "grid_key": grid_key,
                "lat": lat,
                "lng": lng,
                "count": ids.len(),
                "ids": ids,
            })
        })
        .collect();
    all_clusters.sort_by(|a, b| {
        b["count"]
            .as_u64()
            .unwrap_or(0)
            .cmp(&a["count"].as_u64().unwrap_or(0))
    });

    Ok(Json(serde_json::json!({
        "generated_at": Utc::now(),
        "venue": {
            "name": venue_name,
            "lat": venue_lat,
            "lng": venue_lng,
            "address": venue_address,
        },
        "summary": {
            "total_warga": dewasa_with_geo + dewasa_without_geo + anak_with_geo + anak_without_geo,
            "total_dewasa": dewasa_with_geo + dewasa_without_geo,
            "total_anak": anak_with_geo + anak_without_geo,
            "total_with_geo": dewasa_with_geo + anak_with_geo,
            "total_without_geo": dewasa_without_geo + anak_without_geo,
            "uncached_clusters_count": uncached_clusters.len(),
            "all_clusters_count": all_clusters.len(),
        },
        "dewasa": {
            "total": dewasa_with_geo + dewasa_without_geo,
            "total_with_geo": dewasa_with_geo,
            "total_without_geo": dewasa_without_geo,
            "distance_stats": build_distance_stats(&dewasa_dists),
            "areas": build_areas(dewasa_areas, dewasa_with_geo),
        },
        "anak": {
            "total": anak_with_geo + anak_without_geo,
            "total_with_geo": anak_with_geo,
            "total_without_geo": anak_without_geo,
            "distance_stats": build_distance_stats(&anak_dists),
            "areas": build_areas(anak_areas, anak_with_geo),
        },
        "uncached_clusters": uncached_clusters,
        "all_clusters": all_clusters,
    })))
}

#[derive(Deserialize)]
pub(crate) struct LocationLabelUpdateItem {
    ids: Vec<Uuid>,
    label: String,
}

#[derive(Deserialize)]
pub(crate) struct CacheLocationLabelsReq {
    updates: Vec<LocationLabelUpdateItem>,
}

pub(crate) async fn admin_cache_location_labels(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CacheLocationLabelsReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_admin(&state, &headers).await?;
    let mut updated_rows: u64 = 0;

    for item in body.updates {
        let label = item.label.trim();
        if label.is_empty() || item.ids.is_empty() {
            continue;
        }
        let res = sqlx::query(
            "UPDATE residents SET reg_location_label = $1 WHERE id = ANY($2)",
        )
        .bind(label)
        .bind(&item.ids)
        .execute(&state.db)
        .await
        .map_err(|e| {
            error!("cache location label error: {}", e);
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Gagal menyimpan cache nama wilayah",
            )
        })?;
        updated_rows += res.rows_affected();
    }

    Ok(Json(serde_json::json!({
        "ok": true,
        "updated": updated_rows,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_golden_audit_action() {
        assert_eq!(golden_audit_action(true), "GOLDEN_TICKET_GRANT");
        assert_eq!(golden_audit_action(false), "GOLDEN_TICKET_REVOKE");
    }

    #[test]
    fn test_mask_name() {
        assert_eq!(mask_name("Budi Santoso"), "B*** S****");
        assert_eq!(mask_name("A"), "A");
    }
}
