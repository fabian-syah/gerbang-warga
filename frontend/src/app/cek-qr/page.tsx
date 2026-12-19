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
    <main className="min-h-screen bg-[#F8FAFC] px-4 py-8 sm:px-6 sm:py-12">
      <div className="mx-auto w-full max-w-md space-y-6">
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-6 sm:p-8">
          <p className="text-sm font-semibold uppercase tracking-wide text-[#2563EB]">
            Gerbang Warga
          </p>
          <h1 className="mt-1 text-2xl font-bold text-[#0F172A]">
            Cek & Download QR
          </h1>
          <p className="mt-1.5 text-base text-[#475569]">
            Lupa tiket QR Anda? Masukkan 16 digit NIK yang sudah terdaftar untuk mengunduh ulang QR.
          </p>

          {errorMsg && (
            <div
              role="alert"
              className="mt-5 rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] px-4 py-3 text-base text-[#991B1B]"
            >
              {errorMsg}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label htmlFor="nik-input" className="block text-base font-medium text-[#0F172A]">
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
                className="mt-1.5 min-h-[48px] w-full rounded-lg border border-[#CBD5E1] bg-white px-4 py-2.5 font-mono text-base text-[#0F172A] focus:border-[#2563EB] focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={busy}
              className="min-h-[52px] w-full rounded-lg bg-[#2563EB] px-5 py-3 text-base font-semibold text-white hover:bg-[#1D4ED8] disabled:bg-[#CBD5E1] disabled:text-[#64748B]"
            >
              {busy ? "Mencari..." : "Tampilkan QR Saya"}
            </button>
          </form>

          {result && (
            <div className="mt-6 border-t border-[#CBD5E1] pt-6 text-center">
              <p className="text-sm text-[#475569]">Nama (tersamar demi privasi)</p>
              <p className="mt-1 text-xl font-bold text-[#0F172A]">{result.nama_masked}</p>

              <div className="my-5 inline-block rounded-xl border-2 border-[#CBD5E1] bg-white p-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={result.qr_img} alt="Tiket QR Warga" className="h-60 w-60" />
              </div>

              <button
                type="button"
                onClick={() => void downloadQrPng(result.qr_token, result.nama_masked)}
                className="min-h-[52px] w-full rounded-lg bg-[#059669] px-5 py-3 text-base font-semibold text-white hover:bg-[#047857]"
              >
                Download QR (PNG)
              </button>
            </div>
          )}

          <div className="mt-6 border-t border-[#CBD5E1] pt-4 text-center">
            <Link
              href="/"
              className="inline-flex min-h-[48px] items-center justify-center text-base font-medium text-[#475569] hover:text-[#0F172A]"
            >
              Kembali ke Pendaftaran Warga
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
        <main className="min-h-screen bg-[#F8FAFC] px-4 py-12 text-center text-base text-[#475569]">
          Memuat halaman...
        </main>
      }
    >
      <CekQrContent />
    </Suspense>
  );
}
