"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { petugasLogin, setPetugasToken } from "@/lib/api";

export default function PetugasLoginPage() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await petugasLogin(username, password);
      setPetugasToken(res.token);
      router.push(res.petugas.role === "admin" ? "/admin" : "/petugas");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Login gagal.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="min-h-screen bg-[#FFF6E0] px-4 py-10 sm:py-16">
      <div className="nb-card mx-auto w-full max-w-md bg-white p-6 sm:p-8">
        <span className="inline-block rounded-md border-2 border-[#111111] bg-[#FFC700] px-2.5 py-0.5 text-xs font-extrabold uppercase tracking-wide text-[#111111]">
          Gerbang Warga
        </span>
        <h1 className="mt-2 font-display text-2xl font-extrabold text-[#111111]">
          Login Petugas
        </h1>
        <p className="mt-1.5 text-base font-medium text-[#111111]/80">
          Masuk untuk memindai tiket QR, booth golden ticket, dan mencatat kunjungan warga.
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
            <label htmlFor="username" className="block text-base font-bold text-[#111111]">
              Username
            </label>
            <input
              id="username"
              type="text"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="nb-input mt-1.5 w-full px-4 py-2.5 text-base font-medium focus:outline-none focus:ring-2 focus:ring-[#FFC700]"
            />
          </div>

          <div>
            <label htmlFor="password" className="block text-base font-bold text-[#111111]">
              Password
            </label>
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="nb-input mt-1.5 w-full px-4 py-2.5 text-base font-medium focus:outline-none focus:ring-2 focus:ring-[#FFC700]"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="nb-btn mt-2 min-h-[52px] w-full bg-[#4D7CFF] px-5 py-3 text-base font-extrabold text-white disabled:bg-[#E2E8F0] disabled:text-[#64748B] disabled:shadow-none"
          >
            {submitting ? "Memeriksa..." : "Masuk"}
          </button>
        </form>

        <div className="mt-6 border-t-[3px] border-dashed border-[#111111] pt-4 text-center">
          <Link
            href="/"
            className="inline-flex min-h-[48px] items-center justify-center text-base font-bold text-[#111111] hover:underline"
          >
            Kembali ke Beranda
          </Link>
        </div>
      </div>
    </main>
  );
}
