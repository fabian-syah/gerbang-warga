"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Html5Qrcode } from "html5-qrcode";

interface QrScannerPanelProps {
  onScan: (decodedText: string) => void;
}

const READER_ID = "gw-qr-reader";

export function QrScannerPanel({ onScan }: QrScannerPanelProps) {
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const scannerRef = useRef<Html5Qrcode | null>(null);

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

  async function startScanner() {
    setScanError(null);
    await stopScanner();

    try {
      const { Html5Qrcode: Html5QrcodeCls } = await import("html5-qrcode");
      const scanner = new Html5QrcodeCls(READER_ID);
      scannerRef.current = scanner;
      setScanning(true);

      await scanner.start(
        { facingMode: "environment" },
        { fps: 10, qrbox: { width: 240, height: 240 } },
        (decodedText) => {
          void stopScanner();
          onScan(decodedText);
        },
        () => {
          // ignore per-frame decode misses
        }
      );
    } catch {
      setScanning(false);
      setScanError(
        "Tidak bisa menyalakan kamera belakang. Pastikan izin kamera aktif atau gunakan kolom kode QR manual."
      );
    }
  }

  return (
    <div className="space-y-4">
      <div
        id={READER_ID}
        className={`overflow-hidden rounded-lg border border-[#CBD5E1] bg-[#0F172A] ${
          scanning ? "min-h-[260px]" : "hidden"
        }`}
      />

      {scanError && (
        <div className="rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]">
          {scanError}
        </div>
      )}

      <div className="flex flex-col gap-3 sm:flex-row">
        {!scanning ? (
          <button
            type="button"
            onClick={() => void startScanner()}
            className="min-h-[52px] flex-1 rounded-lg bg-[#1D4ED8] px-5 py-3 text-base font-semibold text-white hover:bg-[#1E40AF]"
          >
            Buka Kamera Scan QR
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void stopScanner()}
            className="min-h-[52px] flex-1 rounded-lg border border-[#CBD5E1] bg-white px-5 py-3 text-base font-semibold text-[#0F172A] hover:bg-[#F1F5F9]"
          >
            Tutup Kamera Scanner
          </button>
        )}
      </div>
    </div>
  );
}
