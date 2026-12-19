FROM rust:trixie AS builder
WORKDIR /app
COPY Cargo.toml ./
COPY crates ./crates
RUN cargo build --release --workspace

# Build-time only stage to extract the exact PP-OCRv4 ONNX models & character dictionary
# bundled in rapidocr-onnxruntime. No Python is included in the final runtime image.
FROM python:3.11-slim AS ppocr-models
RUN pip install --no-cache-dir rapidocr-onnxruntime==1.4.3 \
    && mkdir -p /models \
    && python -c "\
import os, shutil, sysconfig, onnxruntime as ort; \
m = os.path.join(sysconfig.get_paths()['purelib'], 'rapidocr_onnxruntime', 'models'); \
[shutil.copy(os.path.join(m, f), os.path.join('/models', f)) for f in os.listdir(m) if f.endswith('.onnx')]; \
rec_candidates = [f for f in os.listdir('/models') if 'rec' in f and f.endswith('.onnx')]; \
assert rec_candidates, f'no rec model in {os.listdir(\"/models\")}'; \
det_candidates = [f for f in os.listdir('/models') if 'det' in f and f.endswith('.onnx')]; \
assert det_candidates, f'no det model in {os.listdir(\"/models\")}'; \
shutil.copy(os.path.join('/models', det_candidates[0]), '/models/ch_PP-OCRv4_det_infer.onnx') if det_candidates[0] != 'ch_PP-OCRv4_det_infer.onnx' else None; \
shutil.copy(os.path.join('/models', rec_candidates[0]), '/models/ch_PP-OCRv4_rec_infer.onnx') if rec_candidates[0] != 'ch_PP-OCRv4_rec_infer.onnx' else None; \
sess = ort.InferenceSession('/models/ch_PP-OCRv4_rec_infer.onnx'); \
chars = sess.get_modelmeta().custom_metadata_map['character']; \
open('/models/ppocr_keys_v1.txt', 'w', encoding='utf-8').write(chars); \
print('Models ready:', sorted(os.listdir('/models')))"

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    libgomp1 \
    libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /app/models \
    && curl -fsSL -o /app/models/text-detection.onnx https://ocrs-models.s3-accelerate.amazonaws.com/text-detection.onnx \
    && curl -fsSL -o /app/models/text-recognition.onnx https://ocrs-models.s3-accelerate.amazonaws.com/text-recognition.onnx
COPY --from=ppocr-models /models/ch_PP-OCRv4_det_infer.onnx /app/models/ch_PP-OCRv4_det_infer.onnx
COPY --from=ppocr-models /models/ch_PP-OCRv4_rec_infer.onnx /app/models/ch_PP-OCRv4_rec_infer.onnx
COPY --from=ppocr-models /models/ppocr_keys_v1.txt /app/models/ppocr_keys_v1.txt
COPY --from=builder /app/target/release/gerbang-api /usr/local/bin/gerbang-api
COPY --from=builder /app/target/release/gerbang-worker /usr/local/bin/gerbang-worker
COPY migrations /app/migrations
WORKDIR /app
