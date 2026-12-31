"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type LivenessDir = "left" | "right";

const CHALLENGES: { dir: LivenessDir; label: string }[] = [
  { dir: "left", label: "Tengok sedikit ke kiri" },
  { dir: "right", label: "Tengok sedikit ke kanan" },
];

const ANALYSIS_W = 80;
const ANALYSIS_H = 60;
const TURN_THRESHOLD = 2.0; // min horizontal shift (out of 80px) of skin/face centroid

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

function measureFaceCentroid(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  flipHorizontal: boolean
): { cx: number | null; gray: Uint8Array } {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const gray = new Uint8Array(ANALYSIS_W * ANALYSIS_H);
  if (!ctx) return { cx: null, gray };

  if (flipHorizontal) {
    ctx.save();
    ctx.translate(ANALYSIS_W, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0, ANALYSIS_W, ANALYSIS_H);
    ctx.restore();
  } else {
    ctx.drawImage(video, 0, 0, ANALYSIS_W, ANALYSIS_H);
  }

  const { data } = ctx.getImageData(0, 0, ANALYSIS_W, ANALYSIS_H);
  let sumX = 0;
  let skinCount = 0;

  for (let y = 0; y < ANALYSIS_H; y++) {
    for (let x = 0; x < ANALYSIS_W; x++) {
      const p = (y * ANALYSIS_W + x) * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      // Luma & YCbCr skin-tone range
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      gray[y * ANALYSIS_W + x] = luma;
      const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
      if (cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173 && luma > 40) {
        sumX += x;
        skinCount++;
      }
    }
  }

  const cx = skinCount >= 80 ? sumX / skinCount : null;
  return { cx, gray };
}

