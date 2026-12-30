"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Html5Qrcode } from "html5-qrcode";

interface QrScannerPanelProps {
  onScan: (decodedText: string) => void;
  /** Keep camera live after each scan so petugas can scan continuously ("next-next-next"). */
  keepAlive?: boolean;
  /** Cooldown in ms before re-triggering the exact same QR code. */
  sameCodeCooldownMs?: number;
}

const READER_ID = "gw-qr-reader";

export function QrScannerPanel({
  onScan,
  keepAlive = true,
  sameCodeCooldownMs = 2500,
}: QrScannerPanelProps) {
  const [scanning, setScanning] = useState(false);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [deviceIds, setDeviceIds] = useState<string[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const onScanRef = useRef(onScan);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: "", at: 0 });

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  const stopScanner = useCallback(async () => {
    const instance = scannerRef.current;
    scannerRef.current = null;
    if (instance) {
      try {
        if (instance.isScanning) {
          await instance.stop();
        }
        instance.clear();
      } catch {
        // ignore stop errors
      }
    }
    setScanning(false);
  }, []);

  useEffect(() => {
    return () => {
      void stopScanner();
    };
  }, [stopScanner]);

  const refreshDevices = useCallback(async (): Promise<string[]> => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const ids = list.filter((d) => d.kind === "videoinput" && d.deviceId).map((d) => d.deviceId);
      setDeviceIds(ids);
      return ids;
    } catch {
      return [];
    }
  }, []);

  const startScanner = useCallback(
    async (mode: "environment" | "user", deviceId?: string | null) => {
      setScanError(null);
      await stopScanner();

      try {
        const { Html5Qrcode: Html5QrcodeCls } = await import("html5-qrcode");
        const scanner = new Html5QrcodeCls(READER_ID);
        scannerRef.current = scanner;
        setScanning(true);

        const cameraTarget: string | { facingMode: "environment" | "user" } = deviceId
          ? deviceId
          : { facingMode: mode };

        await scanner.start(
          cameraTarget,
          { fps: 10, qrbox: { width: 240, height: 240 } },
          (decodedText) => {
            const trimmed = decodedText.trim();
            if (!trimmed) return;
            const now = Date.now();
            // Cooldown ONLY for the exact same QR code so different citizens scan immediately
            if (
              lastScanRef.current.code === trimmed &&
              now - lastScanRef.current.at < sameCodeCooldownMs
            ) {
              return;
            }
            lastScanRef.current = { code: trimmed, at: now };
            if (!keepAlive) {
              void stopScanner();
            }
            onScanRef.current(trimmed);
          },
          () => {
            // ignore per-frame decode misses
          }
        );
        void refreshDevices();
      } catch {
        setScanning(false);
        setScanError(
          "Tidak bisa menyalakan kamera ini. Coba ganti kamera atau gunakan Scanner 2D USB / input kode QR."
        );
      }
    },
    [stopScanner, refreshDevices, keepAlive, sameCodeCooldownMs]
  );

  async function handleSwitchCamera() {
    const nextFacing: "environment" | "user" = facing === "environment" ? "user" : "environment";
    const ids = deviceIds.length > 0 ? deviceIds : await refreshDevices();
    setFacing(nextFacing);

    if (ids.length > 1) {
      const currentIdx = ids.findIndex((id) => id === activeDeviceId);
      const nextId = ids[(currentIdx + 1) % ids.length];
      setActiveDeviceId(nextId);
      await startScanner(nextFacing, nextId);
      return;
    }

    setActiveDeviceId(null);
    await startScanner(nextFacing, null);
  }

  return (
    <div className="space-y-3">
      <div
        id={READER_ID}
        className={`overflow-hidden rounded-2xl border border-slate-200 bg-slate-900 ${
          scanning ? "min-h-[260px]" : "hidden"
        }`}
      />

      {scanError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">
          {scanError}
        </div>
      )}

      <div className="flex flex-col gap-2.5 sm:flex-row">
        {!scanning ? (
          <button
            type="button"
            onClick={() => void startScanner(facing, activeDeviceId)}
            className="min-h-[50px] flex-1 rounded-2xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white transition hover:bg-slate-800 sm:text-base"
          >
            Buka Kamera Scan QR
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={() => void handleSwitchCamera()}
              className="min-h-[48px] flex-1 rounded-2xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-900 hover:bg-slate-50"
            >
              Ganti Kamera ({facing === "environment" ? "Belakang" : "Depan"})
            </button>
            <button
              type="button"
              onClick={() => void stopScanner()}
              className="min-h-[48px] rounded-2xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Tutup Kamera
            </button>
          </>
        )}
      </div>
    </div>
  );
}
