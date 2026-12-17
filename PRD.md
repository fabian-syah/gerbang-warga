# PRD MVP: Gerbang Warga

Dokumen ini adalah konteks utama untuk AI agent. Baca seluruhnya sebelum menulis kode. Bagian "Asumsi" menandai keputusan yang sudah diambil; jangan ditanyakan ulang kecuali bertentangan dengan kode yang ada.

## 1. Ringkasan

Aplikasi web **lokal dan offline** untuk mengontrol akses main. Setiap warga difoto saat mendaftar. Saat ingin main, wajahnya di-scan dan dicocokkan dengan database. Aturan utama: **setiap warga hanya boleh main 1 kali**. Kalau sudah pernah, sistem menampilkan tanggal, jam, dan foto saat main sebelumnya. Staf kantor bisa membuka web yang sama untuk melihat data.

## 2. Tujuan dan non-tujuan

**Tujuan**
1. Scan wajah sampai hasil tampil **di bawah 1 detik** (batas keras 4 detik) di PC biasa tanpa GPU.
2. Berjalan penuh tanpa internet dan tanpa API berbayar atau berkuota.
3. Mencegah satu orang main dua kali, termasuk dengan mendaftar dua kali.
4. Antarmuka sederhana untuk petugas non-teknis.

**Non-tujuan (jangan dibuat di MVP)**
- Liveness/anti-spoof (foto di HP), multi-lokasi, sinkronisasi cloud, aplikasi mobile native, ekspor laporan, notifikasi.

## 3. Pengguna dan role

| Role | Tugas | Akses |
|---|---|---|
| `petugas` | Di lokasi: mendaftarkan dan scan warga | Scan, Daftar, Riwayat (baca) |
| `kantor` | Memantau dari kantor | Riwayat (baca), Data warga (baca) |
| `admin` | Pengelola sistem | Semua akses, plus hapus warga |

Role **harus dicek di server** pada setiap endpoint, bukan hanya disembunyikan di UI.

## 4. Alur utama

1. **Daftar:** petugas mengambil 3 foto (sudut sedikit berbeda), mengisi nama dan NIK, lalu menyimpan.
2. **Scan:** kamera mengambil 1 frame, dikirim ke server, server mengembalikan salah satu status:
   - `noface`: tidak ada wajah terdeteksi (kamera tertutup, gelap, atau tidak ada orang). Tampil banner kuning dan tombol Scan ulang.
   - `unknown`: wajah ada tetapi tidak cocok dengan siapa pun. Tampil banner biru dan tombol "Daftarkan sekarang".
   - `new`: warga dikenali dan belum pernah main. Tampil banner hijau, nama, foto, kemiripan, tombol **Boleh main** dan **Batal**.
   - `played`: warga dikenali tetapi sudah pernah main. Tampil banner merah, nama, tanggal, jam, dan foto saat main sebelumnya.
3. **Boleh main:** menyimpan log (waktu, foto saat main). Tombol hanya aktif untuk status `new`.
4. **Riwayat dan Data warga:** tabel dengan pencarian nama. Admin bisa menghapus warga.

## 5. Persyaratan fungsional

- **F1 Login:** PIN per role. Server mengembalikan token sesi; token menentukan role.
- **F2 Daftar:** wajib tepat 3 foto, nama wajib, NIK opsional. Tiap foto harus mengandung tepat 1 wajah (ambil wajah terbesar bila ada lebih dari 1, tolak bila 0).
- **F3 Cegah dobel daftar:** sebelum menyimpan, cocokkan embedding rata-rata dengan database. Kalau skor >= ambang, tolak dengan HTTP 409 dan pesan `Wajah ini sudah terdaftar sebagai <nama>`.
- **F4 Scan:** deteksi wajah, buat embedding, cari kemiripan tertinggi. Skor >= ambang dianggap cocok.
- **F5 Play:** mencatat log. Harus **atomik**: dua permintaan bersamaan untuk warga yang sama hanya boleh berhasil sekali (constraint UNIQUE di database).
- **F6 Log:** daftar riwayat terbaru dulu, filter `?q=nama`.
- **F7 Hapus warga (admin):** menghapus warga, embedding, dan fotonya. Log dipertahankan dengan nama yang tersimpan (snapshot), atau ikut dihapus; pilih salah satu dan dokumentasikan.
- **F8 Pengukuran waktu:** respons `/api/scan` menyertakan `ms` (waktu proses server).

## 6. Tech stack

