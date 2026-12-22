use std::{io::Cursor, path::Path, sync::Mutex};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use image::{codecs::jpeg::JpegEncoder, imageops::FilterType, DynamicImage, RgbImage};
use ort::{
    session::{builder::GraphOptimizationLevel, Session},
    value::Tensor,
};

const MIN_FACE_SIDE_PX: u32 = 48;
const MIN_BLUR_VARIANCE: f32 = 18.0;
const DET_SCORE_THRESHOLD: f32 = 0.45;

#[derive(Debug, Clone)]
pub struct DetectedFace {
    pub x1: u32,
    pub y1: u32,
    pub x2: u32,
    pub y2: u32,
    pub score: f32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FaceValidationError {
    NoFace,
    MultipleFaces(usize),
    FaceTooSmall,
    TooBlurry,
    InvalidImage(String),
    InferenceFailed(String),
}

impl std::fmt::Display for FaceValidationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FaceValidationError::NoFace => {
                write!(f, "Wajah tidak terdeteksi. Pastikan wajah menghadap kamera dengan cahaya terang.")
            }
            FaceValidationError::MultipleFaces(n) => {
                write!(f, "Terdeteksi {n} wajah. Pastikan hanya 1 orang di depan kamera lalu ulangi.")
            }
            FaceValidationError::FaceTooSmall => {
                write!(f, "Wajah terlalu jauh dari kamera. Mohon dekatkan sedikit lalu foto ulang.")
            }
            FaceValidationError::TooBlurry => {
                write!(f, "Foto terlalu buram. Tahan kamera sebentar agar fokus lalu foto ulang.")
            }
            FaceValidationError::InvalidImage(msg) => write!(f, "Format gambar tidak valid: {msg}"),
            FaceValidationError::InferenceFailed(msg) => write!(f, "Gagal memproses wajah: {msg}"),
        }
    }
}

pub struct FaceEmbedder {
    det_session: Option<Mutex<Session>>,
    rec_session: Mutex<Session>,
}

