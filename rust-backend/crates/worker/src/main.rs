mod paddle;
mod parser;

use std::{
    path::Path,
    sync::Arc,
    time::{Duration, Instant},
};

use anyhow::Context;
use gerbang_core::types::{JobResponse, JobStatus, OcrResult};
use image::{imageops::FilterType, DynamicImage, GenericImageView};
use ocrs::{ImageSource, OcrEngine as OcrsLibEngine, OcrEngineParams};
use paddle::PaddleOrtEngine;
use redis::AsyncCommands;
use rten::Model;
use tokio::{signal, sync::Semaphore};
use tracing::{debug, error, info, warn};

const KTP_KEYWORDS: &[&str] = &[
    "PROVINSI",
    "KABUPATEN",
    "KOTA",
    "NIK",
    "NAMA",
    "LAHIR",
    "ALAMAT",
    "RT/RW",
    "RTRW",
    "KEL/DESA",
    "KELDESA",
    "KECAMATAN",
    "AGAMA",
    "PERKAWINAN",
    "PEKERJAAN",
    "KEWARGANEGARAAN",
    "WNI",
    "BERLAKU",
];

fn is_valid_ktp_signal(raw_text_upper: &str, parsed: &OcrResult) -> bool {
    if let Some(nik) = parsed.nik.as_deref() {
        let cleaned = nik.trim();
        if cleaned.len() == 16 && cleaned.bytes().all(|b| b.is_ascii_digit()) {
            return true;
        }
    }
    let mut hits = 0usize;
    for kw in KTP_KEYWORDS {
        if raw_text_upper.contains(kw) {
            hits += 1;
            if hits >= 3 {
                return true;
            }
        }
    }
    false
}

trait OcrEngine: Send + Sync {
    fn recognize_ktp(&self, img: &DynamicImage) -> anyhow::Result<(OcrResult, usize, bool)>;
}

impl OcrEngine for PaddleOrtEngine {
    fn recognize_ktp(&self, img: &DynamicImage) -> anyhow::Result<(OcrResult, usize, bool)> {
        let boxes = self.recognize_boxes(img)?;
        debug!("PP-OCR detected {} boxes", boxes.len());
        let raw_upper = boxes
            .iter()
            .map(|b| b.text.to_uppercase())
            .collect::<Vec<_>>()
            .join(" ");
        let parsed = parser::parse_ktp_boxes(&boxes);
        let valid_ktp = is_valid_ktp_signal(&raw_upper, &parsed);
        Ok((parsed, boxes.len(), valid_ktp))
    }
}

struct OcrsEngine {
    engine: OcrsLibEngine,
}

impl OcrsEngine {
    fn from_env() -> anyhow::Result<Self> {
        let det_path = std::env::var("OCRS_DETECTION_MODEL")
            .unwrap_or_else(|_| "/app/models/text-detection.onnx".to_string());
        let rec_path = std::env::var("OCRS_RECOGNITION_MODEL")
            .unwrap_or_else(|_| "/app/models/text-recognition.onnx".to_string());

        if !Path::new(&det_path).exists() {
            anyhow::bail!(
                "Model deteksi teks ocrs tidak ditemukan di '{}'. Set OCRS_DETECTION_MODEL atau unduh text-detection.onnx.",
                det_path
            );
        }
        if !Path::new(&rec_path).exists() {
            anyhow::bail!(
                "Model pengenalan teks ocrs tidak ditemukan di '{}'. Set OCRS_RECOGNITION_MODEL atau unduh text-recognition.onnx.",
                rec_path
            );
        }

        let detection_model = Model::load_file(&det_path)
            .with_context(|| format!("Gagal memuat model deteksi '{}'", det_path))?;
        let recognition_model = Model::load_file(&rec_path)
            .with_context(|| format!("Gagal memuat model pengenalan '{}'", rec_path))?;

        let engine = OcrsLibEngine::new(OcrEngineParams {
            detection_model: Some(detection_model),
            recognition_model: Some(recognition_model),
            ..Default::default()
        })?;

        Ok(Self { engine })
    }
}

impl OcrEngine for OcrsEngine {
    fn recognize_ktp(&self, img: &DynamicImage) -> anyhow::Result<(OcrResult, usize, bool)> {
        let rgb = img.to_rgb8();
        let img_source = ImageSource::from_bytes(rgb.as_raw(), rgb.dimensions())
            .map_err(|e| anyhow::anyhow!("Gagal membuat ImageSource: {}", e))?;
        let input = self.engine.prepare_input(img_source)?;
        let text = self.engine.get_text(&input)?;
        debug!("OCR raw text:\n{}", text);
        let line_count = text.lines().count();
        let parsed = parser::parse_ktp_text(&text);
        let valid_ktp = is_valid_ktp_signal(&text.to_uppercase(), &parsed);
        Ok((parsed, line_count, valid_ktp))
    }
}

fn preprocess_ktp(bytes: &[u8]) -> anyhow::Result<(DynamicImage, (u32, u32), (u32, u32))> {
    let img = image::load_from_memory(bytes)?;
    let (w, h) = img.dimensions();
    let resized = if w > 1024 {
        let target_w = 1024u32;
        let target_h = ((h as f32) * (target_w as f32 / w as f32)).round() as u32;
        img.resize_exact(target_w, target_h.max(1), FilterType::Triangle)
    } else {
        img
    };
    let out_dims = resized.dimensions();
    Ok((resized, (w, h), out_dims))
}

