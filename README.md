# Gerbang Warga

Aplikasi web lokal dan offline untuk mengontrol akses main berbasis pengenalan wajah (YuNet + SFace).

## 1. Instalasi

Pastikan Python 3.10+ terpasang, lalu instal dependensi:

```bash
pip install -r requirements.txt
```

Untuk instalasi offline di PC target, unduh wheel terlebih dahulu di komputer yang terhubung internet:

```bash
pip download -r requirements.txt -d wheels/
# Di PC target:
pip install --no-index --find-links=wheels/ -r requirements.txt
```

## 2. Unduh Model (Sekali Saja)

Unduh dua file model ONNX dari OpenCV Zoo ke folder `models/`:

```bash
mkdir -p models
curl -L -o models/face_detection_yunet_2023mar.onnx https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx
curl -L -o models/face_recognition_sface_2021dec.onnx https://github.com/opencv/opencv_zoo/raw/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx
```

Setelah model ada di `models/`, aplikasi berjalan penuh tanpa koneksi internet.

## 3. Menjalankan Server

Server hanya bind ke `127.0.0.1` secara default:

```bash
uvicorn main:app --host 127.0.0.1 --port 8000
```

Buka `http://localhost:8000` di browser.

Untuk akses banyak perangkat di LAN, set `HOST=0.0.0.0` (wajib tetap **1 worker** agar cache RAM sinkron):

```bash
HOST=0.0.0.0 PORT=8000 python main.py
```

### HTTPS Lokal Gratis (Untuk Kamera HP/Tablet di LAN)

Browser memblokir kamera pada IP LAN non-`localhost` jika tidak memakai HTTPS:
- **Opsi Caddy:** `caddy reverse-proxy --from https://192.168.1.10:8443 --to http://127.0.0.1:8000 --internal-certs`
- **Opsi OpenSSL self-signed:**
  ```bash
  openssl req -x509 -newkey rsa:2048 -keyout key.pem -out cert.pem -days 365 -nodes -subj "/CN=gerbang.local"
  uvicorn main:app --host 0.0.0.0 --port 8443 --workers 1 --ssl-keyfile key.pem --ssl-certfile cert.pem
  ```

## 4. Akun Admin Awal

Saat pertama kali dijalankan, sistem membuat 1 akun admin awal:
- `username`: `admin` (env `ADMIN_USERNAME`)
- `password`: `admin123` (env `ADMIN_PASSWORD`)

Setelah login sebagai `admin`, buat akun `petugas` dan `kantor` lewat endpoint `/api/users`.

## 5. Catatan Teknis

- **Hapus warga (Admin):** menghapus data warga, embedding, foto, serta entri `log_main` milik warga tersebut.
- **Database:** SQLite (`data/gerbang.db`) dengan mode `WAL` dan constraint `UNIQUE` pada `log_main.warga_id` untuk menjamin aturan 1x main secara atomik.
