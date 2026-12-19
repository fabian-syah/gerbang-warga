use std::{path::Path, sync::Mutex};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use image::{imageops::FilterType, DynamicImage, RgbImage};
use ort::{
    session::{builder::GraphOptimizationLevel, Session},
    value::Tensor,
};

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
                    tracing::warn!("Gagal memuat YuNet '{}': {} (fallback ke center-crop)", det_path, e);
                    None
                }
            }
        } else {
            tracing::warn!("Model YuNet tidak ditemukan di '{}', fallback ke center-crop", det_path);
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

    /// Detect the highest-scoring face using YuNet (320x320 input).
    /// Returns (x1, y1, x2, y2) in original image coordinates.
    fn detect_best_face(&self, rgb: &RgbImage) -> Option<(u32, u32, u32, u32)> {
        let det_mutex = self.det_session.as_ref()?;
        let (orig_w, orig_h) = rgb.dimensions();
        let det_size = 320u32;
        let resized = image::imageops::resize(rgb, det_size, det_size, FilterType::Triangle);

        // YuNet expects [1, 3, 320, 320] float32 in BGR order [0..255]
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

        let tensor = Tensor::from_array(([1usize, 3, det_size as usize, det_size as usize], input)).ok()?;
        let mut sess = det_mutex.lock().ok()?;
        let outputs = sess.run(ort::inputs![tensor]).ok()?;

        // YuNet outputs 12 tensors: cls_8, cls_16, cls_32, obj_8, obj_16, obj_32, bbox_8, bbox_16, bbox_32, kps_8, kps_16, kps_32
        if outputs.len() < 9 {
            return None;
        }

        let scale_x = orig_w as f32 / det_size as f32;
        let scale_y = orig_h as f32 / det_size as f32;

        let mut best_score = 0.45f32;
        let mut best_box: Option<(u32, u32, u32, u32)> = None;

        for (i, stride) in [8usize, 16, 32].iter().enumerate() {
            let (_, cls) = outputs[i].try_extract_tensor::<f32>().ok()?;
            let (_, obj) = outputs[3 + i].try_extract_tensor::<f32>().ok()?;
            let (_, bbox) = outputs[6 + i].try_extract_tensor::<f32>().ok()?;

            let cols = (det_size as usize) / stride;
            let rows = (det_size as usize) / stride;

            for r in 0..rows {
                for c in 0..cols {
                    let idx = r * cols + c;
                    if idx >= cls.len() || idx >= obj.len() || (idx * 4 + 3) >= bbox.len() {
                        continue;
                    }
                    let score = (cls[idx].clamp(0.0, 1.0) * obj[idx].clamp(0.0, 1.0)).sqrt();
                    if score > best_score {
                        best_score = score;
                        let cx = (c as f32 + bbox[idx * 4]) * (*stride as f32);
                        let cy = (r as f32 + bbox[idx * 4 + 1]) * (*stride as f32);
                        let bw = bbox[idx * 4 + 2].exp() * (*stride as f32);
                        let bh = bbox[idx * 4 + 3].exp() * (*stride as f32);

                        // Expand slightly (15%) for cleaner SFace framing
                        let pad_x = bw * 0.15;
                        let pad_y = bh * 0.15;
                        let x1 = ((cx - bw * 0.5 - pad_x) * scale_x).max(0.0) as u32;
                        let y1 = ((cy - bh * 0.5 - pad_y) * scale_y).max(0.0) as u32;
                        let x2 = ((cx + bw * 0.5 + pad_x) * scale_x).min(orig_w as f32) as u32;
                        let y2 = ((cy + bh * 0.5 + pad_y) * scale_y).min(orig_h as f32) as u32;

                        if x2 > x1 + 20 && y2 > y1 + 20 {
                            best_box = Some((x1, y1, x2, y2));
                        }
                    }
                }
            }
        }

        best_box
    }

    fn crop_face(&self, img: &DynamicImage) -> RgbImage {
        let rgb = img.to_rgb8();
        if let Some((x1, y1, x2, y2)) = self.detect_best_face(&rgb) {
            let cw = x2 - x1;
            let ch = y2 - y1;
            return image::imageops::crop_imm(&rgb, x1, y1, cw, ch).to_image();
        }
        // Fallback center-crop to square
        let (w, h) = rgb.dimensions();
        let side = w.min(h);
        let cx = (w - side) / 2;
        let cy = (h - side) / 2;
        image::imageops::crop_imm(&rgb, cx, cy, side, side).to_image()
    }

    /// Decode a `data:image/...;base64,...` string and compute an L2-normalized 128-dim SFace embedding.
    pub fn embed_from_data_url(&self, data_url: &str) -> anyhow::Result<Vec<f32>> {
        let b64 = data_url
            .split_once(',')
            .map(|(_, right)| right)
            .unwrap_or(data_url)
            .trim();
        let bytes = STANDARD.decode(b64)?;
        let img = image::load_from_memory(&bytes)?;

        let cropped = self.crop_face(&img);
        let resized = image::imageops::resize(&cropped, 112, 112, FilterType::Triangle);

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

        let tensor = Tensor::from_array(([1usize, 3, 112, 112], input))?;
        let mut sess = self
            .rec_session
            .lock()
            .map_err(|_| anyhow::anyhow!("face session mutex poisoned"))?;
        let outputs = sess.run(ort::inputs![tensor])?;
        let (_, raw) = outputs[0].try_extract_tensor::<f32>()?;
        Ok(l2_normalize(raw))
    }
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
