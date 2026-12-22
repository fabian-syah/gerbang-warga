"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  clearPetugasToken,
  getPetugasMe,
  getPetugasToken,
  lookupWargaByQr,
} from "@/lib/api";
import { useRealtimeEvents } from "@/hooks/useRealtimeEvents";
import type { PetugasSession, WargaDetailResponse } from "@/types/ocr";

const QrScannerPanel = dynamic(
  () => import("@/components/QrScannerPanel").then((m) => m.QrScannerPanel),
  { ssr: false }
);

function formatWaktu(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("id-ID", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function BoothScanPage() {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [session, setSession] = useState<PetugasSession | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [manualCode, setManualCode] = useState("");
  const [warga, setWarga] = useState<WargaDetailResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setToken("cookie");
    getPetugasMe()
      .then((me) => setSession(me))
      .catch(() => {
        const nextPath =
          typeof window !== "undefined" && window.location.hostname === "booth.cekwarga.my.id"
            ? "/"
            : "/booth-scan";
        router.replace(`/petugas/login?next=${encodeURIComponent(nextPath)}`);
      })
      .finally(() => setLoadingAuth(false));
  }, [router]);

  const handleRealtime = useCallback(() => {
    if (!token || !warga) return;
    lookupWargaByQr(token, warga.qr_token || warga.id)
      .then((detail) => setWarga(detail))
      .catch(() => {});
  }, [token, warga]);

  const { isLive } = useRealtimeEvents(Boolean(session), handleRealtime);

  async function handleScan(code: string) {
    if (!token || !code.trim() || busy) return;
    setErrorMsg(null);
    setBusy(true);
    try {
      const detail = await lookupWargaByQr(token, code.trim());
      setWarga(detail);
      setManualCode("");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Tiket QR tidak ditemukan.");
      setWarga(null);
    } finally {
      setBusy(false);
    }
  }

  if (loadingAuth) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#FFF6E0] p-4">
        <div className="nb-card bg-white px-6 py-4 text-base font-bold text-[#111111]">
          Memuat scanner booth...
        </div>
      </main>
    );
  }

  if (!session) return null;

  return (
    <main className="min-h-screen bg-[#FFF6E0] px-4 py-5">
      <div className="mx-auto w-full max-w-lg space-y-4">
        <header className="nb-card bg-white p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span className="rounded border-2 border-[#111111] bg-[#FFC700] px-2 py-0.5 text-xs font-extrabold uppercase text-[#111111]">
                  Scanner Ringkas
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border-2 border-[#111111] px-2 py-0.5 text-xs font-extrabold ${
                    isLive ? "bg-[#2FD27A] text-[#111111]" : "bg-[#E2E8F0] text-[#475569]"
                  }`}
                >
                  <span className={`h-2 w-2 rounded-full ${isLive ? "bg-[#111111]" : "bg-[#64748B]"}`} />
                  {isLive ? "Live" : "Offline"}
                </span>
              </div>
              <h1 className="mt-1 font-display text-2xl font-extrabold text-[#111111]">
                Cek QR & Golden Ticket
              </h1>
            </div>
            <Link
              href="/petugas"
              className="nb-btn inline-flex min-h-[44px] items-center bg-[#FFF6E0] px-3 text-sm font-extrabold text-[#111111]"
            >
              Dashboard
            </Link>
          </div>
        </header>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-[12px] border-[3px] border-[#111111] bg-[#FF4D4D] px-4 py-3 text-base font-bold text-white shadow-[4px_4px_0_#111111]"
          >
            {errorMsg}
          </div>
        )}

        {warga ? (
          <section className="space-y-4">
            {warga.golden_ticket && (
              <div
                role="status"
                className="flex flex-col items-center gap-3 rounded-[12px] border-[3px] border-[#111111] bg-[#FFC700] p-6 text-center text-[#111111] shadow-[6px_6px_0_#111111]"
              >
                <div className="flex h-16 w-16 items-center justify-center rounded-full border-[3px] border-[#111111] bg-white">
                  <svg className="h-9 w-9 text-[#111111]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M12 2l2.9 6.26L22 9.27l-5 4.87L18.18 22 12 18.56 5.82 22 7 14.14l-5-4.87 7.1-1.01L12 2z" />
                  </svg>
                </div>
                <p className="font-display text-3xl font-extrabold uppercase tracking-tight">
                  DAPAT GOLDEN TICKET
                </p>
                <p className="text-sm font-bold text-[#111111]/85">
                  {warga.golden_ticket_by ? `Ditandai @${warga.golden_ticket_by}` : "Penerima Golden Ticket"}
                  {warga.golden_ticket_at ? ` · ${formatWaktu(warga.golden_ticket_at)}` : ""}
                </p>
              </div>
            )}

            {warga.is_banned && (
              <div
                role="alert"
                className="rounded-[12px] border-[3px] border-[#111111] bg-[#FF4D4D] p-4 text-center text-lg font-extrabold text-white shadow-[4px_4px_0_#111111]"
              >
                DIBLOKIR / BAN {warga.ban_reason ? `— ${warga.ban_reason}` : ""}
              </div>
            )}

            <div className="nb-card bg-white p-5">
              <div className="flex items-center gap-4">
                {warga.thumbnail_url || warga.face_photo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={warga.thumbnail_url || warga.face_photo || ""}
                    alt={warga.nama}
                    className="h-20 w-20 shrink-0 rounded-[10px] border-[3px] border-[#111111] object-cover"
                  />
                ) : (
                  <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-[10px] border-[3px] border-[#111111] bg-[#FFF6E0] text-xs font-extrabold">
                    NO FOTO
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate font-display text-xl font-extrabold text-[#111111]">
                    {warga.nama}
                  </p>
                  <p className="mt-1 text-sm font-bold uppercase text-[#475569]">
                    {warga.kind === "anak"
                      ? `Anak${warga.usia ? ` · ${warga.usia} th` : ""}`
                      : "Dewasa"}
                  </p>
                  <p className="mt-0.5 font-mono text-xs font-bold text-[#64748B]">
                    {warga.nik || warga.qr_token}
                  </p>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setWarga(null);
                setErrorMsg(null);
              }}
              className="nb-btn min-h-[56px] w-full bg-[#2FD27A] px-6 py-3 text-lg font-extrabold text-[#111111]"
            >
              Scan Berikutnya
            </button>
          </section>
        ) : (
          <section className="nb-card bg-white p-4">
            <QrScannerPanel onScan={(code) => void handleScan(code)} />

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleScan(manualCode);
              }}
              className="mt-4 flex flex-col gap-3 border-t-[3px] border-dashed border-[#111111] pt-4 sm:flex-row"
            >
              <input
                type="text"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder="Atau ketik NIK / kode tiket GW-..."
                className="nb-input flex-1 px-3 font-mono text-base font-bold"
              />
              <button
                type="submit"
                disabled={busy || !manualCode.trim()}
                className="nb-btn min-h-[48px] bg-[#FFC700] px-5 text-base font-extrabold text-[#111111] disabled:opacity-50"
              >
                Cek
              </button>
            </form>
          </section>
        )}
      </div>
    </main>
  );
}
