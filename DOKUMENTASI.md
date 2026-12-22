# Dokumentasi Lengkap — Gerbang Warga

> **Gerbang Warga** adalah aplikasi web pendaftaran, verifikasi e-KTP & wajah, check-in QR code, sistem blokir (ban) berlapis, manajemen petugas/admin (RBAC), pembaruan realtime (SSE), serta fitur undian berhadiah untuk kegiatan warga/pembagian sembako — berjalan **100% lokal (self-hosted)** tanpa layanan AI cloud pihak ketiga.

---

## 1. Gambaran Umum & Fungsi Utama

### Masalah yang Diselesaikan
Pada kegiatan warga berskala besar (misal pembagian sembako, acara RT/RW, atau kontrol akses pos), pencatatan manual lambat dan rawan kecurangan (pakai KTP/QR orang lain, warga yang diblokir mendaftar ulang dengan nama/KTP berbeda, atau antrean menumpuk).

### Fungsi Utama Web
1. **Pendaftaran Warga Mandiri (`/`) — Tanpa Login**
   - Ambil foto KTP (tombol **Kamera Belakang** atau **Pilih File / Galeri**).
   - Optimasi gambar otomatis di browser (resize maks `1280px` JPEG `0.85` untuk foto HP besar agar upload cepat dan tidak merusak akurasi OCR).
   - Pembacaan otomatis 12 kolom e-KTP (NIK, Nama, Tempat/Tgl Lahir, Jenis Kelamin, Alamat, RT/RW, Kel/Desa, Kecamatan, Agama, Status Perkawinan, Pekerjaan) menggunakan **PP-OCRv4 ONNX di Rust (`ort`)**.
   - Pengambilan **foto wajah live** wajib dari kamera (non-mirror default, watermark waktu WIB, dan verifikasi gerakan *head-turn liveness* berbasis analisis frame).
   - Pencegahan duplikat NIK (`409 Conflict`) dan blokir otomatis warga yang berstatus **ban** baik lewat kecocokan **NIK** maupun **wajah** (`403 Forbidden`, menampilkan alasan ban).
   - Pembuatan tiket **QR Code** yang bisa langsung diunduh sebagai PNG.

2. **Cek & Unduh Ulang QR via NIK (`/cek-qr`) — Publik**
   - Warga yang lupa/kehilangan QR cukup memasukkan 16 digit NIK.
   - Demi privasi, halaman publik hanya menampilkan **gambar QR**, tombol **Download QR (PNG)**, dan **nama tersamar** (tanpa alamat, foto, atau status ban).

3. **Dashboard & Scanner Petugas (`/petugas`, `/petugas/login`, `/petugas/daftar`)**
   - Login khusus petugas/admin (**tidak ada halaman/endpoint register publik**).
   - Scan QR dengan kamera belakang (`html5-qrcode`) atau pencarian manual menggunakan 16 digit NIK / kode tiket.
   - Menampilkan biodata lengkap, foto KTP, foto wajah (bisa diperbesar/lightbox), riwayat kunjungan, indikator edit pasca-OCR, dan peringatan **ban match** / **duplicate face match**.
   - **Verifikasi Wajah Langsung** di depan petugas menggunakan **YuNet + SFace ONNX** (cosine similarity threshold `0.363`).
   - Check-in berulang di hari yang sama diperbolehkan (tidak ada blokir anti-passback harian, hanya warga berstatus `is_banned = TRUE` yang diblokir) untuk mendukung pengambilan di cabang/pos berbeda.
   - Input **Nomor Undian** opsional saat check-in (unik; menolak duplikat dengan `409 Conflict`).
   - Tab **Warga Saya** untuk melihat warga yang pernah didaftarkan atau di-scan oleh petugas tersebut.
   - Sinkronisasi **realtime** via SSE dengan indikator **Live / Offline** di header.

4. **Dashboard Admin RBAC (`/admin`)**
   - Tab **Ringkasan**: Statistik total warga, kunjungan hari ini, total banned, total petugas.
   - Tab **Warga**: Pencarian, filter aktif/ban, edit biodata, ban/unban, unduh QR, hapus permanen.
   - Tab **Petugas**: Tambah, edit, reset password, hapus akun petugas/admin (dengan statistik jumlah didaftarkan & discan).
   - Tab **Daftar Ban**: Daftar seluruh warga yang sedang diblokir beserta alasan dan pelaku.
   - Tab **Log Kunjungan**: Filter berdasarkan status (`diterima`/`ditolak`) dan tanggal, serta hapus log.
   - Tab **Undian**:
     - Kartu statistik realtime (**Total Peserta Undian**, **Sudah Menang**, **Sisa Peserta**).
     - **Panel Kocok Undian** dengan animasi acak nomor & nama (±3 detik) sebelum menetapkan pemenang resmi dari database (`ORDER BY random() LIMIT 1`, mengecualikan warga ban & yang sudah menang).
     - Riwayat pemenang (bisa hapus per pemenang atau reset semua pemenang) serta pencarian & tabel seluruh peserta bernomor undian.
   - Tab **Audit Log**: Catatan append-only (read-only) untuk semua aksi sensitif (ban, unban, edit/hapus warga, kocok/hapus/reset undian, dll).
   - Sinkronisasi **realtime** via SSE dengan badge **Live / Offline**.

