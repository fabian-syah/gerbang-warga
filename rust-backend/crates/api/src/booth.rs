use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    Json,
};
use chrono::{DateTime, Utc};
use gerbang_core::crypto::decrypt_aes_gcm;
use redis::AsyncCommands;
use serde::Deserialize;
use sqlx::Row;
use tracing::error;
use uuid::Uuid;

use crate::{
    api_error, api_error_coded, emit_event, require_admin, require_petugas, write_audit_log,
    AppState, ErrorBody, PETUGAS_SESSION_TTL_SECS,
};

fn random_unit_f64() -> f64 {
    let raw = Uuid::new_v4().as_u128();
    let high = (raw >> 75) as u64; // 53 bits of entropy from OS CSPRNG
    (high as f64) / ((1u64 << 53) as f64)
}

fn should_award_golden(prob: f64, roll: f64) -> bool {
    let p = prob.clamp(0.0, 1.0);
    p > 0.0 && roll < p
}

pub(crate) async fn list_active_booths(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_petugas(&state, &headers).await?;
    let rows = sqlx::query(
        "SELECT id, kode, nama, aktif, created_at FROM booths WHERE aktif = TRUE ORDER BY kode ASC",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| {
        error!("list booths db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memuat daftar booth")
    })?;

    let items: Vec<serde_json::Value> = rows
        .into_iter()
        .map(|r| {
            let id: Uuid = r.get("id");
            let kode: String = r.get("kode");
            let nama: String = r.get("nama");
            let aktif: bool = r.get("aktif");
            let created_at: DateTime<Utc> = r.get("created_at");
            serde_json::json!({
                "id": id,
                "kode": kode,
                "nama": nama,
                "aktif": aktif,
                "created_at": created_at,
            })
        })
        .collect();

    Ok(Json(serde_json::json!({ "items": items })))
}

#[derive(Deserialize)]
pub(crate) struct SelectBoothReq {
    booth_id: Uuid,
}

pub(crate) async fn select_petugas_booth(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<SelectBoothReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (token, mut session) = require_petugas(&state, &headers).await?;

    let row = sqlx::query("SELECT id, kode, nama FROM booths WHERE id = $1 AND aktif = TRUE")
        .bind(body.booth_id)
        .fetch_optional(&state.db)
        .await
        .map_err(|e| {
            error!("select booth db error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memilih booth")
        })?;
    let row = row.ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Booth tidak ditemukan atau nonaktif"))?;
    let booth_id: Uuid = row.get("id");
    let booth_kode: String = row.get("kode");
    let booth_nama: String = row.get("nama");

    session.booth_id = Some(booth_id);
    session.booth_nama = Some(format!("{booth_kode} — {booth_nama}"));

    let serialized = serde_json::to_string(&session)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menyimpan sesi booth"))?;
    let mut conn = state
        .redis
        .get_multiplexed_async_connection()
        .await
        .map_err(|_| api_error(StatusCode::SERVICE_UNAVAILABLE, "Redis tidak tersedia"))?;
    let _: () = conn
        .set_ex(format!("petugas:sess:{token}"), serialized, PETUGAS_SESSION_TTL_SECS)
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memperbarui sesi"))?;

    let _ = sqlx::query("UPDATE petugas SET booth_id = $1 WHERE id = $2")
        .bind(booth_id)
        .bind(session.id)
        .execute(&state.db)
        .await;

    Ok(Json(serde_json::json!({
        "ok": true,
        "booth_id": booth_id,
        "booth_nama": session.booth_nama,
    })))
}

#[derive(Deserialize)]
pub(crate) struct BoothTokenReq {
    token: String,
    #[serde(default)]
    booth_id: Option<Uuid>,
}

