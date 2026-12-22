"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { ApiError, createResident, getOcrJob, getPetugasToken, getPublicConfig, submitOcrJob } from "@/lib/api";
import { downloadQrPng } from "@/lib/qr";
import type { OcrResult, ResidentPayload, ResidentResponse } from "@/types/ocr";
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
}

export function KtpRegistrationFlow({ mode = "warga" }: KtpRegistrationFlowProps) {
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
          setErrorMsg(null);
          setStep("review");
          return;
        } else if (res.status === "failed") {
          setErrorMsg(res.error || "Gagal membaca foto KTP. Silakan coba lagi.");
          setStep("upload");
          return;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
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
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setFile(selected);
    setPreviewUrl(URL.createObjectURL(selected));
  }

  async function handleProcessKtp() {
    if (!file || !consent) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const optimized = await optimizeKtpForUpload(file);
      const { job_id } = await submitOcrJob(optimized, consent);
      setJobId(job_id);
      setStep("processing");
    } catch (err) {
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
        },
        mode === "petugas" ? getPetugasToken() : null
      );
      const qrImg = await QRCode.toDataURL(saved.qr_token, {
        width: 320,
        margin: 2,
        color: { dark: "#0F172A", light: "#FFFFFF" },
      });
      setTicket(saved);
      setQrDataUrl(qrImg);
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
    if (cameraInputRef.current) cameraInputRef.current.value = "";
    if (galleryInputRef.current) galleryInputRef.current.value = "";
    setStep("upload");
  }

  const stepIndex = step === "upload" ? 1 : step === "processing" ? 2 : step === "review" ? 3 : 4;

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6 sm:py-10">
      <header className="mb-6 rounded-xl border border-[#CBD5E1] bg-white p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="text-sm font-semibold uppercase tracking-wide text-[#1D4ED8]">
              Gerbang Warga
            </p>
            <h1 className="mt-1 text-2xl font-bold text-[#0F172A] sm:text-3xl">
              {mode === "petugas" ? "Daftarkan Warga Baru" : "Daftar Warga"}
            </h1>
            <p className="mt-1.5 text-base text-[#475569]">
              Foto KTP untuk isi formulir otomatis, ambil foto wajah, lalu simpan untuk membuat tiket QR.
            </p>
          </div>

          <div className="shrink-0">
            {mode === "petugas" ? (
              <Link
                href="/petugas"
                className="inline-flex min-h-[48px] items-center justify-center rounded-lg border border-[#CBD5E1] bg-white px-4 py-2 text-base font-medium text-[#0F172A] hover:bg-[#F1F5F9]"
              >
                Kembali ke Dashboard
              </Link>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Link
                  href="/cek-qr"
                  className="inline-flex min-h-[48px] items-center justify-center rounded-lg border border-[#CBD5E1] bg-white px-4 py-2 text-base font-medium text-[#0F172A] hover:bg-[#F1F5F9]"
                >
                  Lupa QR? Cek dengan NIK
                </Link>
                <Link
                  href="/petugas/login"
                  className="inline-flex min-h-[48px] items-center justify-center rounded-lg border border-[#1D4ED8] bg-white px-4 py-2 text-base font-semibold text-[#1D4ED8] hover:bg-[#EFF6FF]"
                >
                  Login Petugas
                </Link>
              </div>
            )}
          </div>
        </div>

        <nav aria-label="Langkah pendaftaran" className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4">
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
                className={`rounded-lg border px-3 py-2 text-sm font-medium ${
                  active
                    ? "border-[#1D4ED8] bg-[#EFF6FF] text-[#1E3A8A]"
                    : passed
                      ? "border-[#047857] bg-[#ECFDF5] text-[#065F46]"
                      : "border-[#CBD5E1] bg-[#F8FAFC] text-[#64748B]"
                }`}
              >
                <span className="font-mono font-bold">{item.num}.</span> {item.label}
              </div>
            );
          })}
        </nav>
      </header>

      {errorMsg && (
        <div
          role="alert"
          className={`mb-6 space-y-2 rounded-xl border-2 px-5 py-4 text-base font-medium ${
            bannedInfo
              ? "border-[#DC2626] bg-[#FEF2F2] text-[#7F1D1D]"
              : "border-[#FCA5A5] bg-[#FEF2F2] text-[#991B1B]"
          }`}
        >
          <p className={bannedInfo ? "text-lg font-bold text-[#991B1B]" : ""}>
            {errorMsg}
          </p>
          {bannedInfo && (
            <div className="space-y-1 text-base text-[#7F1D1D]">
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
              className="inline-flex min-h-[48px] items-center justify-center rounded-lg bg-[#2563EB] px-4 py-2 text-base font-semibold text-white hover:bg-[#1D4ED8]"
            >
              Cek & Download QR dengan NIK Ini
            </Link>
          )}
        </div>
      )}

      {step === "upload" && (
        <section className="rounded-xl border border-[#CBD5E1] bg-white p-5 sm:p-6">
          <div className="space-y-5">
            <div>
              <h2 className="text-xl font-semibold text-[#0F172A]">
                1. Foto atau Pilih Gambar KTP
              </h2>
              <p className="mt-1 text-base text-[#475569]">
                Pastikan KTP berada di tempat terang, seluruh bagian masuk bingkai, dan tulisan terbaca jelas.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleFileChange}
                className="sr-only"
                id="ktp-camera-input"
              />
              <label
                htmlFor="ktp-camera-input"
                className="flex min-h-[56px] cursor-pointer items-center justify-center rounded-lg bg-[#1D4ED8] px-5 py-3 text-center text-base font-semibold text-white hover:bg-[#1E40AF]"
              >
                Foto KTP (Kamera Belakang)
              </label>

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
                className="flex min-h-[56px] cursor-pointer items-center justify-center rounded-lg border-2 border-[#CBD5E1] bg-white px-5 py-3 text-center text-base font-semibold text-[#0F172A] hover:bg-[#F1F5F9]"
              >
                Pilih File / Galeri
              </label>
            </div>

            {previewUrl && (
              <div className="rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-3">
                <p className="mb-2 text-sm font-medium text-[#475569]">
                  Pratinjau KTP terpilih ({file?.name})
                </p>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={previewUrl}
                  alt="Pratinjau KTP"
                  className="max-h-72 w-full rounded-lg border border-[#CBD5E1] bg-white object-contain"
                />
              </div>
            )}

            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-4 text-base text-[#0F172A]">
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                className="mt-1 h-5 w-5 shrink-0 accent-[#1D4ED8]"
              />
              <span>
                Saya menyetujui penggunaan data KTP dan foto wajah ini untuk keperluan pendaftaran warga.
              </span>
            </label>

            {errorMsg && (
              <div
                role="alert"
                className="rounded-lg border-2 border-[#DC2626] bg-[#FEF2F2] px-4 py-3 text-base font-medium text-[#991B1B]"
              >
                {errorMsg}
              </div>
            )}

            <button
              type="button"
              disabled={!file || !consent || submitting}
              onClick={handleProcessKtp}
              className="min-h-[56px] w-full rounded-lg bg-[#047857] px-6 py-3 text-lg font-semibold text-white hover:bg-[#065F46] disabled:cursor-not-allowed disabled:bg-[#CBD5E1] disabled:text-[#64748B]"
            >
              {submitting ? "Mengirim Foto KTP..." : "Proses KTP"}
            </button>
          </div>
        </section>
      )}

      {step === "processing" && (
        <section className="rounded-xl border border-[#CBD5E1] bg-white p-6 sm:p-8">
          <h2 className="text-xl font-semibold text-[#0F172A]">
            Membaca data dari foto KTP...
          </h2>
          <p className="mt-2 text-base text-[#475569]">
            Mohon tunggu sebentar. Sistem sedang mengisi formulir otomatis dari foto Anda.
          </p>
          {jobId && (
            <p className="mt-3 font-mono text-sm text-[#64748B]">
              ID Proses: {jobId}
            </p>
          )}
          <div className="mt-6">
            <button
              type="button"
              onClick={handleCancelProcessing}
              className="min-h-[48px] rounded-lg border border-[#CBD5E1] bg-white px-5 py-2 text-base font-medium text-[#0F172A] hover:bg-[#F1F5F9]"
            >
              Batal / Unggah Ulang
            </button>
          </div>
        </section>
      )}

      {step === "review" && (
        <section className="space-y-6">
          {ocrWarnings.length > 0 && (
            <div className="rounded-xl border border-[#FCD34D] bg-[#FFFBEB] px-5 py-4 text-base text-[#92400E]">
              Sebagian data belum terbaca otomatis. Silakan periksa dan lengkapi kolom yang kosong.
            </div>
          )}

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {previewUrl && (
              <div className="lg:col-span-5">
                <div className="rounded-xl border border-[#CBD5E1] bg-white p-4">
                  <div className="flex items-center justify-between lg:mb-3">
                    <span className="text-base font-semibold text-[#0F172A]">
                      Foto KTP
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowPhotoOnMobile((v) => !v)}
                      className="min-h-[40px] rounded-lg border border-[#CBD5E1] px-3 text-sm font-medium text-[#1D4ED8] lg:hidden"
                    >
                      {showPhotoOnMobile ? "Sembunyikan" : "Tampilkan"}
                    </button>
                  </div>
                  <div className={`${showPhotoOnMobile ? "mt-3 block" : "hidden"} lg:block`}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={previewUrl}
                      alt="Foto KTP untuk verifikasi"
                      className="w-full rounded-lg border border-[#CBD5E1] object-contain"
                    />
                  </div>
                </div>
              </div>
            )}

            <form
              onSubmit={handleSaveResident}
              className={`${previewUrl ? "lg:col-span-7" : "lg:col-span-12"} space-y-6 rounded-xl border border-[#CBD5E1] bg-white p-5 sm:p-6`}
            >
              <div>
                <h2 className="text-xl font-semibold text-[#0F172A]">
                  Periksa Data KTP
                </h2>
                <p className="mt-1 text-base text-[#475569]">
                  Semua kolom dapat diubah jika ada huruf yang kurang tepat.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FieldInput
                  label="NIK (16 digit)"
                  required
                  mono
                  value={form.nik}
                  onChange={(v) => updateField("nik", v)}
                  placeholder="317205..."
                  emptyHint={!form.nik}
                />
                <FieldInput
                  label="Nama Lengkap"
                  required
                  value={form.nama}
                  onChange={(v) => updateField("nama", v)}
                  emptyHint={!form.nama}
                />
                <FieldInput
                  label="Tempat Lahir"
                  value={form.tempat_lahir ?? ""}
                  onChange={(v) => updateField("tempat_lahir", v)}
                  emptyHint={!form.tempat_lahir}
                />
                <FieldInput
                  label="Tanggal Lahir"
                  mono
                  value={form.tanggal_lahir ?? ""}
                  onChange={(v) => updateField("tanggal_lahir", v)}
                  placeholder="DD-MM-YYYY"
                  emptyHint={!form.tanggal_lahir}
                />

                <div>
                  <label className="block text-base font-medium text-[#0F172A]">
                    Jenis Kelamin
                  </label>
                  <select
                    value={form.jenis_kelamin ?? ""}
                    onChange={(e) => updateField("jenis_kelamin", e.target.value)}
                    className="mt-1.5 min-h-[48px] w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2.5 text-base text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none"
                  >
                    <option value="">Pilih jenis kelamin</option>
                    {JENIS_KELAMIN_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                  {!form.jenis_kelamin && (
                    <p className="mt-1 text-sm text-[#64748B]">
                      Belum terbaca, silakan isi manual
                    </p>
                  )}
                </div>

                <FieldInput
                  label="RT / RW"
                  mono
                  value={form.rt_rw ?? ""}
                  onChange={(v) => updateField("rt_rw", v)}
                  placeholder="000/000"
                  emptyHint={!form.rt_rw}
                />

                <div className="sm:col-span-2">
                  <FieldInput
                    label="Alamat"
                    value={form.alamat ?? ""}
                    onChange={(v) => updateField("alamat", v)}
                    emptyHint={!form.alamat}
                  />
                </div>

                <FieldInput
                  label="Kelurahan / Desa"
                  value={form.kel_desa ?? ""}
                  onChange={(v) => updateField("kel_desa", v)}
                  emptyHint={!form.kel_desa}
                />
                <FieldInput
                  label="Kecamatan"
                  value={form.kecamatan ?? ""}
                  onChange={(v) => updateField("kecamatan", v)}
                  emptyHint={!form.kecamatan}
                />

                <div>
                  <label className="block text-base font-medium text-[#0F172A]">
                    Agama
                  </label>
                  <select
                    value={form.agama ?? ""}
                    onChange={(e) => updateField("agama", e.target.value)}
                    className="mt-1.5 min-h-[48px] w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2.5 text-base text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none"
                  >
                    <option value="">Pilih agama</option>
                    {AGAMA_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                  {!form.agama && (
                    <p className="mt-1 text-sm text-[#64748B]">
                      Belum terbaca, silakan isi manual
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-base font-medium text-[#0F172A]">
                    Status Perkawinan
                  </label>
                  <select
                    value={form.status_perkawinan ?? ""}
                    onChange={(e) => updateField("status_perkawinan", e.target.value)}
                    className="mt-1.5 min-h-[48px] w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2.5 text-base text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none"
                  >
                    <option value="">Pilih status perkawinan</option>
                    {STATUS_PERKAWINAN_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                  {!form.status_perkawinan && (
                    <p className="mt-1 text-sm text-[#64748B]">
                      Belum terbaca, silakan isi manual
                    </p>
                  )}
                </div>

                <div className="sm:col-span-2">
                  <FieldInput
                    label="Pekerjaan"
                    value={form.pekerjaan ?? ""}
                    onChange={(v) => updateField("pekerjaan", v)}
                    emptyHint={!form.pekerjaan}
                  />
                </div>
              </div>

              <LiveFaceCamera
                value={facePhoto}
                onChange={setFacePhoto}
                defaultFacing={mode === "petugas" ? "environment" : "user"}
                onChallengeChange={setLivenessChallenge}
                requireLiveness={requireHeadTurn}
              />

              <div className="flex flex-col gap-3 border-t border-[#CBD5E1] pt-5 sm:flex-row sm:justify-between">
                <button
                  type="button"
                  onClick={handleReset}
                  className="min-h-[52px] rounded-lg border border-[#CBD5E1] bg-white px-5 py-3 text-base font-semibold text-[#0F172A] hover:bg-[#F1F5F9]"
                >
                  Unggah Ulang
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="min-h-[52px] rounded-lg bg-[#047857] px-6 py-3 text-base font-semibold text-white hover:bg-[#065F46] disabled:cursor-not-allowed disabled:bg-[#CBD5E1] disabled:text-[#64748B]"
                >
                  {submitting ? "Menyimpan..." : "Simpan & Buat QR"}
                </button>
              </div>
            </form>
          </div>
        </section>
      )}

      {step === "ticket" && ticket && (
        <section className="mx-auto max-w-md rounded-xl border border-[#CBD5E1] bg-white p-6 text-center sm:p-8">
          <p className="text-sm font-semibold uppercase tracking-wide text-[#047857]">
            Pendaftaran Berhasil
          </p>
          <h2 className="mt-1 text-2xl font-bold text-[#0F172A]">
            Tiket QR Warga
          </h2>
          <p className="mt-2 text-base text-[#475569]">
            Simpan atau screenshot halaman ini, lalu tunjukkan ke petugas saat masuk.
          </p>

          {qrDataUrl && (
            <div className="my-6 inline-block rounded-xl border-2 border-[#CBD5E1] bg-white p-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={qrDataUrl} alt="Kode QR Tiket Warga" className="h-64 w-64" />
            </div>
          )}

          <div className="space-y-1 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-4 text-left">
            <p className="text-sm text-[#475569]">Nama</p>
            <p className="text-lg font-bold text-[#0F172A]">{ticket.nama}</p>
            <p className="pt-2 text-sm text-[#475569]">NIK</p>
            <p className="font-mono text-base font-semibold text-[#0F172A]">{ticket.nik_masked}</p>
            <p className="pt-2 text-sm text-[#475569]">Kode Tiket</p>
            <p className="font-mono text-sm text-[#475569]">{ticket.qr_token}</p>
          </div>

          <div className="mt-6 flex flex-col gap-3">
            <button
              type="button"
              onClick={() => void downloadQrPng(ticket.qr_token, ticket.nama)}
              className="min-h-[52px] w-full rounded-lg bg-[#059669] px-5 py-3 text-base font-semibold text-white hover:bg-[#047857]"
            >
              Download QR (PNG)
            </button>
            <button
              type="button"
              onClick={handleReset}
              className="min-h-[52px] w-full rounded-lg bg-[#1D4ED8] px-5 py-3 text-base font-semibold text-white hover:bg-[#1E40AF]"
            >
              Daftar Warga Lain
            </button>
            {mode === "petugas" && (
              <Link
                href="/petugas"
                className="inline-flex min-h-[52px] w-full items-center justify-center rounded-lg border border-[#CBD5E1] bg-white px-5 py-3 text-base font-semibold text-[#0F172A] hover:bg-[#F1F5F9]"
              >
                Kembali ke Dashboard Petugas
              </Link>
            )}
          </div>
        </section>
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
  placeholder?: string;
  emptyHint?: boolean;
}

function FieldInput({
  label,
  value,
  onChange,
  required,
  mono,
  placeholder,
  emptyHint,
}: FieldInputProps) {
  return (
    <div>
      <label className="block text-base font-medium text-[#0F172A]">
        {label}
        {required && <span className="ml-1 text-[#B91C1C]">*</span>}
      </label>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`mt-1.5 min-h-[48px] w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2.5 text-base text-[#0F172A] placeholder-[#94A3B8] focus:border-[#1D4ED8] focus:outline-none ${
          mono ? "font-mono" : ""
        }`}
      />
      {emptyHint && (
        <p className="mt-1 text-sm text-[#64748B]">
          Belum terbaca, silakan isi manual
        </p>
      )}
    </div>
  );
}