5. **Desain UI/UX Ramah Pengguna**
   - Tema terang kontras tinggi (`#F8FAFC` / `#FFFFFF`, teks `#0F172A`, `color-scheme: light` agar tidak rusak oleh dark mode OS).
   - Ukuran font minimal `16px`, tinggi tombol/input minimal `48px`, font monospace untuk NIK/RT-RW/tanggal/nomor undian.
   - Bahasa Indonesia sederhana, flat, bersih, tanpa gradien neon atau emoji.

---

## 2. Arsitektur Sistem

```text
Browser (HP / Desktop)
  │
  ▼
Frontend: Next.js 16 (App Router, TypeScript, Tailwind CSS)
  │  ├── REST API (JSON / Multipart FormData)
  │  └── SSE Stream (/api/v1/events/stream) ──► Realtime Live Sync
  ▼
Reverse Proxy (Caddy / Nginx Host)
  │
  ▼
Backend API: gerbang-api (Rust / Axum 0.7)
  ├── Face Recognition Lokal: YuNet (deteksi) + SFace (embedding) via ONNX Runtime (ort)
  ├── Enkripsi AES-256-GCM (NIK, nama, biodata, foto KTP, foto wajah) + HMAC-SHA256 (hash NIK)
  ├── Broadcast Channel (tokio::sync::broadcast) ──► SSE Events
  ├── Auth Sesi Petugas/Admin (Redis) & RBAC
  │
  ├──► PgBouncer ──► PostgreSQL 16 (residents, petugas, kunjungan, undian_pemenang, audit_logs)
  └──► Redis 7 (antrean OCR Streams, status job, rate limit, sesi login)
         ▲
         │
OCR Worker: gerbang-worker (Rust)
  └── PP-OCRv4 ONNX (det + rec + ppocr_keys_v1.txt) via ort (tanpa Python di runtime)
      + Fallback opsional: ocrs (OCR_ENGINE=ocrs)
```

---

## 3. Tech Stack Lengkap

### Frontend (`frontend/`)
| Teknologi | Versi | Fungsi |
| :--- | :--- | :--- |
| **Next.js (App Router, Turbopack)** | `16.5.3` | Framework React SSR/SSG & routing |
| **React / React DOM** | `19.3.1` | Library UI |
| **TypeScript** | `^5` | Pengetikan statis |
| **Tailwind CSS** | `4.3.3` | Styling utility-first (tema terang kontras tinggi) |
| **html5-qrcode** | `^2.3.9` | Pemindai QR Code kamera belakang di browser |
| **qrcode** | `^1.5.4` | Generator QR Code (Data URL / PNG siap unduh) |
| **EventSource (Web API)** | Native | Koneksi SSE realtime untuk `/admin` dan `/petugas` |
| **ESLint** | `^10` | Linting kode |

### Backend API & Worker (`rust-backend/`)
| Teknologi / Crate | Versi | Fungsi |
| :--- | :--- | :--- |
| **Rust** | Workspace | Bahasa backend berperforma tinggi & hemat RAM |
| **Axum** | `0.7` | Web framework HTTP, routing, multipart upload, SSE |
| **Tokio** | `1` (`full`) | Runtime async & `broadcast` channel untuk SSE |
| **SQLx** | `0.8` | Query PostgreSQL async + UUID + Chrono |
| **Redis crate** | `0.27` | Antrean OCR Streams, status job, sesi login, rate limiting |
| **ort (ONNX Runtime)** | `2.0.0-rc.15` | Inferensi lokal CPU untuk **PP-OCRv4**, **YuNet**, dan **SFace** (zero Python) |
| **ocrs** + **rten** | `0.12` / `0.24` | Engine OCR cadangan (`OCR_ENGINE=ocrs`) |
| **image** + **imageproc** | `0.25` | Dekode gambar, resize (`FilterType::Triangle`), preprocessing KTP & crop wajah |
| **aes-gcm** + **hmac** + **sha2** | `0.10` / `0.12` / `0.10` | Enkripsi data pribadi (AES-256-GCM) & blind index NIK (HMAC-SHA256) |
| **tower-http** | `0.6` | CORS, gzip compression, body limit (`32 MB`), timeout (`15s`), tracing |
| **prometheus** | `0.13` | Metrik operasional (`/metrics`) |
| **tracing** + **tracing-subscriber** | `0.1` / `0.3` | Logging terstruktur tanpa membocorkan PII/NIK |
| **uuid** + **chrono** + **serde** | `1` / `0.4` / `1` | ID UUID, timestamp UTC/WIB, serialisasi JSON |