pub(crate) async fn booth_scan(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<BoothTokenReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_petugas(&state, &headers).await?;
    let qr_token = body.token.trim();
    if qr_token.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "Token QR wajib diisi"));
    }
    let active_booth_id = body.booth_id.or(session.booth_id);

    let mut tx = state.db.begin().await.map_err(|e| {
        error!("booth scan begin tx error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memulai transaksi scan")
    })?;

    let row = sqlx::query(
        "SELECT r.id, r.kind, r.age_years, r.nama_enc, r.face_thumb_enc, r.is_banned, \
                r.golden_status, r.golden_assigned_at, r.golden_redeemed_at, \
                b.nama AS redeemed_booth_nama \
         FROM residents r \
         LEFT JOIN booths b ON b.id = r.golden_redeemed_booth_id \
         WHERE r.qr_token = $1",
    )
    .bind(qr_token)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| {
        error!("booth scan lookup error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal mencari tiket QR")
    })?;

    let row = row.ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Tiket QR tidak ditemukan"))?;

    let resident_id: Uuid = row.get("id");
    let kind: String = row.get("kind");
    let age_years: Option<i16> = row.get("age_years");
    let nama_enc: Vec<u8> = row.get("nama_enc");
    let thumb_enc: Option<Vec<u8>> = row.get("face_thumb_enc");
    let is_banned: bool = row.get("is_banned");
    let mut golden_status: String = row.get("golden_status");
    let golden_redeemed_at: Option<DateTime<Utc>> = row.get("golden_redeemed_at");
    let redeemed_booth_nama: Option<String> = row.get("redeemed_booth_nama");

    let mut assigned_now = false;
    if golden_status == "belum_dicek" {
        if is_banned {
            // Banned residents never win golden ticket
            let upd = sqlx::query(
                "UPDATE residents SET golden_status = 'tidak', golden_assigned_at = NOW() \
                 WHERE id = $1 AND golden_status = 'belum_dicek'",
            )
            .bind(resident_id)
            .execute(&mut *tx)
            .await;
            if upd.is_ok() {
                golden_status = "tidak".to_string();
                assigned_now = true;
            }
        } else {
            let prob_str: Option<String> =
                sqlx::query_scalar("SELECT value FROM settings WHERE key = 'golden_probability'")
                    .fetch_optional(&mut *tx)
                    .await
                    .ok()
                    .flatten();
            let prob: f64 = prob_str
                .as_deref()
                .and_then(|s| s.parse::<f64>().ok())
                .unwrap_or(0.05)
                .clamp(0.0, 1.0);

            let want_golden = should_award_golden(prob, random_unit_f64());
            let mut awarded = false;

            if want_golden {
                // Atomic quota increment inside same transaction
                let inc_res = sqlx::query(
                    "UPDATE settings \
                     SET value = (value::int + 1)::text, updated_at = NOW() \
                     WHERE key = 'golden_given' \
                       AND value::int < COALESCE((SELECT value::int FROM settings WHERE key = 'golden_quota'), 0) \
                     RETURNING value",
                )
                .fetch_optional(&mut *tx)
                .await
                .map_err(|e| {
                    error!("golden quota inc error: {}", e);
                    api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memproses kuota golden")
                })?;

                if inc_res.is_some() {
                    let upd = sqlx::query(
                        "UPDATE residents SET golden_status = 'golden', golden_assigned_at = NOW() \
                         WHERE id = $1 AND golden_status = 'belum_dicek' \
                         RETURNING golden_status",
                    )
                    .bind(resident_id)
                    .fetch_optional(&mut *tx)
                    .await
                    .map_err(|e| {
                        error!("golden resident update error: {}", e);
                        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menyimpan status golden")
                    })?;
                    if upd.is_some() {
                        golden_status = "golden".to_string();
                        awarded = true;
                        assigned_now = true;
                    } else {
                        // Roll back quota increment via returning existing status
                        let _ = sqlx::query(
                            "UPDATE settings SET value = GREATEST(value::int - 1, 0)::text, updated_at = NOW() \
                             WHERE key = 'golden_given'",
                        )
                        .execute(&mut *tx)
                        .await;
                    }
                }
            }

            if !awarded && !assigned_now {
                let upd = sqlx::query(
                    "UPDATE residents SET golden_status = 'tidak', golden_assigned_at = NOW() \
                     WHERE id = $1 AND golden_status = 'belum_dicek' \
                     RETURNING golden_status",
                )
                .bind(resident_id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|e| {
                    error!("golden tidak update error: {}", e);
                    api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menyimpan status tiket")
                })?;
                if upd.is_some() {
                    golden_status = "tidak".to_string();
                    assigned_now = true;
                } else {
                    // Concurrent scan won the race — re-read idempotent result
                    if let Ok(curr) = sqlx::query_scalar::<_, String>(
                        "SELECT golden_status FROM residents WHERE id = $1",
                    )
                    .bind(resident_id)
                    .fetch_one(&mut *tx)
                    .await
                    {
                        golden_status = curr;
                    }
                }
            }
        }
    }

    let scan_result = if golden_status == "golden" && golden_redeemed_at.is_some() {
        "redeemed"
    } else {
        golden_status.as_str()
    };

    let _ = sqlx::query(
        "INSERT INTO booth_scans (id, resident_id, booth_id, petugas_id, result, at) \
         VALUES ($1, $2, $3, $4, $5, NOW())",
    )
    .bind(Uuid::new_v4())
    .bind(resident_id)
    .bind(active_booth_id)
    .bind(session.id)
    .bind(scan_result)
    .execute(&mut *tx)
    .await;

    tx.commit().await.map_err(|e| {
        error!("booth scan commit error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menyelesaikan scan booth")
    })?;

    if assigned_now {
        emit_event(&state, "golden_updated");
    }

    let nama = decrypt_aes_gcm(&nama_enc, &state.enc_key)
        .ok()
        .and_then(|b| String::from_utf8(b).ok())
        .unwrap_or_default();
    let thumbnail_url = thumb_enc
        .and_then(|ct| decrypt_aes_gcm(&ct, &state.enc_key).ok())
        .and_then(|b| String::from_utf8(b).ok());

    Ok(Json(serde_json::json!({
        "id": resident_id,
        "qr_token": qr_token,
        "nama": nama,
        "kind": kind,
        "usia": age_years,
        "thumbnail_url": thumbnail_url,
        "is_banned": is_banned,
        "golden_status": golden_status,
        "redeemed": golden_redeemed_at.is_some(),
        "redeemed_at": golden_redeemed_at,
        "redeemed_booth": redeemed_booth_nama,
    })))
}

