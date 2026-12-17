import os
import secrets
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
PHOTOS_DIR = DATA_DIR / "photos"
DB_PATH = DATA_DIR / "gerbang.db"
MODELS_DIR = BASE_DIR / "models"
STATIC_DIR = BASE_DIR / "static"

YUNET_MODEL = MODELS_DIR / "face_detection_yunet_2023mar.onnx"
SFACE_MODEL = MODELS_DIR / "face_recognition_sface_2021dec.onnx"

SIMILARITY_THRESHOLD = float(os.getenv("SIMILARITY_THRESHOLD", "0.45"))
MIN_SCORE_GAP = float(os.getenv("MIN_SCORE_GAP", "0.05"))
YUNET_SCORE_THRESHOLD = 0.8
MIN_FACE_WIDTH = 80
MAX_IMAGE_WIDTH = 640

TOKEN_TTL_DAYS = int(os.getenv("TOKEN_TTL_DAYS", "30"))
TOKEN_TTL_SECONDS = TOKEN_TTL_DAYS * 86400
LOGIN_MAX_FAILS = 5
LOGIN_WINDOW_SECONDS = 60

HOST = os.getenv("HOST", "127.0.0.1")
PORT = int(os.getenv("PORT", "8000"))

PLAY_COOLDOWN_SECONDS = int(os.getenv("PLAY_COOLDOWN_SECONDS", "15"))

DEFAULT_ADMIN_USERNAME = os.getenv("ADMIN_USERNAME", "admin")
DEFAULT_ADMIN_NAME = os.getenv("ADMIN_NAME", "Administrator")
DEFAULT_ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "admin123")


def get_secret_key() -> bytes:
    env_secret = os.getenv("GERBANG_SECRET")
    if env_secret:
        return env_secret.encode("utf-8")
    secret_file = DATA_DIR / ".secret"
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if secret_file.exists():
        return secret_file.read_bytes().strip()
    key = secrets.token_bytes(32)
    secret_file.write_bytes(key)
    return key