### Infrastruktur & Model AI Lokal
| Komponen | Keterangan |
| :--- | :--- |
| **PostgreSQL 16 (Alpine)** | Database utama (tabel `residents`, `petugas`, `kunjungan`, `undian_pemenang`, `audit_logs`) |
| **PgBouncer** | Connection pooling mode `transaction` (`MAX_CLIENT_CONN=500`, `DEFAULT_POOL_SIZE=25`, `scram-sha-256`) |
| **Redis 7 (Alpine)** | Persistence AOF, antrean job OCR (`ocr:jobs`), cache sesi login petugas/admin |
| **Caddy 2 (Alpine)** | Reverse proxy & TLS otomatis (opsional; bisa dilewati jika host sudah memakai Nginx) |
| **Docker & Docker Compose** | Orkestrasi seluruh layanan backend |
| **PP-OCRv4 ONNX** | Deteksi & pengenalan teks e-KTP di dalam `gerbang-worker` (diekstrak saat build Docker) |
| **YuNet (`face_detection_yunet_2023mar.onnx`)** | Deteksi lokasi wajah & crop ketat (+15% margin) di `gerbang-api` |
| **SFace (`face_recognition_sface_2021dec.onnx`)** | Ekstraksi embedding wajah 128-dimensi (cosine threshold `0.363`) |

---

## 4. Struktur Direktori & Penjelasan Setiap File

### Root (`gerbang-warga/`)
| Path | Fungsi |
| :--- | :--- |
| `DOKUMENTASI.md` | Rangkuman dokumentasi lengkap proyek (file ini) |
| `PRD.md` | Dokumen kebutuhan produk (Product Requirements Document) |
| `README.md` | Pengantar awal / panduan singkat repo |
| `.gitignore` | Mengabaikan file sensitif & hasil build (`.env`, `*.db`, `node_modules/`, `.next/`, `target/`, `rust-backend/test-images/`) |
| `models/face_detection_yunet_2023mar.onnx` | Model ONNX YuNet untuk deteksi wajah (di-mount read-only ke container API) |
| `models/face_recognition_sface_2021dec.onnx` | Model ONNX SFace untuk ekstraksi embedding wajah |

### Frontend (`frontend/`)
| Path | Fungsi |
| :--- | :--- |
| `package.json` | Daftar dependency & script npm (`dev`, `build`, `start`, `lint`) |
| `next.config.ts` | Konfigurasi Next.js |
| `tsconfig.json` | Konfigurasi TypeScript |
| `eslint.config.mjs` | Konfigurasi ESLint |
| `src/app/layout.tsx` | Layout utama aplikasi |
| `src/app/globals.css` | Stylesheet global, Tailwind v4, memaksa `color-scheme: light` dan kontras teks gelap pada input |
| `src/app/page.tsx` | Halaman utama pendaftaran warga mandiri (`/`) |
| `src/app/cek-qr/page.tsx` | Halaman publik cek & unduh ulang QR berdasarkan NIK (`/cek-qr`) |
| `src/app/petugas/login/page.tsx` | Halaman login petugas & admin (`/petugas/login`) |
| `src/app/petugas/page.tsx` | Dashboard petugas: scan QR, cari NIK, verifikasi wajah, check-in/tolak, input nomor undian, ban/unban, tab Warga Saya, status Live SSE |
| `src/app/petugas/daftar/page.tsx` | Halaman petugas untuk mendaftarkan warga secara langsung (`/petugas/daftar`) |
| `src/app/admin/page.tsx` | Dashboard admin RBAC: Ringkasan, Warga, Petugas, Daftar Ban, Log Kunjungan, **Undian** (kocok animasi + peserta + riwayat pemenang), Audit Log, status Live SSE |
| `src/components/KtpRegistrationFlow.tsx` | Alur lengkap pendaftaran: upload/kamera KTP, optimasi ukuran gambar di browser, polling OCR `500 ms`, form review 12 field, tracking edit pasca-OCR, kamera wajah, penanganan error ban/duplikat, tiket QR |
| `src/components/LiveFaceCamera.tsx` | Komponen kamera wajah wajib live: pilih kamera depan/belakang, default non-mirror, deteksi *head-turn liveness* (YCbCr skin-tone centroid + motion diff), watermark waktu WIB |
| `src/components/QrScannerPanel.tsx` | Komponen pemindai QR menggunakan `html5-qrcode` |
| `src/hooks/useRealtimeEvents.ts` | Custom React hook `EventSource` ke `/api/v1/events/stream` dengan `withCredentials: true`, `?token=`, dan auto-reconnect |
| `src/lib/api.ts` | Klien HTTP terpusat untuk semua endpoint OCR, warga, QR, petugas, admin, dan undian |
| `src/lib/qr.ts` | Utilitas generator & unduh gambar QR Code (PNG) |
| `src/types/ocr.ts` | Definisi tipe TypeScript untuk seluruh payload dan respons API |

