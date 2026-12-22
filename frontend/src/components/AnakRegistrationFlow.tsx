"use client";

import Link from "next/link";
import { useState } from "react";
import QRCode from "qrcode";
import { ApiError, createAnak, getPetugasToken } from "@/lib/api";
import { downloadQrPng } from "@/lib/qr";
import type { ResidentResponse } from "@/types/ocr";
import { LiveFaceCamera } from "./LiveFaceCamera";

interface AnakRegistrationFlowProps {
  mode?: "warga" | "petugas";
}

export function AnakRegistrationFlow({ mode = "warga" }: AnakRegistrationFlowProps) {
  const [nama, setNama] = useState("");
  const [usia, setUsia] = useState("");
  const [guardianName, setGuardianName] = useState("");
  const [consentGuardian, setConsentGuardian] = useState(false);
  const [facePhoto, setFacePhoto] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [bannedReason, setBannedReason] = useState<string | null>(null);
  const [ticket, setTicket] = useState<ResidentResponse | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setBannedReason(null);

    const namaClean = nama.trim();
    const usiaNum = Number.parseInt(usia.trim(), 10);

    if (!namaClean) {
      setErrorMsg("Nama anak wajib diisi.");
      return;
    }
    if (!Number.isInteger(usiaNum) || usiaNum < 1 || usiaNum > 17) {
      setErrorMsg("Usia anak harus berupa angka antara 1 sampai 17 tahun.");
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
          usia: usiaNum,
          consent_guardian: true,
          guardian_name: guardianName.trim() || undefined,
          face_base64: facePhoto,
        },
        mode === "petugas" ? getPetugasToken() : null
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
              {mode === "petugas" ? "Daftarkan Anak Baru" : "Daftar Anak (1–17 Tahun)"}
            </h1>
            <p className="mt-1 text-base text-[#111111]/80">
              Cukup ambil selfie wajah anak, isi nama & usia, dan centang persetujuan orang tua/wali. Tanpa KTP dan tanpa NIK.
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
              Usia Anak (1–17 tahun) *
            </label>
            <input
              id="anak-usia"
              type="number"
              min={1}
              max={17}
              required
              value={usia}
              onChange={(e) => setUsia(e.target.value)}
              placeholder="Contoh: 8"
              className="mt-1.5 min-h-[48px] w-full rounded-[12px] border-[3px] border-[#111111] bg-white px-4 py-2.5 font-mono text-base font-bold text-[#111111] placeholder-[#64748B] focus:outline-none focus:ring-2 focus:ring-[#FFC700]"
            />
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

          <div className="rounded-[12px] border-[3px] border-[#111111] bg-[#FFF6E0] p-4">
            <p className="mb-2 text-sm font-semibold text-[#111111]/80">
              Wajib 1 wajah menghadap kamera di tempat terang. Tanpa gerakan kepala.
            </p>
            <LiveFaceCamera
              value={facePhoto}
              onChange={(dataUrl) => setFacePhoto(dataUrl)}
              label="Selfie Wajah Anak *"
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
            disabled={submitting || !facePhoto || !consentGuardian}
            className="min-h-[56px] w-full rounded-[12px] border-[3px] border-[#111111] bg-[#2FD27A] px-6 py-3 text-lg font-extrabold text-[#111111] shadow-[4px_4px_0_#111111] transition-transform hover:-translate-x-0.5 hover:-translate-y-0.5 active:translate-x-[3px] active:translate-y-[3px] active:shadow-none disabled:cursor-not-allowed disabled:bg-[#E2E8F0] disabled:text-[#64748B] disabled:shadow-none"
          >
            {submitting ? "Menyimpan..." : "Simpan & Buat Tiket QR Anak"}
          </button>
        </form>
      )}
    </div>
  );
}
