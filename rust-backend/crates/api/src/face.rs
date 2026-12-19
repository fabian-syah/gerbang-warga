use std::{path::Path, sync::Mutex};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use image::imageops::FilterType;
use ort::{
    session::{builder::GraphOptimizationLevel, Session},
    value::Tensor,
};

pub struct FaceEmbedder {
    session: Mutex<Session>,
}

impl FaceEmbedder {
    pub fn from_env() -> Option<Self> {
        let path = std::env::var("FACE_REC_MODEL")
            .unwrap_or_else(|_| "/app/face-models/face_recognition_sface_2021dec.onnx".to_string());
        if !Path::new(&path).exists() {
            tracing::warn!(
                "Model face recognition tidak ditemukan di '{}', pencocokan wajah nonaktif sementara",
                path
            );
            return None;
        }
        let threads: usize = std::env::var("OCR_NUM_THREADS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(2);

        let env = ort::init().build().ok()?;
        let session = Session::builder(&env)
            .ok()?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .ok()?
            .with_intra_threads(threads)
            .ok()?
            .commit_from_file(&path)
            .ok()?;

        tracing::info!("FaceEmbedder SFace siap dari '{}'", path);
        Some(Self {
            session: Mutex::new(session),
        })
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

        // Center-crop to square so face fills the 112x112 SFace input cleanly
        let (w, h) = (img.width(), img.height());
        let side = w.min(h);
        let cx = (w - side) / 2;
        let cy = (h - side) / 2;
        let cropped = image::imageops::crop_imm(&img, cx, cy, side, side).to_image();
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
            .session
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
