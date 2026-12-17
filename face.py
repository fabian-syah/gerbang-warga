import base64
import threading
import cv2
import numpy as np
from config import (
    MAX_IMAGE_WIDTH,
    MIN_FACE_WIDTH,
    MIN_SCORE_GAP,
    SFACE_MODEL,
    SIMILARITY_THRESHOLD,
    YUNET_MODEL,
    YUNET_SCORE_THRESHOLD,
)

_lock = threading.Lock()
_tls = threading.local()
_cache_ids: list[int] = []
_cache_matrix: np.ndarray | None = None


def _get_models() -> tuple[cv2.FaceDetectorYN, cv2.FaceRecognizerSF]:
    det = getattr(_tls, "detector", None)
    rec = getattr(_tls, "recognizer", None)
    if det is None or rec is None:
        if not YUNET_MODEL.exists() or not SFACE_MODEL.exists():
            raise FileNotFoundError(
                f"Model ONNX tidak ditemukan di {YUNET_MODEL.parent}. Unduh terlebih dahulu."
            )
        det = cv2.FaceDetectorYN.create(
            str(YUNET_MODEL),
            "",
            (320, 320),
            YUNET_SCORE_THRESHOLD,
            0.3,
            5000,
        )
        rec = cv2.FaceRecognizerSF.create(str(SFACE_MODEL), "")
        _tls.detector = det
        _tls.recognizer = rec
    return det, rec


def init_models() -> None:
    _get_models()


def decode_data_url(data_url: str) -> np.ndarray:
    if "," in data_url:
        _, b64 = data_url.split(",", 1)
    else:
        b64 = data_url
    raw = base64.b64decode(b64)
    arr = np.frombuffer(raw, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("Gambar tidak valid")
    return img


def get_embedding(img: np.ndarray) -> np.ndarray | None:
    det, rec = _get_models()
    h, w = img.shape[:2]
    if w > MAX_IMAGE_WIDTH:
        scale = MAX_IMAGE_WIDTH / w
        img = cv2.resize(img, (MAX_IMAGE_WIDTH, int(round(h * scale))))
        h, w = img.shape[:2]

    det.setInputSize((w, h))
    _, faces = det.detect(img)
    if faces is None or len(faces) == 0:
        return None
    areas = faces[:, 2] * faces[:, 3]
    face = faces[int(np.argmax(areas))]
    if face[2] < MIN_FACE_WIDTH or face[14] < YUNET_SCORE_THRESHOLD:
        return None
    aligned = rec.alignCrop(img, face)
    feat = rec.feature(aligned)

    emb = feat.flatten().astype(np.float32)
    norm = float(np.linalg.norm(emb))
    if norm > 0:
        emb /= norm
    return emb


def average_embeddings(embeddings: list[np.ndarray]) -> np.ndarray:
    avg = np.mean(np.stack(embeddings, axis=0), axis=0).astype(np.float32)
    norm = float(np.linalg.norm(avg))
    if norm > 0:
        avg /= norm
    return avg


def load_cache(conn) -> None:
    global _cache_ids, _cache_matrix
    rows = conn.execute("SELECT id, embedding FROM warga ORDER BY id").fetchall()
    with _lock:
        _cache_ids = [int(r["id"]) for r in rows]
        if rows:
            _cache_matrix = np.stack(
                [np.frombuffer(r["embedding"], dtype=np.float32).copy() for r in rows],
                axis=0,
            )
        else:
            _cache_matrix = None


def add_to_cache(warga_id: int, emb: np.ndarray) -> None:
    global _cache_matrix
    with _lock:
        _cache_ids.append(warga_id)
        row = emb.reshape(1, -1).astype(np.float32)
        _cache_matrix = row if _cache_matrix is None else np.vstack([_cache_matrix, row])


def remove_from_cache(warga_id: int) -> None:
    global _cache_ids, _cache_matrix
    with _lock:
        if warga_id not in _cache_ids:
            return
        idx = _cache_ids.index(warga_id)
        _cache_ids.pop(idx)
        if _cache_matrix is not None:
            _cache_matrix = np.delete(_cache_matrix, idx, axis=0)
            if len(_cache_ids) == 0:
                _cache_matrix = None


def match_embedding(emb: np.ndarray) -> tuple[int | None, float]:
    with _lock:
        if _cache_matrix is None or len(_cache_ids) == 0:
            return None, 0.0
        scores = _cache_matrix @ emb
        if len(scores) == 1:
            best_score = float(scores[0])
            if best_score >= SIMILARITY_THRESHOLD:
                return _cache_ids[0], best_score
            return None, best_score
        top2_idx = np.argpartition(scores, -2)[-2:]
        if scores[top2_idx[1]] >= scores[top2_idx[0]]:
            best_idx, second_idx = int(top2_idx[1]), int(top2_idx[0])
        else:
            best_idx, second_idx = int(top2_idx[0]), int(top2_idx[1])
        best_score = float(scores[best_idx])
        second_score = float(scores[second_idx])
        if best_score >= SIMILARITY_THRESHOLD and (best_score - second_score) >= MIN_SCORE_GAP:
            return _cache_ids[best_idx], best_score
        return None, best_score