impl FaceEmbedder {
    pub fn from_env() -> Option<Self> {
        let rec_path = std::env::var("FACE_REC_MODEL")
            .unwrap_or_else(|_| "/app/face-models/face_recognition_sface_2021dec.onnx".to_string());
        let det_path = std::env::var("FACE_DET_MODEL")
            .unwrap_or_else(|_| "/app/face-models/face_detection_yunet_2023mar.onnx".to_string());

        if !Path::new(&rec_path).exists() {
            tracing::warn!(
                "Model face recognition tidak ditemukan di '{}', pencocokan wajah nonaktif sementara",
                rec_path
            );
            return None;
        }
        let threads: usize = std::env::var("OCR_NUM_THREADS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(2);

        let env = ort::init().build().ok()?;

        let det_session = if Path::new(&det_path).exists() {
            let det_res: Result<Session, String> = (|| {
                let b = Session::builder(&env).map_err(|e| e.to_string())?;
                let b = b
                    .with_optimization_level(GraphOptimizationLevel::Level3)
                    .map_err(|e| e.to_string())?;
                let mut b = b.with_intra_threads(threads).map_err(|e| e.to_string())?;
                b.commit_from_file(&det_path).map_err(|e| e.to_string())
            })();
            match det_res {
                Ok(sess) => {
                    tracing::info!("YuNet face detector siap dari '{}'", det_path);
                    Some(Mutex::new(sess))
                }
                Err(e) => {
                    tracing::warn!(
                        "Gagal memuat YuNet '{}': {} (fallback ke center-crop)",
                        det_path,
                        e
                    );
                    None
                }
            }
        } else {
            tracing::warn!(
                "Model YuNet tidak ditemukan di '{}', fallback ke center-crop",
                det_path
            );
            None
        };

        let rec_session = Session::builder(&env)
            .ok()?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .ok()?
            .with_intra_threads(threads)
            .ok()?
            .commit_from_file(&rec_path)
            .ok()?;

        tracing::info!("FaceEmbedder SFace siap dari '{}'", rec_path);
        Some(Self {
            det_session,
            rec_session: Mutex::new(rec_session),
        })
    }

    pub fn has_detector(&self) -> bool {
        self.det_session.is_some()
    }

    /// Detect all faces using YuNet (640x640 input) with IoU NMS deduplication.
    pub fn detect_faces(&self, rgb: &RgbImage) -> Vec<DetectedFace> {
        let Some(det_mutex) = self.det_session.as_ref() else {
            return Vec::new();
        };
        let (orig_w, orig_h) = rgb.dimensions();
        let det_size = 640u32;
        let resized = image::imageops::resize(rgb, det_size, det_size, FilterType::Triangle);

        // YuNet (face_detection_yunet_2023mar.onnx) expects [1, 3, 640, 640] float32 in BGR order [0..255]
        let plane = (det_size * det_size) as usize;
        let mut input = vec![0.0f32; 3 * plane];
        for y in 0..det_size {
            for x in 0..det_size {
                let p = resized.get_pixel(x, y);
                let idx = (y * det_size + x) as usize;
                input[idx] = p[2] as f32;
                input[plane + idx] = p[1] as f32;
                input[2 * plane + idx] = p[0] as f32;
            }
        }

        let Ok(tensor) = Tensor::from_array(([1usize, 3, det_size as usize, det_size as usize], input)) else {
            tracing::warn!("YuNet: gagal membuat tensor input");
            return Vec::new();
        };
        let Ok(mut sess) = det_mutex.lock() else {
            tracing::warn!("YuNet: mutex session poisoned");
            return Vec::new();
        };
        let outputs = match sess.run(ort::inputs![tensor]) {
            Ok(out) => out,
            Err(err) => {
                tracing::warn!("YuNet inference gagal: {}", err);
                return Vec::new();
            }
        };

        if outputs.len() < 9 {
            tracing::warn!("YuNet: jumlah output tidak sesuai ({})", outputs.len());
            return Vec::new();
        }

        let scale_x = orig_w as f32 / det_size as f32;
        let scale_y = orig_h as f32 / det_size as f32;

        let mut candidates = Vec::new();
        for (i, stride) in [8usize, 16, 32].iter().enumerate() {
            let Ok((_, cls)) = outputs[i].try_extract_tensor::<f32>() else {
                return Vec::new();
            };
            let Ok((_, obj)) = outputs[3 + i].try_extract_tensor::<f32>() else {
                return Vec::new();
            };
            let Ok((_, bbox)) = outputs[6 + i].try_extract_tensor::<f32>() else {
                return Vec::new();
            };

            let cols = (det_size as usize) / stride;
            let rows = (det_size as usize) / stride;

            for r in 0..rows {
                for c in 0..cols {
                    let idx = r * cols + c;
                    if idx >= cls.len() || idx >= obj.len() || (idx * 4 + 3) >= bbox.len() {
                        continue;
                    }
                    let score = (cls[idx].clamp(0.0, 1.0) * obj[idx].clamp(0.0, 1.0)).sqrt();
                    if score >= DET_SCORE_THRESHOLD {
                        let cx = (c as f32 + bbox[idx * 4]) * (*stride as f32);
                        let cy = (r as f32 + bbox[idx * 4 + 1]) * (*stride as f32);
                        let bw = bbox[idx * 4 + 2].exp() * (*stride as f32);
                        let bh = bbox[idx * 4 + 3].exp() * (*stride as f32);

                        let pad_x = bw * 0.15;
                        let pad_y = bh * 0.15;
                        let x1 = ((cx - bw * 0.5 - pad_x) * scale_x).max(0.0) as u32;
                        let y1 = ((cy - bh * 0.5 - pad_y) * scale_y).max(0.0) as u32;
                        let x2 = ((cx + bw * 0.5 + pad_x) * scale_x).min(orig_w as f32) as u32;
                        let y2 = ((cy + bh * 0.5 + pad_y) * scale_y).min(orig_h as f32) as u32;

                        if x2 > x1 + 20 && y2 > y1 + 20 {
                            candidates.push(DetectedFace {
                                x1,
                                y1,
                                x2,
                                y2,
                                score,
                            });
                        }
                    }
                }
            }
        }

        nms_faces(candidates, 0.35)
    }

    fn embed_rgb(&self, cropped: &RgbImage) -> Result<Vec<f32>, FaceValidationError> {
        let resized = image::imageops::resize(cropped, 112, 112, FilterType::Triangle);

        // SFace expects [1, 3, 112, 112] float32 in BGR order [0..255]
        let plane = 112 * 112;
        let mut input = vec![0.0f32; 3 * plane];
        for y in 0..112u32 {
            for x in 0..112u32 {
                let p = resized.get_pixel(x, y);
                let idx = (y * 112 + x) as usize;
                input[idx] = p[2] as f32;
                input[plane + idx] = p[1] as f32;
                input[2 * plane + idx] = p[0] as f32;
            }
        }

        let tensor = Tensor::from_array(([1usize, 3, 112, 112], input))
            .map_err(|e| FaceValidationError::InferenceFailed(e.to_string()))?;
        let mut sess = self
            .rec_session
            .lock()
            .map_err(|_| FaceValidationError::InferenceFailed("face session mutex poisoned".into()))?;
        let outputs = sess
            .run(ort::inputs![tensor])
            .map_err(|e| FaceValidationError::InferenceFailed(e.to_string()))?;
        let (_, raw) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| FaceValidationError::InferenceFailed(e.to_string()))?;
        Ok(l2_normalize(raw))
    }