async fn process_job(
    redis_client: &redis::Client,
    engine: &dyn OcrEngine,
    job_id: &str,
) -> anyhow::Result<()> {
    let mut conn = redis_client.get_multiplexed_async_connection().await?;
    let processing = serde_json::to_string(&JobResponse {
        job_id: job_id.to_string(),
        status: JobStatus::Processing,
        result: None,
        error: None,
    })?;
    let _: () = conn.set_ex(format!("ocr:job:{job_id}"), processing, 900).await?;

    let img_key = format!("ocr:img:{job_id}");
    let img_bytes: Option<Vec<u8>> = conn.get(&img_key).await?;
    let _: () = conn.del(&img_key).await?;

    let bytes = img_bytes.ok_or_else(|| anyhow::anyhow!("gambar kedaluwarsa"))?;
    let t0 = Instant::now();
    let (pre, (orig_w, orig_h), (out_w, out_h)) = preprocess_ktp(&bytes)?;
    let preprocess_ms = t0.elapsed().as_millis();

    let t1 = Instant::now();
    let (parsed, boxes, valid_ktp) = engine.recognize_ktp(&pre)?;
    let ocr_ms = t1.elapsed().as_millis();

    info!(
        job_id = %job_id,
        orig = %format!("{}x{}", orig_w, orig_h),
        out = %format!("{}x{}", out_w, out_h),
        boxes,
        valid_ktp,
        preprocess_ms,
        ocr_ms,
        "OCR job selesai"
    );

    if !valid_ktp {
        let failed = serde_json::to_string(&JobResponse {
            job_id: job_id.to_string(),
            status: JobStatus::Failed,
            result: None,
            error: Some(
                "Gambar tidak terdeteksi sebagai e-KTP yang valid. Pastikan seluruh kartu e-KTP terlihat jelas dan tidak buram."
                    .to_string(),
            ),
        })?;
        let _: () = conn.set_ex(format!("ocr:job:{job_id}"), failed, 900).await?;
        return Ok(());
    }

    let done = serde_json::to_string(&JobResponse {
        job_id: job_id.to_string(),
        status: JobStatus::Done,
        result: Some(parsed),
        error: None,
    })?;
    let _: () = conn.set_ex(format!("ocr:job:{job_id}"), done, 900).await?;
    Ok(())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            std::env::var("RUST_LOG").unwrap_or_else(|_| "gerbang_worker=info".into()),
        )
        .init();

    let redis_url = std::env::var("REDIS_URL")?;
    let engine_name = std::env::var("OCR_ENGINE").unwrap_or_else(|_| "paddle".into());
    let concurrency: usize = std::env::var("WORKER_CONCURRENCY")
        .unwrap_or_else(|_| "4".into())
        .parse()?;

    let engine: Arc<dyn OcrEngine> = match engine_name.as_str() {
        "ocrs" => Arc::new(OcrsEngine::from_env()?),
        _ => Arc::new(PaddleOrtEngine::from_env()?),
    };

    let client = redis::Client::open(redis_url)?;
    let mut conn = client.get_multiplexed_async_connection().await?;
    let _: Result<String, _> = redis::cmd("XGROUP")
        .arg("CREATE")
        .arg("ocr:jobs")
        .arg("ocr_workers")
        .arg("0")
        .arg("MKSTREAM")
        .query_async(&mut conn)
        .await;

    let sem = Arc::new(Semaphore::new(concurrency));
    let consumer = format!("worker-{}", std::process::id());
    info!(
        "Worker started (engine={}, concurrency={})",
        engine_name, concurrency
    );

    loop {
        let mut read_cmd = redis::cmd("XREADGROUP");
        read_cmd
            .arg("GROUP").arg("ocr_workers").arg(&consumer)
            .arg("COUNT").arg(4)
            .arg("BLOCK").arg(2000)
            .arg("STREAMS").arg("ocr:jobs").arg(">");
        tokio::select! {
            _ = signal::ctrl_c() => {
                info!("Worker shutting down");
                break;
            }
            res = read_cmd.query_async::<redis::Value>(&mut conn) => {
                if let Ok(redis::Value::Array(streams)) = res {
                    for s in streams {
                        if let redis::Value::Array(mut parts) = s {
                            if parts.len() == 2 {
                                if let redis::Value::Array(entries) = parts.remove(1) {
                                    for entry in entries {
                                        if let redis::Value::Array(kv) = entry {
                                            if kv.len() == 2 {
                                                let msg_id: String = redis::from_redis_value(&kv[0]).unwrap_or_default();
                                                let fields: Vec<String> = redis::from_redis_value(&kv[1]).unwrap_or_default();
                                                if let Some(job_id) = fields.chunks(2).find(|c| c[0] == "job_id").map(|c| c[1].clone()) {
                                                    let permit = sem.clone().acquire_owned().await?;
                                                    let c_clone = client.clone();
                                                    let e_clone = engine.clone();
                                                    tokio::spawn(async move {
                                                        let _permit = permit;
                                                        let mut ok = false;
                                                        for attempt in 1..=2 {
                                                            match process_job(&c_clone, e_clone.as_ref(), &job_id).await {
                                                                Ok(_) => { ok = true; break; }
                                                                Err(err) => warn!("job {} attempt {} failed: {}", job_id, attempt, err),
                                                            }
                                                        }
                                                        if let Ok(mut c) = c_clone.get_multiplexed_async_connection().await {
                                                            if !ok {
                                                                let _: Result<String, _> = c.xadd("ocr:dlq", "*", &[("job_id", job_id.as_str())]).await;
                                                                error!("job {} moved to DLQ", job_id);
                                                            }
                                                            let _: Result<i64, _> = redis::cmd("XACK").arg("ocr:jobs").arg("ocr_workers").arg(&msg_id).query_async(&mut c).await;
                                                        }
                                                    });
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                } else {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            }
        }
    }
    Ok(())
}
