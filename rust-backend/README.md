# Gerbang Warga — Backend Rust (OCR KTP/NIK)

## Arsitektur
- `crates/core`: validasi NIK 16-digit Indonesia, enkripsi AES-256-GCM, HMAC-SHA256, tipe bersama.
- `crates/api`: server `axum` + `tokio`, rate limit Redis, upload multipart (maks 3 MB, magic bytes), SSE status job, Prometheus `/metrics`.
- `crates/worker`: consumer group Redis Streams (`ocr:jobs` + `ocr:dlq`), pra-proses `image`/`imageproc`, trait `OcrEngine` (`OCR_ENGINE=ocrs|ort`).

## Cara Menjalankan (Docker)
```bash
cp .env.example .env
# Edit .env dan ganti NIK_HMAC_PEPPER, DATA_ENC_KEY, ADMIN_API_TOKEN
docker compose up --build -d
```

## Uji Unit (di lingkungan dengan Rust)
```bash
cargo test --workspace
```

## Load Test
```bash
k6 run k6/load_test.js
```
