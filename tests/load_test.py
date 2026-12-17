import os
import sqlite3
import sys
import tempfile
import time
from pathlib import Path

import numpy as np
import psutil

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import face  # noqa: E402

N = 100_000
RUNS = 200


def main() -> None:
    rng = np.random.default_rng(42)
    embs = rng.standard_normal((N, 128), dtype=np.float32)
    embs /= np.linalg.norm(embs, axis=1, keepdims=True)

    with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as tf:
        db_path = tf.name

    try:
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        conn.execute(
            "CREATE TABLE warga (id INTEGER PRIMARY KEY, embedding BLOB NOT NULL)"
        )
        conn.executemany(
            "INSERT INTO warga (id, embedding) VALUES (?, ?)",
            [(i + 1, embs[i].tobytes()) for i in range(N)],
        )
        conn.commit()

        proc = psutil.Process(os.getpid())
        rss_before = proc.memory_info().rss / (1024 * 1024)

        t0 = time.perf_counter()
        face.load_cache(conn)
        load_ms = (time.perf_counter() - t0) * 1000
        conn.close()

        rss_after = proc.memory_info().rss / (1024 * 1024)
        matrix_mb = face._cache_matrix.nbytes / (1024 * 1024)

        queries = rng.standard_normal((RUNS, 128), dtype=np.float32)
        queries /= np.linalg.norm(queries, axis=1, keepdims=True)

        # Warmup
        face.match_embedding(queries[0])

        times_ms = []
        for q in queries:
            t1 = time.perf_counter()
            face.match_embedding(q)
            times_ms.append((time.perf_counter() - t1) * 1000)

        avg_ms = float(np.mean(times_ms))
        p95_ms = float(np.percentile(times_ms, 95))

        print(f"N={N} | load_sqlite={load_ms:.1f} ms")
        print(f"match_avg={avg_ms:.2f} ms | match_p95={p95_ms:.2f} ms (target < 30 ms)")
        print(
            f"memory_matrix={matrix_mb:.1f} MB | rss_delta={rss_after - rss_before:.1f} MB | rss_total={rss_after:.1f} MB"
        )
    finally:
        if os.path.exists(db_path):
            os.remove(db_path)


if __name__ == "__main__":
    main()
