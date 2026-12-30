"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  boothLookupWarga,
  boothSetGoldenTicket,
  getPetugasMe,
  petugasLogout,
} from "@/lib/api";
import { useRealtimeEvents } from "@/hooks/useRealtimeEvents";
import { useUsbQrScanner } from "@/hooks/useUsbQrScanner";
import type { BoothLookupResponse, PetugasSession } from "@/types/ocr";

const QrScannerPanel = dynamic(
  () => import("@/components/QrScannerPanel").then((m) => m.QrScannerPanel),
  { ssr: false }
);

function formatWaktu(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function BoothScanPage() {
  const router = useRouter();
  const [session, setSession] = useState<PetugasSession | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [manualCode, setManualCode] = useState("");
  const [lastScannedKey, setLastScannedKey] = useState<string | null>(null);
  const [warga, setWarga] = useState<BoothLookupResponse | null>(null);
  const [goldenChecked, setGoldenChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const lookupAbortRef = useRef<AbortController | null>(null);
  const bannerTopRef = useRef<HTMLDivElement | null>(null);
  const resultCardRef = useRef<HTMLElement | null>(null);

  const loginPath = useCallback(() => {
    const nextPath =
      typeof window !== "undefined" && window.location.hostname === "booth.cekwarga.my.id"
        ? "/"
        : "/booth-scan";
    return `/petugas/login?next=${encodeURIComponent(nextPath)}`;
  }, []);

  useEffect(() => {
    getPetugasMe()
      .then((me) => {
        if (me.role !== "booth") {
          router.replace(loginPath());
          return;
        }
        setSession(me);
      })
      .catch((err) => {
        // ONLY redirect on explicit 401/403 (never kick out on network error, 429, or 502/503/504)
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          router.replace(loginPath());
          return;
        }
        setErrorMsg("Koneksi ke server sedang terganggu. Mencoba mempertahankan sesi...");
      })
      .finally(() => setLoadingAuth(false));
  }, [router, loginPath]);

  useEffect(() => {
    return () => {
      lookupAbortRef.current?.abort();
    };
  }, []);

  const handleRealtime = useCallback(() => {
    if (!lastScannedKey) return;
    boothLookupWarga(lastScannedKey)
      .then((detail) => {
        setWarga(detail);
        setGoldenChecked(Boolean(detail.is_golden_ticket ?? detail.golden_ticket));
      })
      .catch(() => {});
  }, [lastScannedKey]);

  const { isLive } = useRealtimeEvents(Boolean(session), handleRealtime);

  async function handleScan(code: string) {
    const key = code.trim();
    if (!key) return;

    lookupAbortRef.current?.abort();
    const controller = new AbortController();
    lookupAbortRef.current = controller;
    const seq = ++requestSeqRef.current;

    // Immediately clear previous citizen & messages so stale data never sticks
    setWarga(null);
    setLastScannedKey(null);
    setErrorMsg(null);
    setSuccessMsg(null);
    setManualCode("");
    setBusy(true);

    try {
      const detail = await boothLookupWarga(key, controller.signal);
      if (seq !== requestSeqRef.current) return;
      setWarga(detail);
      setLastScannedKey(key);
      setGoldenChecked(Boolean(detail.is_golden_ticket ?? detail.golden_ticket));
      requestAnimationFrame(() => {
        resultCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (seq !== requestSeqRef.current) return;
      if (err instanceof ApiError && err.status === 401) {
        router.replace(loginPath());
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : "Tiket QR tidak ditemukan.");
      setWarga(null);
      setLastScannedKey(null);
      requestAnimationFrame(() => {
        bannerTopRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    } finally {
      if (seq === requestSeqRef.current) {
        setBusy(false);
      }
    }
  }

  async function handleSaveGolden(e: React.FormEvent) {
    e.preventDefault();
    if (!warga || saving) return;
    if (session?.role === "booth" && (isGranted || !goldenChecked)) return;
    if (!isGranted && !goldenChecked) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setSaving(true);
    try {
      const updated = await boothSetGoldenTicket(warga.id, goldenChecked);
      setWarga((prev) =>
        prev
          ? {
              ...prev,
              is_golden_ticket: updated.is_golden_ticket,
              golden_ticket: updated.golden_ticket,
              golden_ticket_at: updated.golden_ticket_at,
              golden_ticket_by: updated.golden_ticket_by,
              golden_ticket_by_id: updated.golden_ticket_by_id,
              golden_ticket_by_name: updated.golden_ticket_by_name,
              golden_ticket_by_role: updated.golden_ticket_by_role,
              golden_ticket_booth_name: updated.golden_ticket_booth_name,
            }
          : null
      );
      setGoldenChecked(Boolean(updated.is_golden_ticket ?? updated.golden_ticket));
      setSuccessMsg(
        updated.is_golden_ticket
          ? "Status Golden Ticket berhasil disimpan."
          : "Status Golden Ticket berhasil dibatalkan."
      );
      requestAnimationFrame(() => {
        bannerTopRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Gagal menyimpan status Golden Ticket."
      );
      // Re-sync from server so attribution stays accurate
      if (lastScannedKey) {
        boothLookupWarga(lastScannedKey)
          .then((detail) => {
            setWarga(detail);
            setGoldenChecked(Boolean(detail.is_golden_ticket ?? detail.golden_ticket));
          })
          .catch(() => {});
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleLogout() {
    try {
      await petugasLogout();
    } catch {
      // ignore logout errors
    }
    router.replace(loginPath());
  }

  useUsbQrScanner({
    enabled: Boolean(session) && !busy && !saving,
    onScan: (code) => void handleScan(code),
  });

  if (loadingAuth) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#FFF6E0] p-4">
        <div className="nb-card bg-white px-6 py-4 text-base font-bold text-[#111111]">
          Memuat scanner booth...
        </div>
      </main>
    );
  }

  if (!session) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#FFF6E0] p-4">
        <div className="nb-card max-w-md space-y-4 bg-white p-6 text-center">
          <p className="text-base font-extrabold text-[#111111]">
            {errorMsg || "Sesi tidak memiliki akses Booth."}
          </p>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="nb-btn min-h-[48px] w-full bg-[#FFC700] px-5 text-base font-extrabold text-[#111111]"
          >
            Kembali ke Login
          </button>
        </div>
      </main>
    );
  }

  const isGranted = Boolean(warga?.is_golden_ticket ?? warga?.golden_ticket);
  const readOnlyForBooth = Boolean(warga) && isGranted && session.role === "booth";
  const boothLabel = session.booth_name?.trim() || session.nama;
  const photoSrc = warga?.foto_wajah || warga?.thumbnail_url || "";

  return (
    <main className="glass-ambient-bg min-h-screen px-4 py-6">
      <div className="mx-auto w-full max-w-xl space-y-4">
        <header className="rounded-3xl border border-white/80 bg-white/80 p-5 shadow-sm backdrop-blur-xl">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded border-2 border-[#111111] bg-[#FFC700] px-2 py-0.5 text-xs font-extrabold uppercase text-[#111111]">
                  Booth · {boothLabel}
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border-2 border-[#111111] px-2 py-0.5 text-xs font-extrabold ${
                    isLive ? "bg-[#2FD27A] text-[#111111]" : "bg-[#E2E8F0] text-[#475569]"
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${isLive ? "bg-[#111111]" : "bg-[#64748B]"}`}
                  />
                  {isLive ? "Live" : "Offline"}
                </span>
              </div>
              <h1 className="mt-1 font-display text-2xl font-extrabold text-[#111111]">
                Cek QR & Golden Ticket
              </h1>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="nb-btn min-h-[44px] bg-white px-3 text-sm font-extrabold text-[#111111]"
              >
                Keluar
              </button>
            </div>
          </div>
        </header>

        <div ref={bannerTopRef} className="scroll-mt-4 space-y-3">
          {errorMsg && (
            <div
              role="alert"
              className="rounded-[12px] border-[3px] border-[#111111] bg-[#FF4D4D] px-4 py-3 text-base font-bold text-white shadow-[4px_4px_0_#111111]"
            >
              {errorMsg}
            </div>
          )}

          {successMsg && (
            <div
              role="status"
              className="rounded-[12px] border-[3px] border-[#111111] bg-[#2FD27A] px-4 py-3 text-base font-extrabold text-[#111111] shadow-[4px_4px_0_#111111]"
            >
              {successMsg}
            </div>
          )}
        </div>

        {warga ? (
          <section ref={resultCardRef} className="scroll-mt-4 space-y-4">
            {isGranted && (
              <div
                role="status"
                className="rounded-[12px] border-[3px] border-[#111111] bg-[#FFC700] p-4 text-[#111111] shadow-[6px_6px_0_#111111]"
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border-[3px] border-[#111111] bg-white">
                    <svg
                      className="h-6 w-6 text-[#111111]"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      aria-hidden="true"
                    >
                      <path d="M12 2l2.9 6.26L22 9.27l-5 4.87L18.18 22 12 18.56 5.82 22 7 14.14l-5-4.87 7.1-1.01L12 2z" />
                    </svg>
                  </div>
                  <div className="min-w-0">
                    <p className="font-display text-xl font-extrabold uppercase tracking-tight">
                      Sudah dapat Golden Ticket
                    </p>
                    <p className="text-sm font-bold text-[#111111]/90">
                      Booth:{" "}
                      <span className="underline">
                        {warga.golden_ticket_booth_name || "Tidak tercatat"}
                      </span>
                    </p>
                    <p className="text-sm font-bold text-[#111111]/90">
                      Pemberi: {warga.golden_ticket_by_name || warga.golden_ticket_by || "-"}
                      {warga.golden_ticket_by_role ? ` (${warga.golden_ticket_by_role})` : ""}
                    </p>
                    {warga.golden_ticket_at && (
                      <p className="text-xs font-bold text-[#111111]/80">
                        Waktu: {formatWaktu(warga.golden_ticket_at)}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Kartu Biodata Warga (gaya senada halaman petugas, read-only & tanpa NIK mentah) */}
            <div className="rounded-3xl border border-white/80 bg-white/80 p-5 shadow-sm backdrop-blur-xl">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                {photoSrc ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={photoSrc}
                    alt={`Foto wajah ${warga.nama}`}
                    className="h-36 w-full shrink-0 rounded-[10px] border-[3px] border-[#111111] object-cover sm:h-32 sm:w-32"
                  />
                ) : (
                  <div className="flex h-32 w-full shrink-0 items-center justify-center rounded-[10px] border-[3px] border-[#111111] bg-[#FFF6E0] text-xs font-extrabold uppercase text-[#475569] sm:w-32">
                    Tidak ada foto
                  </div>
                )}

                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-block rounded border-2 border-[#111111] px-2 py-0.5 text-xs font-extrabold uppercase ${
                        warga.kind === "anak"
                          ? "bg-[#4D7CFF] text-white"
                          : "bg-[#2FD27A] text-[#111111]"
                      }`}
                    >
                      {warga.kind === "anak" ? "Anak" : "Dewasa"}
                    </span>
                  </div>

                  <p className="font-display text-2xl font-extrabold leading-tight text-[#111111]">
                    {warga.nama}
                  </p>

                  {warga.kind === "anak" ? (
                    <div className="space-y-1 text-sm font-bold text-[#475569]">
                      <p>
                        Usia:{" "}
                        <span className="text-[#111111]">
                          {warga.age_years != null ? `${warga.age_years} tahun` : "-"}
                        </span>
                      </p>
                      <p>
                        Orang Tua / Wali:{" "}
                        <span className="text-[#111111]">
                          {warga.guardian_name?.trim() || "Tidak diisi"}
                        </span>
                      </p>
                    </div>
                  ) : (
                    <>
                      {warga.alamat_ringkas && (
                        <p className="text-sm font-bold text-[#475569]">{warga.alamat_ringkas}</p>
                      )}

                      {!warga.alamat_ringkas && warga.rt_rw && (
                        <p className="text-sm font-bold text-[#475569]">RT/RW {warga.rt_rw}</p>
                      )}
                    </>
                  )}

                  <p className="font-mono text-xs font-bold text-[#64748B]">
                    ID: {warga.id.slice(0, 8)}...
                  </p>
                </div>
              </div>

              {/* Nomor Undian (read-only) */}
              <div className="mt-5 rounded-[10px] border-[3px] border-[#111111] bg-[#FFF6E0] p-4">
                <p className="text-xs font-extrabold uppercase tracking-wide text-[#475569]">
                  Nomor Undian (dari Check-in Petugas)
                </p>
                {warga.nomor_undian ? (
                  <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                    <p className="font-mono text-3xl font-extrabold text-[#111111]">
                      {warga.nomor_undian}
                    </p>
                    {warga.last_checkin_at && (
                      <p className="text-xs font-bold text-[#475569]">
                        Check-in: {formatWaktu(warga.last_checkin_at)}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="mt-1 space-y-1">
                    <span className="inline-block rounded border-2 border-[#111111] bg-white px-2.5 py-0.5 text-sm font-extrabold text-[#111111]">
                      Belum ada nomor undian
                    </span>
                    <p className="text-xs font-bold text-[#475569]">
                      {warga.last_checkin_at
                        ? `Nomor undian belum diisi saat check-in. Check-in terakhir: ${formatWaktu(warga.last_checkin_at)} WIB.`
                        : "Warga belum tercatat check-in petugas."}
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* Form Golden Ticket (opsional; read-only untuk booth jika sudah diberikan) */}
            {readOnlyForBooth ? (
              <div className="rounded-3xl border border-white/80 bg-white/80 p-5 shadow-sm backdrop-blur-xl">
                <p className="text-base font-extrabold text-[#111111]">
                  Status Golden Ticket bersifat read-only
                </p>
                <p className="text-sm font-bold text-[#475569]">
                  Warga ini sudah dapat Golden Ticket dari{" "}
                  <span className="text-[#111111]">
                    {warga.golden_ticket_by_name || warga.golden_ticket_by || "-"}
                  </span>
                  {warga.golden_ticket_booth_name ? ` (${warga.golden_ticket_booth_name})` : ""}
                  {warga.golden_ticket_at ? ` pada ${formatWaktu(warga.golden_ticket_at)}` : ""}.
                  Pencabutan atau perubahan hanya dapat dilakukan oleh Admin di dashboard{" "}
                  <span className="font-mono">/admin</span>.
                </p>
              </div>
            ) : (
              <form onSubmit={handleSaveGolden} className="space-y-4 rounded-3xl border border-white/80 bg-white/80 p-5 shadow-sm backdrop-blur-xl">
                <label className="flex min-h-[52px] cursor-pointer items-center gap-3 rounded-[10px] border-[2px] border-[#111111] bg-[#FFF6E0] px-4 py-3">
                  <input
                    type="checkbox"
                    checked={goldenChecked}
                    disabled={saving}
                    onChange={(e) => setGoldenChecked(e.target.checked)}
                    className="h-6 w-6 shrink-0 accent-[#111111]"
                  />
                  <span className="text-base font-extrabold text-[#111111]">
                    Warga ini layak / mendapatkan Golden Ticket
                  </span>
                </label>

                {!isGranted && !goldenChecked && (
                  <p className="text-sm font-bold text-[#475569]">
                    Tidak diberi Golden Ticket — lanjut scan berikutnya
                  </p>
                )}

                <button
                  type="submit"
                  disabled={saving || (!isGranted && !goldenChecked)}
                  className="nb-btn min-h-[52px] w-full bg-[#4D7CFF] px-6 py-3 text-lg font-extrabold text-white disabled:bg-[#E2E8F0] disabled:text-[#64748B] disabled:shadow-none"
                >
                  {saving ? "Menyimpan..." : "Simpan"}
                </button>
              </form>
            )}

            <button
              type="button"
              onClick={() => {
                setWarga(null);
                setLastScannedKey(null);
                setErrorMsg(null);
                setSuccessMsg(null);
                requestAnimationFrame(() => {
                  bannerTopRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                });
              }}
              className="nb-btn min-h-[56px] w-full bg-[#2FD27A] px-6 py-3 text-lg font-extrabold text-[#111111]"
            >
              Scan Berikutnya / Tutup
            </button>
          </section>
        ) : (
          <section className="rounded-3xl border border-white/80 bg-white/80 p-5 shadow-sm backdrop-blur-xl">
            <p className="mb-3 text-sm font-bold text-[#475569]">
              Bisa langsung tembak dengan <strong>Scanner 2D USB</strong> (otomatis terbaca), pakai kamera, atau ketik kode tiket.
            </p>
            <div className="relative">
              <QrScannerPanel onScan={(code) => void handleScan(code)} />
              {busy && !warga && (
                <div
                  role="status"
                  className="mt-2 inline-flex items-center gap-2 rounded-full bg-slate-900 px-3.5 py-1.5 text-xs font-bold text-white shadow-sm"
                >
                  <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
                  Memuat data warga...
                </div>
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleScan(manualCode);
              }}
              className="mt-4 flex flex-col gap-3 border-t-[3px] border-dashed border-[#111111] pt-4 sm:flex-row"
            >
              <input
                type="text"
                autoFocus
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder="Scan dengan Scanner USB / ketik kode tiket GW-..."
                className="nb-input flex-1 px-3 font-mono text-base font-bold"
              />
              <button
                type="submit"
                disabled={busy || !manualCode.trim()}
                className="nb-btn min-h-[48px] bg-[#FFC700] px-5 text-base font-extrabold text-[#111111] disabled:opacity-50"
              >
                {busy ? "Mencari..." : "Cek"}
              </button>
            </form>
          </section>
        )}
      </div>
    </main>
  );
}
