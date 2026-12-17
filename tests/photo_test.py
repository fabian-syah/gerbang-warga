import sys
from itertools import combinations
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import face  # noqa: E402

PHOTOS_DIR = Path(__file__).resolve().parent / "photos"


def main() -> None:
    if not PHOTOS_DIR.exists():
        print(f"Folder {PHOTOS_DIR} belum ada. Buat subfolder per orang, misal:")
        print("  tests/photos/budi/1.jpg, 2.jpg")
        print("  tests/photos/ani/1.jpg, 2.jpg")
        return

    face.init_models()
    samples: list[tuple[str, str, np.ndarray]] = []
    for person_dir in sorted(PHOTOS_DIR.iterdir()):
        if not person_dir.is_dir():
            continue
        for img_path in sorted(person_dir.iterdir()):
            if img_path.suffix.lower() not in {".jpg", ".jpeg", ".png", ".webp"}:
                continue
            img = cv2.imread(str(img_path))
            if img is None:
                continue
            emb = face.get_embedding(img)
            if emb is None:
                print(f"[NOFACE] {person_dir.name}/{img_path.name}")
                continue
            samples.append((person_dir.name, img_path.name, emb))

    if len(samples) < 2:
        print("Butuh minimal 2 foto berwajah di tests/photos/<orang>/<file>.jpg")
        return

    print(f"{'Tipe':<10} | {'Pasangan':<40} | {'Skor':>6}")
    print("-" * 62)
    same_scores, diff_scores = [], []
    for (p1, f1, e1), (p2, f2, e2) in combinations(samples, 2):
        score = float(np.dot(e1, e2))
        tipe = "SAMA" if p1 == p2 else "BEDA"
        (same_scores if p1 == p2 else diff_scores).append(score)
        print(f"{tipe:<10} | {p1}/{f1} vs {p2}/{f2:<18} | {score:>6.3f}")

    if same_scores:
        print(f"\nSAMA: min={min(same_scores):.3f}, avg={np.mean(same_scores):.3f}, max={max(same_scores):.3f}")
    if diff_scores:
        print(f"BEDA: min={min(diff_scores):.3f}, avg={np.mean(diff_scores):.3f}, max={max(diff_scores):.3f}")


if __name__ == "__main__":
    main()
