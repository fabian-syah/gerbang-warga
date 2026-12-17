import sqlite3
import threading
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

import cv2
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import config
from auth import (
    check_rate_limit,
    create_token,
    hash_password,
    record_login_fail,
    require_role,
    reset_login_fail,
    verify_password,
)
from config import HOST, MAX_IMAGE_WIDTH, PHOTOS_DIR, PORT, STATIC_DIR
from db import get_conn, init_db
from face import (
    add_to_cache,
    average_embeddings,
    decode_data_url,
    get_embedding,
    init_models,
    load_cache,
    match_embedding,
    remove_from_cache,
)

WIB = timezone(timedelta(hours=7))


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    init_models()
    with get_conn() as conn:
        load_cache(conn)
    yield


app = FastAPI(title="Gerbang Warga", lifespan=lifespan)
_warga_lock = threading.Lock()
_play_lock = threading.Lock()


class LoginReq(BaseModel):
    username: str
    password: str


class UserCreateReq(BaseModel):
    username: str
    nama: str
    password: str
    role: str


class UserPatchReq(BaseModel):
    nama: str | None = None
    role: str | None = None
    aktif: int | None = None
    password: str | None = None


class WargaReq(BaseModel):
    nama: str
    nik: str | None = ""
    images: list[str]


class ScanReq(BaseModel):
    image: str


class PlayReq(BaseModel):
    warga_id: int
    image: str


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _wib_date(iso_str: str) -> str:
    return datetime.fromisoformat(iso_str).astimezone(WIB).strftime("%Y-%m-%d")


def _save_jpeg(img, prefix: str = "") -> str:
    h, w = img.shape[:2]
    if w > MAX_IMAGE_WIDTH:
        scale = MAX_IMAGE_WIDTH / w
        img = cv2.resize(img, (MAX_IMAGE_WIDTH, int(round(h * scale))))
    filename = f"{prefix}{uuid.uuid4().hex}.jpg"
    path = PHOTOS_DIR / filename
    cv2.imwrite(str(path), img, [cv2.IMWRITE_JPEG_QUALITY, 80])
    return f"/media/photos/{filename}"


@app.post("/api/login")
def login(body: LoginReq, request: Request):
    ip = request.client.host if request.client else "local"
    check_rate_limit(ip)
    with get_conn() as conn:
        row = conn.execute(
            "SELECT id, username, nama, password_hash, role, aktif FROM users WHERE username = ?",
            (body.username.strip(),),
        ).fetchone()
    if row is None or not row["aktif"] or not verify_password(body.password, row["password_hash"]):
        record_login_fail(ip)
        raise HTTPException(status_code=401, detail="Username atau password salah")
    reset_login_fail(ip)
    user = {
        "id": row["id"],
        "username": row["username"],
        "nama": row["nama"],
        "role": row["role"],
    }
    return {"token": create_token(user), "user": user}


@app.get("/api/me")
def me(user: dict = Depends(require_role("admin", "petugas", "kantor"))):
    return user


@app.get("/api/users")
def list_users(_user: dict = Depends(require_role("admin"))):
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, username, nama, role, aktif, dibuat FROM users ORDER BY id"
        ).fetchall()
    return [dict(r) for r in rows]


@app.post("/api/users")
def create_user(body: UserCreateReq, _user: dict = Depends(require_role("admin"))):
    username = body.username.strip()
    nama = body.nama.strip()
    if not username or not nama or not body.password:
        raise HTTPException(status_code=400, detail="Username, nama, dan password wajib diisi")
    if body.role not in ("admin", "petugas", "kantor"):
        raise HTTPException(status_code=400, detail="Role tidak valid")
    try:
        with get_conn() as conn:
            cur = conn.execute(
                "INSERT INTO users (username, nama, password_hash, role, aktif, dibuat) VALUES (?, ?, ?, ?, 1, ?)",
                (username, nama, hash_password(body.password), body.role, _utc_now()),
            )
            conn.commit()
            uid = int(cur.lastrowid)
    except sqlite3.IntegrityError:
        raise HTTPException(status_code=409, detail="Username sudah dipakai")
    return {"id": uid, "username": username, "nama": nama, "role": body.role, "aktif": 1}


@app.patch("/api/users/{user_id}")
def update_user(
    user_id: int,
    body: UserPatchReq,
    current_user: dict = Depends(require_role("admin")),
):
    if user_id == current_user["id"] and body.aktif == 0:
        raise HTTPException(status_code=400, detail="Tidak bisa menonaktifkan akun sendiri")
    if body.role is not None and body.role not in ("admin", "petugas", "kantor"):
        raise HTTPException(status_code=400, detail="Role tidak valid")
    fields, params = [], []
    if body.nama is not None:
        fields.append("nama = ?")
        params.append(body.nama.strip())
    if body.role is not None:
        fields.append("role = ?")
        params.append(body.role)
    if body.aktif is not None:
        fields.append("aktif = ?")
        params.append(1 if body.aktif else 0)
    if body.password:
        fields.append("password_hash = ?")
        params.append(hash_password(body.password))
    if not fields:
        raise HTTPException(status_code=400, detail="Tidak ada perubahan")
    params.append(user_id)
    with get_conn() as conn:
        cur = conn.execute(f"UPDATE users SET {', '.join(fields)} WHERE id = ?", params)
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="User tidak ditemukan")
    return {"ok": True}