function meanAbsDiff(a: Uint8Array, b: Uint8Array): number {
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff += Math.abs(a[i] - b[i]);
  }
  return diff / a.length;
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
  const [flipHorizontal, setFlipHorizontal] = useState(() => {
    if (defaultFacing === "user") return true;
    if (typeof navigator !== "undefined" && !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
      return true;
    }
    return false;
  });
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const [challenge, setChallenge] = useState<{ dir: LivenessDir; label: string }>(CHALLENGES[0]);
  const [verifying, setVerifying] = useState(false);
  const [livenessPassed, setLivenessPassed] = useState(!requireLiveness);
  const [progressText, setProgressText] = useState<string>("");
  const [progressPct, setProgressPct] = useState<number>(0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const analysisCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const baselineXRef = useRef<number | null>(null);
  const baselineGrayRef = useRef<Uint8Array | null>(null);
  const hitStreakRef = useRef<number>(0);

  useEffect(() => {
    const picked = CHALLENGES[Math.floor(Math.random() * CHALLENGES.length)];
    setChallenge(picked);
    onChallengeChange?.(picked.label);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
    setVerifying(false);
  }, []);

  const refreshDevices = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const vids = list.filter((d) => d.kind === "videoinput");
      setDevices(vids);
      return vids;
    } catch {
      return [];
    }
  }, []);

  const startCamera = useCallback(
    async (mode: "user" | "environment", deviceId?: string | null) => {
      setCameraError(null);
      stopStream();

      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          "Kamera langsung tidak tersedia di browser ini. Pastikan dibuka lewat HTTPS atau localhost."
        );
        return;
      }

      try {
        const videoConstraints: MediaTrackConstraints = deviceId
          ? { deviceId: { exact: deviceId }, width: { ideal: 640 }, height: { ideal: 480 } }
          : { facingMode: { ideal: mode }, width: { ideal: 640 }, height: { ideal: 480 } };

        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });
        streamRef.current = stream;
        const trackSettings = stream.getVideoTracks()[0]?.getSettings();
        if (trackSettings?.deviceId) {
          setActiveDeviceId(trackSettings.deviceId);
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraActive(true);
        void refreshDevices();
      } catch {
        setCameraError(
          "Izin kamera ditolak atau kamera tidak ditemukan. Aktifkan izin kamera pada browser Anda."
        );
      }
    },
    [stopStream, refreshDevices]
  );

  useEffect(() => {
    return () => {
      stopStream();
    };
  }, [stopStream]);

  // Real-time head-turn detection loop (checks skin/face centroid shift + real frame motion)
  useEffect(() => {
    if (!verifying || !cameraActive || livenessPassed) return;

    if (!analysisCanvasRef.current) {
      const c = document.createElement("canvas");
      c.width = ANALYSIS_W;
      c.height = ANALYSIS_H;
      analysisCanvasRef.current = c;
    }

    const interval = window.setInterval(() => {
      const video = videoRef.current;
      const canvas = analysisCanvasRef.current;
      if (!video || !canvas || !video.videoWidth) return;

      const { cx, gray } = measureFaceCentroid(video, canvas, flipHorizontal);
      if (cx === null) {
        setProgressText("Wajah belum terdeteksi — posisikan wajah menghadap kamera.");
        setProgressPct(0);
        hitStreakRef.current = 0;
        return;
      }

      if (baselineXRef.current === null || baselineGrayRef.current === null) {
        baselineXRef.current = cx;
        baselineGrayRef.current = gray;
        setProgressText(`Posisi awal terekam. Sekarang: ${challenge.label}`);
        setProgressPct(10);
        return;
      }

      const deltaX = cx - baselineXRef.current;
      const motion = meanAbsDiff(gray, baselineGrayRef.current);
      // Screen-left = smaller X when un-mirrored; when facing user un-mirrored, turning left moves face right/left depending on camera
      const signedShift = challenge.dir === "left" ? -deltaX : deltaX;
      const absShift = Math.abs(deltaX);
      const pct = Math.min(100, Math.round((Math.max(signedShift, absShift * 0.7) / TURN_THRESHOLD) * 100));
      setProgressPct(pct);

      const movedEnough =
        motion >= 3.5 &&
        (signedShift >= TURN_THRESHOLD || (absShift >= TURN_THRESHOLD * 1.4 && motion >= 6.0));

      if (movedEnough) {
        hitStreakRef.current += 1;
        setProgressText("Gerakan terdeteksi! Tahan sebentar...");
        if (hitStreakRef.current >= 2) {
          setLivenessPassed(true);
          setVerifying(false);
          setProgressPct(100);
          setProgressText("Verifikasi gerak berhasil! Silakan tekan Ambil Foto Wajah.");
        }
      } else {
        hitStreakRef.current = 0;
        setProgressText(`Silakan ${challenge.label.toLowerCase()}... (${pct}%)`);
      }
    }, 150);

    return () => window.clearInterval(interval);
  }, [verifying, cameraActive, livenessPassed, challenge, flipHorizontal]);

  async function handleSwitchCamera() {
    const next = facing === "user" ? "environment" : "user";
    const list = devices.length > 0 ? devices : await refreshDevices();
    setFacing(next);
    setFlipHorizontal(next === "user");

    if (list.length > 1) {
      const currentIdx = list.findIndex((d) => d.deviceId === activeDeviceId);
      const nextId = list[(currentIdx + 1) % list.length].deviceId;
      setActiveDeviceId(nextId);
      if (cameraActive) {
        await startCamera(next, nextId);
      }
      return;
    }

    setActiveDeviceId(null);
    if (cameraActive) {
      await startCamera(next, null);
    }
  }

  function handleStartVerification() {
    baselineXRef.current = null;
    baselineGrayRef.current = null;
    hitStreakRef.current = 0;
    setProgressPct(0);
    setProgressText("Merekam posisi awal wajah...");
    setLivenessPassed(false);
    setVerifying(true);
  }

  function handleCapture() {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;
    if (requireLiveness && !livenessPassed) return;

    const maxW = 640;
    const scale = video.videoWidth > maxW ? maxW / video.videoWidth : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Always capture raw un-mirrored frame so SFace embeddings stay consistent
    // with previously registered photos and text is never reversed.
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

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
    baselineXRef.current = null;
    baselineGrayRef.current = null;
    hitStreakRef.current = 0;
    setProgressPct(0);
    setProgressText("");
    setLivenessPassed(!requireLiveness);
    setVerifying(false);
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
            Wajib ambil langsung dari kamera (tidak bisa dari galeri). Mirror hanya untuk tampilan preview; hasil foto tetap asli.
          </p>
        </div>
        {!value && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleSwitchCamera()}
              className="min-h-[48px] rounded-lg border border-[#CBD5E1] bg-white px-4 py-2 text-sm font-medium text-[#0F172A] hover:bg-[#F1F5F9]"
            >
              Ganti Kamera ({facing === "user" ? "Depan" : "Belakang"})
            </button>
            <button
              type="button"
              onClick={() => setFlipHorizontal((v) => !v)}
              className="min-h-[48px] rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-sm font-medium text-[#0F172A] hover:bg-[#F1F5F9]"
            >
              {flipHorizontal ? "Mirror Preview: Aktif" : "Mirror Preview: Nonaktif"}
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
            <div
              className={`space-y-2 rounded-lg border px-4 py-3 text-sm ${
                livenessPassed
                  ? "border-[#6EE7B7] bg-[#ECFDF5] text-[#065F46]"
                  : "border-[#93C5FD] bg-[#EFF6FF] text-[#1E3A8A]"
              }`}
            >
              <p>
                Instruksi: <span className="font-bold">{challenge.label}</span>
              </p>
              {progressText && <p className="font-medium">{progressText}</p>}
              {(verifying || livenessPassed) && (
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/80">
                  <div
                    className={`h-full transition-all duration-150 ${
                      livenessPassed ? "bg-[#059669]" : "bg-[#2563EB]"
                    }`}
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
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
            ) : requireLiveness && !livenessPassed ? (
              <>
                <button
                  type="button"
                  disabled={verifying}
                  onClick={handleStartVerification}
                  className="min-h-[48px] flex-1 rounded-lg bg-[#1D4ED8] px-5 py-3 text-base font-semibold text-white hover:bg-[#1E40AF] disabled:bg-[#93C5FD]"
                >
                  {verifying ? "Mendeteksi Gerakan Kepala..." : "Mulai Verifikasi Gerak"}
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
