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

function isLikelyDesktopOrWebcam(trackLabel?: string, totalCameras?: number): boolean {
  if (typeof navigator !== "undefined") {
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (!isMobile) return true;
  }
  if (typeof totalCameras === "number" && totalCameras <= 1) return true;
  if (
    trackLabel &&
    /facetime|webcam|integrated|built-in|hd camera|usb/i.test(trackLabel)
  ) {
    return true;
  }
  return false;
}

export function QrScannerPanel({
  onScan,
  keepAlive = true,
  sameCodeCooldownMs = 2500,
}: QrScannerPanelProps) {
  const [scanning, setScanning] = useState(false);
  const [scanFlash, setScanFlash] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [mirrorPreview, setMirrorPreview] = useState(false);
  const [deviceIds, setDeviceIds] = useState<string[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const torchIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const manualTorchOverrideRef = useRef<boolean | null>(null);
  const onScanRef = useRef(onScan);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: "", at: 0 });
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  const setTrackTorch = useCallback(async (track: MediaStreamTrack | null, enabled: boolean) => {
    if (!track) return false;
    try {
      await track.applyConstraints({
        advanced: [{ torch: enabled } as MediaTrackConstraintSet],
      });
      setTorchOn(enabled);
      return true;
    } catch {
      return false;
    }
  }, []);

  const stopScanner = useCallback(async () => {
    if (flashTimerRef.current) {
      clearTimeout(flashTimerRef.current);
      flashTimerRef.current = null;
    }
    if (torchIntervalRef.current) {
      clearInterval(torchIntervalRef.current);
      torchIntervalRef.current = null;
    }
    if (trackRef.current) {
      try {
        await trackRef.current.applyConstraints({
          advanced: [{ torch: false } as MediaTrackConstraintSet],
        });
      } catch {
        // ignore torch cleanup errors
      }
      trackRef.current = null;
    }
    manualTorchOverrideRef.current = null;
    setTorchSupported(false);
    setTorchOn(false);
    setScanFlash(false);
    lastScanRef.current = { code: "", at: 0 };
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
        const {
          Html5Qrcode: Html5QrcodeCls,
          Html5QrcodeSupportedFormats,
        } = await import("html5-qrcode");
        const scanner = new Html5QrcodeCls(READER_ID, {
          verbose: false,
          formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
          useBarCodeDetectorIfSupported: true,
          experimentalFeatures: { useBarCodeDetectorIfSupported: true },
        });
        scannerRef.current = scanner;
        setScanning(true);

        const videoConstraints: MediaTrackConstraints = deviceId
          ? {
              deviceId: { exact: deviceId },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            }
          : {
              facingMode: { ideal: mode },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            };

        const cameraTarget: string | MediaTrackConstraints = deviceId
          ? deviceId
          : { facingMode: { ideal: mode } };

        await scanner.start(
          cameraTarget,
          {
            // Full-frame decode (no qrbox crop) so QR quiet zone is never cut off on iOS/Android
            fps: 18,
            disableFlip: false,
            videoConstraints,
          },
          (decodedText) => {
            const trimmed = decodedText.trim();
            if (!trimmed) return;
            const now = Date.now();
            // Cooldown ONLY for the exact same QR code so different citizens scan instantaneously (0ms delay)
            if (
              lastScanRef.current.code === trimmed &&
              now - lastScanRef.current.at < sameCodeCooldownMs
            ) {
              return;
            }
            lastScanRef.current = { code: trimmed, at: now };

            // Immediate visual feedback (~300ms) without holding onScan
            setScanFlash(true);
            if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
            flashTimerRef.current = setTimeout(() => {
              setScanFlash(false);
            }, 300);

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

        // Detect torch/flash capability & auto-enable in low light (nighttime gate scan)
        try {
          const videoEl = document.querySelector(`#${READER_ID} video`) as HTMLVideoElement | null;
          const stream = videoEl?.srcObject as MediaStream | null;
          const track = stream?.getVideoTracks()?.[0] ?? null;
          const actualFacing = track?.getSettings?.()?.facingMode;
          const allIds = await refreshDevices();
          const desktopCam = isLikelyDesktopOrWebcam(track?.label, allIds.length);
          if (desktopCam || actualFacing === "user") {
            setFacing("user");
            setMirrorPreview(true);
          } else if (actualFacing === "environment") {
            setFacing("environment");
            setMirrorPreview(false);
          } else {
            setMirrorPreview(mode === "user");
          }
          const caps = track?.getCapabilities?.() as
            | (MediaTrackCapabilities & { torch?: boolean })
            | undefined;
          if (track && caps?.torch) {
            trackRef.current = track;
            setTorchSupported(true);
            const sampleCanvas = document.createElement("canvas");
            sampleCanvas.width = 32;
            sampleCanvas.height = 24;
            const sCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });

            torchIntervalRef.current = setInterval(() => {
              if (!videoEl || !sCtx || !videoEl.videoWidth) return;
              if (manualTorchOverrideRef.current !== null) return;
              try {
                sCtx.drawImage(videoEl, 0, 0, 32, 24);
                const data = sCtx.getImageData(0, 0, 32, 24).data;
                let sum = 0;
                const pixels = data.length / 4;
                for (let i = 0; i < data.length; i += 4) {
                  sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
                }
                const avgLuma = sum / pixels;
                if (avgLuma < 65) {
                  void setTrackTorch(track, true);
                }
              } catch {
                // ignore canvas sampling errors
              }
            }, 1200);
          }
        } catch {
          // ignore torch capability errors
        }
      } catch {
        setScanning(false);
        setScanError(
          "Tidak bisa menyalakan kamera ini. Coba ganti kamera atau gunakan Scanner 2D USB / input kode QR."
        );
      }
    },
    [stopScanner, refreshDevices, setTrackTorch, keepAlive, sameCodeCooldownMs]
  );

  async function handleToggleTorch() {
    const next = !torchOn;
    manualTorchOverrideRef.current = next;
    await setTrackTorch(trackRef.current, next);
  }

  async function handleSwitchCamera() {
    const nextFacing: "environment" | "user" = facing === "environment" ? "user" : "environment";
    const ids = deviceIds.length > 0 ? deviceIds : await refreshDevices();
    setFacing(nextFacing);
    setMirrorPreview(nextFacing === "user");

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
        className={`relative overflow-hidden rounded-2xl border-2 bg-slate-900 transition-colors duration-150 ${
          scanFlash ? "border-emerald-400 ring-4 ring-emerald-400/40" : "border-slate-200"
        } ${scanning ? "min-h-[260px]" : "hidden"}`}
      >
        <div
          id={READER_ID}
          className={`w-full ${mirrorPreview ? "[&_video]:-scale-x-100" : "[&_video]:transform-none"}`}
        />
        {scanning && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex items-center justify-center p-6"
          >
            <div
              className={`relative h-56 w-56 max-h-[80%] max-w-[80%] transition-colors duration-150 ${
                scanFlash ? "text-emerald-400" : "text-white/80"
              }`}
            >
              <span className="absolute left-0 top-0 h-8 w-8 rounded-tl-xl border-l-4 border-t-4 border-current" />
              <span className="absolute right-0 top-0 h-8 w-8 rounded-tr-xl border-r-4 border-t-4 border-current" />
              <span className="absolute bottom-0 left-0 h-8 w-8 rounded-bl-xl border-b-4 border-l-4 border-current" />
              <span className="absolute bottom-0 right-0 h-8 w-8 rounded-br-xl border-b-4 border-r-4 border-current" />
            </div>
          </div>
        )}
      </div>

      {scanError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">
          {scanError}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {!scanning ? (
          <button
            type="button"
            onClick={() => void startScanner(facing, activeDeviceId)}
            className="min-h-[50px] w-full rounded-2xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white transition hover:bg-slate-800 sm:text-base"
          >
            Buka Kamera Scan QR
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={() => void handleSwitchCamera()}
              className="min-h-[44px] flex-1 basis-[150px] rounded-2xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-50"
            >
              Ganti Kamera ({facing === "environment" ? "Belakang" : "Depan"})
            </button>
            <button
              type="button"
              onClick={() => setMirrorPreview((v) => !v)}
              className={`min-h-[44px] shrink-0 rounded-2xl border px-3 py-2 text-sm font-semibold transition ${
                mirrorPreview
                  ? "border-sky-400 bg-sky-50 text-sky-900"
                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              {mirrorPreview ? "Mirror: On" : "Mirror: Off"}
            </button>
            {torchSupported && (
              <button
                type="button"
                onClick={() => void handleToggleTorch()}
                className={`min-h-[44px] shrink-0 rounded-2xl border px-3 py-2 text-sm font-semibold transition ${
                  torchOn
                    ? "border-amber-400 bg-amber-300 text-slate-950"
                    : "border-slate-300 bg-white text-slate-900 hover:bg-slate-50"
                }`}
              >
                {torchOn ? "Flash: Nyala" : "Flash: Mati"}
              </button>
            )}
            <button
              type="button"
              onClick={() => void stopScanner()}
              className="min-h-[44px] shrink-0 rounded-2xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Tutup Kamera
            </button>
          </>
        )}
      </div>
    </div>
  );
}