@app.delete("/api/users/{user_id}")
def delete_user(user_id: int, current_user: dict = Depends(require_role("admin"))):
    if user_id == current_user["id"]:
        raise HTTPException(status_code=400, detail="Tidak bisa menghapus akun sendiri")
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="User tidak ditemukan")
    return {"ok": True}


@app.post("/api/warga")
def create_warga(body: WargaReq, user: dict = Depends(require_role("petugas", "admin"))):
    nama = body.nama.strip()
    if not nama:
        raise HTTPException(status_code=400, detail="Nama wajib diisi")
    if len(body.images) != 3:
        raise HTTPException(status_code=400, detail="Wajib tepat 3 foto")

    embeddings = []
    first_img = None
    for idx, data_url in enumerate(body.images):
        try:
            img = decode_data_url(data_url)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        if idx == 0:
            first_img = img
        emb = get_embedding(img)
        if emb is None:
            raise HTTPException(
                status_code=400,
                detail=f"Wajah tidak terdeteksi pada foto ke-{idx + 1}",
            )
        embeddings.append(emb)

    avg_emb = average_embeddings(embeddings)
    with _warga_lock:
        matched_id, _ = match_embedding(avg_emb)
        if matched_id is not None:
            with get_conn() as conn:
                existing = conn.execute(
                    "SELECT nama FROM warga WHERE id = ?", (matched_id,)
                ).fetchone()
            existing_nama = existing["nama"] if existing else "warga lain"
            raise HTTPException(
                status_code=409,
                detail=f"Wajah ini sudah terdaftar sebagai {existing_nama}",
            )

        foto_url = _save_jpeg(first_img, "warga_")
        dibuat = _utc_now()
        nik = (body.nik or "").strip() or None
        with get_conn() as conn:
            cur = conn.execute(
                "INSERT INTO warga (nama, nik, foto, embedding, didaftarkan_oleh_id, didaftarkan_oleh_nama, dibuat) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (nama, nik, foto_url, avg_emb.tobytes(), user["id"], user["nama"], dibuat),
            )
            conn.commit()
            warga_id = int(cur.lastrowid)

        add_to_cache(warga_id, avg_emb)
    return {"id": warga_id}