| Bagian | Pilihan |
|---|---|
| Bahasa backend | Python 3.10+ |
| Framework | FastAPI + Uvicorn |
| Deteksi wajah | OpenCV `FaceDetectorYN` dengan model **YuNet** (`face_detection_yunet_2023mar.onnx`) |
| Pengenalan wajah | OpenCV `FaceRecognizerSF` dengan model **SFace** (`face_recognition_sface_2021dec.onnx`), embedding 128 dimensi |
| Pencocokan | NumPy cosine similarity, semua embedding di-cache di memori |
| Database | SQLite (satu file `data/gerbang.db`) |
| Foto | Disimpan sebagai file JPEG di `data/photos/`, database hanya menyimpan path |
| Auth | PIN di-hash (bcrypt atau `hashlib.scrypt`), token acak bertanda waktu |
| Frontend | HTML + CSS + JavaScript murni (sudah ada: `static/index.html`, `style.css`, `app.js`) |
| Kamera | `getUserMedia` di `http://localhost` |

Dependensi: `fastapi`, `uvicorn`, `opencv-python`, `numpy`, `python-multipart`. Tanpa ORM; pakai modul `sqlite3` bawaan.

Model `.onnx` diunduh sekali dari OpenCV Zoo, disimpan di `models/`, lalu **tidak ada akses internet lagi saat runtime**. Jangan memakai CDN, font online, atau layanan eksternal apa pun.

## 7. Struktur proyek

```
gerbang/
  main.py            # FastAPI app, routes, mount static
  face.py            # load model, get_embedding(img), match()
  db.py              # koneksi SQLite, schema, query
  auth.py            # hash PIN, buat dan cek token, dependency role
  config.py          # ambang, PIN awal, path
  models/            # file .onnx
  data/              # gerbang.db, photos/ (jangan di-commit)
  static/            # frontend yang sudah jadi
  requirements.txt
  README.md          # cara instal dan jalankan, termasuk instalasi offline
```

## 8. Skema database

```sql
CREATE TABLE warga (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  nik TEXT,
  foto TEXT NOT NULL,            -- path foto profil
  embedding BLOB NOT NULL,       -- float32 x128, rata-rata 3 foto
  didaftarkan_oleh_id INTEGER,
  didaftarkan_oleh_nama TEXT NOT NULL,
  dibuat TEXT NOT NULL           -- ISO 8601 UTC
);

CREATE TABLE log_main (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  warga_id INTEGER NOT NULL REFERENCES warga(id),
  nama TEXT NOT NULL,            -- snapshot nama saat main
  foto TEXT NOT NULL,            -- path foto saat main
  waktu TEXT NOT NULL,           -- ISO 8601 UTC
  petugas_id INTEGER,
  petugas_nama TEXT NOT NULL
);

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  nama TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','petugas','kantor')),
  aktif INTEGER NOT NULL DEFAULT 1,
  dibuat TEXT NOT NULL
);
```

## 9. Kontrak API (sudah dipakai `static/app.js`; jangan ubah bentuknya)

Semua endpoint diawali `/api`. Selain `/login`, wajib header `Authorization: Bearer <token>`. Gambar dikirim sebagai data URL JPEG (base64). Kesalahan memakai format `{"detail": "pesan"}`.

| Method | Path | Role | Body | Respons |
|---|---|---|---|---|
| POST | `/login` | publik | `{username, password}` | `{token, user}`; 401 bila salah |
| GET | `/me` | semua | - | `{id, username, nama, role}` |
| GET/POST/PATCH/DELETE | `/users` | admin | data karyawan | daftar/kelola akun karyawan |
| POST | `/scan` | petugas, admin | `{image}` | `{status, warga?, similarity?, last?, total_main?, main_hari_ini?, riwayat_terakhir?, ms}` |
| POST | `/play` | petugas, admin | `{warga_id, image}` | `{warga_id, nama, foto, waktu, petugas_nama}`; 409 dalam cooldown 15 dtk |
| POST | `/warga` | petugas, admin | `{nama, nik, images:[3]}` | `{id}`; 400 bila wajah tidak valid, 409 bila sudah terdaftar |
| GET | `/warga` | kantor, admin | - | `[{id, nama, nik, foto, didaftarkan_oleh_nama, total_main, dibuat}]` |
| DELETE | `/warga/{id}` | admin | - | `{ok:true}` |
| GET | `/log?q=&tanggal=` | semua | - | `[{id, warga_id, nama, foto, waktu, petugas_nama}]`, terbaru dulu |

`status` pada `/scan` bernilai `noface`, `unknown`, `new`, atau `played`. Untuk `new` dan `played`, `warga` berisi `{id, nama, foto}`. Untuk `played`, `last` berisi `{waktu, foto}`. Kolom `foto` pada respons harus berupa URL yang bisa dipakai `<img src>` (misalnya `/media/photos/abc.jpg`); sajikan folder `data/photos` lewat route `/media`.

## 10. Aturan pengenalan wajah

