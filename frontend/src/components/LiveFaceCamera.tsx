"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const LIVENESS_CHALLENGES = [
  "Tengok sedikit ke kiri",
  "Tengok sedikit ke kanan",
  "Kedipkan mata",
] as const;

function formatWibWatermark(): string {
  const now = new Date();
  const formatted = now.toLocaleString("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  return `${formatted.replace(/\./g, ":")} WIB`;
}

interface LiveFaceCameraProps {
  value: string | null;
  onChange: (dataUrl: string | null) => void;
  defaultFacing?: "user" | "environment";
  onChallengeChange?: (challenge: string) => void;
  requireLiveness?: boolean;
  label?: string;
}

export function LiveFaceCamera({
  value,
  onChange,
  defaultFacing = "user",
  onChallengeChange,
  requireLiveness = true,
  label = "Foto Wajah Langsung",
}: LiveFaceCameraProps) {
  const [facing, setFacing] = useState<"user" | "environment">(defaultFacing);
  const [flipHorizontal, setFlipHorizontal] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<string>(LIVENESS_CHALLENGES[0]);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [livenessReady, setLivenessReady] = useState(!requireLiveness);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    const picked = LIVENESS_CHALLENGES[Math.floor(Math.random() * LIVENESS_CHALLENGES.length)];
    setChallenge(picked);
    onChallengeChange?.(picked);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) {
      setCountdown(null);
      setLivenessReady(true);
      return;
    }
    const timer = window.setTimeout(() => setCountdown((c) => (c !== null ? c - 1 : null)), 1000);
    return () => window.clearTimeout(timer);
  }, [countdown]);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }, []);

  const startCamera = useCallback(
    async (mode: "user" | "environment") => {
      setCameraError(null);
      stopStream();

      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          "Kamera langsung tidak tersedia di browser ini. Pastikan dibuka lewat HTTPS atau localhost."
        );
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: mode }, width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false,
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraActive(true);
      } catch {
        setCameraError(
          "Izin kamera ditolak atau kamera tidak ditemukan. Aktifkan izin kamera pada browser Anda."
        );
      }
    },
    [stopStream]
  );

  useEffect(() => {
    return () => {
      stopStream();
    };
  }, [stopStream]);

  function handleSwitchCamera() {
    const next = facing === "user" ? "environment" : "user";
    setFacing(next);
    if (cameraActive) {
      void startCamera(next);
    }
  }

  function handleStartLiveness() {
    setLivenessReady(false);
    setCountdown(3);
  }

  function handleCapture() {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;

    const maxW = 640;
    const scale = video.videoWidth > maxW ? maxW / video.videoWidth : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    if (flipHorizontal) {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    if (flipHorizontal) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    // Draw subtle timestamp watermark (WIB / Asia/Jakarta) at bottom-right
    const stamp = formatWibWatermark();
    const fontSize = Math.max(12, Math.round(canvas.width * 0.025));
    ctx.font = `600 ${fontSize}px ui-monospace, monospace`;
    const metrics = ctx.measureText(stamp);
    const padX = 8;
    const padY = 5;
    const boxW = metrics.width + padX * 2;
    const boxH = fontSize + padY * 2;
    const bx = canvas.width - boxW - 8;
    const by = canvas.height - boxH - 8;
    ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
    ctx.fillRect(bx, by, boxW, boxH);
    ctx.fillStyle = "#FFFFFF";
    ctx.textBaseline = "top";
    ctx.fillText(stamp, bx + padX, by + padY);

    const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    stopStream();
    onChange(dataUrl);
  }

  function handleRetake() {
    onChange(null);
    setLivenessReady(!requireLiveness);
    setCountdown(null);
    void startCamera(facing);
  }

  return (
    <div className="rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-[#0F172A]">
            {label} <span className="text-[#B91C1C]">*</span>
          </h3>
          <p className="mt-0.5 text-sm text-[#475569]">
            Wajib ambil langsung dari kamera (tidak bisa dari galeri).
          </p>
        </div>
        {!value && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleSwitchCamera}
              className="min-h-[48px] rounded-lg border border-[#CBD5E1] bg-white px-4 py-2 text-sm font-medium text-[#0F172A] hover:bg-[#F1F5F9]"
            >
              {facing === "user" ? "Kamera: Depan (Ganti)" : "Kamera: Belakang (Ganti)"}
            </button>
            <button
              type="button"
              onClick={() => setFlipHorizontal((v) => !v)}
              className="min-h-[48px] rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-sm font-medium text-[#0F172A] hover:bg-[#F1F5F9]"
            >
              {flipHorizontal ? "Mirror: Aktif" : "Mirror: Nonaktif"}
            </button>
          </div>
        )}
      </div>

      {cameraError && (
        <div className="mt-3 rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]">
          {cameraError}
        </div>
      )}

      {value ? (
        <div className="mt-4 space-y-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={value}
            alt="Hasil foto wajah"
            className="max-h-72 w-full rounded-lg border border-[#CBD5E1] bg-white object-contain"
          />
          <button
            type="button"
            onClick={handleRetake}
            className="min-h-[48px] w-full rounded-lg border border-[#CBD5E1] bg-white px-4 py-2 text-base font-medium text-[#0F172A] hover:bg-[#F1F5F9] sm:w-auto"
          >
            Ambil Ulang Foto Wajah
          </button>
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          {requireLiveness && cameraActive && (
            <div className="rounded-lg border border-[#93C5FD] bg-[#EFF6FF] px-4 py-3 text-sm text-[#1E3A8A]">
              Instruksi: <span className="font-bold">{challenge}</span>
              {countdown !== null && (
                <span className="ml-2 font-mono font-bold">({countdown}...)</span>
              )}
              {livenessReady && (
                <span className="ml-2 font-semibold text-[#047857]">Siap diambil!</span>
              )}
            </div>
          )}

          <div className="relative overflow-hidden rounded-lg border border-[#CBD5E1] bg-[#0F172A]">
            <video
              ref={videoRef}
              playsInline
              muted
              style={{ transform: flipHorizontal ? "scaleX(-1)" : "none" }}
              className={`max-h-80 w-full object-cover ${cameraActive ? "block" : "hidden"}`}
            />
            {!cameraActive && (
              <div className="flex h-48 items-center justify-center px-4 text-center text-sm text-[#CBD5E1]">
                Tekan tombol di bawah untuk menyalakan kamera wajah.
              </div>
            )}
          </div>

          <div className="flex flex-col gap-3 sm:flex-row">
            {!cameraActive ? (
              <button
                type="button"
                onClick={() => void startCamera(facing)}
                className="min-h-[48px] flex-1 rounded-lg bg-[#1D4ED8] px-5 py-3 text-base font-semibold text-white hover:bg-[#1E40AF]"
              >
                Nyalakan Kamera Wajah
              </button>
            ) : requireLiveness && !livenessReady ? (
              <>
                <button
                  type="button"
                  disabled={countdown !== null}
                  onClick={handleStartLiveness}
                  className="min-h-[48px] flex-1 rounded-lg bg-[#1D4ED8] px-5 py-3 text-base font-semibold text-white hover:bg-[#1E40AF] disabled:bg-[#93C5FD]"
                >
                  {countdown !== null ? `Bersiap (${countdown})...` : "Siap / Mulai Verifikasi"}
                </button>
                <button
                  type="button"
                  onClick={stopStream}
                  className="min-h-[48px] rounded-lg border border-[#CBD5E1] bg-white px-5 py-3 text-base font-medium text-[#0F172A] hover:bg-[#F1F5F9]"
                >
                  Tutup Kamera
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleCapture}
                  className="min-h-[48px] flex-1 rounded-lg bg-[#047857] px-5 py-3 text-base font-semibold text-white hover:bg-[#065F46]"
                >
                  Ambil Foto Wajah
                </button>
                <button
                  type="button"
                  onClick={stopStream}
                  className="min-h-[48px] rounded-lg border border-[#CBD5E1] bg-white px-5 py-3 text-base font-medium text-[#0F172A] hover:bg-[#F1F5F9]"
                >
                  Tutup Kamera
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