### Rust Backend (`rust-backend/`)
| Path | Fungsi |
| :--- | :--- |
| `Cargo.toml` | Konfigurasi workspace Rust (`api`, `worker`, `core`) |
| `Dockerfile` | Multi-stage build untuk `gerbang-api`, `gerbang-worker`, dan ekstraksi model PP-OCRv4 ONNX (tanpa Python di image runtime) |
| `docker-compose.yml` | Definisi service Docker: `postgres`, `pgbouncer`, `redis`, `api`, `worker`, `caddy` |
| `Caddyfile` | Konfigurasi reverse proxy Caddy |
| `.env.example` | Contoh konfigurasi environment variable (database, Redis, kunci enkripsi, akun default, threshold wajah) |
| `README.md` | Catatan teknis backend Rust |
| `crates/core/src/lib.rs` | Export modul core bersama |
| `crates/core/src/crypto.rs` | Enkripsi/dekripsi `AES-256-GCM`, `HMAC-SHA256` NIK pepper, decode hex key |
| `crates/core/src/nik.rs` | Validasi format NIK 16 digit |
| `crates/core/src/types.rs` | Struct data bersama (`JobResponse`, `JobStatus`, hasil OCR, dll) |
| `crates/api/src/main.rs` | Server utama Axum: routing, OCR job API, pendaftaran warga (cek ban NIK/wajah & duplikat NIK), login/logout sesi Redis, check-in/tolak + nomor undian, verifikasi wajah, ban/unban, **SSE `/api/v1/events/stream`**, auto-migrasi DB & seed akun default, batas upload (`MAX_IMAGE_BYTES=30 MB`, `DefaultBodyLimit=32 MB`) |
| `crates/api/src/admin.rs` | Handler endpoint publik `qr-by-nik`, `petugas/my-warga`, RBAC admin CRUD (stats, petugas, warga, bans, logs, audit logs), serta seluruh endpoint **Undian** (`list`, `draw`, `delete winner`, `reset`) |
| `crates/api/src/face.rs` | Integrasi ONNX Runtime (`ort`) untuk **YuNet** (deteksi & crop wajah) dan **SFace** (embedding 128-dim & cosine similarity) |
| `crates/worker/src/main.rs` | Konsumen Redis Streams (`ocr:jobs`), preprocessing gambar (`>1024px` downscale `FilterType::Triangle`, RGB asli), pemanggilan engine OCR, log durasi tanpa PII |
| `crates/worker/src/paddle.rs` | Implementasi murni Rust **PP-OCRv4 ONNX** (`det` + `rec` + `ppocr_keys_v1.txt`) menggunakan `ort` |
| `crates/worker/src/parser.rs` | Parser KTP berbasis bounding box (`parse_ktp_boxes`) dengan estimasi kemiringan kartu (*slope*), validasi tipe field, normalisasi typo Indonesia (`LAKILAKI` → `LAKI-LAKI`, `BELUMKAWIN` → `BELUM KAWIN`, `SLAM` → `ISLAM`), dan fallback `parse_ktp_text` untuk `ocrs` |
| `migrations/001_init.sql` | Skema awal `residents` |
| `migrations/002_petugas_kunjungan.sql` | Tabel `petugas` dan `kunjungan` |
| `migrations/003_ban_and_face_embedding.sql` | Kolom ban (`is_banned`, `ban_reason`, `banned_at`, `banned_by`) & `face_embedding` |
| `migrations/004_rbac_admin.sql` | Kolom `role` (`petugas`/`admin`) pada `petugas` |
| `migrations/005_registered_by.sql` | Kolom `registered_by` pada `residents` |
| `migrations/006_anti_fraud.sql` | Kolom `ktp_enc`, `edited_after_ocr`, `edited_fields`, `liveness_challenge`, tabel `audit_logs` |
| `k6/load_test.js` | Script uji beban API dengan k6 |
| `paddle-ocr-test/` | Service uji coba Python/FastAPI (`rapidocr-onnxruntime`) terpisah untuk pembanding akurasi/kecepatan (tidak dipakai di produksi) |
| `docker-compose.paddle.yml` | Compose terpisah khusus untuk `paddle-ocr-test` |

### File Legacy / Pengujian (Root)
File berikut merupakan prototipe awal berbasis Python + SQLite (tidak lagi dipakai oleh stack utama Rust + PostgreSQL + Next.js):
- `main.py`, `auth.py`, `config.py`, `db.py`, `face.py`, `requirements.txt`
- `static/` (`index.html`, `app.js`, `style.css`)
- `data/` (`gerbang.db`, `photos/`, `.secret`) — **diabaikan Git**
- `tests/` (`concurrency_test.py`, `load_test.py`, `photo_test.py`, `photos/`)

