"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { getPublicQrByNik } from "@/lib/api";
import { downloadQrPng, generateQrDataUrl } from "@/lib/qr";

function CekQrContent() {
  const searchParams = useSearchParams();
  const initialNik = (searchParams.get("nik") ?? "").replace(/\D/g, "").slice(0, 16);

  const [nik, setNik] = useState(initialNik);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<{
    qr_token: string;
    nama_masked: string;
    qr_img: string;
  } | null>(null);

  const lookupNik = useCallback(async (raw: string) => {
    const cleaned = raw.trim();
    if (!/^\d{16}$/.test(cleaned)) {
      setErrorMsg("NIK harus terdiri dari 16 digit angka.");
      return;
    }
    setErrorMsg(null);
    setBusy(true);
    try {
      const data = await getPublicQrByNik(cleaned);
      const qrImg = await generateQrDataUrl(data.qr_token);
      setResult({
        qr_token: data.qr_token,
        nama_masked: data.nama_masked,
        qr_img: qrImg,
      });
    } catch (err) {
      setResult(null);
      setErrorMsg(err instanceof Error ? err.message : "Data QR tidak ditemukan.");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (initialNik.length === 16) {
      void lookupNik(initialNik);
    }
  }, [initialNik, lookupNik]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    await lookupNik(nik);
  }

  return (
    <main className="min-h-screen bg-[#FFF6E0] px-4 py-8 sm:px-6 sm:py-12">
      <div className="mx-auto w-full max-w-md space-y-6">
        <div className="nb-card bg-white p-6 sm:p-8">
          <span className="inline-block rounded-md border-2 border-[#111111] bg-[#FFC700] px-2.5 py-0.5 text-xs font-extrabold uppercase tracking-wide text-[#111111]">
            Gerbang Warga
          </span>
          <h1 className="mt-2 font-display text-2xl font-extrabold text-[#111111]">
            Cek & Download QR
          </h1>
          <p className="mt-1.5 text-base font-medium text-[#111111]/80">
            Lupa tiket QR Anda? Masukkan 16 digit NIK yang sudah terdaftar untuk mengunduh ulang QR (khusus dewasa).
          </p>

          {errorMsg && (
            <div
              role="alert"
              className="mt-5 rounded-[12px] border-[3px] border-[#111111] bg-[#FF4D4D] px-4 py-3 text-base font-bold text-white"
            >
              {errorMsg}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label htmlFor="nik-input" className="block text-base font-bold text-[#111111]">
                NIK (16 digit)
              </label>
              <input
                id="nik-input"
                type="text"
                inputMode="numeric"
                maxLength={16}
                required
                value={nik}
                onChange={(e) => setNik(e.target.value.replace(/\D/g, ""))}
                placeholder="317205..."
                className="nb-input mt-1.5 w-full px-4 py-2.5 font-mono text-base font-bold focus:outline-none focus:ring-2 focus:ring-[#FFC700]"
              />
            </div>

            <button
              type="submit"
              disabled={busy}
              className="nb-btn min-h-[52px] w-full bg-[#4D7CFF] px-5 py-3 text-base font-extrabold text-white disabled:bg-[#E2E8F0] disabled:text-[#64748B] disabled:shadow-none"
            >
              {busy ? "Mencari..." : "Tampilkan QR Saya"}
            </button>
          </form>

          {result && (
            <div className="mt-6 rounded-[12px] border-[3px] border-[#111111] bg-[#FFC700] p-5 text-center shadow-[4px_4px_0_#111111]">
              <p className="text-xs font-extrabold uppercase text-[#111111]/80">
                Nama (tersamar demi privasi)
              </p>
              <p className="mt-1 font-display text-xl font-extrabold text-[#111111]">
                {result.nama_masked}
              </p>

              <div className="my-4 border-t-[3px] border-dashed border-[#111111]" />

              <div className="my-4 inline-block rounded-[12px] border-[3px] border-[#111111] bg-white p-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={result.qr_img} alt="Tiket QR Warga" className="h-56 w-56" />
              </div>

              <button
                type="button"
                onClick={() => void downloadQrPng(result.qr_token, result.nama_masked)}
                className="nb-btn min-h-[52px] w-full bg-[#2FD27A] px-5 py-3 text-base font-extrabold text-[#111111]"
              >
                Download QR (PNG)
              </button>
            </div>
          )}

          <div className="mt-6 border-t-[3px] border-dashed border-[#111111] pt-4 text-center">
            <Link
              href="/"
              className="inline-flex min-h-[48px] items-center justify-center text-base font-bold text-[#111111] hover:underline"
            >
              Kembali ke Beranda
            </Link>
          </div>
        </div>
      </div>
    </main>
  );
}

export default function CekQrPage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-[#FFF6E0] px-4 py-12">
          <div className="nb-card bg-white px-6 py-4 text-base font-bold text-[#111111]">
            Memuat halaman...
          </div>
        </main>
      }
    >
      <CekQrContent />
    </Suspense>
  );
}
