"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import QRCode from "qrcode";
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
    const parsedUsia = Number.parseInt(usia.trim(), 10);

    if (!namaClean) {
      setErrorMsg("Nama anak wajib diisi.");
      return;
    }
    if (!Number.isInteger(parsedUsia) || parsedUsia < ANAK_MIN_AGE || parsedUsia > ANAK_MAX_AGE) {
      setErrorMsg("Pendaftaran anak hanya berlaku untuk usia 3 sampai 16 tahun.");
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

    setSubmitting(true);
    try {
      const saved = await createAnak(
        {
          nama: namaClean,
          usia: parsedUsia,
          consent_guardian: true,
          guardian_name: guardianName.trim() || undefined,
          face_base64: facePhoto,
          kia_base64: kiaPhoto ?? undefined,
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
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.code === "WARGA_BANNED")) {
        setBannedReason(err.banReason || "Wajah terdaftar dalam daftar ban.");
        setErrorMsg("Pendaftaran ditolak karena wajah sedang di-ban.");
      } else if (err instanceof ApiError && err.status === 409) {
        setErrorMsg("Anak/wajah ini sudah terdaftar, silakan tanyakan ke petugas.");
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

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-6 sm:px-6 sm:py-10">
      <header className="mb-6 rounded-[12px] border-[3px] border-[#111111] bg-white p-5 shadow-[4px_4px_0_#111111] sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <span className="inline-block rounded-md border-2 border-[#111111] bg-[#4D7CFF] px-2.5 py-0.5 text-xs font-bold uppercase tracking-wide text-white">
              Pendaftaran Anak
            </span>
            <h1 className="mt-2 font-display text-2xl font-extrabold text-[#111111] sm:text-3xl">
              {mode === "petugas" ? "Daftarkan Anak Baru" : "Daftar Anak (3–16 Tahun)"}
            </h1>
            <p className="mt-1 text-base text-[#111111]/80">
              Cukup ambil selfie wajah anak, isi nama & usia (3–16 tahun), opsional foto KIA/Kartu Pelajar, dan centang persetujuan orang tua/wali.
            </p>
          </div>
          <Link
            href={mode === "petugas" ? "/petugas" : "/"}
            className="inline-flex min-h-[48px] shrink-0 items-center justify-center rounded-[12px] border-[3px] border-[#111111] bg-[#FFF6E0] px-4 py-2 text-base font-bold text-[#111111] shadow-[4px_4px_0_#111111] transition-transform hover:-translate-x-0.5 hover:-translate-y-0.5 active:translate-x-[3px] active:translate-y-[3px] active:shadow-none"
          >
            Kembali
          </Link>
        </div>
      </header>

      {ticket && qrDataUrl ? (
        <section className="rounded-[12px] border-[3px] border-[#111111] bg-[#FFC700] p-5 shadow-[4px_4px_0_#111111] sm:p-7">
          <div className="text-center">
            <span className="inline-block rounded-md border-2 border-[#111111] bg-[#2FD27A] px-3 py-1 text-sm font-extrabold uppercase text-[#111111]">
              Tiket Anak Siap
            </span>
            <h2 className="mt-3 font-display text-2xl font-extrabold text-[#111111]">
              {ticket.nama}
            </h2>
            <p className="text-base font-bold text-[#111111]/80">
              Usia: {ticket.age_years ?? usia} tahun
            </p>
          </div>

          <div className="my-5 border-t-[3px] border-dashed border-[#111111]" />

          <div className="flex flex-col items-center gap-4">
            <div className="rounded-[12px] border-[3px] border-[#111111] bg-white p-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={qrDataUrl} alt={`QR Code ${ticket.nama}`} className="h-60 w-60" />
            </div>
            <p className="font-mono text-sm font-bold text-[#111111]">{ticket.qr_token}</p>
            <p className="max-w-md text-center text-sm font-semibold text-[#111111]">
              Penting: Simpan atau unduh QR ini sekarang. Demi privasi anak, tidak ada halaman pencarian publik untuk tiket anak.
            </p>

            <div className="flex w-full flex-col gap-3 sm:flex-row">
              <button
                type="button"
                onClick={() => void downloadQrPng(ticket.qr_token, ticket.nama)}
                className="min-h-[52px] flex-1 rounded-[12px] border-[3px] border-[#111111] bg-[#2FD27A] px-5 py-3 text-base font-extrabold text-[#111111] shadow-[4px_4px_0_#111111] active:translate-x-[3px] active:translate-y-[3px] active:shadow-none"
              >
                Download QR (PNG)
              </button>
              <button
                type="button"
                onClick={handleReset}
                className="min-h-[52px] rounded-[12px] border-[3px] border-[#111111] bg-white px-5 py-3 text-base font-extrabold text-[#111111] shadow-[4px_4px_0_#111111] active:translate-x-[3px] active:translate-y-[3px] active:shadow-none"
              >
                Daftar Anak Lain
              </button>
            </div>
          </div>
        </section>
      ) : (
        <form
          onSubmit={handleSubmit}
          className="space-y-5 rounded-[12px] border-[3px] border-[#111111] bg-white p-5 shadow-[4px_4px_0_#111111] sm:p-6"
        >
          {errorMsg && (
            <div
              role="alert"
              className="rounded-[12px] border-[3px] border-[#111111] bg-[#FF4D4D] px-4 py-3 text-base font-bold text-white"
            >
              <p>{errorMsg}</p>
              {bannedReason && <p className="mt-1 text-sm">Alasan: {bannedReason}</p>}
            </div>
          )}

          <div>
            <label htmlFor="anak-nama" className="block text-base font-bold text-[#111111]">
              Nama Anak *
            </label>
            <input
              id="anak-nama"
              type="text"
              required
              value={nama}
              onChange={(e) => setNama(e.target.value)}
              placeholder="Contoh: Budi Santoso"
              className="mt-1.5 min-h-[48px] w-full rounded-[12px] border-[3px] border-[#111111] bg-white px-4 py-2.5 text-base font-medium text-[#111111] placeholder-[#64748B] focus:outline-none focus:ring-2 focus:ring-[#FFC700]"
            />
          </div>

          <div>
            <label htmlFor="anak-usia" className="block text-base font-bold text-[#111111]">
              Usia Anak (3–16 tahun) *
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
              className="mt-1.5 min-h-[48px] w-full rounded-[12px] border-[3px] border-[#111111] bg-white px-4 py-2.5 font-mono text-base font-bold text-[#111111] placeholder-[#64748B] focus:outline-none focus:ring-2 focus:ring-[#FFC700]"
            />
            {isUsiaInvalid && (
              <p
                role="alert"
                className="mt-1.5 rounded-[10px] border-2 border-[#111111] bg-[#FEF2F2] px-3 py-2 text-sm font-bold text-[#991B1B]"
              >
                Pendaftaran anak hanya berlaku untuk usia 3 sampai 16 tahun.
              </p>
            )}
          </div>

          <div>
            <label htmlFor="anak-wali" className="block text-base font-bold text-[#111111]">
              Nama Orang Tua / Wali (opsional)
            </label>
            <input
              id="anak-wali"
              type="text"
              value={guardianName}
              onChange={(e) => setGuardianName(e.target.value)}
              placeholder="Contoh: Ibu Siti"
              className="mt-1.5 min-h-[48px] w-full rounded-[12px] border-[3px] border-[#111111] bg-white px-4 py-2.5 text-base font-medium text-[#111111] placeholder-[#64748B] focus:outline-none focus:ring-2 focus:ring-[#FFC700]"
            />
          </div>

          {/* Foto KIA / Kartu Pelajar (Opsional) */}
          <div className="space-y-3 rounded-[12px] border-[3px] border-[#111111] bg-[#FFF6E0] p-4">
            <div>
              <p className="text-base font-bold text-[#111111]">
                Foto KIA / Kartu Pelajar (Opsional)
              </p>
              <p className="mt-0.5 text-sm text-[#111111]/75">
                Boleh dikosongkan. Jika ada, bisa foto langsung dari kamera atau pilih dari galeri.
              </p>
            </div>

            {kiaPhoto ? (
              <div className="space-y-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={kiaPhoto}
                  alt="Pratinjau KIA / Kartu Pelajar"
                  className="max-h-56 w-full rounded-[10px] border-[2px] border-[#111111] bg-white object-contain"
                />
                <button
                  type="button"
                  onClick={() => {
                    setKiaPhoto(null);
                    if (kiaGalleryRef.current) kiaGalleryRef.current.value = "";
                  }}
                  className="min-h-[44px] rounded-[10px] border-[2px] border-[#111111] bg-white px-4 text-sm font-bold text-[#B91C1C]"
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
                    className="min-h-[48px] rounded-[10px] border-[2px] border-[#111111] bg-[#4D7CFF] px-4 py-2 text-sm font-bold text-white"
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
                    className="flex min-h-[48px] cursor-pointer items-center justify-center rounded-[10px] border-[2px] border-[#111111] bg-white px-4 py-2 text-sm font-bold text-[#111111]"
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

          <div className="rounded-[12px] border-[3px] border-[#111111] bg-[#FFF6E0] p-4">
            <p className="mb-2 text-sm font-semibold text-[#111111]/80">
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

          <label className="flex cursor-pointer items-start gap-3 rounded-[12px] border-[3px] border-[#111111] bg-[#FFF6E0] p-4 text-base font-semibold text-[#111111]">
            <input
              type="checkbox"
              checked={consentGuardian}
              onChange={(e) => setConsentGuardian(e.target.checked)}
              className="mt-1 h-5 w-5 shrink-0 accent-[#111111]"
            />
            <span>
              Saya sebagai orang tua/wali menyetujui pendaftaran dan pemrosesan foto wajah anak untuk keperluan tiket acara (sesuai UU PDP, selfie anak akan dihapus otomatis setelah masa retensi).
            </span>
          </label>

          <button
            type="submit"
            disabled={submitting || !facePhoto || !consentGuardian || isUsiaInvalid || !usiaTrimmed}
            className="min-h-[56px] w-full rounded-[12px] border-[3px] border-[#111111] bg-[#2FD27A] px-6 py-3 text-lg font-extrabold text-[#111111] shadow-[4px_4px_0_#111111] transition-transform hover:-translate-x-0.5 hover:-translate-y-0.5 active:translate-x-[3px] active:translate-y-[3px] active:shadow-none disabled:cursor-not-allowed disabled:bg-[#E2E8F0] disabled:text-[#64748B] disabled:shadow-none"
          >
            {submitting ? "Menyimpan..." : "Simpan & Buat Tiket QR Anak"}
          </button>
        </form>
      )}
    </div>
  );
}
