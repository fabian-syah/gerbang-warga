import io
import os
import time
import logging

import numpy as np
from fastapi import FastAPI, File, HTTPException, UploadFile
from PIL import Image
from rapidocr_onnxruntime import RapidOCR

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("paddle-ocr-test")

app = FastAPI(title="PaddleOCR (PP-OCR ONNX) Benchmark Service")

# In-memory CPU inference using PP-OCR models via ONNX Runtime.
# No uploaded image or recognized text is written to disk or logged.
num_threads = int(os.getenv("OCR_NUM_THREADS", "4"))
ocr = RapidOCR(
    intra_op_num_threads=num_threads,
    inter_op_num_threads=1,
)


@app.get("/health")
def health():
    return {"status": "ok", "engine": "rapidocr-onnxruntime", "threads": num_threads}


@app.post("/ocr")
async def run_ocr(file: UploadFile = File(...)):
    if not file.content_type or not file.content_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="File harus berupa gambar.")

    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="File gambar kosong.")

    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            rgb = img.convert("RGB")
            orig_w, orig_h = rgb.size
            arr = np.array(rgb)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Gagal membaca gambar: {exc}")

    t0 = time.perf_counter()
    results, _ = ocr(arr)
    ocr_ms = round((time.perf_counter() - t0) * 1000)

    raw_lines = []
    if results:
        for item in results:
            # item = [box, text, score]
            text = str(item[1])
            score = round(float(item[2]), 4)
            raw_lines.append({"text": text, "confidence": score})

    logger.info("OCR selesai orig=%dx%d lines=%d ocr_ms=%d", orig_w, orig_h, len(raw_lines), ocr_ms)

    return {
        "engine": "rapidocr-onnxruntime",
        "dimensions": f"{orig_w}x{orig_h}",
        "ocr_ms": ocr_ms,
        "raw_lines": raw_lines,
    }