- Ambang cosine similarity awal: **0.45** (`config.py`, mudah diubah). Naikkan bila ada salah cocok, turunkan bila warga yang sah sering ditolak.
- Selisih skor minimum antara peringkat 1 dan peringkat 2: **0.05** (`config.py`). Bila selisih < 0.05, hasil dianggap ragu (`unknown`) dan tidak menawarkan Boleh main (berlaku juga pada cek dobel daftar).
- Embedding saat daftar = rata-rata dari 3 embedding, lalu dinormalisasi.
- Muat model **sekali** saat server start. Simpan embedding semua warga di array NumPy; perbarui cache saat ada warga ditambah atau dihapus.
- Perkecil gambar ke lebar maksimum 640 px sebelum deteksi.
- Wajah terlalu kecil (lebar kurang dari sekitar 80 px) dianggap `noface`.
- Skor deteksi YuNet di bawah 0.8 dianggap `noface`.

## 11. Persyaratan non-fungsional

- **Kecepatan:** scan di bawah 1 detik end-to-end; waktu proses server di bawah 300 ms untuk sampai 100.000 warga.
- **Offline:** server dan browser di komputer yang sama, URL `http://localhost:8000`. Tidak ada request keluar.
- **Keamanan:** PIN tidak disimpan sebagai teks biasa; token kedaluwarsa (misalnya 12 jam); rate limit sederhana pada `/login` (misalnya 5 gagal per menit); server hanya bind ke `127.0.0.1` secara default.
- **Privasi:** wajah adalah data pribadi sensitif. Folder `data/` jangan dibuka ke publik, jangan di-commit ke Git, dan warga perlu tahu dan setuju fotonya disimpan.
- **Ketahanan:** konkurensi `/play` aman lewat UNIQUE constraint; SQLite memakai mode WAL.

## 12. Asumsi (sudah diputuskan)

1. Aturan "sudah 1x" berlaku **seumur hidup**, bukan per hari. (Kalau nanti diubah jadi per hari, hapus UNIQUE dan cek berdasarkan tanggal.)
2. Login memakai **PIN per role**. PIN awal diatur di `config.py` atau variabel lingkungan, lalu di-hash saat inisialisasi database.
3. Zona waktu tampilan: WIB (browser pengguna). Penyimpanan: UTC.
4. Satu webcam USB di komputer server; perangkat lain tidak dipakai sebagai kamera di MVP.

## 13. Kriteria penerimaan MVP

- [ ] Kamera ditutup lalu Scan menampilkan **Wajah tidak terdeteksi**, bukan "Belum terdaftar".
- [ ] Wajah yang belum terdaftar menampilkan "Belum terdaftar" dan tombol ke halaman Daftar.
- [ ] Setelah daftar 3 foto, scan wajah yang sama menampilkan status `new` dengan kemiripan >= ambang.
- [ ] Menekan Boleh main mencatat log; scan kedua menampilkan `played` dengan tanggal, jam, dan foto yang benar.
- [ ] Mendaftarkan orang yang sama dua kali ditolak (409).
- [ ] Dua permintaan `/play` bersamaan untuk warga yang sama: hanya satu berhasil.
- [ ] Role `kantor` tidak bisa memanggil `/scan`, `/play`, `POST /warga` (403), dan role `petugas` tidak bisa `DELETE`.
- [ ] Waktu `ms` pada `/scan` konsisten di bawah 300 ms di PC target.
- [ ] Seluruh aplikasi jalan dengan koneksi internet dimatikan.
- [ ] `README.md` menjelaskan instalasi, unduh model, menjalankan server, dan mengganti PIN.

## 14. Urutan pengerjaan yang disarankan untuk agent

1. `config.py`, `db.py` (skema dan inisialisasi), `auth.py` (hash PIN, token, dependency role).
2. `face.py`: muat model, `get_embedding`, `match`, cache embedding. Uji lepas dengan skrip kecil dan 2 foto.
3. Endpoint `/login`, `/warga` (daftar, daftar semua, hapus), dan route `/media`.
4. Endpoint `/scan` dan `/play`, termasuk pengukuran `ms` dan penanganan `noface`.
5. Endpoint `/log`, pasang `static/` di `/`, uji dengan frontend yang ada.
6. Rate limit login, `README.md`, `requirements.txt`, lalu jalankan semua kriteria penerimaan.

## 15. Aturan untuk agent

- Jangan mengubah `static/` kecuali ada bug yang dibuktikan; kontrak API di bagian 9 adalah acuannya.
- Jangan menambah dependensi berat (TensorFlow, PyTorch, dlib) atau layanan cloud.
- Jangan menambah fitur di luar MVP (bagian 2, non-tujuan).
- Setiap keputusan di luar dokumen ini: pilih opsi paling sederhana, lalu catat di `README.md`.