pub(crate) async fn booth_redeem(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<BoothTokenReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_petugas(&state, &headers).await?;
    let qr_token = body.token.trim();
    if qr_token.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "Token QR wajib diisi"));
    }
    let active_booth_id = body.booth_id.or(session.booth_id);

    let updated = sqlx::query(
        "UPDATE residents \
         SET golden_redeemed_at = NOW(), \
             golden_redeemed_booth_id = $1, \
             golden_redeemed_by = $2 \
         WHERE qr_token = $3 \
           AND golden_status = 'golden' \
           AND golden_redeemed_at IS NULL \
         RETURNING id, golden_redeemed_at",
    )
    .bind(active_booth_id)
    .bind(session.id)
    .bind(qr_token)
    .fetch_optional(&state.db)
    .await
    .map_err(|e| {
        error!("booth redeem db error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menukar hadiah golden ticket")
    })?;

    let Some(row) = updated else {
        return Err(api_error_coded(
            StatusCode::CONFLICT,
            "GOLDEN_ALREADY_REDEEMED",
            "Tiket golden ini sudah ditukar atau tidak valid.",
        ));
    };

    let resident_id: Uuid = row.get("id");
    let redeemed_at: DateTime<Utc> = row.get("golden_redeemed_at");

    let _ = sqlx::query(
        "INSERT INTO booth_scans (id, resident_id, booth_id, petugas_id, result, at) \
         VALUES ($1, $2, $3, $4, 'redeemed_now', NOW())",
    )
    .bind(Uuid::new_v4())
    .bind(resident_id)
    .bind(active_booth_id)
    .bind(session.id)
    .execute(&state.db)
    .await;

    emit_event(&state, "golden_updated");

    Ok(Json(serde_json::json!({
        "ok": true,
        "id": resident_id,
        "redeemed": true,
        "redeemed_at": redeemed_at,
        "redeemed_booth": session.booth_nama,
    })))
}

