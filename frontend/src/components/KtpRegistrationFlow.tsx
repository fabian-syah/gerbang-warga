"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { useQuotaStatus } from "@/hooks/useQuotaStatus";
import { useRegistrationLocation } from "@/hooks/useRegistrationLocation";
import { calculateAgeWib } from "@/lib/age";
import { ApiError, createResident, getOcrJob, getPublicConfig, submitOcrJob } from "@/lib/api";
import { downloadQrPng } from "@/lib/qr";
import type { OcrResult, ResidentPayload, ResidentResponse } from "@/types/ocr";
import { LiveDocumentCamera } from "./LiveDocumentCamera";
import { LiveFaceCamera } from "./LiveFaceCamera";

type Step = "upload" | "processing" | "review" | "ticket";

const AGAMA_OPTIONS = ["ISLAM", "KRISTEN", "KATOLIK", "HINDU", "BUDDHA", "KONGHUCU"] as const;
const STATUS_PERKAWINAN_OPTIONS = ["BELUM KAWIN", "KAWIN", "CERAI HIDUP", "CERAI MATI"] as const;
const JENIS_KELAMIN_OPTIONS = ["LAKI-LAKI", "PEREMPUAN"] as const;

const EMPTY_FORM: ResidentPayload = {
  nik: "",
  nama: "",
  consent: false,
  tempat_lahir: "",
  tanggal_lahir: "",
  jenis_kelamin: "",
  alamat: "",
  rt_rw: "",
  kel_desa: "",
  kecamatan: "",
  agama: "",
  status_perkawinan: "",
  pekerjaan: "",
};

function mapOcrToForm(result: OcrResult, consent: boolean): ResidentPayload {
  return {
    nik: result.nik ?? "",
    nama: result.nama ?? "",
    consent,
    tempat_lahir: result.tempat_lahir ?? "",
    tanggal_lahir: result.tanggal_lahir ?? "",
    jenis_kelamin: result.jenis_kelamin ?? "",
    alamat: result.alamat ?? "",
    rt_rw: result.rt_rw ?? "",
    kel_desa: result.kel_desa ?? "",
    kecamatan: result.kecamatan ?? "",
    agama: result.agama ?? "",
    status_perkawinan: result.status_perkawinan ?? "",
    pekerjaan: result.pekerjaan ?? "",
  };
}

const TRACKED_FIELDS = [
  "nik",
  "nama",
  "tempat_lahir",
  "tanggal_lahir",
  "jenis_kelamin",
  "alamat",
  "rt_rw",
  "kel_desa",
  "kecamatan",
  "agama",
  "status_perkawinan",
  "pekerjaan",
] as const;

async function fileToCompactDataUrl(file: File): Promise<string | undefined> {
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const maxW = 1024;
        const scale = img.width > maxW ? maxW / img.width : 1;
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          URL.revokeObjectURL(url);
          resolve(undefined);
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.8);
        URL.revokeObjectURL(url);
        resolve(dataUrl);
      } catch {
        URL.revokeObjectURL(url);
        resolve(undefined);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(undefined);
    };
    img.src = url;
  });
}

async function optimizeKtpForUpload(file: File): Promise<File> {
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const maxSide = 1280;
        const largest = Math.max(img.width, img.height);
        const needsResize = largest > maxSide;
        const needsCompress = file.size > 500 * 1024;
        if (!needsResize && !needsCompress) {
          URL.revokeObjectURL(url);
          resolve(file);
          return;
        }
        const scale = needsResize ? maxSide / largest : 1;
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          URL.revokeObjectURL(url);
          resolve(file);
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(
          (blob) => {
            URL.revokeObjectURL(url);
            if (!blob || blob.size >= file.size) {
              resolve(file);
              return;
            }
            resolve(new File([blob], "ktp.jpg", { type: "image/jpeg" }));
          },
          "image/jpeg",
          0.85
        );
      } catch {
        URL.revokeObjectURL(url);
        resolve(file);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };
    img.src = url;
  });
}

interface KtpRegistrationFlowProps {
  mode?: "warga" | "petugas";
  variant?: "glass" | "neobrutal";
}

