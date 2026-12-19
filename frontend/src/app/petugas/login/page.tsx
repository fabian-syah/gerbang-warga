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
    <main className="min-h-screen bg-[#F8FAFC] px-4 py-10 sm:py-16">
      <div className="mx-auto w-full max-w-md rounded-xl border border-[#CBD5E1] bg-white p-6 sm:p-8">
        <p className="text-sm font-semibold uppercase tracking-wide text-[#1D4ED8]">
          Gerbang Warga
        </p>
        <h1 className="mt-1 text-2xl font-bold text-[#0F172A]">
          Login Petugas
        </h1>
        <p className="mt-1.5 text-base text-[#475569]">
          Masuk untuk memindai tiket QR dan mencatat kunjungan warga.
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
            <label htmlFor="username" className="block text-base font-medium text-[#0F172A]">
              Username
            </label>
            <input
              id="username"
              type="text"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="mt-1.5 min-h-[48px] w-full rounded-lg border border-[#CBD5E1] bg-white px-4 py-2.5 text-base text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="password" className="block text-base font-medium text-[#0F172A]">
              Password
            </label>
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1.5 min-h-[48px] w-full rounded-lg border border-[#CBD5E1] bg-white px-4 py-2.5 text-base text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="mt-2 min-h-[52px] w-full rounded-lg bg-[#1D4ED8] px-5 py-3 text-base font-semibold text-white hover:bg-[#1E40AF] disabled:bg-[#CBD5E1] disabled:text-[#64748B]"
          >
            {submitting ? "Memeriksa..." : "Masuk"}
          </button>
        </form>

        <div className="mt-6 border-t border-[#CBD5E1] pt-4 text-center">
          <Link
            href="/"
            className="inline-flex min-h-[48px] items-center justify-center text-base font-medium text-[#475569] hover:text-[#0F172A]"
          >
            Kembali ke Pendaftaran Warga
          </Link>
        </div>
      </div>
    </main>
  );
}
