"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { petugasLogin } from "@/lib/api";

function getPortalBranding(): { title: string; subtitle: string } {
  if (typeof window !== "undefined") {
    const host = window.location.hostname.toLowerCase();
    if (host.startsWith("admin.")) {
      return {
        title: "Login Admin",
        subtitle: "Masuk khusus akun Administrator untuk mengelola data warga, akun, undian, dan Golden Ticket.",
      };
    }
    if (host.startsWith("booth.")) {
      return {
        title: "Login Booth",
        subtitle: "Masuk khusus akun Booth untuk memindai tiket QR, melihat nomor undian, dan menandai Golden Ticket.",
      };
    }
  }
  return {
    title: "Login Petugas",
    subtitle: "Masuk untuk memindai tiket QR, melihat status Golden Ticket, dan mencatat kunjungan warga.",
  };
}

function getSafeNextPath(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return null;
  }
  return trimmed;
}

function getDefaultPostLoginPath(role: "petugas" | "admin" | "booth"): string {
  if (typeof window !== "undefined") {
    const host = window.location.hostname.toLowerCase();
    if (host === "booth.cekwarga.my.id") return "/";
    if (host === "admin.cekwarga.my.id") return "/";
    if (host === "petugas.cekwarga.my.id") return "/";
  }
  if (role === "admin") return "/admin";
  if (role === "booth") return "/booth-scan";
  return "/petugas";
}

function LoginFormContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const safeNext = getSafeNextPath(searchParams.get("next"));

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [branding, setBranding] = useState({
    title: "Login Petugas",
    subtitle: "Masuk untuk memindai tiket QR, melihat status Golden Ticket, dan mencatat kunjungan warga.",
  });

  useEffect(() => {
    setBranding(getPortalBranding());
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await petugasLogin(username, password);
      const target = safeNext ?? getDefaultPostLoginPath(res.petugas.role);
      router.replace(target);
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
          {branding.title}
        </h1>
        <p className="mt-1.5 text-base font-medium text-[#111111]/80">
          {branding.subtitle}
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

export default function PetugasLoginPage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-[#FFF6E0] p-4">
          <div className="nb-card bg-white px-6 py-4 text-base font-bold text-[#111111]">
            Memuat halaman login...
          </div>
        </main>
      }
    >
      <LoginFormContent />
    </Suspense>
  );
}
