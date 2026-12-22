"use client";

import Link from "next/link";
import { useState } from "react";
import { KtpRegistrationFlow } from "@/components/KtpRegistrationFlow";

export default function HomePage() {
  const [showDewasaForm, setShowDewasaForm] = useState(false);

  if (showDewasaForm) {
    return (
      <main className="min-h-screen bg-[#FFF6E0]">
        <div className="mx-auto max-w-4xl px-4 pt-4">
          <button
            type="button"
            onClick={() => setShowDewasaForm(false)}
            className="nb-btn min-h-[44px] bg-white px-4 text-sm font-extrabold text-[#111111]"
          >
            Kembali ke Beranda
          </button>
        </div>
        <KtpRegistrationFlow mode="warga" />
      </main>
    );
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[#FFF6E0] px-4 py-10">
      <div className="w-full max-w-3xl space-y-6">
        <header className="nb-card bg-[#FFC700] p-6 sm:p-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="inline-block rounded-md border-2 border-[#111111] bg-white px-3 py-1 text-xs font-extrabold uppercase tracking-wider text-[#111111]">
              Gerbang Warga
            </span>
            <Link
              href="/petugas/login"
              className="nb-btn inline-flex min-h-[44px] items-center bg-white px-4 text-sm font-extrabold text-[#111111]"
            >
              Login Petugas
            </Link>
          </div>
          <h1 className="mt-4 font-display text-3xl font-extrabold leading-tight text-[#111111] sm:text-5xl">
            Daftar & Ambil Tiket QR Emas
          </h1>
          <p className="mt-2 max-w-xl text-base font-semibold text-[#111111]/85 sm:text-lg">
            Pilih jenis pendaftaran di bawah. Warga dewasa menggunakan foto e-KTP & selfie, anak cukup selfie dengan persetujuan orang tua/wali.
          </p>
        </header>

        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => setShowDewasaForm(true)}
            className="nb-btn flex min-h-[168px] flex-col items-start justify-between bg-[#2FD27A] p-6 text-left text-[#111111]"
          >
            <span className="rounded-md border-2 border-[#111111] bg-white px-2.5 py-0.5 text-xs font-extrabold uppercase">
              Pakai e-KTP
            </span>
            <div>
              <p className="font-display text-2xl font-extrabold">Daftar Dewasa (KTP)</p>
              <p className="mt-1 text-sm font-semibold">
                Scan KTP otomatis + foto wajah live untuk membuat tiket QR.
              </p>
            </div>
          </button>

          <Link
            href="/anak"
            className="nb-btn flex min-h-[168px] flex-col items-start justify-between bg-[#4D7CFF] p-6 text-left text-white"
          >
            <span className="rounded-md border-2 border-[#111111] bg-[#FFC700] px-2.5 py-0.5 text-xs font-extrabold uppercase text-[#111111]">
              Tanpa KTP
            </span>
            <div>
              <p className="font-display text-2xl font-extrabold">Daftar Anak</p>
              <p className="mt-1 text-sm font-semibold text-white/95">
                Usia 1–17 tahun. Selfie + persetujuan orang tua/wali.
              </p>
            </div>
          </Link>
        </section>

        <section className="nb-card flex flex-col gap-3 bg-white sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-display text-lg font-extrabold text-[#111111]">
              Lupa atau kehilangan tiket QR?
            </p>
            <p className="text-sm font-medium text-[#111111]/75">
              Khusus warga dewasa (NIK 16 digit) dapat mengunduh ulang QR di sini.
            </p>
          </div>
          <Link
            href="/cek-qr"
            className="nb-btn inline-flex min-h-[48px] shrink-0 items-center justify-center bg-[#FFC700] px-5 text-base font-extrabold text-[#111111]"
          >
            Cek QR Saya
          </Link>
        </section>
      </div>
    </main>
  );
}
