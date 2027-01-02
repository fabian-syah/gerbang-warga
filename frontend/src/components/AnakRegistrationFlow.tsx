"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import QRCode from "qrcode";
import { useQuotaStatus } from "@/hooks/useQuotaStatus";
import { useRegistrationLocation } from "@/hooks/useRegistrationLocation";
import { ApiError, createAnak } from "@/lib/api";
import { downloadQrPng } from "@/lib/qr";
import type { ResidentResponse } from "@/types/ocr";
import { LiveDocumentCamera } from "./LiveDocumentCamera";
import { LiveFaceCamera } from "./LiveFaceCamera";

const ANAK_MIN_AGE = 3;
const ANAK_MAX_AGE = 16;

interface AnakRegistrationFlowProps {
  mode?: "warga" | "petugas";
}

function fileToCompactDataUrl(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const maxSide = 1280;
        const largest = Math.max(img.width, img.height);
        const scale = largest > maxSide ? maxSide / largest : 1;
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          URL.revokeObjectURL(url);
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
        URL.revokeObjectURL(url);
        resolve(dataUrl);
      } catch {
        URL.revokeObjectURL(url);
        resolve(null);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

export function AnakRegistrationFlow({ mode = "warga" }: AnakRegistrationFlowProps) {
  const { quota, refresh: refreshQuota } = useQuotaStatus(15000);
  const geo = useRegistrationLocation(mode === "warga");
  const [nama, setNama] = useState("");
  const [usia, setUsia] = useState("");
  const [guardianName, setGuardianName] = useState("");
  const [consentGuardian, setConsentGuardian] = useState(false);
  const [facePhoto, setFacePhoto] = useState<string | null>(null);
  const [kiaPhoto, setKiaPhoto] = useState<string | null>(null);
  const [showKiaCamera, setShowKiaCamera] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [bannedReason, setBannedReason] = useState<string | null>(null);
  const [ticket, setTicket] = useState<ResidentResponse | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  const kiaGalleryRef = useRef<HTMLInputElement | null>(null);

  const usiaTrimmed = usia.trim();
  const usiaNum = usiaTrimmed ? Number(usiaTrimmed) : NaN;
  const isUsiaInvalid =
    usiaTrimmed !== "" &&
    (!Number.isInteger(usiaNum) || usiaNum < ANAK_MIN_AGE || usiaNum > ANAK_MAX_AGE);

  const isAutoClosed =
    mode === "warga" && !ticket && Boolean(quota && (quota.all_closed || quota.anak_closed));

  async function handleKiaFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    const dataUrl = await fileToCompactDataUrl(file);
    if (!dataUrl) {
      setErrorMsg("Gagal membaca file foto KIA / Kartu Pelajar.");
      return;
    }
    setKiaPhoto(dataUrl);
    setShowKiaCamera(false);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setBannedReason(null);

    const namaClean = nama.trim();
    const namaIbuClean = guardianName.trim();
    const parsedUsia = Number.parseInt(usia.trim(), 10);

    if (!namaClean) {
      setErrorMsg("Nama anak wajib diisi.");
      return;
    }
    if (!Number.isInteger(parsedUsia) || parsedUsia < ANAK_MIN_AGE || parsedUsia > ANAK_MAX_AGE) {
      setErrorMsg("Pendaftaran anak hanya berlaku untuk usia 3 sampai 16 tahun.");
      return;
    }
    if (namaIbuClean.length < 2) {
      setErrorMsg("Nama ibu wajib diisi (minimal 2 karakter).");
      return;
    }
    if (!consentGuardian) {
      setErrorMsg("Persetujuan orang tua/wali wajib dicentang.");
      return;
    }
    if (!facePhoto) {
      setErrorMsg("Selfie wajah anak wajib diambil langsung dari kamera.");
      return;
    }
    if (mode === "warga" && !geo.location) {
      setErrorMsg("Izin lokasi (GPS) wajib diberikan sebelum mendaftar.");
      return;
    }

    setSubmitting(true);
    try {
      const saved = await createAnak(
        {
          nama: namaClean,
          usia: parsedUsia,
          nama_ibu: namaIbuClean,
          consent_guardian: true,
          guardian_name: namaIbuClean,
          face_base64: facePhoto,
          kia_base64: kiaPhoto ?? undefined,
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
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.code === "WARGA_BANNED")) {
        setBannedReason(err.banReason || "Wajah terdaftar dalam daftar ban.");
        setErrorMsg("Pendaftaran ditolak karena wajah sedang di-ban.");
      } else if (err instanceof ApiError && err.status === 409) {
        setErrorMsg(err.message || "Kuota pendaftaran sudah penuh atau data sudah terdaftar.");
      } else {
        setErrorMsg(err instanceof Error ? err.message : "Gagal menyimpan pendaftaran anak.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  function handleReset() {
    setNama("");
    setUsia("");
    setGuardianName("");
    setConsentGuardian(false);
    setFacePhoto(null);
    setKiaPhoto(null);
    setShowKiaCamera(false);
    if (kiaGalleryRef.current) kiaGalleryRef.current.value = "";
    setErrorMsg(null);
    setBannedReason(null);
    setTicket(null);
    setQrDataUrl(null);
  }

  const cardClass = "rounded-3xl border border-white/70 bg-white/75 shadow-sm backdrop-blur-xl";
  const inputClass =
    "mt-1.5 min-h-[48px] w-full rounded-2xl border border-slate-200 bg-white/90 px-4 py-2.5 text-base font-medium text-slate-900 placeholder-slate-400 shadow-sm outline-none transition focus:border-sky-500 focus:ring-4 focus:ring-sky-500/15";

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 sm:py-10">
      {/* Bento Header */}
      <header className="mb-5 grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className={`${cardClass} p-5 sm:p-6 lg:col-span-8`}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center rounded-full border border-slate-200 bg-white/90 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-slate-700">
              {mode === "petugas" ? "Pendaftaran Anak (Petugas)" : "Gerbang Warga — Anak"}
            </span>
            <span className="inline-flex items-center rounded-full border border-sky-200 bg-sky-50/90 px-3 py-1 text-xs font-semibold text-sky-800">
              Khusus Usia 3–16 Tahun
            </span>
            {quota && (
              <span
                className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold ${
                  quota.anak_closed
                    ? "border-rose-200 bg-rose-50 text-rose-800"
                    : "border-emerald-200 bg-emerald-50 text-emerald-800"
                }`}
              >
                {quota.anak_closed
                  ? `Kuota Anak Penuh (${quota.anak_count}/${quota.anak_limit})`
                  : `Sisa Kuota Anak: ${quota.anak_remaining} / ${quota.anak_limit}`}
              </span>
            )}
          </div>
          <h1 className="mt-3 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
            {mode === "petugas" ? "Daftarkan Anak Baru" : "Pendaftaran Warga Anak"}
          </h1>
          <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-slate-600 sm:text-base">
            Isi nama & usia anak (3–16 tahun), opsional foto KIA/Kartu Pelajar, lalu ambil selfie langsung dengan persetujuan orang tua/wali.
          </p>
        </div>

        <div className={`${cardClass} flex flex-col justify-between gap-3 p-5 sm:p-6 lg:col-span-4`}>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              {mode === "petugas" ? "Navigasi" : "Sudah Terdaftar?"}
            </p>
            <p className="mt-1 font-display text-lg font-bold text-slate-900">
              {mode === "petugas" ? "Kembali ke Portal Petugas" : "Lupa atau kehilangan tiket QR?"}
            </p>
            <p className="mt-0.5 text-sm text-slate-600">
              {mode === "petugas"
                ? "Lanjutkan scan QR atau kelola warga pegangan."
                : "Warga dewasa dapat mengunduh ulang QR dengan NIK 16 digit."}
            </p>
          </div>
          <Link
            href={mode === "petugas" ? "/petugas" : "/cek-qr"}
            className="inline-flex min-h-[46px] w-full items-center justify-center rounded-2xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-slate-800"
          >
            {mode === "petugas" ? "Kembali ke Dashboard" : "Cek QR Saya"}
          </Link>
        </div>

        {/* Bento Mini-Steps */}
        <nav aria-label="Langkah pendaftaran anak" className="grid grid-cols-3 gap-2.5 sm:gap-3 lg:col-span-12">
          {[
            { num: 1, label: "Data Anak & Usia", desc: "Usia 3–16 th", active: !ticket },
            { num: 2, label: "Foto KIA / Pelajar", desc: "Opsional", active: Boolean(kiaPhoto) && !ticket },
            { num: 3, label: "Selfie Live", desc: "Terbitkan QR", active: Boolean(facePhoto) || Boolean(ticket) },
          ].map((item) => (
            <div
              key={item.num}
              className={`rounded-2xl border px-3 py-2.5 backdrop-blur-md transition sm:px-4 sm:py-3 ${
                item.active
                  ? "border-sky-300 bg-white/95 shadow-sm ring-2 ring-sky-500/15"
                  : "border-white/70 bg-white/60"
              }`}
            >
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-xs font-bold ${
                    item.active ? "bg-slate-900 text-white" : "bg-slate-200 text-slate-600"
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

      {isAutoClosed && quota ? (
        <section className={`${cardClass} p-7 text-center sm:p-10`}>
          <span className="inline-flex items-center rounded-full border border-rose-200 bg-rose-50 px-3.5 py-1 text-xs font-bold uppercase tracking-wide text-rose-800">
            Pendaftaran Ditutup
          </span>
          <h2 className="mt-4 font-display text-2xl font-bold text-slate-900 sm:text-3xl">
            {quota.all_closed
              ? `Kuota Pendaftaran Telah Terpenuhi (${quota.total_limit.toLocaleString("id-ID")}/${quota.total_limit.toLocaleString("id-ID")})`
              : `Kuota Anak Sudah Penuh (${quota.anak_limit}/${quota.anak_limit})`}
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-slate-600 sm:text-base">
            Terima kasih atas antusiasme Anda. Pendaftaran anak telah ditutup otomatis karena kuota sudah tercapai.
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
      ) : ticket && qrDataUrl ? (
        <section className="mx-auto max-w-md rounded-3xl border border-white/80 bg-white/85 p-6 text-center shadow-lg backdrop-blur-xl sm:p-8">
          <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-emerald-800">
            Tiket Anak Siap
          </span>
          <h2 className="mt-3 font-display text-2xl font-bold text-slate-900">
            {ticket.nama}
          </h2>
          <p className="text-sm font-semibold text-slate-600">
            Usia: {ticket.age_years ?? usia} tahun
          </p>

          <div className="my-5 inline-block rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qrDataUrl} alt={`QR Code ${ticket.nama}`} className="h-60 w-60" />
          </div>

          <div className="space-y-1 rounded-2xl border border-slate-200 bg-slate-50/80 p-4 text-left">
            <p className="text-xs font-semibold uppercase text-slate-500">Kode Tiket</p>
            <p className="font-mono text-sm font-bold text-slate-800">{ticket.qr_token}</p>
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
                  Terdaftar pada Kuota Anak #{ticket.quota_number} /{" "}
                  {ticket.quota_limit ?? quota?.anak_limit ?? 1000}
                </p>
              </>
            )}
          </div>

          <p className="mt-4 text-xs leading-relaxed text-slate-600">
            Simpan atau unduh QR ini sekarang. Demi privasi anak, tidak ada halaman pencarian publik untuk tiket anak.
          </p>

          <div className="mt-5 flex flex-col gap-3">
            <button
              type="button"
              onClick={() => void downloadQrPng(ticket.qr_token, ticket.nama)}
              className="min-h-[52px] w-full rounded-2xl bg-emerald-600 px-5 py-3 text-base font-semibold text-white shadow-sm transition hover:bg-emerald-700"
            >
              Download QR (PNG)
            </button>
            <button
              type="button"
              onClick={handleReset}
              className="min-h-[48px] w-full rounded-2xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-800 transition hover:bg-slate-50"
            >
              Daftar Anak Lain
            </button>
          </div>
        </section>
      ) : (
        <form onSubmit={handleSubmit} className={`${cardClass} space-y-5 p-5 sm:p-7`}>
          {errorMsg && (
            <div
              role="alert"
              className="rounded-2xl border border-rose-200 bg-rose-50/90 px-4 py-3 text-sm font-semibold text-rose-800"
            >
              <p>{errorMsg}</p>
              {bannedReason && <p className="mt-1 text-xs">Alasan: {bannedReason}</p>}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="anak-nama" className="block text-sm font-semibold text-slate-800 sm:text-base">
                Nama Anak <span className="text-rose-500">*</span>
              </label>
              <input
                id="anak-nama"
                type="text"
                required
                value={nama}
                onChange={(e) => setNama(e.target.value)}
                placeholder="Contoh: Budi Santoso"
                className={inputClass}
              />
            </div>

            <div>
              <label htmlFor="anak-usia" className="block text-sm font-semibold text-slate-800 sm:text-base">
                Usia Anak (3–16 tahun) <span className="text-rose-500">*</span>
              </label>
              <input
                id="anak-usia"
                type="number"
                min={ANAK_MIN_AGE}
                max={ANAK_MAX_AGE}
                required
                value={usia}
                onChange={(e) => setUsia(e.target.value)}
                placeholder="Contoh: 8"
                className={`${inputClass} font-mono font-bold`}
              />
              {isUsiaInvalid && (
                <p
                  role="alert"
                  className="mt-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
                >
                  Pendaftaran anak hanya berlaku untuk usia 3 sampai 16 tahun.
                </p>
              )}
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="anak-wali" className="block text-sm font-semibold text-slate-800 sm:text-base">
                Nama Ibu <span className="text-rose-500">*</span>
              </label>
              <input
                id="anak-wali"
                type="text"
                required
                minLength={2}
                value={guardianName}
                onChange={(e) => setGuardianName(e.target.value)}
                placeholder="Contoh: Siti Aminah"
                className={inputClass}
              />
            </div>
          </div>

          {/* Foto KIA / Kartu Pelajar (Opsional) */}
          <div className="space-y-3 rounded-2xl border border-slate-200 bg-white/80 p-4">
            <div>
              <p className="text-sm font-bold text-slate-900 sm:text-base">
                Foto KIA / Kartu Pelajar (Opsional)
              </p>
              <p className="mt-0.5 text-xs text-slate-600 sm:text-sm">
                Boleh dikosongkan. Jika ada, bisa foto langsung dari kamera atau pilih dari galeri.
              </p>
            </div>

            {kiaPhoto ? (
              <div className="space-y-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={kiaPhoto}
                  alt="Pratinjau KIA / Kartu Pelajar"
                  className="max-h-56 w-full rounded-xl border border-slate-200 bg-white object-contain"
                />
                <button
                  type="button"
                  onClick={() => {
                    setKiaPhoto(null);
                    if (kiaGalleryRef.current) kiaGalleryRef.current.value = "";
                  }}
                  className="min-h-[42px] rounded-xl border border-rose-200 bg-rose-50 px-4 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                >
                  Hapus Foto
                </button>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setShowKiaCamera((v) => !v)}
                    className="min-h-[48px] rounded-2xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-slate-800"
                  >
                    {showKiaCamera ? "Tutup Kamera KIA" : "Foto via Kamera"}
                  </button>
                  <input
                    ref={kiaGalleryRef}
                    type="file"
                    accept="image/*"
                    onChange={(e) => void handleKiaFileChange(e)}
                    className="sr-only"
                    id="anak-kia-gallery"
                  />
                  <label
                    htmlFor="anak-kia-gallery"
                    className="flex min-h-[48px] cursor-pointer items-center justify-center rounded-2xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-800 transition hover:bg-slate-50"
                  >
                    Pilih File / Galeri
                  </label>
                </div>

                {showKiaCamera && (
                  <LiveDocumentCamera
                    label="Kamera KIA / Kartu Pelajar (Tanpa Mirror)"
                    defaultFacing="environment"
                    onCapture={(_, dataUrl) => {
                      setKiaPhoto(dataUrl);
                      setShowKiaCamera(false);
                    }}
                    onClose={() => setShowKiaCamera(false)}
                  />
                )}
              </>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white/80 p-4">
            <p className="mb-2 text-xs font-medium text-slate-600 sm:text-sm">
              Ambil foto wajah anak langsung dari kamera sebagai identitas visual.
            </p>
            <LiveFaceCamera
              value={facePhoto}
              onChange={(dataUrl) => setFacePhoto(dataUrl)}
              label="Selfie Wajah Anak"
              defaultFacing="user"
              requireLiveness={false}
            />
          </div>

          <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-slate-200 bg-white/80 p-4 text-sm font-medium text-slate-700 sm:text-base">
            <input
              type="checkbox"
              checked={consentGuardian}
              onChange={(e) => setConsentGuardian(e.target.checked)}
              className="mt-1 h-5 w-5 shrink-0 accent-emerald-600"
            />
            <span>
              Saya sebagai orang tua/wali menyetujui pendaftaran dan pemrosesan foto wajah anak untuk keperluan tiket acara (sesuai UU PDP, selfie anak akan dihapus otomatis setelah masa retensi).
            </span>
          </label>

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
                        "Klik izinkan lokasi agar tombol Simpan & Buat Tiket QR Anak dapat digunakan."}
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

          <button
            type="submit"
            disabled={
              submitting ||
              !facePhoto ||
              !consentGuardian ||
              isUsiaInvalid ||
              !usiaTrimmed ||
              (mode === "warga" && !geo.location)
            }
            className="min-h-[54px] w-full rounded-2xl bg-emerald-600 px-6 py-3 text-base font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
          >
            {submitting ? "Menyimpan..." : "Simpan & Buat Tiket QR Anak"}
          </button>
        </form>
      )}
    </div>
  );
}
