"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface LiveDocumentCameraProps {
  label: string;
  onCapture: (file: File, dataUrl: string) => void;
  onClose?: () => void;
  defaultFacing?: "environment" | "user";
  buttonClassName?: string;
}

/**
 * Live document camera for e-KTP and KIA / Kartu Pelajar.
 * Supports switching between front/back camera (`facingMode`) and cycling
 * `deviceId` when multiple video inputs exist. Never mirrors preview or capture.
 */
export function LiveDocumentCamera({
  label,
  onCapture,
  onClose,
  defaultFacing = "environment",
  buttonClassName,
}: LiveDocumentCameraProps) {
  const [facing, setFacing] = useState<"environment" | "user">(defaultFacing);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);
  const [active, setActive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setActive(false);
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
    async (mode: "environment" | "user", deviceId?: string | null) => {
      setError(null);
      stopStream();

      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        setError("Kamera langsung tidak tersedia di browser ini. Silakan pilih file dari galeri.");
        return;
      }

      try {
        const videoConstraints: MediaTrackConstraints = deviceId
          ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
          : { facingMode: { ideal: mode }, width: { ideal: 1280 }, height: { ideal: 720 } };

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
        setActive(true);
        void refreshDevices();
      } catch {
        setError(
          "Tidak bisa membuka kamera ini. Coba ganti kamera atau gunakan Pilih File / Galeri."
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

  async function handleSwitchCamera() {
    const nextFacing: "environment" | "user" = facing === "environment" ? "user" : "environment";
    const list = devices.length > 0 ? devices : await refreshDevices();

    if (list.length > 1) {
      const currentIdx = list.findIndex((d) => d.deviceId === activeDeviceId);
      const nextIdx = (currentIdx + 1) % list.length;
      const nextId = list[nextIdx].deviceId;
      setFacing(nextFacing);
      setActiveDeviceId(nextId);
      await startCamera(nextFacing, nextId);
      return;
    }

    setFacing(nextFacing);
    setActiveDeviceId(null);
    await startCamera(nextFacing, null);
  }

  function handleSnap() {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;

    const maxSide = 1280;
    const largest = Math.max(video.videoWidth, video.videoHeight);
    const scale = largest > maxSide ? maxSide / largest : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Never mirror document captures (text must remain readable)
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const dataUrl = canvas.toDataURL("image/jpeg", 0.88);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const file = new File([blob], "dokumen.jpg", { type: "image/jpeg" });
        stopStream();
        onCapture(file, dataUrl);
      },
      "image/jpeg",
      0.88
    );
  }

  return (
    <div className="space-y-3 rounded-2xl border border-slate-200 bg-white/90 p-3.5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-bold text-slate-900">{label}</p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void handleSwitchCamera()}
            className="min-h-[38px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50"
          >
            Ganti Kamera ({facing === "environment" ? "Belakang" : "Depan"})
          </button>
          {onClose && (
            <button
              type="button"
              onClick={() => {
                stopStream();
                onClose();
              }}
              className="min-h-[38px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              Tutup
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
          {error}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-900">
        <video
          ref={videoRef}
          playsInline
          muted
          className={`max-h-72 w-full object-contain ${active ? "block" : "hidden"}`}
        />
        {!active && (
          <div className="flex h-36 items-center justify-center px-4 text-center text-xs text-slate-300">
            Tekan &ldquo;Nyalakan Kamera&rdquo; untuk memotret dokumen secara langsung.
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        {!active ? (
          <button
            type="button"
            onClick={() => void startCamera(facing, activeDeviceId)}
            className={
              buttonClassName ??
              "min-h-[46px] flex-1 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800"
            }
          >
            Nyalakan Kamera
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={handleSnap}
              className="min-h-[46px] flex-1 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
            >
              Ambil Foto Dokumen
            </button>
            <button
              type="button"
              onClick={stopStream}
              className="min-h-[46px] rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Stop
            </button>
          </>
        )}
      </div>
    </div>
  );
}
