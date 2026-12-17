import base64
import hashlib
import hmac
import json
import os
import time
from collections import defaultdict
from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from config import (
    LOGIN_MAX_FAILS,
    LOGIN_WINDOW_SECONDS,
    TOKEN_TTL_SECONDS,
    get_secret_key,
)

security = HTTPBearer(auto_error=False)
_failed_logins: dict[str, list[float]] = defaultdict(list)


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1)
    return f"{salt.hex()}:{dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        salt_hex, dk_hex = stored.split(":", 1)
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(dk_hex)
    except ValueError:
        return False
    actual = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1)
    return hmac.compare_digest(actual, expected)


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    pad = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + pad)


def create_token(user: dict) -> str:
    payload = {
        "id": user["id"],
        "username": user["username"],
        "nama": user["nama"],
        "role": user["role"],
        "exp": int(time.time()) + TOKEN_TTL_SECONDS,
    }
    body = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = hmac.new(get_secret_key(), body.encode("ascii"), hashlib.sha256).digest()
    return f"{body}.{_b64url_encode(sig)}"


def verify_token(token: str) -> dict:
    try:
        body, sig_b64 = token.split(".", 1)
        expected_sig = hmac.new(
            get_secret_key(), body.encode("ascii"), hashlib.sha256
        ).digest()
        if not hmac.compare_digest(_b64url_decode(sig_b64), expected_sig):
            raise ValueError("bad signature")
        payload = json.loads(_b64url_decode(body))
        if payload.get("exp", 0) < time.time():
            raise ValueError("expired")
        if payload.get("role") not in ("admin", "petugas", "kantor"):
            raise ValueError("bad role")
        return {
            "id": payload["id"],
            "username": payload["username"],
            "nama": payload["nama"],
            "role": payload["role"],
        }
    except Exception:
        raise HTTPException(status_code=401, detail="Sesi tidak valid atau kedaluwarsa")


def require_role(*allowed_roles: str):
    def _dep(
        creds: HTTPAuthorizationCredentials | None = Depends(security),
    ) -> dict:
        if creds is None or not creds.credentials:
            raise HTTPException(status_code=401, detail="Token diperlukan")
        user = verify_token(creds.credentials)
        if user["role"] not in allowed_roles:
            raise HTTPException(status_code=403, detail="Akses ditolak")
        return user

    return _dep


def check_rate_limit(ip: str) -> None:
    now = time.time()
    cutoff = now - LOGIN_WINDOW_SECONDS
    recent = [t for t in _failed_logins[ip] if t > cutoff]
    _failed_logins[ip] = recent
    if len(recent) >= LOGIN_MAX_FAILS:
        raise HTTPException(
            status_code=429,
            detail="Terlalu banyak percobaan login. Coba lagi nanti.",
        )


def record_login_fail(ip: str) -> None:
    _failed_logins[ip].append(time.time())


def reset_login_fail(ip: str) -> None:
    _failed_logins.pop(ip, None)