// --- Admin Golden Ticket & Booth Management ---

pub(crate) async fn admin_golden_overview(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_admin(&state, &headers).await?;

    let prob: f64 = sqlx::query_scalar::<_, String>(
        "SELECT value FROM settings WHERE key = 'golden_probability'",
    )
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten()
    .and_then(|s| s.parse().ok())
    .unwrap_or(0.05);

    let quota: i64 =
        sqlx::query_scalar::<_, String>("SELECT value FROM settings WHERE key = 'golden_quota'")
            .fetch_optional(&state.db)
            .await
            .ok()
            .flatten()
            .and_then(|s| s.parse().ok())
            .unwrap_or(100);

    let given: i64 =
        sqlx::query_scalar::<_, String>("SELECT value FROM settings WHERE key = 'golden_given'")
            .fetch_optional(&state.db)
            .await
            .ok()
            .flatten()
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);

    let redeemed: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM residents WHERE golden_status = 'golden' AND golden_redeemed_at IS NOT NULL",
    )
    .fetch_one(&state.db)
    .await
    .unwrap_or(0);

    let rows = sqlx::query(
        "SELECT r.id, r.kind, r.age_years, r.qr_token, r.nama_enc, r.golden_status, \
                r.golden_assigned_at, r.golden_redeemed_at, b.nama AS redeemed_booth_nama \
         FROM residents r \
         LEFT JOIN booths b ON b.id = r.golden_redeemed_booth_id \
         WHERE r.golden_status = 'golden' \
         ORDER BY r.golden_assigned_at DESC NULLS LAST \
         LIMIT 200",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| {
        error!("admin golden list error: {}", e);
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memuat daftar golden ticket")
    })?;

    let items: Vec<serde_json::Value> = rows
        .into_iter()
        .map(|r| {
            let id: Uuid = r.get("id");
            let kind: String = r.get("kind");
            let age_years: Option<i16> = r.get("age_years");
            let qr_token: Option<String> = r.get("qr_token");
            let nama_enc: Vec<u8> = r.get("nama_enc");
            let nama = decrypt_aes_gcm(&nama_enc, &state.enc_key)
                .ok()
                .and_then(|b| String::from_utf8(b).ok())
                .unwrap_or_default();
            let golden_status: String = r.get("golden_status");
            let assigned_at: Option<DateTime<Utc>> = r.get("golden_assigned_at");
            let redeemed_at: Option<DateTime<Utc>> = r.get("golden_redeemed_at");
            let redeemed_booth: Option<String> = r.get("redeemed_booth_nama");
            serde_json::json!({
                "id": id,
                "kind": kind,
                "age_years": age_years,
                "qr_token": qr_token,
                "nama": nama,
                "golden_status": golden_status,
                "assigned_at": assigned_at,
                "redeemed_at": redeemed_at,
                "redeemed_booth": redeemed_booth,
            })
        })
        .collect();

    Ok(Json(serde_json::json!({
        "golden_probability": prob,
        "golden_quota": quota,
        "golden_given": given,
        "golden_redeemed": redeemed,
        "golden_remaining": (quota - given).max(0),
        "items": items,
    })))
}

#[derive(Deserialize)]
pub(crate) struct UpdateGoldenSettingsReq {
    golden_probability: f64,
    golden_quota: i64,
}