---

## 5. Daftar Endpoint API Utama

### Publik (Warga)
| Method | Path | Deskripsi |
| :--- | :--- | :--- |
| `POST` | `/api/v1/ocr/jobs` | Upload foto KTP (`consent=true`, `image`, maks 30 MB) untuk diproses OCR |
| `GET` | `/api/v1/ocr/jobs/:job_id` | Cek status & hasil parsing OCR |
| `GET` | `/api/v1/ocr/jobs/:job_id/events` | Stream SSE status OCR job |
| `POST` | `/api/v1/warga/daftar` | Simpan pendaftaran warga baru (blokir `403` jika ban NIK/wajah, `409` jika NIK duplikat) |
| `GET` | `/api/v1/warga/qr-by-nik/:nik` | Ambil kembali token QR & nama tersamar berdasarkan 16 digit NIK |

### Petugas & Admin (Terautentikasi)
| Method | Path | Deskripsi |
| :--- | :--- | :--- |
| `POST` | `/api/v1/petugas/login` | Login petugas/admin → mengembalikan token sesi Redis |
| `POST` | `/api/v1/petugas/logout` | Logout & hapus sesi |
| `GET` | `/api/v1/petugas/me` | Profil & role user yang sedang login |
| `GET` | `/api/v1/events/stream` | **SSE realtime** (auth: Bearer / `?token=` / cookie, keep-alive 15s) |
| `GET` | `/api/v1/petugas/scan/:qr_or_id` | Lookup biodata lengkap, foto, riwayat, ban match, & duplicate face match |
| `GET` | `/api/v1/petugas/my-warga` | Daftar warga yang didaftarkan/discan oleh petugas login |
| `GET` | `/api/v1/petugas/my-warga/:id` | Detail warga milik petugas |
| `POST` | `/api/v1/petugas/warga/daftar-langsung` | Pendaftaran langsung oleh petugas (`registered_by` otomatis terisi) |
| `POST` | `/api/v1/petugas/warga/:id/checkin` | Check-in warga (boleh berulang di hari sama, tolak jika `is_banned = TRUE`, terima `nomor_undian` opsional) |
| `POST` | `/api/v1/petugas/warga/:id/tolak` | Catat penolakan warga |
| `POST` | `/api/v1/petugas/warga/:id/verify-face` | Verifikasi wajah langsung (YuNet + SFace cosine similarity) |
| `POST` | `/api/v1/petugas/warga/:id/ban` | Ban warga dengan alasan wajib |
| `POST` | `/api/v1/petugas/warga/:id/unban` | Cabut ban warga |

### Khusus Admin (`role = 'admin'`)
| Method | Path | Deskripsi |
| :--- | :--- | :--- |
| `GET` | `/api/v1/admin/stats` | Ringkasan statistik sistem |
| `GET` / `POST` | `/api/v1/admin/petugas` | List & tambah akun petugas/admin |
| `PUT` / `DELETE` | `/api/v1/admin/petugas/:id` | Edit / reset password / hapus petugas |
| `GET` | `/api/v1/admin/warga` | Daftar warga + pencarian & filter ban |
| `PUT` / `DELETE` | `/api/v1/admin/warga/:id` | Edit biodata / hapus permanen warga |
| `POST` | `/api/v1/admin/warga/:id/ban` & `/unban` | Ban / unban warga oleh admin |
| `GET` | `/api/v1/admin/bans` | Daftar warga yang sedang diblokir |
| `GET` / `DELETE` | `/api/v1/admin/logs` & `/:id` | Daftar & hapus log kunjungan |
| `GET` | `/api/v1/admin/audit-logs` | Audit log permanen (read-only) |
| `GET` | `/api/v1/admin/undian` | Daftar peserta bernomor undian, daftar pemenang, dan ringkasan |
| `POST` | `/api/v1/admin/undian/draw` | Kocok 1 pemenang acak dari peserta eligible (`hadiah` opsional) |
| `DELETE` | `/api/v1/admin/undian/winners/:id` | Hapus 1 data pemenang undian |
| `POST` | `/api/v1/admin/undian/reset` | Reset seluruh daftar pemenang undian |

### Operasional
- `GET /healthz` — Liveness probe
- `GET /readyz` — Readiness probe
- `GET /metrics` — Metrik Prometheus

---

