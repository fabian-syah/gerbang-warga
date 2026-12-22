"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  boothRedeem,
  boothScan,
  clearPetugasToken,
  getPetugasMe,
  getPetugasToken,
  listActiveBooths,
  selectPetugasBooth,
} from "@/lib/api";
import type { BoothItem, BoothScanResponse, PetugasSession } from "@/types/ocr";

const QrScannerPanel = dynamic(
  () => import("@/components/QrScannerPanel").then((m) => m.QrScannerPanel),
  { ssr: false }
);

function formatWaktu(iso: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("id-ID", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function BoothPage() {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [session, setSession] = useState<PetugasSession | null>(null);
  const [booths, setBooths] = useState<BoothItem[]>([]);
  const [selectedBoothId, setSelectedBoothId] = useState<string>("");
  const [loadingAuth, setLoadingAuth] = useState(true);

  const [manualToken, setManualToken] = useState("");
  const [scanResult, setScanResult] = useState<BoothScanResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const saved = getPetugasToken();
    if (!saved) {
      router.replace("/petugas/login");
      return;
    }
    setToken(saved);
    Promise.all([getPetugasMe(saved), listActiveBooths(saved)])
      .then(([me, boothList]) => {
        setSession(me);
        setBooths(boothList);
        setSelectedBoothId(me.booth_id || boothList[0]?.id || "");
      })
      .catch(() => {
        clearPetugasToken();
        router.replace("/petugas/login");
      })
      .finally(() => setLoadingAuth(false));
  }, [router]);

  async function handleSelectBooth(boothId: string) {
    setSelectedBoothId(boothId);
    if (!token || !boothId) return;
    try {
      const res = await selectPetugasBooth(token, boothId);
      setSession((prev) =>
        prev ? { ...prev, booth_id: res.booth_id, booth_nama: res.booth_nama } : prev
      );
    } catch {
      // non-fatal; booth_id still sent explicitly on scan/redeem
    }
  }

  async function handleScan(qrCode: string) {
    if (!token || !qrCode.trim() || busy) return;
    setErrorMsg(null);
    setBusy(true);
    try {
      const res = await boothScan(token, qrCode.trim(), selectedBoothId || undefined);
      setScanResult(res);
      setManualToken("");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Tiket QR tidak ditemukan.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRedeem() {
    if (!token || !scanResult || busy) return;
    setErrorMsg(null);
    setBusy(true);
    try {
      const res = await boothRedeem(token, scanResult.qr_token, selectedBoothId || undefined);
      setScanResult((prev) =>
        prev
          ? {
              ...prev,
              redeemed: true,
              redeemed_at: res.redeemed_at,
              redeemed_booth: res.redeemed_booth,
            }
          : prev
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Gagal menukar hadiah.");
    } finally {
      setBusy(false);
    }
  }

  if (loadingAuth) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#FFF6E0] p-4">
        <div className="rounded-[12px] border-[3px] border-[#111111] bg-white px-6 py-4 text-base font-bold text-[#111111] shadow-[4px_4px_0_#111111]">
          Memuat scanner booth...
        </div>
      </main>
    );
  }

  if (!session) return null;

  // Fullscreen result mode
  if (scanResult) {
    const isGoldenUnredeemed = scanResult.golden_status === "golden" && !scanResult.redeemed;
    const isAlreadyRedeemed = scanResult.golden_status === "golden" && scanResult.redeemed;

    const bgClass = isGoldenUnredeemed
      ? "bg-[#FFC700]"
      : isAlreadyRedeemed
        ? "bg-[#FF4D4D] text-white"
        : "bg-[#E2E8F0]";

    return (
      <main className={`flex min-h-screen flex-col items-center justify-between p-5 ${bgClass}`}>
        <div className="w-full max-w-md space-y-5 pt-4 text-center">
          <div className="mx-auto flex h-24 w-24 items-center justify-center rounded-full border-[4px] border-[#111111] bg-white shadow-[4px_4px_0_#111111]">
            {isGoldenUnredeemed ? (
              <svg className="h-14 w-14 text-[#111111]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            ) : (
              <svg className="h-14 w-14 text-[#111111]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            )}
          </div>

          <div>
            <h1 className="font-display text-4xl font-extrabold uppercase tracking-tight">
              {isGoldenUnredeemed
                ? "GOLDEN!"
                : isAlreadyRedeemed
                  ? "SUDAH DITUKAR"
                  : "BELUM BERUNTUNG"}
            </h1>
            {isAlreadyRedeemed && (
              <p className="mt-2 rounded-[12px] border-[3px] border-[#111111] bg-white px-4 py-2 text-base font-bold text-[#111111]">
                Ditukar: {formatWaktu(scanResult.redeemed_at)}
                {scanResult.redeemed_booth ? ` · ${scanResult.redeemed_booth}` : ""}
              </p>
            )}
            {scanResult.is_banned && (
              <p className="mt-2 rounded-[12px] border-[3px] border-[#111111] bg-[#111111] px-4 py-2 text-base font-extrabold text-white">
                PERHATIAN: WARGA DIBLOKIR / BAN
              </p>
            )}
          </div>

          <div className="rounded-[12px] border-[3px] border-[#111111] bg-white p-4 text-left text-[#111111] shadow-[4px_4px_0_#111111]">
            <div className="flex items-center gap-4">
              {scanResult.thumbnail_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={scanResult.thumbnail_url}
                  alt={scanResult.nama}
                  className="h-20 w-20 shrink-0 rounded-[10px] border-[3px] border-[#111111] object-cover"
                />
              ) : (
                <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-[10px] border-[3px] border-[#111111] bg-[#FFF6E0] text-xs font-bold">
                  NO FOTO
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate font-display text-xl font-extrabold">{scanResult.nama}</p>
                <p className="mt-1 text-sm font-bold uppercase text-[#475569]">
                  {scanResult.kind === "anak"
                    ? `Anak${scanResult.usia ? ` · ${scanResult.usia} th` : ""}`
                    : "Dewasa"}
                </p>
                <p className="mt-0.5 font-mono text-xs font-bold text-[#64748B]">
                  {scanResult.qr_token}
                </p>
              </div>
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-[12px] border-[3px] border-[#111111] bg-white px-4 py-3 text-base font-bold text-[#B91C1C]">
              {errorMsg}
            </div>
          )}
        </div>

        <div className="w-full max-w-md space-y-3 pb-6">
          {isGoldenUnredeemed && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRedeem()}
              className="min-h-[60px] w-full rounded-[12px] border-[3px] border-[#111111] bg-[#2FD27A] px-6 py-3 text-xl font-extrabold text-[#111111] shadow-[4px_4px_0_#111111] active:translate-x-[3px] active:translate-y-[3px] active:shadow-none disabled:opacity-60"
            >
              {busy ? "MEMPROSES..." : "TUKAR HADIAH"}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setScanResult(null);
              setErrorMsg(null);
            }}
            className="min-h-[56px] w-full rounded-[12px] border-[3px] border-[#111111] bg-white px-6 py-3 text-lg font-extrabold text-[#111111] shadow-[4px_4px_0_#111111] active:translate-x-[3px] active:translate-y-[3px] active:shadow-none"
          >
            Scan Berikutnya
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#FFF6E0] px-4 py-5">
      <div className="mx-auto w-full max-w-lg space-y-4">
        <header className="rounded-[12px] border-[3px] border-[#111111] bg-white p-4 shadow-[4px_4px_0_#111111]">
          <div className="flex items-center justify-between gap-2">
            <div>
              <span className="inline-block rounded border-2 border-[#111111] bg-[#FFC700] px-2 py-0.5 text-xs font-extrabold uppercase text-[#111111]">
                Mode Booth
              </span>
              <h1 className="mt-1 font-display text-2xl font-extrabold text-[#111111]">
                Cek Golden Ticket
              </h1>
            </div>
            <Link
              href="/petugas"
              className="inline-flex min-h-[44px] items-center rounded-[10px] border-[3px] border-[#111111] bg-[#FFF6E0] px-3 text-sm font-extrabold text-[#111111]"
            >
              Kembali
            </Link>
          </div>

          {booths.length > 0 && (
            <div className="mt-3">
              <label htmlFor="booth-select" className="block text-sm font-bold text-[#111111]">
                Booth Aktif
              </label>
              <select
                id="booth-select"
                value={selectedBoothId}
                onChange={(e) => void handleSelectBooth(e.target.value)}
                className="mt-1 min-h-[48px] w-full rounded-[10px] border-[3px] border-[#111111] bg-white px-3 text-base font-bold text-[#111111]"
              >
                {booths.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.kode} — {b.nama}
                  </option>
                ))}
              </select>
            </div>
          )}
        </header>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-[12px] border-[3px] border-[#111111] bg-[#FF4D4D] px-4 py-3 text-base font-bold text-white shadow-[4px_4px_0_#111111]"
          >
            {errorMsg}
          </div>
        )}

        <section className="rounded-[12px] border-[3px] border-[#111111] bg-white p-4 shadow-[4px_4px_0_#111111]">
          <QrScannerPanel onScan={(code) => void handleScan(code)} />

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleScan(manualToken);
            }}
            className="mt-4 flex flex-col gap-2 border-t-[3px] border-dashed border-[#111111] pt-4 sm:flex-row"
          >
            <input
              type="text"
              value={manualToken}
              onChange={(e) => setManualToken(e.target.value)}
              placeholder="Atau ketik kode tiket GW-..."
              className="min-h-[48px] flex-1 rounded-[10px] border-[3px] border-[#111111] bg-white px-3 font-mono text-base font-bold text-[#111111] placeholder-[#64748B]"
            />
            <button
              type="submit"
              disabled={busy || !manualToken.trim()}
              className="min-h-[48px] rounded-[10px] border-[3px] border-[#111111] bg-[#FFC700] px-5 text-base font-extrabold text-[#111111] shadow-[3px_3px_0_#111111] active:translate-x-[3px] active:translate-y-[3px] active:shadow-none disabled:opacity-50"
            >
              Cek
            </button>
          </form>
        </section>
      </div>
    </main>
  );
}