    fn center_crop(rgb: &RgbImage) -> RgbImage {
        let (w, h) = rgb.dimensions();
        let side = w.min(h);
        let cx = (w - side) / 2;
        let cy = (h - side) / 2;
        image::imageops::crop_imm(rgb, cx, cy, side, side).to_image()
    }

    /// Decode a data URL, optionally enforce exactly 1 face + size + blur quality,
    /// and return (L2-normalized 128-dim SFace embedding, optional compact thumbnail data URL).
    pub fn validate_and_embed_data_url(
        &self,
        data_url: &str,
        require_single_face: bool,
    ) -> Result<(Vec<f32>, Option<String>), FaceValidationError> {
        let img = decode_data_url(data_url)?;
        let rgb = img.to_rgb8();

        let cropped = if self.has_detector() {
            let faces = self.detect_faces(&rgb);
            if require_single_face {
                if faces.is_empty() {
                    return Err(FaceValidationError::NoFace);
                }
                if faces.len() > 1 {
                    return Err(FaceValidationError::MultipleFaces(faces.len()));
                }
            }
            if let Some(best) = faces.first() {
                let cw = best.x2.saturating_sub(best.x1);
                let ch = best.y2.saturating_sub(best.y1);
                if require_single_face && (cw < MIN_FACE_SIDE_PX || ch < MIN_FACE_SIDE_PX) {
                    return Err(FaceValidationError::FaceTooSmall);
                }
                let crop = image::imageops::crop_imm(&rgb, best.x1, best.y1, cw, ch).to_image();
                if require_single_face {
                    let blur = compute_blur_score(&crop);
                    if blur < MIN_BLUR_VARIANCE {
                        return Err(FaceValidationError::TooBlurry);
                    }
                }
                crop
            } else {
                Self::center_crop(&rgb)
            }
        } else {
            Self::center_crop(&rgb)
        };

        let emb = self.embed_rgb(&cropped)?;
        let thumb = generate_thumbnail_data_url(&cropped);
        Ok((emb, thumb))
    }

    /// Decode a `data:image/...;base64,...` string and compute an L2-normalized 128-dim SFace embedding.
    pub fn embed_from_data_url(&self, data_url: &str) -> anyhow::Result<Vec<f32>> {
        let (emb, _) = self
            .validate_and_embed_data_url(data_url, false)
            .map_err(|e| anyhow::anyhow!(e.to_string()))?;
        Ok(emb)
    }
}

pub fn decode_data_url(data_url: &str) -> Result<DynamicImage, FaceValidationError> {
    let b64 = data_url
        .split_once(',')
        .map(|(_, right)| right)
        .unwrap_or(data_url)
        .trim();
    let bytes = STANDARD
        .decode(b64)
        .map_err(|e| FaceValidationError::InvalidImage(e.to_string()))?;
    image::load_from_memory(&bytes)
        .map_err(|e| FaceValidationError::InvalidImage(e.to_string()))
}

/// Generate a small (~6-15 KB) square JPEG data URL thumbnail for fast booth scan previews.
pub fn generate_thumbnail_data_url(rgb: &RgbImage) -> Option<String> {
    let (w, h) = rgb.dimensions();
    if w == 0 || h == 0 {
        return None;
    }
    let side = w.min(h);
    let cx = (w - side) / 2;
    let cy = (h - side) / 2;
    let square = image::imageops::crop_imm(rgb, cx, cy, side, side).to_image();
    let resized = image::imageops::resize(&square, 160, 160, FilterType::Triangle);

    let mut buf = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(Cursor::new(&mut buf), 70);
    encoder.encode_image(&DynamicImage::ImageRgb8(resized)).ok()?;
    Some(format!("data:image/jpeg;base64,{}", STANDARD.encode(&buf)))
}

/// Generate a compact thumbnail directly from an uploaded selfie data URL (fallback when no face detector).
pub fn thumbnail_from_data_url(data_url: &str) -> Option<String> {
    let img = decode_data_url(data_url).ok()?;
    generate_thumbnail_data_url(&img.to_rgb8())
}