pub(crate) async fn admin_golden_update_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<UpdateGoldenSettingsReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_admin(&state, &headers).await?;
    if !(0.0..=1.0).contains(&body.golden_probability) {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Peluang golden harus antara 0 dan 1",
        ));
    }
    if body.golden_quota < 0 {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Kuota golden tidak boleh negatif",
        ));
    }

    sqlx::query(
        "INSERT INTO settings (key, value, updated_at) VALUES ('golden_probability', $1, NOW()) \
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()",
    )
    .bind(body.golden_probability.to_string())
    .execute(&state.db)
    .await
    .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menyimpan peluang"))?;

    sqlx::query(
        "INSERT INTO settings (key, value, updated_at) VALUES ('golden_quota', $1, NOW()) \
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()",
    )
    .bind(body.golden_quota.to_string())
    .execute(&state.db)
    .await
    .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menyimpan kuota"))?;

    write_audit_log(
        &state.db,
        &session,
        "GOLDEN_SETTINGS_UPDATE",
        "settings",
        "golden",
        Some(format!(
            "prob={}, quota={}",
            body.golden_probability, body.golden_quota
        )),
    )
    .await;

    emit_event(&state, "golden_updated");

    Ok(Json(serde_json::json!({
        "ok": true,
        "golden_probability": body.golden_probability,
        "golden_quota": body.golden_quota,
    })))
}

#[derive(Deserialize)]
pub(crate) struct ManualGoldenReq {
    action: String, // "grant" | "revoke"
}

pub(crate) async fn admin_golden_set_manual(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<ManualGoldenReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_admin(&state, &headers).await?;
    let action = body.action.trim().to_lowercase();
    if action != "grant" && action != "revoke" {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Action harus 'grant' atau 'revoke'",
        ));
    }

    let mut tx = state.db.begin().await.map_err(|_| {
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memulai transaksi")
    })?;

    if action == "grant" {
        let prev: Option<String> = sqlx::query_scalar("SELECT golden_status FROM residents WHERE id = $1")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal membaca warga"))?;
        let Some(prev_status) = prev else {
            return Err(api_error(StatusCode::NOT_FOUND, "Warga tidak ditemukan"));
        };
        if prev_status != "golden" {
            sqlx::query(
                "UPDATE residents SET golden_status = 'golden', golden_assigned_at = NOW(), \
                 golden_redeemed_at = NULL, golden_redeemed_booth_id = NULL, golden_redeemed_by = NULL \
                 WHERE id = $1",
            )
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memberi golden"))?;
            let _ = sqlx::query(
                "UPDATE settings SET value = (value::int + 1)::text, updated_at = NOW() WHERE key = 'golden_given'",
            )
            .execute(&mut *tx)
            .await;
        }
    } else {
        let prev: Option<String> = sqlx::query_scalar("SELECT golden_status FROM residents WHERE id = $1")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal membaca warga"))?;
        let Some(prev_status) = prev else {
            return Err(api_error(StatusCode::NOT_FOUND, "Warga tidak ditemukan"));
        };
        sqlx::query(
            "UPDATE residents SET golden_status = 'tidak', golden_redeemed_at = NULL, \
             golden_redeemed_booth_id = NULL, golden_redeemed_by = NULL \
             WHERE id = $1",
        )
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal mencabut golden"))?;
        if prev_status == "golden" {
            let _ = sqlx::query(
                "UPDATE settings SET value = GREATEST(value::int - 1, 0)::text, updated_at = NOW() WHERE key = 'golden_given'",
            )
            .execute(&mut *tx)
            .await;
        }
    }

    tx.commit()
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menyimpan perubahan"))?;

    write_audit_log(
        &state.db,
        &session,
        if action == "grant" { "GOLDEN_GRANT" } else { "GOLDEN_REVOKE" },
        "warga",
        &id.to_string(),
        Some(format!("Aksi manual admin: {action}")),
    )
    .await;

    emit_event(&state, "golden_updated");
    Ok(Json(serde_json::json!({ "ok": true, "id": id, "action": action })))
}

#[derive(Deserialize)]
pub(crate) struct BoothUpsertReq {
    kode: String,
    nama: String,
    #[serde(default = "default_true")]
    aktif: bool,
}

fn default_true() -> bool {
    true
}