## 6. Keamanan & Privasi Data
- **Enkripsi Data Sensitif:** NIK, nama, biodata KTP, foto wajah, dan foto KTP dienkripsi di database menggunakan **AES-256-GCM**.
- **Blind Index NIK:** Pencarian & pengecekan duplikat NIK memakai **HMAC-SHA256** dengan `NIK_HMAC_PEPPER` (tidak menyimpan NIK plaintext di indeks).
- **Tanpa Log PII:** Worker OCR hanya mencatat dimensi gambar, jumlah box, `preprocess_ms`, dan `ocr_ms` di level `info!`.
- **Dual-Layer Ban:** Pendaftaran & check-in memeriksa status ban berdasarkan **NIK** dan **embedding wajah (SFace)** agar warga yang diblokir tidak bisa lolos dengan KTP orang lain.
- **Anti-Kecurangan:** Melacak perubahan field pasca-OCR (`edited_after_ocr`, `edited_fields`), tantangan liveness kamera wajah, dan `audit_logs` append-only.
- **Batas Upload:** Backend mendukung foto hingga **30 MB** (`DefaultBodyLimit` **32 MB**), sementara frontend otomatis mengoptimasi foto KTP besar menjadi JPEG ~150–250 KB sebelum dikirim.

---

## 7. Environment Variable Penting (`rust-backend/.env`)

| Variable | Contoh / Default | Keterangan |
| :--- | :--- | :--- |
| `DATABASE_URL` | `postgres://gerbang:gerbang_secret@pgbouncer:5432/gerbang_warga` | URL PostgreSQL via PgBouncer |
| `REDIS_URL` | `redis://redis:6379` | URL Redis |
| `API_BIND` | `0.0.0.0:8080` | Alamat bind server API |
| `CORS_ORIGIN` | `http://localhost:3000` | Origin frontend yang diizinkan (wajib spesifik karena `allow_credentials(true)`) |
| `NIK_HMAC_PEPPER` | 64 hex chars (32 byte) | Kunci HMAC untuk blind index NIK |
| `DATA_ENC_KEY` | 64 hex chars (32 byte) | Kunci AES-256-GCM untuk enkripsi data warga |
| `OCR_ENGINE` | `paddle` | Engine OCR (`paddle` = PP-OCRv4 ONNX Rust, `ocrs` = fallback) |
| `WORKER_CONCURRENCY` | `4` | Jumlah worker OCR paralel |
| `FACE_MATCH_THRESHOLD` | `0.363` | Ambang cosine similarity resmi OpenCV SFace |
| `PETUGAS_DEFAULT_USER` / `PASS` / `NAME` | `petugas` / `...` / `Petugas Gerbang` | Akun petugas default (auto-seed saat startup) |
| `ADMIN_USERNAME` / `PASSWORD` / `NAME` | `admin` / `...` / `Administrator` | Akun admin default (auto-seed saat startup) |

Pada **frontend** (`frontend/.env.local` atau saat build):
- `NEXT_PUBLIC_API_URL` — Alamat dasar backend API (contoh: `https://cekwarga.my.id` atau `http://localhost`).

---

## 8. Menjalankan & Deploy

### Pengembangan Lokal
```bash
# 1. Backend (dengan Caddy di port 80/443)
cd rust-backend
cp .env.example .env
docker compose up --build -d

# 2. Frontend
cd ../frontend
npm install
npm run dev
```

### Deploy / Update di VPS (Host Menggunakan Nginx Reverse Proxy)
```bash
cd /opt/gerbang-warga
git pull origin main

# Jalankan backend tanpa caddy agar tidak bentrok port 80
cd rust-backend
docker compose up --build -d postgres pgbouncer redis api worker

# Build frontend
cd ../frontend
npm run build
```

> **Catatan konfigurasi Nginx di VPS:**
> - Atur `client_max_body_size 32M;` pada blok `server` agar selaras dengan batas API.
> - Untuk endpoint SSE `/api/v1/events/stream`, pastikan `proxy_buffering off;`, `proxy_cache off;`, dan `proxy_read_timeout 86400s;`.

---

## 9. Pembaruan v2 (Anak, Booth & Golden Ticket, Neobrutalism, Skala 10.000)

### A. Pendaftaran Anak & Flag `REQUIRE_HEAD_TURN`
- **Rute baru:** `/anak` (publik) dan `/petugas/daftar-anak` (petugas/admin).
- **Tanpa KTP/NIK/OCR:** hanya selfie kamera depan, nama anak, usia (`1–17`), checkbox persetujuan orang tua/wali (wajib), dan nama wali (opsional).
- **Validasi server YuNet (`crates/api/src/face.rs`):** tepat **1 wajah** (dengan IoU NMS), ukuran minimal `48×48px`, dan cek ketajaman Laplacian variance (`MIN_BLUR_VARIANCE = 18.0`).
- **Anti-duplikat & privasi UU PDP:** cek duplikat wajah via SFace (`409 FACE_ALREADY_REGISTERED`, tidak mengembalikan QR orang lain), tidak ada `/cek-qr` publik untuk anak, dan background task menghapus `face_enc`/`face_thumb_enc` anak setelah `RETENTION_DAYS` (default `30` hari).
- **Migrasi `007_anak.sql`:** menambah `kind`, `age_years`, `guardian_name_enc`, `consent_guardian_at`, `face_thumb_enc` di `residents`; `nik_hash`/`nik_enc` boleh `NULL` khusus `kind = 'anak'`.
- **Flag `REQUIRE_HEAD_TURN`:** default `false`, diekspos via `GET /api/v1/config/public`. Kode head-turn lama di `LiveFaceCamera.tsx` tetap dipertahankan.