/// Variance of discrete Laplacian on grayscale pixels (higher = sharper image).
pub fn compute_blur_score(rgb: &RgbImage) -> f32 {
    let resized = image::imageops::resize(rgb, 112, 112, FilterType::Triangle);
    let (w, h) = resized.dimensions();
    if w < 3 || h < 3 {
        return 0.0;
    }
    let mut gray = vec![0.0f32; (w * h) as usize];
    for y in 0..h {
        for x in 0..w {
            let p = resized.get_pixel(x, y);
            gray[(y * w + x) as usize] = 0.299 * p[0] as f32 + 0.587 * p[1] as f32 + 0.114 * p[2] as f32;
        }
    }

    let mut sum = 0.0f64;
    let mut sum_sq = 0.0f64;
    let mut count = 0u64;

    for y in 1..(h - 1) {
        for x in 1..(w - 1) {
            let c = gray[(y * w + x) as usize];
            let lap = gray[((y - 1) * w + x) as usize]
                + gray[((y + 1) * w + x) as usize]
                + gray[(y * w + (x - 1)) as usize]
                + gray[(y * w + (x + 1)) as usize]
                - 4.0 * c;
            let lv = lap as f64;
            sum += lv;
            sum_sq += lv * lv;
            count += 1;
        }
    }

    if count == 0 {
        return 0.0;
    }
    let mean = sum / count as f64;
    ((sum_sq / count as f64) - mean * mean).max(0.0) as f32
}

fn iou(a: &DetectedFace, b: &DetectedFace) -> f32 {
    let ix1 = a.x1.max(b.x1);
    let iy1 = a.y1.max(b.y1);
    let ix2 = a.x2.min(b.x2);
    let iy2 = a.y2.min(b.y2);
    if ix2 <= ix1 || iy2 <= iy1 {
        return 0.0;
    }
    let inter = ((ix2 - ix1) as f64) * ((iy2 - iy1) as f64);
    let area_a = ((a.x2 - a.x1) as f64) * ((a.y2 - a.y1) as f64);
    let area_b = ((b.x2 - b.x1) as f64) * ((b.y2 - b.y1) as f64);
    let union = area_a + area_b - inter;
    if union <= 0.0 {
        0.0
    } else {
        (inter / union) as f32
    }
}

pub fn nms_faces(mut faces: Vec<DetectedFace>, iou_threshold: f32) -> Vec<DetectedFace> {
    faces.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    let mut kept: Vec<DetectedFace> = Vec::new();
    for f in faces {
        if kept.iter().all(|k| iou(k, &f) <= iou_threshold) {
            kept.push(f);
        }
    }
    kept
}

pub fn l2_normalize(vec: &[f32]) -> Vec<f32> {
    let norm = vec.iter().map(|v| v * v).sum::<f32>().sqrt();
    if norm > 1e-8 {
        vec.iter().map(|v| v / norm).collect()
    } else {
        vec.to_vec()
    }
}

pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    a.iter().zip(b.iter()).map(|(x, y)| x * y).sum()
}

pub fn embedding_to_bytes(vec: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(vec.len() * 4);
    for v in vec {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

pub fn bytes_to_embedding(bytes: &[u8]) -> Vec<f32> {
    bytes
        .chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    #[test]
    fn test_blur_score_flat_vs_checkerboard() {
        let flat = RgbImage::from_pixel(112, 112, Rgb([128, 128, 128]));
        assert!(compute_blur_score(&flat) < 1.0);

        let mut sharp = RgbImage::new(112, 112);
        for y in 0..112 {
            for x in 0..112 {
                let v = if ((x / 4) + (y / 4)) % 2 == 0 { 20 } else { 235 };
                sharp.put_pixel(x, y, Rgb([v, v, v]));
            }
        }
        assert!(compute_blur_score(&sharp) > MIN_BLUR_VARIANCE);
    }

    #[test]
    fn test_nms_deduplicates_overlapping_faces() {
        let faces = vec![
            DetectedFace { x1: 10, y1: 10, x2: 110, y2: 110, score: 0.9 },
            DetectedFace { x1: 14, y1: 12, x2: 112, y2: 112, score: 0.8 },
            DetectedFace { x1: 200, y1: 10, x2: 300, y2: 110, score: 0.85 },
        ];
        let kept = nms_faces(faces, 0.35);
        assert_eq!(kept.len(), 2);
        assert!((kept[0].score - 0.9).abs() < 1e-6);
        assert!((kept[1].score - 0.85).abs() < 1e-6);
    }

    #[test]
    fn test_embedding_roundtrip_and_cosine() {
        let raw = vec![3.0f32, 4.0f32];
        let norm = l2_normalize(&raw);
        let bytes = embedding_to_bytes(&norm);
        let back = bytes_to_embedding(&bytes);
        assert!((cosine_similarity(&norm, &back) - 1.0).abs() < 1e-6);
    }
}
