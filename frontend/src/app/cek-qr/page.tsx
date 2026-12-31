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
    qr_expires_at?: string | null;
    is_expired?: boolean;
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
        qr_expires_at: data.qr_expires_at,
        is_expired: data.is_expired,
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
    <main className="glass-ambient-bg min-h-screen px-4 py-8 sm:px-6 sm:py-12">
      <div className="mx-auto w-full max-w-lg space-y-4">
        <div className="rounded-3xl border border-white/70 bg-white/75 p-6 shadow-sm backdrop-blur-xl sm:p-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center rounded-full border border-slate-200 bg-white/90 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-slate-700">
              Gerbang Warga
            </span>
            <Link
              href="/"
              className="inline-flex min-h-[36px] items-center rounded-full border border-slate-200 bg-white/90 px-3.5 text-xs font-semibold text-slate-700 transition hover:bg-white"
            >
              Form Pendaftaran
            </Link>
          </div>

          <h1 className="mt-4 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
            Cek & Download QR
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-600 sm:text-base">
            Lupa tiket QR Anda? Masukkan 16 digit NIK yang sudah terdaftar untuk mengunduh ulang QR (khusus warga dewasa).
          </p>

          {errorMsg && (
            <div
              role="alert"
              className="mt-5 rounded-2xl border border-rose-200 bg-rose-50/90 px-4 py-3 text-sm font-semibold text-rose-800"
            >
              {errorMsg}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label htmlFor="nik-input" className="block text-sm font-semibold text-slate-800">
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
                className="mt-1.5 min-h-[48px] w-full rounded-2xl border border-slate-200 bg-white/90 px-4 py-2.5 font-mono text-base font-semibold text-slate-900 placeholder-slate-400 shadow-sm outline-none transition focus:border-sky-500 focus:ring-4 focus:ring-sky-500/15"
              />
            </div>

            <button
              type="submit"
              disabled={busy}
              className="min-h-[50px] w-full rounded-2xl bg-slate-900 px-5 py-3 text-base font-semibold text-white shadow-sm transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
            >
              {busy ? "Mencari..." : "Tampilkan QR Saya"}
            </button>
          </form>

          {result && (
            <div className="mt-6 rounded-3xl border border-emerald-200/80 bg-emerald-50/75 p-5 text-center backdrop-blur-md">
              <p className="text-xs font-semibold uppercase tracking-wide text-emerald-800">
                Nama (tersamar demi privasi)
              </p>
              <p className="mt-1 font-display text-xl font-bold text-slate-900">
                {result.nama_masked}
              </p>

              {result.qr_expires_at && (
                <p
                  className={`mt-2 inline-flex rounded-full px-3 py-1 text-xs font-semibold ${
                    result.is_expired
                      ? "bg-rose-100 text-rose-800"
                      : "bg-white/90 text-emerald-800"
                  }`}
                >
                  {result.is_expired
                    ? "QR sudah kedaluwarsa — silakan daftar ulang hari ini"
                    : `Berlaku s.d. ${new Date(result.qr_expires_at).toLocaleString("id-ID", {
                        timeZone: "Asia/Jakarta",
                        day: "2-digit",
                        month: "short",
                        year: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })} WIB`}
                </p>
              )}

              <div className="my-4 inline-block rounded-2xl border border-white bg-white p-3 shadow-sm">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={result.qr_img} alt="Tiket QR Warga" className="h-56 w-56" />
              </div>

              <button
                type="button"
                onClick={() => void downloadQrPng(result.qr_token, result.nama_masked)}
                className="min-h-[50px] w-full rounded-2xl bg-emerald-600 px-5 py-3 text-base font-semibold text-white shadow-sm transition hover:bg-emerald-700"
              >
                Download QR (PNG)
              </button>
            </div>
          )}

          <div className="mt-6 border-t border-slate-200/80 pt-4 text-center">
            <Link
              href="/"
              className="inline-flex min-h-[44px] items-center justify-center text-sm font-semibold text-slate-700 transition hover:text-slate-900 hover:underline"
            >
              Kembali ke Halaman Daftar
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
        <main className="glass-ambient-bg flex min-h-screen items-center justify-center px-4 py-12">
          <div className="rounded-3xl border border-white/70 bg-white/75 px-6 py-4 text-sm font-semibold text-slate-700 shadow-sm backdrop-blur-xl">
            Memuat halaman...
          </div>
        </main>
      }
    >
      <CekQrContent />
    </Suspense>
  );
}