### B. Checklist Golden Ticket (Manual Admin)
- **Migrasi `008_golden_ticket.sql`:** menambah kolom `golden_ticket BOOLEAN NOT NULL DEFAULT FALSE`, `golden_ticket_at TIMESTAMPTZ NULL`, dan `golden_ticket_by TEXT NULL` pada tabel `residents`, serta partial index `idx_residents_golden_ticket ON residents(id) WHERE golden_ticket = TRUE` (tetap mempertahankan `idx_residents_qr_token`).
- **Tanpa booth & tanpa gacha:** Golden Ticket sepenuhnya checklist manual oleh admin (bukan acak, tanpa kuota/probabilitas, dan tanpa halaman `/booth`).
- **Endpoint admin:**
  - `PUT /api/v1/admin/warga/:id/golden` — body `{ "golden_ticket": true | false }`; memperbarui status, `golden_ticket_at`, `golden_ticket_by`, mencatat ke `audit_logs`, dan mem-broadcast event realtime `golden_ticket_updated` via SSE `/api/v1/events/stream`.
  - `GET /api/v1/admin/golden` — ringkasan jumlah (`total_golden`, `total_dewasa`, `total_anak`) dan daftar warga dengan `golden_ticket = TRUE`.
- **UI `/admin`:**
  - Checkbox **Golden Ticket** + tombol **Simpan** langsung di tabel **Warga** dan modal **Edit Warga**, plus filter **Golden Ticket** di toolbar.
  - Tab **Golden Ticket** (terpisah dari tab **Undian**) menampilkan ringkasan realtime penerima (total, dewasa, anak) dan daftar penerima dengan tombol **Cabut & Simpan**.
- **UI `/petugas`:**
  - Endpoint lookup/scan QR petugas mengembalikan `golden_ticket`, `golden_ticket_at`, `golden_ticket_by`, `kind`, `usia`, dan `thumbnail_url` (dilindungi autentikasi petugas/admin).
  - Jika `golden_ticket === true`, banner mencolok **DAPAT GOLDEN TICKET** (`#FFC700`, border `3px solid #111`, ikon bintang + teks tebal + info waktu & admin) tampil paling atas pada hasil scan. Jika `false`, kartu warga tampil normal.

### C. UI Neobrutalism
- Token Tailwind v4 `@theme` di `frontend/src/app/globals.css`: latar `#FFF6E0`, tinta `#111111`, emas `#FFC700`, merah `#FF4D4D`, biru `#4D7CFF`, hijau `#2FD27A`, border `3px solid #111`, radius `12px`, shadow keras `4px 4px 0 #111`, `color-scheme: light`, dan menghormati `prefers-reduced-motion`.
- Font self-host via `next/font/google`: `Lexend` + `Space Mono`.
- Komponen dasar di `frontend/src/components/ui/index.tsx`: `Button`, `Card`, `Input`, `Badge`, `Alert`, `Tabs`, `Modal`, `Stepper`, `TicketCard`.
- Beranda `/` menampilkan dua tombol besar: **Daftar Dewasa (KTP)** dan **Daftar Anak**, plus **Cek QR Saya**.
- `html5-qrcode` di-lazy-load (`next/dynamic`, `ssr: false`) hanya di `/petugas` dan `/booth`.

### D. Skala 10.000 Warga & Catatan Operasional
- **Cache embedding in-memory** (`Arc<RwLock<Vec<CachedEmbedding>>>`) di `gerbang-api` untuk cek duplikat/ban wajah tanpa mendekripsi 10.000 baris per request.
- **`spawn_blocking` + `Semaphore`** (`FACE_MAX_CONCURRENCY`) untuk inferensi YuNet/SFace agar runtime async tidak terblokir.
- **Batas koneksi SSE** (`MAX_SSE_CONNECTIONS`, default `200`) + gauge Prometheus `sse_active_connections`.
- **Polling OCR backoff** (`1s → 2s`) di `KtpRegistrationFlow.tsx`.
- **Config tuning:** `rust-backend/nginx.conf.example`, `rust-backend/postgresql.conf.example`, `docker-compose.yml` (PgBouncer `MAX_CLIENT_CONN=1000`, `DEFAULT_POOL_SIZE=60`), dan script k6 `rust-backend/k6/load_test_v2.js`.
- **Env baru:** `REQUIRE_HEAD_TURN=false`, `RETENTION_DAYS=30`, `MAX_SSE_CONNECTIONS=200`, `FACE_MAX_CONCURRENCY=4`, `RATE_LIMIT_IP_PER_MIN=600`.
- **Saran operasional:** aktifkan **pra-registrasi online sebelum hari acara** agar di lokasi warga cukup scan QR; pastikan **bandwidth & kestabilan Wi-Fi/seluler venue** memadai karena itu sering menjadi bottleneck utama.