@app.get("/api/warga")
def list_warga(
    limit: int = 200,
    offset: int = 0,
    _user: dict = Depends(require_role("kantor", "admin")),
):
    limit = max(1, min(limit, 1000))
    offset = max(0, offset)
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT w.id, w.nama, w.nik, w.foto, w.didaftarkan_oleh_nama, w.dibuat,
                   COUNT(l.id) AS total_main
            FROM warga w
            LEFT JOIN log_main l ON l.warga_id = w.id
            GROUP BY w.id
            ORDER BY w.id DESC
            LIMIT ? OFFSET ?
            """,
            (limit, offset),
        ).fetchall()
    return [dict(r) for r in rows]


@app.get("/api/warga/{warga_id}")
def get_warga_detail(warga_id: int, _user: dict = Depends(require_role("kantor", "admin"))):
    with get_conn() as conn:
        w = conn.execute(
            "SELECT id, nama, nik, foto, didaftarkan_oleh_nama, dibuat FROM warga WHERE id = ?",
            (warga_id,),
        ).fetchone()
        if w is None:
            raise HTTPException(status_code=404, detail="Warga tidak ditemukan")
        logs = conn.execute(
            "SELECT waktu, petugas_nama, foto FROM log_main WHERE warga_id = ? ORDER BY id DESC",
            (warga_id,),
        ).fetchall()
    return {
        "id": w["id"],
        "nama": w["nama"],
        "nik": w["nik"],
        "foto": w["foto"],
        "didaftarkan_oleh": w["didaftarkan_oleh_nama"],
        "created_at": w["dibuat"],
        "total_kunjungan": len(logs),
        "riwayat": [
            {
                "waktu": r["waktu"],
                "petugas": r["petugas_nama"],
                "status": "Tercatat",
                "foto": r["foto"],
            }
            for r in logs
        ],
    }


@app.delete("/api/warga/{warga_id}")
def delete_warga(warga_id: int, _user: dict = Depends(require_role("admin"))):
    with _warga_lock:
        with get_conn() as conn:
            row = conn.execute(
                "SELECT foto FROM warga WHERE id = ?", (warga_id,)
            ).fetchone()
            if row is None:
                raise HTTPException(status_code=404, detail="Warga tidak ditemukan")
            conn.execute("DELETE FROM log_main WHERE warga_id = ?", (warga_id,))
            conn.execute("DELETE FROM warga WHERE id = ?", (warga_id,))
            conn.commit()

        remove_from_cache(warga_id)
    foto_name = row["foto"].rsplit("/", 1)[-1]
    foto_path = PHOTOS_DIR / foto_name
    if foto_path.exists():
        foto_path.unlink(missing_ok=True)
    return {"ok": True}


@app.post("/api/scan")
def scan(body: ScanReq, _user: dict = Depends(require_role("petugas", "admin"))):
    t0 = time.perf_counter()
    try:
        img = decode_data_url(body.image)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    emb = get_embedding(img)
    if emb is None:
        ms = int(round((time.perf_counter() - t0) * 1000))
        return {"status": "noface", "ms": ms}

    matched_id, sim = match_embedding(emb)
    if matched_id is None:
        ms = int(round((time.perf_counter() - t0) * 1000))
        return {"status": "unknown", "ms": ms}

    with get_conn() as conn:
        warga = conn.execute(
            "SELECT id, nama, foto FROM warga WHERE id = ?", (matched_id,)
        ).fetchone()
        if warga is None:
            ms = int(round((time.perf_counter() - t0) * 1000))
            return {"status": "unknown", "ms": ms}
        logs = conn.execute(
            "SELECT waktu, foto, petugas_nama FROM log_main WHERE warga_id = ? ORDER BY id DESC",
            (matched_id,),
        ).fetchall()

    ms = int(round((time.perf_counter() - t0) * 1000))
    warga_dict = dict(warga)
    if logs:
        today_wib = datetime.now(WIB).strftime("%Y-%m-%d")
        main_hari_ini = sum(1 for r in logs if _wib_date(r["waktu"]) == today_wib)
        last = {"waktu": logs[0]["waktu"], "foto": logs[0]["foto"]}
        return {
            "status": "played",
            "warga": warga_dict,
            "last": last,
            "total_main": len(logs),
            "main_hari_ini": main_hari_ini,
            "riwayat_terakhir": [dict(r) for r in logs[:5]],
            "ms": ms,
        }
    return {
        "status": "new",
        "warga": warga_dict,
        "similarity": round(sim, 4),
        "ms": ms,
    }


@app.post("/api/play")
def play(body: PlayReq, user: dict = Depends(require_role("petugas", "admin"))):
    try:
        img = decode_data_url(body.image)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    with _play_lock:
        with get_conn() as conn:
            warga = conn.execute(
                "SELECT id, nama FROM warga WHERE id = ?", (body.warga_id,)
            ).fetchone()
            if warga is None:
                raise HTTPException(status_code=404, detail="Warga tidak ditemukan")

            if config.PLAY_COOLDOWN_SECONDS > 0:
                last = conn.execute(
                    "SELECT waktu FROM log_main WHERE warga_id = ? ORDER BY id DESC LIMIT 1",
                    (body.warga_id,),
                ).fetchone()
                if last is not None:
                    elapsed = (
                        datetime.now(timezone.utc)
                        - datetime.fromisoformat(last["waktu"])
                    ).total_seconds()
                    if elapsed < config.PLAY_COOLDOWN_SECONDS:
                        raise HTTPException(
                            status_code=409,
                            detail=f"Warga ini baru saja dicatat ({int(elapsed)} detik lalu)",
                        )

            foto_url = _save_jpeg(img, "play_")
            waktu = _utc_now()
            conn.execute(
                "INSERT INTO log_main (warga_id, nama, foto, waktu, petugas_id, petugas_nama) VALUES (?, ?, ?, ?, ?, ?)",
                (warga["id"], warga["nama"], foto_url, waktu, user["id"], user["nama"]),
            )
            conn.commit()

    return {
        "warga_id": warga["id"],
        "nama": warga["nama"],
        "foto": foto_url,
        "waktu": waktu,
        "petugas_nama": user["nama"],
    }


@app.get("/api/log")
def list_log(
    q: str = "",
    tanggal: str = "",
    limit: int = 200,
    offset: int = 0,
    _user: dict = Depends(require_role("admin", "petugas", "kantor")),
):
    q_clean = q.strip()
    limit = max(1, min(limit, 1000))
    offset = max(0, offset)
    where, params = [], []
    if q_clean:
        where.append("(nama LIKE ? OR petugas_nama LIKE ?)")
        params.extend([f"%{q_clean}%", f"%{q_clean}%"])
    if tanggal.strip():
        d_wib = datetime.strptime(tanggal.strip(), "%Y-%m-%d").replace(tzinfo=WIB)
        start_utc = d_wib.astimezone(timezone.utc).isoformat()
        end_utc = (d_wib + timedelta(days=1)).astimezone(timezone.utc).isoformat()
        where.append("waktu >= ? AND waktu < ?")
        params.extend([start_utc, end_utc])
    clause = f"WHERE {' AND '.join(where)}" if where else ""
    params.extend([limit, offset])
    with get_conn() as conn:
        rows = conn.execute(
            f"SELECT id, warga_id, nama, foto, waktu, petugas_nama FROM log_main {clause} ORDER BY id DESC LIMIT ? OFFSET ?",
            params,
        ).fetchall()
    return [dict(r) for r in rows]


PHOTOS_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/media/photos", StaticFiles(directory=str(PHOTOS_DIR)), name="media")
app.mount("/", StaticFiles(directory=str(STATIC_DIR), html=True), name="static")

if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host=HOST, port=PORT, workers=1)
