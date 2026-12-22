"use client";

import Link from "next/link";
import { useState } from "react";
import { KtpRegistrationFlow } from "@/components/KtpRegistrationFlow";

export default function DewasaPage() {
  const [showForm, setShowForm] = useState(false);

  if (showForm) {
    return (
      <main className="min-h-screen overflow-x-hidden bg-[#FFF6E0]">
        <div className="mx-auto max-w-4xl px-4 pt-4">
          <button
            type="button"
            onClick={() => setShowForm(false)}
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
    <main className="flex min-h-screen flex-col items-center justify-center overflow-x-hidden bg-[#FFF6E0] px-4 py-10">
      <div className="w-full max-w-2xl space-y-6">
        <header className="nb-card bg-[#FFC700] p-5 sm:p-8">
          <span className="inline-block rounded-md border-2 border-[#111111] bg-white px-3 py-1 text-xs font-extrabold uppercase tracking-wider text-[#111111]">
            Gerbang Warga
          </span>
          <h1 className="mt-4 font-display text-3xl font-extrabold leading-tight text-[#111111] sm:text-5xl">
            Daftar & Ambil Tiket QR Emas
          </h1>
          <p className="mt-2 max-w-xl text-base font-semibold text-[#111111]/85 sm:text-lg">
            Pendaftaran warga dewasa menggunakan foto e-KTP dan selfie langsung dari kamera.
          </p>
        </header>

        <section>
          <button
            type="button"
            onClick={() => setShowForm(true)}
            className="nb-btn flex min-h-[168px] w-full flex-col items-start justify-between bg-[#2FD27A] p-6 text-left text-[#111111]"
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
        </section>

        <section className="nb-card flex flex-col gap-4 bg-white p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
          <div className="space-y-1">
            <p className="font-display text-lg font-extrabold text-[#111111]">
              Lupa atau kehilangan tiket QR?
            </p>
            <p className="text-sm font-medium text-[#111111]/75">
              Masukkan 16 digit NIK yang sudah terdaftar untuk mengunduh ulang QR Anda.
            </p>
          </div>
          <Link
            href="/cek-qr"
            className="nb-btn inline-flex min-h-[48px] w-full shrink-0 items-center justify-center bg-[#FFC700] px-5 text-base font-extrabold text-[#111111] sm:w-auto"
          >
            Cek QR Saya
          </Link>
        </section>
      </div>
    </main>
  );
}