export function KtpRegistrationFlow({
  mode = "warga",
  variant,
}: KtpRegistrationFlowProps) {
  const isGlass = (variant ?? (mode === "warga" ? "glass" : "neobrutal")) === "glass";
  const { quota, refresh: refreshQuota } = useQuotaStatus(15000);
  const geo = useRegistrationLocation(mode === "warga");
  const [step, setStep] = useState<Step>("upload");
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [facePhoto, setFacePhoto] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [ocrWarnings, setOcrWarnings] = useState<string[]>([]);
  const [ocrBaseline, setOcrBaseline] = useState<ResidentPayload | null>(null);
  const [livenessChallenge, setLivenessChallenge] = useState<string | null>(null);
  const [requireHeadTurn, setRequireHeadTurn] = useState(false);
  const [form, setForm] = useState<ResidentPayload>(EMPTY_FORM);
  const [ticket, setTicket] = useState<ResidentResponse | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [showPhotoOnMobile, setShowPhotoOnMobile] = useState(false);
  const [showKtpCamera, setShowKtpCamera] = useState(false);
  const [ktpVerified, setKtpVerified] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [duplicateNik, setDuplicateNik] = useState<string | null>(null);
  const [bannedInfo, setBannedInfo] = useState<{
    reason: string;
    matchedBy?: string;
    similarity?: number;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    getPublicConfig().then((cfg) => setRequireHeadTurn(Boolean(cfg.require_head_turn)));
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      abortRef.current?.abort();
    };
  }, [previewUrl]);

  useEffect(() => {
    if (step !== "processing" || !jobId) return;

    const controller = new AbortController();
    abortRef.current = controller;
    const startedAt = Date.now();
    const TIMEOUT_MS = 45_000;

    let cancelled = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let delayMs = 1000;

    async function poll() {
      if (cancelled) return;
      if (Date.now() - startedAt > TIMEOUT_MS) {
        setErrorMsg("Pembacaan KTP melebihi batas waktu. Silakan foto ulang dengan cahaya terang.");
        setStep("upload");
        return;
      }

      try {
        const res = await getOcrJob(jobId!, controller.signal);
        if (cancelled) return;
        if (res.status === "done" && res.result) {
          const mapped = mapOcrToForm(res.result, consent);
          setForm(mapped);
          setOcrBaseline(mapped);
          setOcrWarnings(res.result.warnings ?? []);
          setKtpVerified(true);
          setErrorMsg(null);
          setStep("review");
          return;
        } else if (res.status === "failed") {
          setKtpVerified(false);
          setOcrBaseline(null);
          setJobId(null);
          setErrorMsg(res.error || "Gagal membaca foto KTP. Silakan coba lagi.");
          setStep("upload");
          return;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setKtpVerified(false);
        setErrorMsg(err instanceof Error ? err.message : "Terjadi kesalahan saat memeriksa status.");
        setStep("upload");
        return;
      }

      delayMs = Math.min(delayMs + 500, 2000);
      pollTimer = setTimeout(poll, delayMs);
    }

    pollTimer = setTimeout(poll, delayMs);

    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
      controller.abort();
    };
  }, [step, jobId, consent]);

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const selected = e.target.files?.[0] ?? null;
    if (!selected) return;
    setErrorMsg(null);
    setKtpVerified(false);
    setOcrBaseline(null);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setFile(selected);
    setPreviewUrl(URL.createObjectURL(selected));
    setShowKtpCamera(false);
  }

  function handleKtpCameraCapture(capturedFile: File) {
    setErrorMsg(null);
    setKtpVerified(false);
    setOcrBaseline(null);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setFile(capturedFile);
    setPreviewUrl(URL.createObjectURL(capturedFile));
    setShowKtpCamera(false);
  }

  async function handleProcessKtp() {
    if (!file || !consent) return;
    setErrorMsg(null);
    setKtpVerified(false);
    setSubmitting(true);
    try {
      const optimized = await optimizeKtpForUpload(file);
      const { job_id } = await submitOcrJob(optimized, consent);
      setJobId(job_id);
      setStep("processing");
    } catch (err) {
      setKtpVerified(false);
      setErrorMsg(err instanceof Error ? err.message : "Gagal mengirim foto KTP.");
    } finally {
      setSubmitting(false);
    }
  }

  function handleCancelProcessing() {
    abortRef.current?.abort();
    setJobId(null);
    setStep("upload");
  }

  function updateField<K extends keyof ResidentPayload>(key: K, value: string) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function handleSaveResident(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);

    const nikClean = form.nik.trim();
    const namaClean = form.nama.trim();

    if (!/^\d{16}$/.test(nikClean)) {
      setErrorMsg("NIK harus terdiri dari 16 digit angka.");
      return;
    }
    if (!namaClean) {
      setErrorMsg("Nama lengkap wajib diisi.");
      return;
    }
    if (!facePhoto) {
      setErrorMsg("Foto wajah langsung wajib diambil sebelum menyimpan data.");
      return;
    }
    if (!ktpVerified) {
      setErrorMsg("Silakan proses foto e-KTP yang valid terlebih dahulu.");
      return;
    }
    if (mode === "warga" && !geo.location) {
      setErrorMsg("Izin lokasi (GPS) wajib diberikan sebelum mendaftar.");
      return;
    }
    if (mode === "warga") {
      const check = calculateAgeWib(form.tanggal_lahir ?? "");
      if (check.status === "empty") {
        setErrorMsg("Tanggal lahir wajib diisi (format DD-MM-YYYY) untuk verifikasi usia 17–60 tahun.");
        return;
      }
      if (check.status === "invalid") {
        setErrorMsg(check.message);
        return;
      }
      if (!check.eligible) {
        setErrorMsg(check.message);
        return;
      }
    }

    setSubmitting(true);
    setDuplicateNik(null);
    setBannedInfo(null);
    try {
      const editedFields: string[] = [];
      if (ocrBaseline) {
        for (const field of TRACKED_FIELDS) {
          const origVal = (ocrBaseline[field] ?? "").trim();
          const currVal = (form[field] ?? "").trim();
          if (origVal !== currVal) {
            editedFields.push(field);
          }
        }
      }
      const ktpBase64 = file ? await fileToCompactDataUrl(file) : undefined;

      const saved = await createResident(
        {
          ...form,
          nik: nikClean,
          nama: namaClean,
          consent: true,
          face_base64: facePhoto,
          ktp_base64: ktpBase64,
          edited_after_ocr: editedFields.length > 0,
          edited_fields: editedFields,
          liveness_challenge: livenessChallenge ?? undefined,
          reg_latitude: geo.location?.latitude,
          reg_longitude: geo.location?.longitude,
          reg_accuracy: geo.location?.accuracy,
          reg_location_label: geo.location?.label,
        },
        mode === "petugas" ? "cookie" : null
      );
      const qrImg = await QRCode.toDataURL(saved.qr_token, {
        width: 320,
        margin: 2,
        color: { dark: "#111111", light: "#FFFFFF" },
      });
      setTicket(saved);
      setQrDataUrl(qrImg);
      void refreshQuota();
      setStep("ticket");
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.code === "WARGA_BANNED")) {
        setBannedInfo({
          reason: err.banReason || "Sedang dalam daftar ban.",
          matchedBy: err.matchedBy,
          similarity: err.similarity,
        });
        setErrorMsg("Pendaftaran ditolak karena warga sedang di-ban.");
      } else if (err instanceof ApiError && (err.status === 409 || err.code === "NIK_ALREADY_REGISTERED")) {
        setDuplicateNik(nikClean);
        setErrorMsg("NIK ini sudah terdaftar sebelumnya.");
      } else {
        setErrorMsg(err instanceof Error ? err.message : "Gagal menyimpan data warga.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  function handleReset() {
    abortRef.current?.abort();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setFile(null);
    setPreviewUrl(null);
    setFacePhoto(null);
    setConsent(false);
    setJobId(null);
    setOcrWarnings([]);
    setForm(EMPTY_FORM);
    setTicket(null);
    setQrDataUrl(null);
    setErrorMsg(null);
    setDuplicateNik(null);
    setBannedInfo(null);
    setShowPhotoOnMobile(false);
    setShowKtpCamera(false);
    setKtpVerified(false);
    setOcrBaseline(null);
    if (cameraInputRef.current) cameraInputRef.current.value = "";
    if (galleryInputRef.current) galleryInputRef.current.value = "";
    setStep("upload");
  }

  const stepIndex = step === "upload" ? 1 : step === "processing" ? 2 : step === "review" ? 3 : 4;
  const ageCheck = calculateAgeWib(form.tanggal_lahir ?? "");
  const isAgeBlocked =
    mode === "warga"
      ? ageCheck.status !== "ok" || !ageCheck.eligible
      : ageCheck.status === "invalid" || (ageCheck.status === "ok" && !ageCheck.eligible);
  const isAutoClosed =
    mode === "warga" && step !== "ticket" && Boolean(quota && (quota.all_closed || quota.dewasa_closed));

  const cardClass = "rounded-3xl border border-white/70 bg-white/75 shadow-sm backdrop-blur-xl";
  const inputClass =
    "mt-1.5 min-h-[48px] w-full rounded-2xl border border-slate-200 bg-white/90 px-4 py-2.5 text-base font-medium text-slate-900 placeholder-slate-400 shadow-sm outline-none transition focus:border-sky-500 focus:ring-4 focus:ring-sky-500/15";
  const primaryBtnClass =
    "min-h-[52px] rounded-2xl bg-emerald-600 px-6 py-3 text-base font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500";
  const secondaryBtnClass =
    "inline-flex min-h-[48px] items-center justify-center rounded-2xl border border-slate-200 bg-white/90 px-5 py-2.5 text-sm font-semibold text-slate-800 shadow-sm transition hover:bg-white";

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 sm:py-10">
      {isGlass ? (
        <header className="mb-5 grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Bento Header Card */}
          <div className={`${cardClass} p-5 sm:p-6 lg:col-span-8`}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded-full border border-slate-200 bg-white/90 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-slate-700">
                Gerbang Warga
              </span>
              <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50/90 px-3 py-1 text-xs font-semibold text-emerald-800">
                Khusus Usia 17–60 Tahun
              </span>
              {quota && (
                <span
                  className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold ${
                    quota.dewasa_closed
                      ? "border-rose-200 bg-rose-50 text-rose-800"
                      : "border-sky-200 bg-sky-50 text-sky-800"
                  }`}
                >
                  {quota.dewasa_closed
                    ? `Kuota Dewasa Penuh (${quota.dewasa_count}/${quota.dewasa_limit})`
                    : `Sisa Kuota Dewasa: ${quota.dewasa_remaining} / ${quota.dewasa_limit}`}
                </span>
              )}
            </div>
            <h1 className="mt-3 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              Pendaftaran Warga Dewasa
            </h1>
            <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-slate-600 sm:text-base">
              Foto e-KTP untuk mengisi formulir otomatis, periksa data & usia, lalu ambil selfie langsung untuk menerbitkan tiket QR.
            </p>
          </div>

          {/* Bento Quick Action: Cek QR Saya */}
          <div className={`${cardClass} flex flex-col justify-between gap-3 p-5 sm:p-6 lg:col-span-4`}>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Sudah Terdaftar?
              </p>
              <p className="mt-1 font-display text-lg font-bold text-slate-900">
                Lupa atau kehilangan tiket QR?
              </p>
              <p className="mt-0.5 text-sm text-slate-600">
                Unduh ulang QR dengan 16 digit NIK Anda.
              </p>
            </div>
            <Link
              href="/cek-qr"
              className="inline-flex min-h-[46px] w-full items-center justify-center rounded-2xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-slate-800"
            >
              Cek QR Saya
            </Link>
          </div>

          {/* Bento Mini-Steps */}
          <nav
            aria-label="Langkah pendaftaran"
            className="grid grid-cols-3 gap-2.5 sm:gap-3 lg:col-span-12"
          >
            {[
              { num: 1, label: "Foto e-KTP", desc: "Kamera / Galeri", active: stepIndex === 1 || stepIndex === 2, done: stepIndex > 2 },
              { num: 2, label: "Cek Data & Usia", desc: "Usia 17–60 th", active: stepIndex === 3, done: stepIndex > 3 },
              { num: 3, label: "Selfie Live", desc: "Terbitkan QR", active: stepIndex === 4, done: false },
            ].map((item) => (
              <div
                key={item.num}
                className={`rounded-2xl border px-3 py-2.5 backdrop-blur-md transition sm:px-4 sm:py-3 ${
                  item.active
                    ? "border-sky-300 bg-white/95 shadow-sm ring-2 ring-sky-500/15"
                    : item.done
                      ? "border-emerald-200 bg-emerald-50/80"
                      : "border-white/70 bg-white/60"
                }`}
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-xs font-bold ${
                      item.done
                        ? "bg-emerald-600 text-white"
                        : item.active
                          ? "bg-slate-900 text-white"
                          : "bg-slate-200 text-slate-600"
                    }`}
                  >
                    {item.num}
                  </span>
                  <span className="truncate text-xs font-bold text-slate-900 sm:text-sm">
                    {item.label}
                  </span>
                </div>
                <p className="mt-1 hidden text-xs text-slate-500 sm:block">{item.desc}</p>
              </div>
            ))}
          </nav>
        </header>
      ) : (
        <header className="nb-card mb-6 bg-white p-5 sm:p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <span className="inline-block rounded-md border-2 border-[#111111] bg-[#FFC700] px-2.5 py-0.5 text-xs font-extrabold uppercase tracking-wide text-[#111111]">
                Gerbang Warga
              </span>
              <h1 className="mt-2 font-display text-2xl font-extrabold text-[#111111] sm:text-3xl">
                {mode === "petugas" ? "Daftarkan Warga Baru" : "Daftar Warga"}
              </h1>
              <p className="mt-1.5 text-base font-medium text-[#111111]/80">
                Foto KTP untuk isi formulir otomatis, ambil foto wajah, lalu simpan untuk membuat tiket QR.
              </p>
            </div>

            <div className="shrink-0">
              {mode === "petugas" ? (
                <Link
                  href="/petugas"
                  className="nb-btn inline-flex min-h-[48px] w-full items-center justify-center bg-[#FFF6E0] px-4 py-2 text-base font-extrabold text-[#111111] sm:w-auto"
                >
                  Kembali ke Dashboard
                </Link>
              ) : (
                <Link
                  href="/cek-qr"
                  className="nb-btn inline-flex min-h-[48px] w-full items-center justify-center bg-[#FFC700] px-4 py-2 text-base font-extrabold text-[#111111] sm:w-auto"
                >
                  Lupa QR? Cek dengan NIK
                </Link>
              )}
            </div>
          </div>

          <nav aria-label="Langkah pendaftaran" className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {[
              { num: 1, label: "Foto KTP" },
              { num: 2, label: "Baca Data" },
              { num: 3, label: "Cek & Wajah" },
              { num: 4, label: "Tiket QR" },
            ].map((item) => {
              const active = stepIndex === item.num;
              const passed = stepIndex > item.num;
              return (
                <div
                  key={item.num}
                  className={`rounded-[10px] border-[3px] border-[#111111] px-3 py-2 text-sm font-extrabold ${
                    active
                      ? "bg-[#FFC700] text-[#111111] shadow-[3px_3px_0_#111111]"
                      : passed
                        ? "bg-[#2FD27A] text-[#111111]"
                        : "bg-[#FFF6E0] text-[#111111]/65"
                  }`}
                >
                  <span className="font-mono font-bold">{item.num}.</span> {item.label}
                </div>
              );
            })}
          </nav>
        </header>
      )}

      {errorMsg && (
        <div
          role="alert"
          className={
            isGlass
              ? "mb-5 space-y-2 rounded-2xl border border-rose-200 bg-rose-50/90 px-5 py-4 text-sm font-semibold text-rose-800 backdrop-blur-md"
              : "mb-6 space-y-2 rounded-[12px] border-[3px] border-[#111111] bg-[#FF4D4D] px-5 py-4 text-base font-bold text-white shadow-[4px_4px_0_#111111]"
          }
        >
          <p className={bannedInfo ? "text-base font-bold" : ""}>{errorMsg}</p>
          {bannedInfo && (
            <div className="space-y-1 text-sm">
              <p>
                Terdeteksi lewat:{" "}
                <span className="font-bold uppercase">
                  {bannedInfo.matchedBy === "both"
                    ? "NIK & Wajah"
                    : bannedInfo.matchedBy === "face"
                      ? `Wajah${bannedInfo.similarity !== undefined ? ` (${(bannedInfo.similarity * 100).toFixed(1)}%)` : ""}`
                      : "NIK"}
                </span>
              </p>
              <p>
                Alasan Ban: <span className="font-bold">{bannedInfo.reason}</span>
              </p>
            </div>
          )}
          {duplicateNik && (
            <Link
              href={
                mode === "petugas"
                  ? `/petugas?nik=${encodeURIComponent(duplicateNik)}`
                  : `/cek-qr?nik=${encodeURIComponent(duplicateNik)}`
              }
              className={
                isGlass
                  ? "inline-flex min-h-[44px] items-center justify-center rounded-2xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white"
                  : "nb-btn inline-flex min-h-[48px] items-center justify-center bg-[#FFC700] px-4 py-2 text-base font-extrabold text-[#111111]"
              }
            >
              Cek & Download QR dengan NIK Ini
            </Link>
          )}
        </div>
      )}

      {isAutoClosed && quota ? (
        <section className={`${cardClass} p-7 text-center sm:p-10`}>
          <span className="inline-flex items-center rounded-full border border-rose-200 bg-rose-50 px-3.5 py-1 text-xs font-bold uppercase tracking-wide text-rose-800">
            Pendaftaran Ditutup
          </span>
          <h2 className="mt-4 font-display text-2xl font-bold text-slate-900 sm:text-3xl">
            {quota.all_closed
              ? `Kuota Pendaftaran Telah Terpenuhi (${quota.total_limit.toLocaleString("id-ID")}/${quota.total_limit.toLocaleString("id-ID")})`
              : `Kuota Dewasa Sudah Penuh (${quota.dewasa_limit}/${quota.dewasa_limit})`}
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-slate-600 sm:text-base">
            Terima kasih atas antusiasme Anda. Pendaftaran baru sudah ditutup otomatis karena kuota telah tercapai. Jika sudah mendaftar sebelumnya, Anda tetap dapat mengunduh ulang tiket QR Anda.
          </p>
          <div className="mt-6">
            <Link
              href="/cek-qr"
              className="inline-flex min-h-[50px] items-center justify-center rounded-2xl bg-slate-900 px-6 py-3 text-base font-semibold text-white shadow-sm transition hover:bg-slate-800"
            >
              Cek QR Saya
            </Link>
          </div>
        </section>
      ) : (
        <>
          {step === "upload" && (
        <section className={`${cardClass} p-5 sm:p-7`}>
          <div className="space-y-5">
            <div>
              <h2 className="font-display text-xl font-bold text-slate-900">
                1. Foto atau Pilih Gambar e-KTP
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-slate-600 sm:text-base">
                Pastikan e-KTP berada di tempat terang, seluruh bagian masuk bingkai, dan tulisan terbaca jelas.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setShowKtpCamera((v) => !v)}
                className={
                  isGlass
                    ? "flex min-h-[56px] cursor-pointer items-center justify-center rounded-2xl bg-slate-900 px-5 py-3 text-center text-base font-semibold text-white shadow-sm transition hover:bg-slate-800"
                    : "nb-btn flex min-h-[56px] cursor-pointer items-center justify-center bg-[#4D7CFF] px-5 py-3 text-center text-base font-extrabold text-white"
                }
              >
                {showKtpCamera ? "Tutup Kamera e-KTP" : "Foto e-KTP (Kamera)"}
              </button>

              <input
                ref={galleryInputRef}
                type="file"
                accept="image/*"
                onChange={handleFileChange}
                className="sr-only"
                id="ktp-gallery-input"
              />
              <label
                htmlFor="ktp-gallery-input"
                className={
                  isGlass
                    ? "flex min-h-[56px] cursor-pointer items-center justify-center rounded-2xl border border-slate-200 bg-white/90 px-5 py-3 text-center text-base font-semibold text-slate-800 shadow-sm transition hover:bg-white"
                    : "nb-btn flex min-h-[56px] cursor-pointer items-center justify-center bg-white px-5 py-3 text-center text-base font-extrabold text-[#111111]"
                }
              >
                Pilih File / Galeri
              </label>
            </div>

            {showKtpCamera && (
              <LiveDocumentCamera
                label="Kamera e-KTP (Tanpa Mirror)"
                defaultFacing="environment"
                onCapture={(capturedFile) => handleKtpCameraCapture(capturedFile)}
                onClose={() => setShowKtpCamera(false)}
              />
            )}

            {previewUrl && (
              <div
                className={
                  isGlass
                    ? "rounded-2xl border border-slate-200 bg-white/80 p-3"
                    : "rounded-[12px] border-[3px] border-[#111111] bg-[#FFF6E0] p-3"
                }
              >
                <p className="mb-2 text-sm font-semibold text-slate-700">
                  Pratinjau KTP terpilih ({file?.name})
                </p>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={previewUrl}
                  alt="Pratinjau KTP"
                  className={
                    isGlass
                      ? "max-h-72 w-full rounded-xl border border-slate-200 bg-white object-contain"
                      : "max-h-72 w-full rounded-[10px] border-[2px] border-[#111111] bg-white object-contain"
                  }
                />
              </div>
            )}

            <label
              className={
                isGlass
                  ? "flex cursor-pointer items-start gap-3 rounded-2xl border border-slate-200 bg-white/80 p-4 text-sm font-medium text-slate-700 sm:text-base"
                  : "flex cursor-pointer items-start gap-3 rounded-[12px] border-[3px] border-[#111111] bg-[#FFF6E0] p-4 text-base font-semibold text-[#111111]"
              }
            >
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                className="mt-1 h-5 w-5 shrink-0 accent-emerald-600"
              />
              <span>
                Saya menyetujui penggunaan data KTP dan foto wajah ini untuk keperluan pendaftaran warga (khusus usia 17–60 tahun).
              </span>
            </label>

            <button
              type="button"
              disabled={!file || !consent || submitting}
              onClick={handleProcessKtp}
              className={`${primaryBtnClass} w-full`}
            >
              {submitting ? "Mengirim Foto KTP..." : "Proses e-KTP"}
            </button>
          </div>
        </section>
      )}

      {step === "processing" && (
        <section className={`${cardClass} p-6 sm:p-8`}>
          <h2 className="font-display text-xl font-bold text-slate-900">
            Membaca data dari foto e-KTP...
          </h2>
          <p className="mt-2 text-sm text-slate-600 sm:text-base">
            Mohon tunggu sebentar. Sistem sedang mengisi formulir otomatis dari foto Anda.
          </p>
          {jobId && (
            <p className="mt-3 font-mono text-xs font-semibold text-slate-500">
              ID Proses: {jobId}
            </p>
          )}
          <div className="mt-6">
            <button
              type="button"
              onClick={handleCancelProcessing}
              className={secondaryBtnClass}
            >
              Batal / Unggah Ulang
            </button>
          </div>
        </section>
      )}

      {step === "review" && (
        <section className="space-y-5">
          {ocrWarnings.length > 0 && (
            <div
              className={
                isGlass
                  ? "rounded-2xl border border-amber-200 bg-amber-50/90 px-5 py-3.5 text-sm font-semibold text-amber-900 backdrop-blur-md"
                  : "rounded-[12px] border-[3px] border-[#111111] bg-[#FFC700] px-5 py-4 text-base font-bold text-[#111111] shadow-[4px_4px_0_#111111]"
              }
            >
              Sebagian data belum terbaca otomatis. Silakan periksa dan lengkapi kolom yang kosong.
            </div>
          )}

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {previewUrl && (
              <div className="lg:col-span-5">
                <div className={`${cardClass} p-4`}>
                  <div className="flex items-center justify-between lg:mb-3">
                    <span className="font-display text-base font-bold text-slate-900">
                      Foto e-KTP
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowPhotoOnMobile((v) => !v)}
                      className={
                        isGlass
                          ? "min-h-[38px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 lg:hidden"
                          : "nb-btn min-h-[40px] bg-[#FFF6E0] px-3 text-sm font-extrabold text-[#111111] lg:hidden"
                      }
                    >
                      {showPhotoOnMobile ? "Sembunyikan" : "Tampilkan"}
                    </button>
                  </div>
                  <div className={`${showPhotoOnMobile ? "mt-3 block" : "hidden"} lg:block`}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={previewUrl}
                      alt="Foto KTP untuk verifikasi"
                      className={
                        isGlass
                          ? "w-full rounded-2xl border border-slate-200 object-contain"
                          : "w-full rounded-[10px] border-[2px] border-[#111111] object-contain"
                      }
                    />
                  </div>
                </div>
              </div>
            )}

            <form
              onSubmit={handleSaveResident}
              className={`${previewUrl ? "lg:col-span-7" : "lg:col-span-12"} ${cardClass} space-y-6 p-5 sm:p-6`}
            >
              <div>
                <h2 className="font-display text-xl font-bold text-slate-900">
                  Periksa Data e-KTP & Usia
                </h2>
                <p className="mt-1 text-sm text-slate-600 sm:text-base">
                  Semua kolom dapat diubah jika ada huruf yang kurang tepat.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FieldInput
                  label="NIK (16 digit)"
                  required
                  mono
                  isGlass={isGlass}
                  value={form.nik}
                  onChange={(v) => updateField("nik", v)}
                  placeholder="317205..."
                  emptyHint={!form.nik}
                />
                <FieldInput
                  label="Nama Lengkap"
                  required
                  isGlass={isGlass}
                  value={form.nama}
                  onChange={(v) => updateField("nama", v)}
                  emptyHint={!form.nama}
                />
                <FieldInput
                  label="Tempat Lahir"
                  isGlass={isGlass}
                  value={form.tempat_lahir ?? ""}
                  onChange={(v) => updateField("tempat_lahir", v)}
                  emptyHint={!form.tempat_lahir}
                />

                <div>
                  <FieldInput
                    label="Tanggal Lahir"
                    required={mode === "warga"}
                    mono
                    isGlass={isGlass}
                    value={form.tanggal_lahir ?? ""}
                    onChange={(v) => updateField("tanggal_lahir", v)}
                    placeholder="DD-MM-YYYY"
                    emptyHint={!form.tanggal_lahir}
                  />
                  {ageCheck.status === "ok" && ageCheck.eligible && (
                    <p className="mt-1.5 inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">
                      {ageCheck.message}
                    </p>
                  )}
                  {(ageCheck.status === "invalid" ||
                    (ageCheck.status === "ok" && !ageCheck.eligible)) && (
                    <p
                      role="alert"
                      className="mt-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
                    >
                      {ageCheck.message}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-semibold text-slate-800 sm:text-base">
                    Jenis Kelamin
                  </label>
                  <select
                    value={form.jenis_kelamin ?? ""}
                    onChange={(e) => updateField("jenis_kelamin", e.target.value)}
                    className={inputClass}
                  >
                    <option value="">Pilih jenis kelamin</option>
                    {JENIS_KELAMIN_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                  {!form.jenis_kelamin && (
                    <p className="mt-1 text-xs font-medium text-slate-500">
                      Belum terbaca, silakan isi manual
                    </p>
                  )}
                </div>

                <FieldInput
                  label="RT / RW"
                  mono
                  isGlass={isGlass}
                  value={form.rt_rw ?? ""}
                  onChange={(v) => updateField("rt_rw", v)}
                  placeholder="000/000"
                  emptyHint={!form.rt_rw}
                />

                <div className="sm:col-span-2">
                  <FieldInput
                    label="Alamat"
                    isGlass={isGlass}
                    value={form.alamat ?? ""}
                    onChange={(v) => updateField("alamat", v)}
                    emptyHint={!form.alamat}
                  />
                </div>

                <FieldInput
                  label="Kelurahan / Desa"
                  isGlass={isGlass}
                  value={form.kel_desa ?? ""}
                  onChange={(v) => updateField("kel_desa", v)}
                  emptyHint={!form.kel_desa}
                />
                <FieldInput
                  label="Kecamatan"
                  isGlass={isGlass}
                  value={form.kecamatan ?? ""}
                  onChange={(v) => updateField("kecamatan", v)}
                  emptyHint={!form.kecamatan}
                />

                <div>
                  <label className="block text-sm font-semibold text-slate-800 sm:text-base">
                    Agama
                  </label>
                  <select
                    value={form.agama ?? ""}
                    onChange={(e) => updateField("agama", e.target.value)}
                    className={inputClass}
                  >
                    <option value="">Pilih agama</option>
                    {AGAMA_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                  {!form.agama && (
                    <p className="mt-1 text-xs font-medium text-slate-500">
                      Belum terbaca, silakan isi manual
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-semibold text-slate-800 sm:text-base">
                    Status Perkawinan
                  </label>
                  <select
                    value={form.status_perkawinan ?? ""}
                    onChange={(e) => updateField("status_perkawinan", e.target.value)}
                    className={inputClass}
                  >
                    <option value="">Pilih status perkawinan</option>
                    {STATUS_PERKAWINAN_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                  {!form.status_perkawinan && (
                    <p className="mt-1 text-xs font-medium text-slate-500">
                      Belum terbaca, silakan isi manual
                    </p>
                  )}
                </div>

                <div className="sm:col-span-2">
                  <FieldInput
                    label="Pekerjaan"
                    isGlass={isGlass}
                    value={form.pekerjaan ?? ""}
                    onChange={(v) => updateField("pekerjaan", v)}
                    emptyHint={!form.pekerjaan}
                  />
                </div>
              </div>

              <div
                className={
                  isGlass
                    ? "rounded-2xl border border-slate-200 bg-white/80 p-4"
                    : "rounded-[12px] border-[3px] border-[#111111] bg-[#FFF6E0] p-4"
                }
              >
                <LiveFaceCamera
                  value={facePhoto}
                  onChange={setFacePhoto}
                  defaultFacing={mode === "petugas" ? "environment" : "user"}
                  onChallengeChange={setLivenessChallenge}
                  requireLiveness={requireHeadTurn}
                />
              </div>

              {mode === "warga" && (
                <div
                  className={`rounded-2xl border p-4 text-sm ${
                    geo.status === "granted"
                      ? "border-emerald-200 bg-emerald-50/80 text-emerald-900"
                      : "border-amber-300 bg-amber-50/90 text-amber-950"
                  }`}
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="font-bold">
                        {geo.status === "granted" && geo.location
                          ? "Lokasi Pendaftaran Terdeteksi"
                          : geo.status === "loading"
                            ? "Meminta izin lokasi (GPS)..."
                            : "Izin Lokasi Wajib Diaktifkan"}
                      </p>
                      <p className="mt-0.5 text-xs">
                        {geo.status === "granted" && geo.location
                          ? `Koordinat: ${geo.location.label} (±${Math.round(geo.location.accuracy)}m)`
                          : geo.errorMsg ||
                            "Klik izinkan lokasi agar tombol Simpan & Buat QR dapat digunakan."}
                      </p>
                    </div>
                    {geo.status !== "granted" && (
                      <button
                        type="button"
                        onClick={geo.requestLocation}
                        disabled={geo.status === "loading"}
                        className="min-h-[40px] shrink-0 rounded-xl bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
                      >
                        {geo.status === "loading" ? "Memuat..." : "Coba Ambil Lokasi Lagi"}
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div
                className={
                  isGlass
                    ? "flex flex-col gap-3 border-t border-slate-200/80 pt-5 sm:flex-row sm:justify-between"
                    : "flex flex-col gap-3 border-t-[3px] border-dashed border-[#111111] pt-5 sm:flex-row sm:justify-between"
                }
              >
                <button
                  type="button"
                  onClick={handleReset}
                  className={secondaryBtnClass}
                >
                  Unggah Ulang
                </button>
                <button
                  type="submit"
                  disabled={submitting || isAgeBlocked || !ktpVerified || (mode === "warga" && !geo.location)}
                  className={primaryBtnClass}
                >
                  {submitting ? "Menyimpan..." : "Simpan & Buat QR"}
                </button>
              </div>
            </form>
          </div>
        </section>
      )}

      {step === "ticket" && ticket && (
        <section
          className={
            isGlass
              ? "mx-auto max-w-md rounded-3xl border border-white/80 bg-white/85 p-6 text-center shadow-lg backdrop-blur-xl sm:p-8"
              : "mx-auto max-w-md rounded-[12px] border-[3px] border-[#111111] bg-[#FFC700] p-6 text-center shadow-[6px_6px_0_#111111] sm:p-8"
          }
        >
          <span
            className={
              isGlass
                ? "inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-emerald-800"
                : "inline-block rounded-md border-2 border-[#111111] bg-[#2FD27A] px-3 py-1 text-xs font-extrabold uppercase text-[#111111]"
            }
          >
            Pendaftaran Berhasil
          </span>
          <h2 className="mt-3 font-display text-2xl font-bold text-slate-900">
            Tiket QR Warga
          </h2>
          <p className="mt-2 text-sm text-slate-600 sm:text-base">
            Simpan atau screenshot halaman ini, lalu tunjukkan ke petugas saat masuk.
          </p>

          {qrDataUrl && (
            <div
              className={
                isGlass
                  ? "my-5 inline-block rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
                  : "my-4 inline-block rounded-[12px] border-[3px] border-[#111111] bg-white p-4"
              }
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={qrDataUrl} alt="Kode QR Tiket Warga" className="h-60 w-60" />
            </div>
          )}

          <div
            className={
              isGlass
                ? "space-y-1 rounded-2xl border border-slate-200 bg-slate-50/80 p-4 text-left"
                : "space-y-1 rounded-[12px] border-[3px] border-[#111111] bg-white p-4 text-left"
            }
          >
            <p className="text-xs font-semibold uppercase text-slate-500">Nama</p>
            <p className="text-lg font-bold text-slate-900">{ticket.nama}</p>
            <p className="pt-2 text-xs font-semibold uppercase text-slate-500">NIK</p>
            <p className="font-mono text-base font-bold text-slate-900">{ticket.nik_masked}</p>
            <p className="pt-2 text-xs font-semibold uppercase text-slate-500">Kode Tiket</p>
            <p className="font-mono text-sm font-semibold text-slate-600">{ticket.qr_token}</p>
            {ticket.qr_expires_at && (
              <>
                <p className="pt-2 text-xs font-semibold uppercase text-slate-500">Berlaku Hingga</p>
                <p className="text-sm font-bold text-slate-900">
                  {new Date(ticket.qr_expires_at).toLocaleString("id-ID", {
                    timeZone: "Asia/Jakarta",
                    day: "2-digit",
                    month: "short",
                    year: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}{" "}
                  WIB (24 jam)
                </p>
              </>
            )}
            {ticket.quota_number != null && (
              <>
                <p className="pt-2 text-xs font-semibold uppercase text-slate-500">Nomor Kuota</p>
                <p className="font-mono text-sm font-bold text-emerald-700">
                  Terdaftar pada Kuota Dewasa #{ticket.quota_number} /{" "}
                  {ticket.quota_limit ?? quota?.dewasa_limit ?? 1000}
                </p>
              </>
            )}
          </div>

          <div className="mt-6 flex flex-col gap-3">
            <button
              type="button"
              onClick={() => void downloadQrPng(ticket.qr_token, ticket.nama)}
              className={`${primaryBtnClass} w-full`}
            >
              Download QR (PNG)
            </button>
            <button
              type="button"
              onClick={handleReset}
              className={`${secondaryBtnClass} w-full`}
            >
              Daftar Warga Lain
            </button>
            {mode === "petugas" && (
              <Link
                href="/petugas"
                className="inline-flex min-h-[52px] w-full items-center justify-center rounded-2xl bg-slate-900 px-5 py-3 text-base font-semibold text-white transition hover:bg-slate-800"
              >
                Kembali ke Dashboard Petugas
              </Link>
            )}
          </div>
        </section>
      )}
        </>
      )}
    </div>
  );
}

interface FieldInputProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  mono?: boolean;
  isGlass?: boolean;
  placeholder?: string;
  emptyHint?: boolean;
}

function FieldInput({
  label,
  value,
  onChange,
  required,
  mono,
  isGlass,
  placeholder,
  emptyHint,
}: FieldInputProps) {
  return (
    <div>
      <label className="block text-sm font-semibold text-slate-800 sm:text-base">
        {label}
        {required && <span className="ml-1 text-rose-500">*</span>}
      </label>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`${
          isGlass
            ? "mt-1.5 min-h-[48px] w-full rounded-2xl border border-slate-200 bg-white/90 px-4 py-2.5 text-base font-medium text-slate-900 placeholder-slate-400 shadow-sm outline-none transition focus:border-sky-500 focus:ring-4 focus:ring-sky-500/15"
            : "nb-input mt-1.5 w-full px-3.5 py-2.5 text-base font-medium focus:outline-none focus:ring-2 focus:ring-[#FFC700]"
        } ${mono ? "font-mono font-bold" : ""}`}
      />
      {emptyHint && (
        <p className="mt-1 text-xs font-medium text-slate-500">
          Belum terbaca, silakan isi manual
        </p>
      )}
    </div>
  );
}
