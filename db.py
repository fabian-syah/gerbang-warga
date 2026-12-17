import sqlite3
from datetime import datetime, timezone

from auth import hash_password
from config import (
    DATA_DIR,
    DB_PATH,
    DEFAULT_ADMIN_NAME,
    DEFAULT_ADMIN_PASSWORD,
    DEFAULT_ADMIN_USERNAME,
    PHOTOS_DIR,
)

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  nama TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','petugas','kantor')),
  aktif INTEGER NOT NULL DEFAULT 1,
  dibuat TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS warga (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  nik TEXT,
  foto TEXT NOT NULL,
  embedding BLOB NOT NULL,
  didaftarkan_oleh_id INTEGER,
  didaftarkan_oleh_nama TEXT NOT NULL,
  dibuat TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS log_main (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  warga_id INTEGER NOT NULL REFERENCES warga(id),
  nama TEXT NOT NULL,
  foto TEXT NOT NULL,
  waktu TEXT NOT NULL,
  petugas_id INTEGER,
  petugas_nama TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_log_warga_waktu ON log_main(warga_id, waktu DESC);
CREATE INDEX IF NOT EXISTS idx_log_waktu ON log_main(waktu DESC);
CREATE INDEX IF NOT EXISTS idx_warga_nama ON warga(nama);
"""


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=15.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA busy_timeout=15000;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def init_db() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    PHOTOS_DIR.mkdir(parents=True, exist_ok=True)
    with get_conn() as conn:
        cols = {
            r["name"]
            for r in conn.execute("PRAGMA table_info(users)").fetchall()
        }
        if cols and "username" not in cols:
            conn.executescript(
                "DROP TABLE IF EXISTS log_main; DROP TABLE IF EXISTS warga; DROP TABLE IF EXISTS users;"
            )
        conn.executescript(SCHEMA)
        count = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        if count == 0:
            conn.execute(
                "INSERT INTO users (username, nama, password_hash, role, aktif, dibuat) VALUES (?, ?, ?, 'admin', 1, ?)",
                (
                    DEFAULT_ADMIN_USERNAME,
                    DEFAULT_ADMIN_NAME,
                    hash_password(DEFAULT_ADMIN_PASSWORD),
                    datetime.now(timezone.utc).isoformat(),
                ),
            )
        conn.commit()
