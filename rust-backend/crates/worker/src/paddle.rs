use std::{
    collections::VecDeque,
    path::Path,
    sync::Mutex,
};

use anyhow::Context;
use image::{imageops::FilterType, DynamicImage, RgbImage};
use ort::{
    session::{builder::GraphOptimizationLevel, Session},
    value::Tensor,
};

#[derive(Debug, Clone)]
pub struct OcrBox {
    pub text: String,
    pub score: f32,
    pub x1: f32,
    pub y1: f32,
    pub x2: f32,
    pub y2: f32,
}

impl OcrBox {
    pub fn center_x(&self) -> f32 {
        (self.x1 + self.x2) * 0.5
    }

    pub fn center_y(&self) -> f32 {
        (self.y1 + self.y2) * 0.5
    }

    pub fn height(&self) -> f32 {
        (self.y2 - self.y1).max(1.0)
    }
}

pub struct PaddleOrtEngine {
    det_session: Mutex<Session>,
    rec_session: Mutex<Session>,
    keys: Vec<String>,
}

impl PaddleOrtEngine {
    pub fn from_env() -> anyhow::Result<Self> {
        let det_path = std::env::var("PPOCR_DET_MODEL")
            .unwrap_or_else(|_| "/app/models/ch_PP-OCRv4_det_infer.onnx".to_string());
        let rec_path = std::env::var("PPOCR_REC_MODEL")
            .unwrap_or_else(|_| "/app/models/ch_PP-OCRv4_rec_infer.onnx".to_string());
        let keys_path = std::env::var("PPOCR_KEYS_PATH")
            .unwrap_or_else(|_| "/app/models/ppocr_keys_v1.txt".to_string());
        let threads: usize = std::env::var("OCR_NUM_THREADS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(4);

        for (label, p) in [
            ("model deteksi PP-OCR", &det_path),
            ("model pengenalan PP-OCR", &rec_path),
            ("kamus karakter PP-OCR", &keys_path),
        ] {
            if !Path::new(p).exists() {
                anyhow::bail!("{} tidak ditemukan di '{}'.", label, p);
            }
        }

        let env = ort::init()
            .build()
            .map_err(|e| anyhow::anyhow!("Gagal inisialisasi ORT environment: {e}"))?;

        let det_session = Session::builder(&env)
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .with_intra_threads(threads)
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .commit_from_file(&det_path)
            .map_err(|e| anyhow::anyhow!("Gagal memuat model deteksi '{}': {e}", det_path))?;

        let rec_session = Session::builder(&env)
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .with_intra_threads(threads)
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .commit_from_file(&rec_path)
            .map_err(|e| anyhow::anyhow!("Gagal memuat model pengenalan '{}': {e}", rec_path))?;

        let raw_keys = std::fs::read_to_string(&keys_path)
            .with_context(|| format!("Gagal membaca kamus karakter '{}'", keys_path))?;
        let mut keys = Vec::with_capacity(7000);
        // Index 0 is CTC blank token
        keys.push(String::new());
        for line in raw_keys.lines() {
            keys.push(line.to_string());
        }
        // PP-OCR appends space token at the end
        keys.push(" ".to_string());

        Ok(Self {
            det_session: Mutex::new(det_session),
            rec_session: Mutex::new(rec_session),
            keys,
        })
    }

    pub fn recognize_boxes(&self, img: &DynamicImage) -> anyhow::Result<Vec<OcrBox>> {
        let rgb = img.to_rgb8();
        let boxes = self.detect(&rgb)?;

        let mut results = Vec::with_capacity(boxes.len());
        for rect in boxes {
            let (text, score) = self.recognize_crop(&rgb, rect)?;
            let trimmed = text.trim();
            if !trimmed.is_empty() && score >= 0.45 {
                results.push(OcrBox {
                    text: trimmed.to_string(),
                    score,
                    x1: rect.0 as f32,
                    y1: rect.1 as f32,
                    x2: rect.2 as f32,
                    y2: rect.3 as f32,
                });
            }
        }

        results.sort_by(|a, b| {
            a.y1.partial_cmp(&b.y1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.x1.partial_cmp(&b.x1).unwrap_or(std::cmp::Ordering::Equal))
        });

        Ok(results)
    }

    fn detect(&self, rgb: &RgbImage) -> anyhow::Result<Vec<(i32, i32, i32, i32)>> {
        let (orig_w, orig_h) = rgb.dimensions();
        let max_side = orig_w.max(orig_h) as f32;
        let limit_side = 960.0f32;
        let ratio = if max_side > limit_side {
            limit_side / max_side
        } else {
            1.0
        };

        let det_w = ((((orig_w as f32 * ratio).round() as i32) / 32) * 32).max(32) as u32;
        let det_h = ((((orig_h as f32 * ratio).round() as i32) / 32) * 32).max(32) as u32;

        let resized = image::imageops::resize(rgb, det_w, det_h, FilterType::Triangle);

        // PP-OCR det expects normalized BGR CHW input with ImageNet mean/std
        let mean = [0.485f32, 0.456f32, 0.406f32];
        let std = [0.229f32, 0.224f32, 0.225f32];
        let plane = (det_w * det_h) as usize;
        let mut input_data = vec![0.0f32; 3 * plane];

        for y in 0..det_h {
            for x in 0..det_w {
                let p = resized.get_pixel(x, y);
                let idx = (y * det_w + x) as usize;
                let r = p[0] as f32 / 255.0;
                let g = p[1] as f32 / 255.0;
                let b = p[2] as f32 / 255.0;
                input_data[idx] = (b - mean[0]) / std[0];
                input_data[plane + idx] = (g - mean[1]) / std[1];
                input_data[2 * plane + idx] = (r - mean[2]) / std[2];
            }
        }

        let tensor = Tensor::from_array(([1usize, 3, det_h as usize, det_w as usize], input_data))?;
        let mut det = self
            .det_session
            .lock()
            .map_err(|_| anyhow::anyhow!("det_session mutex poisoned"))?;
        let outputs = det.run(ort::inputs![tensor])?;
        let (shape, prob_map) = outputs[0].try_extract_tensor::<f32>()?;
        let map_h = shape[2] as usize;
        let map_w = shape[3] as usize;

        // Threshold probability map
        let thresh = 0.30f32;
        let mut mask = vec![false; map_w * map_h];
        for i in 0..mask.len() {
            mask[i] = prob_map[i] > thresh;
        }

        // Fast BFS connected-component bounding boxes
        let mut visited = vec![false; map_w * map_h];
        let mut queue = VecDeque::new();
        let mut rects = Vec::new();

        let scale_x = orig_w as f32 / map_w as f32;
        let scale_y = orig_h as f32 / map_h as f32;

        for sy in 0..map_h {
            for sx in 0..map_w {
                let start = sy * map_w + sx;
                if !mask[start] || visited[start] {
                    continue;
                }
                visited[start] = true;
                queue.clear();
                queue.push_back((sx, sy));

                let mut min_x = sx;
                let mut max_x = sx;
                let mut min_y = sy;
                let mut max_y = sy;
                let mut area = 0usize;

                while let Some((cx, cy)) = queue.pop_front() {
                    area += 1;
                    if cx < min_x { min_x = cx; }
                    if cx > max_x { max_x = cx; }
                    if cy < min_y { min_y = cy; }
                    if cy > max_y { max_y = cy; }

                    let neighbors = [
                        (cx.wrapping_sub(1), cy),
                        (cx + 1, cy),
                        (cx, cy.wrapping_sub(1)),
                        (cx, cy + 1),
                    ];
                    for (nx, ny) in neighbors {
                        if nx < map_w && ny < map_h {
                            let ni = ny * map_w + nx;
                            if mask[ni] && !visited[ni] {
                                visited[ni] = true;
                                queue.push_back((nx, ny));
                            }
                        }
                    }
                }

                let bw = max_x - min_x + 1;
                let bh = max_y - min_y + 1;
                if area < 12 || bw < 4 || bh < 4 {
                    continue;
                }

                // Approximate unclip expansion so glyphs aren't clipped at edges
                let pad_y = (bh as f32 * 0.35).max(2.0);
                let pad_x = (bh as f32 * 0.45).max(3.0);

                let ox1 = ((min_x as f32 - pad_x) * scale_x).floor().max(0.0) as i32;
                let oy1 = ((min_y as f32 - pad_y) * scale_y).floor().max(0.0) as i32;
                let ox2 = ((max_x as f32 + 1.0 + pad_x) * scale_x)
                    .ceil()
                    .min(orig_w as f32) as i32;
                let oy2 = ((max_y as f32 + 1.0 + pad_y) * scale_y)
                    .ceil()
                    .min(orig_h as f32) as i32;

                if ox2 - ox1 >= 6 && oy2 - oy1 >= 6 {
                    rects.push((ox1, oy1, ox2, oy2));
                }
            }
        }

        Ok(rects)
    }

    fn recognize_crop(
        &self,
        rgb: &RgbImage,
        rect: (i32, i32, i32, i32),
    ) -> anyhow::Result<(String, f32)> {
        let (x1, y1, x2, y2) = rect;
        let cw = (x2 - x1).max(1) as u32;
        let ch = (y2 - y1).max(1) as u32;

        let crop = image::imageops::crop_imm(rgb, x1 as u32, y1 as u32, cw, ch).to_image();

        let rec_h = 48u32;
        let ratio = cw as f32 / ch as f32;
        let rec_w = ((rec_h as f32 * ratio).ceil() as u32).clamp(16, 1024);
        let resized = image::imageops::resize(&crop, rec_w, rec_h, FilterType::Triangle);

        // PP-OCR rec expects (pixel/255 - 0.5)/0.5 in BGR CHW layout
        let plane = (rec_w * rec_h) as usize;
        let mut input_data = vec![0.0f32; 3 * plane];
        for y in 0..rec_h {
            for x in 0..rec_w {
                let p = resized.get_pixel(x, y);
                let idx = (y * rec_w + x) as usize;
                input_data[idx] = (p[2] as f32 / 255.0 - 0.5) / 0.5;
                input_data[plane + idx] = (p[1] as f32 / 255.0 - 0.5) / 0.5;
                input_data[2 * plane + idx] = (p[0] as f32 / 255.0 - 0.5) / 0.5;
            }
        }

        let tensor = Tensor::from_array(([1usize, 3, rec_h as usize, rec_w as usize], input_data))?;
        let mut rec = self
            .rec_session
            .lock()
            .map_err(|_| anyhow::anyhow!("rec_session mutex poisoned"))?;
        let outputs = rec.run(ort::inputs![tensor])?;
        let (shape, logits) = outputs[0].try_extract_tensor::<f32>()?;
        let seq_len = shape[1] as usize;
        let vocab_size = shape[2] as usize;

        let mut text = String::new();
        let mut prev_idx = 0usize;
        let mut prob_sum = 0.0f32;
        let mut count = 0usize;

        for t in 0..seq_len {
            let offset = t * vocab_size;
            let mut best_idx = 0usize;
            let mut best_prob = logits[offset];
            for c in 1..vocab_size {
                let p = logits[offset + c];
                if p > best_prob {
                    best_prob = p;
                    best_idx = c;
                }
            }

            if best_idx != 0 && best_idx != prev_idx {
                if let Some(ch_str) = self.keys.get(best_idx) {
                    text.push_str(ch_str);
                    prob_sum += best_prob;
                    count += 1;
                }
            }
            prev_idx = best_idx;
        }

        let avg_score = if count > 0 {
            prob_sum / count as f32
        } else {
            0.0
        };
        Ok((text, avg_score))
    }
}
