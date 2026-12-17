import base64
import concurrent.futures
import sys
import urllib.request
from pathlib import Path

import cv2
import numpy as np
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import config  # noqa: E402
from main import app  # noqa: E402


def bgr_to_dataurl(img: np.ndarray) -> str:
    _, buf = cv2.imencode(".jpg", img)
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode()


def main() -> None:
    u1 = "https://raw.githubusercontent.com/opencv/opencv/master/samples/data/lena.jpg"
    img1 = cv2.imdecode(
        np.frombuffer(urllib.request.urlopen(u1).read(), np.uint8),
        cv2.IMREAD_COLOR,
    )
    h, w = img1.shape[:2]
    img1_b = cv2.warpAffine(img1, cv2.getRotationMatrix2D((w / 2, h / 2), 3, 1.0), (w, h))
    img1_c = cv2.warpAffine(img1, cv2.getRotationMatrix2D((w / 2, h / 2), -3, 1.0), (w, h))
    shots = [bgr_to_dataurl(img1), bgr_to_dataurl(img1_b), bgr_to_dataurl(img1_c)]
    scan_img = bgr_to_dataurl(img1)

    with TestClient(app) as client:
        # 1. Login admin & buat 2 akun petugas
        r_adm = client.post("/api/login", json={"username": "admin", "password": config.DEFAULT_ADMIN_PASSWORD})
        assert r_adm.status_code == 200, r_adm.text
        ha = {"Authorization": f"Bearer {r_adm.json()['token']}"}

        for uname, nama in [("petugas1", "Budi Petugas"), ("petugas2", "Siti Petugas")]:
            client.post(
                "/api/users",
                json={"username": uname, "nama": nama, "password": "pw123", "role": "petugas"},
                headers=ha,
            )

        t_p1 = client.post("/api/login", json={"username": "petugas1", "password": "pw123"}).json()["token"]
        t_p2 = client.post("/api/login", json={"username": "petugas2", "password": "pw123"}).json()["token"]
        hp1 = {"Authorization": f"Bearer {t_p1}"}
        hp2 = {"Authorization": f"Bearer {t_p2}"}

        # 2. 100 concurrent POST /api/warga -> 1x 200, 99x 409, 0x 500
        def do_reg(i: int):
            r = client.post("/api/warga", json={"nama": f"Uji_{i}", "nik": "", "images": shots}, headers=hp1)
            return r.status_code, (r.json().get("id") if r.status_code == 200 else None)

        with concurrent.futures.ThreadPoolExecutor(max_workers=32) as ex:
            reg_res = list(ex.map(do_reg, range(100)))
        reg_codes = [c for c, _ in reg_res]
        wid = next(i for _, i in reg_res if i is not None)
        assert reg_codes.count(200) == 1 and reg_codes.count(409) == 99 and reg_codes.count(500) == 0
        print("1. 100x POST /api/warga: 1x 200, 99x 409, 0x 500 OK")

        # 3. 100 concurrent POST /api/play dalam cooldown -> 1x 200, 99x 409, 0x 500
        config.PLAY_COOLDOWN_SECONDS = 15
        def do_play(_):
            return client.post("/api/play", json={"warga_id": wid, "image": scan_img}, headers=hp1).status_code

        with concurrent.futures.ThreadPoolExecutor(max_workers=32) as ex:
            play_codes = list(ex.map(do_play, range(100)))
        assert play_codes.count(200) == 1 and play_codes.count(409) == 99 and play_codes.count(500) == 0
        print("2. 100x POST /api/play (cooldown 15s): 1x 200, 99x 409, 0x 500 OK")

        # 4. Main berulang oleh petugas2 (setelah cooldown=0) & cek audit trail
        config.PLAY_COOLDOWN_SECONDS = 0
        r_play2 = client.post("/api/play", json={"warga_id": wid, "image": scan_img}, headers=hp2)
        assert r_play2.status_code == 200 and r_play2.json()["petugas_nama"] == "Siti Petugas"

        scan_res = client.post("/api/scan", json={"image": scan_img}, headers=hp1).json()
        assert scan_res["status"] == "played" and scan_res["total_main"] == 2 and scan_res["main_hari_ini"] == 2
        assert len(scan_res["riwayat_terakhir"]) == 2
        assert scan_res["riwayat_terakhir"][0]["petugas_nama"] == "Siti Petugas"
        print("3. Repeat play & audit trail petugas_nama OK")

        # 5. Cleanup
        assert client.delete(f"/api/warga/{wid}", headers=ha).status_code == 200
        print("CONCURRENCY_TEST_ALL_PASS")


if __name__ == "__main__":
    main()