pub(crate) async fn admin_list_booths(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, _) = require_admin(&state, &headers).await?;
    let rows = sqlx::query("SELECT id, kode, nama, aktif, created_at FROM booths ORDER BY kode ASC")
        .fetch_all(&state.db)
        .await
        .map_err(|e| {
            error!("admin list booths error: {}", e);
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal memuat booth")
        })?;
    let items: Vec<serde_json::Value> = rows
        .into_iter()
        .map(|r| {
            let id: Uuid = r.get("id");
            let kode: String = r.get("kode");
            let nama: String = r.get("nama");
            let aktif: bool = r.get("aktif");
            let created_at: DateTime<Utc> = r.get("created_at");
            serde_json::json!({ "id": id, "kode": kode, "nama": nama, "aktif": aktif, "created_at": created_at })
        })
        .collect();
    Ok(Json(serde_json::json!({ "items": items })))
}

pub(crate) async fn admin_create_booth(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<BoothUpsertReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_admin(&state, &headers).await?;
    let kode = body.kode.trim().to_uppercase();
    let nama = body.nama.trim();
    if kode.is_empty() || nama.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "Kode dan nama booth wajib diisi"));
    }
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO booths (id, kode, nama, aktif) VALUES ($1, $2, $3, $4)")
        .bind(id)
        .bind(&kode)
        .bind(nama)
        .bind(body.aktif)
        .execute(&state.db)
        .await
        .map_err(|e| {
            if let sqlx::Error::Database(db_err) = &e {
                if db_err.code().as_deref() == Some("23505") {
                    return api_error(StatusCode::CONFLICT, "Kode booth sudah ada");
                }
            }
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal membuat booth")
        })?;
    write_audit_log(&state.db, &session, "BOOTH_CREATE", "booth", &id.to_string(), Some(format!("{kode} - {nama}"))).await;
    emit_event(&state, "booth_updated");
    Ok((StatusCode::CREATED, Json(serde_json::json!({ "id": id, "kode": kode, "nama": nama, "aktif": body.aktif }))))
}

pub(crate) async fn admin_update_booth(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<BoothUpsertReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_admin(&state, &headers).await?;
    let kode = body.kode.trim().to_uppercase();
    let nama = body.nama.trim();
    if kode.is_empty() || nama.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "Kode dan nama booth wajib diisi"));
    }
    let res = sqlx::query("UPDATE booths SET kode = $1, nama = $2, aktif = $3 WHERE id = $4")
        .bind(&kode)
        .bind(nama)
        .bind(body.aktif)
        .bind(id)
        .execute(&state.db)
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal mengubah booth"))?;
    if res.rows_affected() == 0 {
        return Err(api_error(StatusCode::NOT_FOUND, "Booth tidak ditemukan"));
    }
    write_audit_log(&state.db, &session, "BOOTH_UPDATE", "booth", &id.to_string(), Some(format!("{kode} - {nama}"))).await;
    emit_event(&state, "booth_updated");
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub(crate) async fn admin_delete_booth(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, (StatusCode, Json<ErrorBody>)> {
    let (_, session) = require_admin(&state, &headers).await?;
    let res = sqlx::query("DELETE FROM booths WHERE id = $1")
        .bind(id)
        .execute(&state.db)
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Gagal menghapus booth"))?;
    if res.rows_affected() == 0 {
        return Err(api_error(StatusCode::NOT_FOUND, "Booth tidak ditemukan"));
    }
    write_audit_log(&state.db, &session, "BOOTH_DELETE", "booth", &id.to_string(), None).await;
    emit_event(&state, "booth_updated");
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_should_award_golden_bounds() {
        assert!(!should_award_golden(0.0, 0.0));
        assert!(should_award_golden(1.0, 0.999));
        assert!(should_award_golden(0.5, 0.49));
        assert!(!should_award_golden(0.5, 0.50));
    }

    #[test]
    fn test_random_unit_f64_range() {
        for _ in 0..100 {
            let v = random_unit_f64();
            assert!((0.0..1.0).contains(&v));
        }
    }
}