---

## 10. Routing Berbasis Subdomain (1 Next.js App + Nginx)

- **Middleware:** `frontend/src/middleware.ts` (aturan dilewati otomatis pada `localhost` / `127.0.0.1` agar dev lokal tetap bebas mengakses semua path).
- **Konfigurasi Nginx:** [nginx-subdomains.conf.example](file:///d:/bian/gerbang-warga/nginx-subdomains.conf.example) (`client_max_body_size 32M;`, proxy `/api/` ke `http://127.0.0.1:8088`, SSE `location = /api/v1/events/stream` dengan `proxy_buffering off; proxy_cache off; gzip off; proxy_read_timeout 3600s;`, proxy `/` ke `http://127.0.0.1:3000`).

| Subdomain | Tujuan / Rewrite | Akses Diblokir |
| :--- | :--- | :--- |
| `cekwarga.my.id` / `www.cekwarga.my.id` | Pendaftaran dewasa (KTP) & `/cek-qr` | `/petugas*`, `/admin*`, `/booth*` |
| `anak.cekwarga.my.id` | `/` → `/anak` (tanpa KTP/NIK) | `/cek-qr`, `/petugas*`, `/admin*`, `/booth*` |
| `petugas.cekwarga.my.id` | `/` → `/petugas` (izinkan `/petugas/login`) | `/admin*` |
| `admin.cekwarga.my.id` | `/` → `/admin` (izinkan `/petugas/login`) | — |
| `booth.cekwarga.my.id` | `/` → `/booth-scan` (scanner QR ringkas memakai API scan petugas & checklist `golden_ticket`) | `/admin*` |

- **Privasi publik:** Tombol/link **Login Petugas** telah dihapus dari seluruh halaman publik (`/`, `KtpRegistrationFlow`, `/anak`, `/cek-qr`).

---

## 11. Hardening Keamanan v2 (`feat/v2-hardening`)

- **Auth Cookie HttpOnly (Host-Only):**
  - Sesi petugas/admin disimpan via `Set-Cookie: gw_petugas_token=<token>; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200[; Secure]` (**tanpa `Domain=`**, sehingga host-only per subdomain).
  - Frontend **tidak lagi** menyimpan token di `localStorage`, `document.cookie`, atau mengirim `?token=` di `EventSource`.
  - Dukungan `?token=` pada SSE dimatikan secara default (`ALLOW_QUERY_TOKEN=false`).
  - `TraceLayer` hanya mencatat `method` dan `path` (tidak pernah mencatat query string).
- **Relative `/api` di Produksi:**
  - `NEXT_PUBLIC_API_URL=""` (gunakan `?? ""` di `frontend/src/lib/api.ts`, bukan `|| "http://localhost"`).
  - Jika di server VPS masih ada `.env.local` / `.env.production` dengan `NEXT_PUBLIC_API_URL` absolut, hapus/ubah menjadi kosong sebelum `npm run build`.
- **CSRF Antar-Subdomain:**
  - Middleware `csrf_origin_check` memverifikasi header `Origin` untuk semua request non-`GET`/`HEAD`/`OPTIONS` terhadap allowlist `ALLOWED_ORIGINS` (`403 Forbidden` jika tidak cocok).
- **Login Progressive Backoff (Tanpa Hard-Lock):**
  - Cooldown progresif per `(username, ip)` (`0, 0, 0, 2, 5, 10, 30, 60` detik) mengembalikan `429 Too Many Requests` + header `Retry-After` (tanpa menahan slot Tokio dengan `sleep`).
  - Hash dummy precomputed (`dummy_password_hash`) tetap dijalankan saat username tidak ditemukan untuk menyamakan waktu respons.
  - Peringatan `tracing::warn!` saat startup jika password default masih dipakai (tanpa mencatat nilai password).
- **Trusted Proxy IP:**
  - `X-Forwarded-For` / `X-Real-IP` hanya dipercaya jika peer TCP berada di `TRUSTED_PROXY_CIDRS`; IP diambil paling kanan yang bukan proxy tepercaya.
- **Docker Compose & Nginx:**
  - `postgres`, `pgbouncer`, dan `redis` tidak mem-publish port ke host; `api` hanya bind `127.0.0.1:8088:8080`.
  - `nginx-subdomains.conf.example` memakai allowlist presisi per subdomain, blok `/metrics` dan `/readyz` (`404`), dan `limit_req` untuk upload/login.
- **CI Workflow:** `.github/workflows/ci.yml` menjalankan `cargo fmt --check`, `cargo clippy --workspace --all-targets`, `cargo test --workspace`, serta `npm ci`, `npx tsc --noEmit`, dan `npm run build` (`NEXT_PUBLIC_API_URL=""`).
