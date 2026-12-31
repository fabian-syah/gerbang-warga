"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  banWarga,
  checkinWarga,
  clearPetugasToken,
  getMyWarga,
  getMyWargaDetail,
  getPetugasMe,
  getPetugasToken,
  lookupWargaByQr,
  petugasLogout,
  tolakWarga,
  unbanWarga,
  verifyWargaFace,
} from "@/lib/api";

function playSuccessBeep() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 880;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.12);
  } catch {
    // ignore audio errors
  }
}
import { QuotaWidget } from "@/components/QuotaWidget";
import { useQuotaStatus } from "@/hooks/useQuotaStatus";
import { useRealtimeEvents } from "@/hooks/useRealtimeEvents";
import { useUsbQrScanner } from "@/hooks/useUsbQrScanner";
import { LiveFaceCamera } from "@/components/LiveFaceCamera";
const QrScannerPanel = dynamic(
  () => import("@/components/QrScannerPanel").then((m) => m.QrScannerPanel),
  { ssr: false }
);
import { downloadQrPng } from "@/lib/qr";
import type { MyWargaItem, PetugasSession, WargaDetailResponse } from "@/types/ocr";

function formatTanggalIndo(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("id-ID", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function PetugasDashboardContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialNik = (searchParams.get("nik") ?? "").trim();
  const [token, setToken] = useState<string | null>(null);
  const [session, setSession] = useState<PetugasSession | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);

  const [manualCode, setManualCode] = useState("");
  const [warga, setWarga] = useState<WargaDetailResponse | null>(null);
  const [catatan, setCatatan] = useState("");
  const [nomorUndian, setNomorUndian] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [successInfo, setSuccessInfo] = useState<{
    nama: string;
    quotaLabel?: string;
    nomorUndian?: string | null;
    kind: "diterima" | "ditolak";
  } | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const requestSeqRef = useRef(0);
  const lookupAbortRef = useRef<AbortController | null>(null);
  const bannerTopRef = useRef<HTMLDivElement | null>(null);
  const resultCardRef = useRef<HTMLElement | null>(null);

  const [showBanPopup, setShowBanPopup] = useState(false);
  const [showBanFormModal, setShowBanFormModal] = useState(false);
  const [banReasonInput, setBanReasonInput] = useState("");

  const [lightboxImg, setLightboxImg] = useState<{ src: string; title: string } | null>(null);
  const [showVerifyModal, setShowVerifyModal] = useState(false);
  const [verifyPhoto, setVerifyPhoto] = useState<string | null>(null);
  const [verifyResult, setVerifyResult] = useState<{
    matched: boolean;
    similarity: number;
    threshold: number;
  } | null>(null);
  const [verifyBusy, setVerifyBusy] = useState(false);

  const [activeTab, setActiveTab] = useState<"scan" | "my_warga">("scan");
  const [myWargaItems, setMyWargaItems] = useState<MyWargaItem[]>([]);
  const [myWargaSearch, setMyWargaSearch] = useState("");
  const [myWargaFilter, setMyWargaFilter] = useState<"semua" | "didaftarkan" | "discan" | "diban">(
    "semua"
  );
  const [loadingMyWarga, setLoadingMyWarga] = useState(false);

  useEffect(() => {
    setToken("cookie");
    getPetugasMe()
      .then((me) => {
        if (me.role !== "petugas") {
          router.replace("/petugas/login?next=/petugas");
          return;
        }
        setSession(me);
      })
      .catch((err) => {
        // ONLY redirect to login on explicit 401/403 (never kick out on network blip, 429, or 502/503/504)
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          router.replace("/petugas/login?next=/petugas");
          return;
        }
        setErrorMsg("Koneksi ke server sedang terganggu. Mencoba mempertahankan sesi...");
      })
      .finally(() => setLoadingAuth(false));
  }, [router]);

  useEffect(() => {
    return () => {
      lookupAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!token || !session || !initialNik) return;
    setManualCode(initialNik);
    void (async () => {
      setBusy(true);
      setErrorMsg(null);
      try {
        const detail = await lookupWargaByQr(token, initialNik);
        setWarga(detail);
        setShowBanPopup(Boolean(detail.ban_match));
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Data warga tidak ditemukan.");
      } finally {
        setBusy(false);
      }
    })();
  }, [token, session, initialNik]);

  useEffect(() => {
    if (!token || !session || activeTab !== "my_warga") return;
    let cancelled = false;
    setLoadingMyWarga(true);
    getMyWarga(token, { search: myWargaSearch, filter: myWargaFilter })
      .then((items) => {
        if (!cancelled) setMyWargaItems(items);
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : "Gagal memuat daftar warga saya.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingMyWarga(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, session, activeTab, myWargaSearch, myWargaFilter]);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { quota, refresh: refreshQuota } = useQuotaStatus(15000);

  const handleRealtimeEvent = useCallback(() => {
    if (!token || !session) return;
    void refreshQuota();
    if (activeTab === "my_warga") {
      getMyWarga(token, { search: myWargaSearch, filter: myWargaFilter })
        .then((items) => setMyWargaItems(items))
        .catch(() => {});
    }
    if (warga) {
      lookupWargaByQr(token, warga.qr_token || warga.id)
        .then((detail) => setWarga(detail))
        .catch(() => {});
    }
  }, [token, session, activeTab, myWargaSearch, myWargaFilter, warga, refreshQuota]);

  const { isLive } = useRealtimeEvents(Boolean(session), handleRealtimeEvent);

  async function handleSelectMyWarga(id: string) {
    if (!token) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);
    try {
      const detail = await getMyWargaDetail(token, id);
      setWarga(detail);
      setShowBanPopup(Boolean(detail.ban_match));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Gagal memuat detail warga.");
    } finally {
      setBusy(false);
    }
  }

  async function refreshWarga(code: string) {
    if (!token) return;
    const detail = await lookupWargaByQr(token, code);
    setWarga(detail);
    setShowBanPopup(Boolean(detail.ban_match));
  }

  async function handleLookup(rawCode: string) {
    const code = rawCode.trim();
    if (!token || !code) return;

    // Cancel any in-flight lookup & bump sequence so stale responses never overwrite latest scan
    lookupAbortRef.current?.abort();
    const controller = new AbortController();
    lookupAbortRef.current = controller;
    const seq = ++requestSeqRef.current;

    // Immediately clear previous citizen & messages so data never gets stuck
    setWarga(null);
    setShowBanPopup(false);
    setErrorMsg(null);
    setSuccessMsg(null);
    setSuccessInfo(null);
    setCatatan("");
    setNomorUndian("");
    setManualCode("");
    setBusy(true);

    try {
      const detail = await lookupWargaByQr(token, code, controller.signal);
      if (seq !== requestSeqRef.current) return;
      setWarga(detail);
      setShowBanPopup(Boolean(detail.ban_match));
      requestAnimationFrame(() => {
        resultCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (seq !== requestSeqRef.current) return;
      if (err instanceof ApiError && err.status === 401) {
        router.replace("/petugas/login?next=/petugas");
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : "Tiket QR tidak ditemukan.");
      setWarga(null);
      setShowBanPopup(false);
      requestAnimationFrame(() => {
        bannerTopRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    } finally {
      if (seq === requestSeqRef.current) {
        setBusy(false);
      }
    }
  }

  async function handleAction(status: "diterima" | "ditolak") {
    if (!token || !warga) return;
    if (status === "diterima" && warga.ban_match) {
      setShowBanPopup(true);
      return;
    }
    if (status === "diterima" && isCheckedInToday) {
      setErrorMsg(
        lastCheckinTodayAt
          ? `Warga sudah check-in hari ini pukul ${formatJamWib(lastCheckinTodayAt)} WIB. Check-in ulang baru bisa setelah pukul 00.00 WIB (ganti hari).`
          : "Warga sudah check-in hari ini. Check-in ulang baru bisa setelah pukul 00.00 WIB."
      );
      return;
    }
    const targetName = warga.nama;
    const targetQuota =
      warga.quota_number != null
        ? `${warga.kind === "anak" ? "Anak" : "Dewasa"} #${warga.quota_number}`
        : undefined;
    setErrorMsg(null);
    setSuccessMsg(null);
    setSuccessInfo(null);
    setBusy(true);
    try {
      if (status === "diterima") {
        const res = await checkinWarga(
          token,
          warga.id,
          catatan.trim() || undefined,
          nomorUndian.trim() || undefined
        );
        if (soundEnabled) playSuccessBeep();
        setSuccessInfo({
          nama: targetName,
          quotaLabel: targetQuota,
          nomorUndian: res.nomor_undian,
          kind: "diterima",
        });
        setCatatan("");
        setNomorUndian("");
        setManualCode("");
        setWarga(null);
        setShowBanPopup(false);
        requestAnimationFrame(() => {
          bannerTopRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      } else {
        await tolakWarga(token, warga.id, catatan.trim() || undefined);
        setSuccessInfo({
          nama: targetName,
          quotaLabel: targetQuota,
          kind: "ditolak",
        });
        setCatatan("");
        setNomorUndian("");
        setManualCode("");
        setWarga(null);
        setShowBanPopup(false);
        requestAnimationFrame(() => {
          bannerTopRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        router.replace("/petugas/login?next=/petugas");
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : "Gagal mencatat kunjungan.");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyFaceSubmit() {
    if (!token || !warga || !verifyPhoto) return;
    setVerifyBusy(true);
    setErrorMsg(null);
    try {
      const res = await verifyWargaFace(token, warga.id, verifyPhoto);
      setVerifyResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Gagal memverifikasi wajah.");
    } finally {
      setVerifyBusy(false);
    }
  }

  async function handleConfirmBan(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !warga) return;
    const reason = banReasonInput.trim();
    if (!reason) {
      setErrorMsg("Alasan ban wajib diisi.");
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);
    try {
      await banWarga(token, warga.id, reason);
      setShowBanFormModal(false);
      setBanReasonInput("");
      await refreshWarga(warga.qr_token || warga.id);
      setSuccessMsg("Warga berhasil di-ban.");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Gagal mem-ban warga.");
    } finally {
      setBusy(false);
    }
  }

  async function handleUnban(targetId: string) {
    if (!token || !warga) return;
    const confirmed = window.confirm(
      "Cabut status ban untuk warga ini? Tindakan ini akan mengizinkan check-in kembali."
    );
    if (!confirmed) return;

    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);
    try {
      await unbanWarga(token, targetId);
      setShowBanPopup(false);
      await refreshWarga(warga.qr_token || warga.id);
      setSuccessMsg("Status ban berhasil dicabut.");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Gagal mencabut ban.");
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    if (token) await petugasLogout(token);
    clearPetugasToken();
    router.replace("/petugas/login");
  }

  useUsbQrScanner({
    enabled:
      Boolean(session) &&
      activeTab === "scan" &&
      !busy &&
      !showBanPopup &&
      !showBanFormModal &&
      !showVerifyModal &&
      !lightboxImg,
    onScan: (code) => void handleLookup(code),
  });

  if (loadingAuth) {
    return (
      <main className="min-h-screen overflow-x-hidden bg-[#FFF6E0] px-4 py-12 text-center text-base text-[#475569]">
        Memuat dashboard petugas...
      </main>
    );
  }

  if (!session) return null;

  const bio = warga?.biodata ?? {};
  const banMatch = warga?.ban_match ?? null;
  const lastCheckinTodayAt = warga?.last_checkin_today_at ?? warga?.checked_in_today_at ?? null;
  const isCheckedInToday = Boolean(warga?.checked_in_today || lastCheckinTodayAt);
  const isCheckinLocked = Boolean(banMatch) || isCheckedInToday;

  const formatJamWib = (iso: string | null): string => {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d
      .toLocaleTimeString("id-ID", {
        timeZone: "Asia/Jakarta",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
      .replace(":", ".");
  };

  return (
    <main className="glass-ambient-bg min-h-screen overflow-x-hidden px-3 py-4 sm:px-5 sm:py-6">
      {/* Mobile / Tablet Slide-Over Drawer */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Menu navigasi petugas"
        >
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 flex h-full w-72 max-w-[85vw] flex-col gap-4 overflow-y-auto border-r border-white/70 bg-white/95 p-5 shadow-xl backdrop-blur-xl">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Gerbang Warga
                </p>
                <p className="font-display text-lg font-bold text-slate-900">Portal Petugas</p>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="min-h-[38px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700"
              >
                Tutup
              </button>
            </div>
            <nav className="space-y-1">
              <button
                type="button"
                onClick={() => {
                  setActiveTab("scan");
                  setMobileMenuOpen(false);
                }}
                className={`flex min-h-[44px] w-full items-center rounded-2xl px-4 text-left text-sm font-semibold ${
                  activeTab === "scan" ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-100"
                }`}
              >
                Scan QR / Cari NIK
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTab("my_warga");
                  setMobileMenuOpen(false);
                }}
                className={`flex min-h-[44px] w-full items-center rounded-2xl px-4 text-left text-sm font-semibold ${
                  activeTab === "my_warga" ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-100"
                }`}
              >
                Warga Saya
              </button>
              <Link
                href="/petugas/daftar"
                className="flex min-h-[44px] w-full items-center rounded-2xl bg-emerald-50 px-4 text-sm font-semibold text-emerald-800 hover:bg-emerald-100"
              >
                + Daftarkan Dewasa
              </Link>
              <Link
                href="/petugas/daftar-anak"
                className="flex min-h-[44px] w-full items-center rounded-2xl bg-sky-50 px-4 text-sm font-semibold text-sky-800 hover:bg-sky-100"
              >
                + Daftarkan Anak
              </Link>
            </nav>
            <QuotaWidget quota={quota} compact />
            <button
              type="button"
              onClick={handleLogout}
              className="mt-auto min-h-[44px] w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm font-semibold text-rose-700 hover:bg-rose-50"
            >
              Keluar
            </button>
          </aside>
        </div>
      )}

      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-5 lg:flex-row lg:items-start">
        {/* Desktop Floating Sidebar */}
        <aside className="hidden w-72 shrink-0 flex-col gap-4 rounded-3xl border border-white/80 bg-white/80 p-5 shadow-md backdrop-blur-xl lg:sticky lg:top-6 lg:flex">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-slate-700">
                Petugas
              </span>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                  isLive ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${isLive ? "bg-emerald-500" : "bg-slate-400"}`}
                />
                {isLive ? "Live" : "Offline"}
              </span>
            </div>
            <h1 className="mt-2 font-display text-xl font-bold text-slate-900">
              {session.nama}
            </h1>
            <p className="text-xs font-medium text-slate-500">Portal Operasional Gerbang</p>
          </div>

          <QuotaWidget quota={quota} compact />

          <nav className="space-y-1">
            <button
              type="button"
              onClick={() => setActiveTab("scan")}
              className={`flex min-h-[42px] w-full items-center rounded-2xl px-3.5 text-left text-sm font-semibold transition ${
                activeTab === "scan"
                  ? "bg-slate-900 text-white shadow-sm"
                  : "text-slate-700 hover:bg-slate-100/80"
              }`}
            >
              Scan QR / Cari NIK
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("my_warga")}
              className={`flex min-h-[42px] w-full items-center rounded-2xl px-3.5 text-left text-sm font-semibold transition ${
                activeTab === "my_warga"
                  ? "bg-slate-900 text-white shadow-sm"
                  : "text-slate-700 hover:bg-slate-100/80"
              }`}
            >
              Warga Saya
            </button>
            <div className="my-2 border-t border-slate-200/80 pt-2 space-y-1.5">
              <Link
                href="/petugas/daftar"
                className="flex min-h-[42px] w-full items-center rounded-2xl bg-emerald-600 px-3.5 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700"
              >
                + Daftarkan Dewasa
              </Link>
              <Link
                href="/petugas/daftar-anak"
                className="flex min-h-[42px] w-full items-center rounded-2xl bg-sky-600 px-3.5 text-sm font-semibold text-white shadow-sm transition hover:bg-sky-700"
              >
                + Daftarkan Anak
              </Link>
            </div>
          </nav>

          <button
            type="button"
            onClick={handleLogout}
            className="min-h-[42px] w-full rounded-2xl border border-slate-200 bg-white/90 px-4 text-sm font-semibold text-rose-700 transition hover:bg-rose-50"
          >
            Keluar
          </button>
        </aside>

        {/* Main Content Area */}
        <div className="min-w-0 flex-1 space-y-5">
          {/* Mobile / Tablet Compact Header */}
          <header className="rounded-3xl border border-white/80 bg-white/80 p-4 shadow-sm backdrop-blur-xl lg:hidden">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className="truncate font-display text-lg font-bold text-slate-900">
                    {session.nama}
                  </p>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${
                      isLive ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500"
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${isLive ? "bg-emerald-500" : "bg-slate-400"}`}
                    />
                    {isLive ? "Live" : "Offline"}
                  </span>
                </div>
                <p className="text-xs text-slate-500">Dashboard Petugas</p>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="min-h-[42px] shrink-0 rounded-2xl bg-slate-900 px-4 text-sm font-semibold text-white"
              >
                Menu
              </button>
            </div>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => setActiveTab("scan")}
                className={`min-h-[38px] flex-1 rounded-full px-3 text-xs font-semibold ${
                  activeTab === "scan"
                    ? "bg-slate-900 text-white"
                    : "border border-slate-200 bg-white text-slate-700"
                }`}
              >
                Scan QR
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("my_warga")}
                className={`min-h-[38px] flex-1 rounded-full px-3 text-xs font-semibold ${
                  activeTab === "my_warga"
                    ? "bg-slate-900 text-white"
                    : "border border-slate-200 bg-white text-slate-700"
                }`}
              >
                Warga Saya
              </button>
            </div>
          </header>

        <div ref={bannerTopRef} className="scroll-mt-4 space-y-3">
          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border border-[#FCA5A5] bg-[#FEF2F2] px-5 py-4 text-base font-medium text-[#991B1B]"
            >
              {errorMsg}
            </div>
          )}

          {successInfo && (
            <div
              role="status"
              className={`rounded-2xl border-2 px-5 py-4 shadow-sm ${
                successInfo.kind === "diterima"
                  ? "border-emerald-500 bg-emerald-50 text-emerald-950"
                  : "border-amber-400 bg-amber-50 text-amber-950"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-xs font-extrabold uppercase tracking-wider opacity-80">
                    {successInfo.kind === "diterima"
                      ? "CHECK-IN BERHASIL"
                      : "PENOLAKAN DICATAT"}
                  </p>
                  <p className="text-lg font-extrabold leading-snug">
                    {successInfo.nama}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {successInfo.quotaLabel && (
                      <span className="rounded-full bg-white px-3 py-1 text-sm font-bold text-slate-900 shadow-xs ring-1 ring-slate-200">
                        Kuota: {successInfo.quotaLabel}
                      </span>
                    )}
                    {successInfo.kind === "diterima" && successInfo.nomorUndian && (
                      <span className="rounded-full bg-slate-900 px-3.5 py-1 font-mono text-base font-extrabold text-white">
                        No. Undian: {successInfo.nomorUndian}
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSuccessInfo(null)}
                  aria-label="Tutup banner konfirmasi"
                  className="shrink-0 rounded-full border border-slate-300 bg-white px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  Tutup
                </button>
              </div>
            </div>
          )}

          {successMsg && (
            <div
              role="status"
              className="rounded-xl border border-[#6EE7B7] bg-[#ECFDF5] px-5 py-4 text-base font-medium text-[#065F46]"
            >
              {successMsg}
            </div>
          )}
        </div>

        {activeTab === "scan" && (
          <section className="rounded-3xl border border-white/80 bg-white/80 p-5 shadow-sm backdrop-blur-xl sm:p-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h2 className="font-display text-xl font-bold text-slate-900">
                  Scan QR / Cari Warga via NIK
                </h2>
                <p className="mt-1 text-sm text-slate-600 sm:text-base">
                  Kamera &amp; <strong>Scanner 2D USB</strong> selalu stand-by — cek data lalu tekan <strong>Check-In</strong>.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <label className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 shadow-sm">
                  <input
                    type="checkbox"
                    checked={soundEnabled}
                    onChange={(e) => setSoundEnabled(e.target.checked)}
                    className="h-3.5 w-3.5 accent-slate-900"
                  />
                  Beep
                </label>
              </div>
            </div>

            <div className="mt-4 space-y-4">
              <div className="relative">
                <QrScannerPanel
                  keepAlive
                  sameCodeCooldownMs={2500}
                  onScan={(code) => void handleLookup(code)}
                />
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
                  void handleLookup(manualCode);
                }}
                className="flex flex-col gap-3 border-t border-slate-200/80 pt-4 sm:flex-row"
              >
                <input
                  type="text"
                  autoFocus
                  value={manualCode}
                  onChange={(e) => setManualCode(e.target.value)}
                  placeholder="Scan dengan Scanner USB / ketik NIK atau kode tiket (GW-...)"
                  className="min-h-[48px] flex-1 rounded-2xl border border-slate-200 bg-white px-4 py-2.5 font-mono text-base text-slate-900 placeholder-slate-400 shadow-sm outline-none focus:border-sky-500 focus:ring-4 focus:ring-sky-500/15"
                />
                <button
                  type="submit"
                  disabled={busy || !manualCode.trim()}
                  className="min-h-[48px] rounded-2xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-500"
                >
                  {busy ? "Memproses..." : "Cari Warga"}
                </button>
              </form>
            </div>
          </section>
        )}

        {activeTab === "my_warga" && (
          <section className="space-y-4 rounded-[12px] border-[3px] border-[#111111] shadow-[4px_4px_0_#111111] bg-white p-5 sm:p-6">
            <div>
              <h2 className="text-xl font-semibold text-[#111111]">Warga Saya</h2>
              <p className="mt-1 text-base text-[#475569]">
                Daftar warga yang pernah Anda daftarkan langsung atau pernah Anda scan kunjungannya.
              </p>
            </div>

            <input
              type="text"
              value={myWargaSearch}
              onChange={(e) => setMyWargaSearch(e.target.value)}
              placeholder="Cari Nama atau NIK..."
              className="min-h-[48px] w-full rounded-[10px] border-[2px] border-[#111111] bg-white px-4 py-2.5 text-base text-[#111111] placeholder-[#94A3B8] focus:border-[#111111] focus:outline-none"
            />

            <div className="flex flex-wrap gap-2">
              {(
                [
                  ["semua", "Semua"],
                  ["didaftarkan", "Saya Daftarkan"],
                  ["discan", "Pernah Saya Scan"],
                  ["diban", "Di-ban"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setMyWargaFilter(key)}
                  className={`min-h-[44px] rounded-lg border px-4 py-1.5 text-sm font-semibold ${
                    myWargaFilter === key
                      ? key === "diban"
                        ? "border-[#111111] bg-[#FF4D4D] text-white"
                        : "border-[#111111] bg-[#4D7CFF] text-white"
                      : "border-[#111111] bg-[#FFF6E0] text-[#111111] hover:bg-[#F1F5F9]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {loadingMyWarga ? (
              <p className="py-6 text-center text-base text-[#475569]">Memuat daftar...</p>
            ) : myWargaItems.length === 0 ? (
              <p className="py-6 text-center text-base text-[#475569]">
                Belum ada warga yang sesuai filter ini.
              </p>
            ) : (
              <div className="space-y-3">
                {myWargaItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => void handleSelectMyWarga(item.id)}
                    className="flex w-full flex-col gap-3 rounded-[10px] border-[2px] border-[#111111] bg-[#FFF6E0] p-4 text-left hover:border-[#111111] hover:bg-white sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex items-center gap-3">
                      {item.foto_wajah_url ? (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src={item.foto_wajah_url}
                          alt={item.nama}
                          className="h-14 w-14 shrink-0 rounded-[10px] border-[2px] border-[#111111] object-cover"
                        />
                      ) : (
                        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-[10px] border-[2px] border-[#111111] bg-[#E2E8F0] text-xs text-[#475569]">
                          Foto
                        </div>
                      )}
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-lg font-bold text-[#111111]">{item.nama}</p>
                          {item.quota_number != null && (
                            <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 font-mono text-xs font-bold text-emerald-700 ring-1 ring-emerald-200">
                              {item.kind === "anak"
                                ? `Anak #${item.quota_number} / ${quota?.anak_limit ?? 500}`
                                : `Dewasa #${item.quota_number} / ${quota?.dewasa_limit ?? 500}`}
                            </span>
                          )}
                        </div>
                        <p className="font-mono text-sm text-[#475569]">{item.nik}</p>
                        <p className="text-xs text-[#64748B]">
                          Terakhir: {formatTanggalIndo(item.last_action_at)}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-[10px] border-[2px] border-[#111111] bg-white px-2.5 py-1 text-xs font-semibold text-[#111111]">
                        {item.sumber === "keduanya"
                          ? "Didaftarkan & Discan"
                          : item.sumber === "didaftarkan"
                            ? "Didaftarkan"
                            : "Discan"}
                      </span>
                      {item.last_status && (
                        <span
                          className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                            item.last_status === "diterima"
                              ? "bg-[#ECFDF5] text-[#065F46]"
                              : "bg-[#FEF2F2] text-[#991B1B]"
                          }`}
                        >
                          {item.last_status === "diterima" ? "Diizinkan" : "Ditolak"}
                        </span>
                      )}
                      {item.is_banned && (
                        <span className="rounded-lg bg-[#FF4D4D] px-2.5 py-1 text-xs font-bold text-white">
                          DI-BAN
                        </span>
                      )}
                      <span className="text-xs font-medium text-[#475569]">
                        {item.total_kunjungan_oleh_saya}x kunjungan
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        {warga && (
          <section
            ref={resultCardRef}
            className="scroll-mt-4 space-y-6 rounded-[12px] border-[3px] border-[#111111] shadow-[4px_4px_0_#111111] bg-white p-5 sm:p-6"
          >
            {banMatch && (
              <div className="flex flex-col gap-3 rounded-lg border-2 border-[#111111] bg-[#FEF2F2] p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-base font-bold text-[#991B1B]">
                    {banMatch.matched_by === "face"
                      ? "WAJAH TERDETEKSI MIRIP WARGA DI-BAN"
                      : "WARGA SEDANG DI-BAN (NIK Terdaftar)"}
                  </p>
                  <p className="text-sm text-[#991B1B]">
                    Alasan: {banMatch.matched_warga.ban_reason || "-"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowBanPopup(true)}
                  className="min-h-[48px] shrink-0 rounded-lg bg-[#FF4D4D] px-4 py-2 text-sm font-semibold text-white hover:bg-[#B91C1C]"
                >
                  Lihat Peringatan
                </button>
              </div>
            )}

            {warga.edited_after_ocr && warga.edited_fields.length > 0 && (
              <div className="rounded-lg border-2 border-[#F59E0B] bg-[#FFFBEB] p-4 text-base text-[#92400E]">
                <span className="font-bold">Data diedit manual dari OCR:</span>{" "}
                {warga.edited_fields.join(", ")} — mohon cocokkan dengan Foto KTP asli.
              </div>
            )}

            {warga.duplicate_face_match && (
              <div className="flex flex-col gap-3 rounded-lg border-2 border-[#F59E0B] bg-[#FFFBEB] p-4 text-[#92400E] sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-base font-bold">
                    Terdeteksi wajah mirip dengan warga lain: {warga.duplicate_face_match.nama}{" "}
                    <span className="font-mono text-sm">
                      (NIK: {warga.duplicate_face_match.nik})
                    </span>
                  </p>
                  <p className="text-sm">
                    Skor kemiripan:{" "}
                    <span className="font-mono font-bold">
                      {(warga.duplicate_face_match.similarity * 100).toFixed(1)}%
                    </span>{" "}
                    — waspadai potensi 1 orang memakai 2 KTP.
                  </p>
                </div>
                {warga.duplicate_face_match.foto_wajah_url && (
                  <button
                    type="button"
                    onClick={() =>
                      setLightboxImg({
                        src: warga.duplicate_face_match!.foto_wajah_url!,
                        title: `Wajah Mirip: ${warga.duplicate_face_match!.nama}`,
                      })
                    }
                    className="min-h-[44px] shrink-0 rounded-lg border border-[#F59E0B] bg-white px-3 text-sm font-semibold text-[#92400E]"
                  >
                    Lihat Foto
                  </button>
                )}
              </div>
            )}

            {warga.golden_ticket && (
              <div
                role="status"
                className="flex flex-col gap-3 rounded-[12px] border-[3px] border-[#111111] bg-[#FFC700] p-4 text-[#111111] shadow-[4px_4px_0_#111111] sm:flex-row sm:items-center"
              >
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border-[3px] border-[#111111] bg-white">
                  <svg
                    className="h-7 w-7 text-[#111111]"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <path d="M12 2l2.9 6.26L22 9.27l-5 4.87L18.18 22 12 18.56 5.82 22 7 14.14l-5-4.87 7.1-1.01L12 2z" />
                  </svg>
                </div>
                <div>
                  <p className="font-display text-xl font-extrabold uppercase tracking-tight">
                    DAPAT GOLDEN TICKET
                  </p>
                  <p className="text-sm font-bold text-[#111111]/85">
                    {warga.golden_ticket_by ? `Ditandai oleh @${warga.golden_ticket_by}` : "Terdaftar sebagai penerima Golden Ticket"}
                    {warga.golden_ticket_at
                      ? ` · ${formatTanggalIndo(warga.golden_ticket_at)}`
                      : ""}
                  </p>
                </div>
              </div>
            )}

            {verifyResult && (
              <div
                className={`rounded-lg border-2 p-4 text-base font-bold ${
                  verifyResult.matched
                    ? "border-[#111111] bg-[#ECFDF5] text-[#065F46]"
                    : "border-[#111111] bg-[#FEF2F2] text-[#991B1B]"
                }`}
              >
                {verifyResult.matched
                  ? `Wajah Cocok (${(verifyResult.similarity * 100).toFixed(1)}%)`
                  : `Wajah Berbeda! Hati-hati penggunaan QR/KTP orang lain (${(verifyResult.similarity * 100).toFixed(1)}%)`}
              </div>
            )}

            <div className="flex flex-col gap-5 sm:flex-row">
              <div className="flex flex-col gap-3 sm:w-48 sm:shrink-0">
                {warga.face_photo ? (
                  <button
                    type="button"
                    onClick={() =>
                      setLightboxImg({ src: warga.face_photo!, title: `Foto Wajah — ${warga.nama}` })
                    }
                    className="group overflow-hidden rounded-[10px] border-[2px] border-[#111111] bg-white text-left"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={warga.face_photo}
                      alt={`Foto wajah ${warga.nama}`}
                      className="h-44 w-full object-cover"
                    />
                    <span className="block bg-[#F1F5F9] px-2 py-1 text-center text-xs font-medium text-[#475569]">
                      Klik perbesar Wajah
                    </span>
                  </button>
                ) : (
                  <div className="flex h-44 w-full items-center justify-center rounded-[10px] border-[2px] border-[#111111] bg-[#F1F5F9] text-sm text-[#64748B]">
                    Tidak ada foto wajah
                  </div>
                )}

                {warga.ktp_photo && (
                  <button
                    type="button"
                    onClick={() =>
                      setLightboxImg({ src: warga.ktp_photo!, title: `Foto KTP — ${warga.nama}` })
                    }
                    className="overflow-hidden rounded-[10px] border-[2px] border-[#111111] bg-white text-left"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={warga.ktp_photo}
                      alt={`Foto KTP ${warga.nama}`}
                      className="h-28 w-full object-cover"
                    />
                    <span className="block bg-[#F1F5F9] px-2 py-1 text-center text-xs font-medium text-[#475569]">
                      Klik perbesar KTP
                    </span>
                  </button>
                )}

                {warga.kind === "anak" ? (
                  <div className="rounded-[10px] border-[2px] border-[#111111] bg-[#FFF6E0] px-3 py-2 text-center text-xs font-bold text-[#111111]">
                    Verifikasi Visual Manual (cocokkan foto anak secara langsung)
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setVerifyPhoto(null);
                      setVerifyResult(null);
                      setShowVerifyModal(true);
                    }}
                    className="min-h-[48px] w-full rounded-lg bg-[#4D7CFF] px-3 py-2 text-sm font-semibold text-white hover:opacity-90"
                  >
                    Verifikasi Wajah
                  </button>
                )}
              </div>

              <div className="flex-1 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-2xl font-bold text-[#111111]">{warga.nama}</h2>
                      {warga.kind === "anak" && (
                        <span className="inline-flex items-center rounded-full bg-sky-100 px-2.5 py-0.5 text-xs font-bold uppercase text-sky-800">
                          ANAK (3–16 Tahun)
                        </span>
                      )}
                      {warga.quota_number != null && (
                        <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 font-mono text-xs font-bold text-emerald-700 ring-1 ring-emerald-200">
                          {warga.kind === "anak"
                            ? `Anak #${warga.quota_number} / ${quota?.anak_limit ?? 500}`
                            : `Dewasa #${warga.quota_number} / ${quota?.dewasa_limit ?? 500}`}
                        </span>
                      )}
                    </div>
                    {warga.kind !== "anak" && warga.nik && (
                      <p className="font-mono text-base font-semibold text-[#111111]">{warga.nik}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {warga.qr_token && (
                      <button
                        type="button"
                        onClick={() => void downloadQrPng(warga.qr_token!, warga.nama)}
                        className="min-h-[44px] rounded-[10px] border-[2px] border-[#111111] bg-white px-3.5 py-1.5 text-sm font-semibold text-[#111111] hover:bg-[#EFF6FF]"
                      >
                        Download QR (PNG)
                      </button>
                    )}
                    {warga.is_banned && (
                      <span className="inline-flex items-center rounded-lg bg-[#FF4D4D] px-3 py-1 text-sm font-bold text-white">
                        DIBLOKIR / BAN
                      </span>
                    )}
                  </div>
                </div>

                {warga.kind === "anak" ? (
                  <div className="grid grid-cols-1 gap-2 text-base sm:grid-cols-2">
                    <InfoRow label="Kategori" value="Anak (Tanpa KTP / NIK)" />
                    <InfoRow
                      label="Usia"
                      value={
                        (warga.age_years ?? warga.usia) != null
                          ? `${warga.age_years ?? warga.usia} tahun`
                          : "-"
                      }
                    />
                    <InfoRow
                      label="Orang Tua / Wali"
                      value={warga.guardian_name?.trim() || "Tidak diisi"}
                    />
                    {warga.created_at && (
                      <InfoRow
                        label="Tanggal Daftar"
                        value={`${formatTanggalIndo(warga.created_at)} WIB`}
                      />
                    )}
                    <InfoRow
                      label="Status Verifikasi"
                      value="Visual Manual (tanpa deteksi wajah)"
                    />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2 text-base sm:grid-cols-2">
                    <InfoRow
                      label="TTL"
                      value={[bio.tempat_lahir, bio.tanggal_lahir].filter(Boolean).join(", ") || "-"}
                    />
                    <InfoRow label="Jenis Kelamin" value={bio.jenis_kelamin || "-"} />
                    <InfoRow label="Alamat" value={bio.alamat || "-"} />
                    <InfoRow label="RT / RW" value={bio.rt_rw || "-"} mono />
                    <InfoRow label="Kel / Desa" value={bio.kel_desa || "-"} />
                    <InfoRow label="Kecamatan" value={bio.kecamatan || "-"} />
                    <InfoRow label="Agama" value={bio.agama || "-"} />
                    <InfoRow label="Status" value={bio.status_perkawinan || "-"} />
                    <InfoRow label="Pekerjaan" value={bio.pekerjaan || "-"} />
                  </div>
                )}
              </div>
            </div>

            <div className="border-t border-[#111111] pt-5">
              <label htmlFor="catatan" className="block text-base font-medium text-[#111111]">
                Catatan / Alasan (opsional)
              </label>
              <input
                id="catatan"
                type="text"
                value={catatan}
                onChange={(e) => setCatatan(e.target.value)}
                placeholder="Contoh: Bertamu ke rumah blok A"
                className="mt-1.5 min-h-[48px] w-full rounded-[10px] border-[2px] border-[#111111] bg-white px-4 py-2.5 text-base text-[#111111] placeholder-[#94A3B8] focus:border-[#111111] focus:outline-none"
              />

              <label
                htmlFor="nomor_undian"
                className="mt-4 block text-base font-medium text-[#111111]"
              >
                Nomor Undian (opsional — otomatis jika dikosongkan)
              </label>
              <input
                id="nomor_undian"
                type="text"
                value={nomorUndian}
                onChange={(e) => setNomorUndian(e.target.value)}
                placeholder="Kosongkan untuk otomatis (D-0001 / A-0001) atau ketik manual"
                className="mt-1.5 min-h-[48px] w-full rounded-[10px] border-[2px] border-[#111111] bg-white px-4 py-2.5 font-mono text-base text-[#111111] placeholder-[#94A3B8] focus:border-[#111111] focus:outline-none"
              />

              {isCheckedInToday && !banMatch && (
                <div
                  role="alert"
                  className="mt-3 rounded-[10px] border-[3px] border-[#111111] bg-[#FFC700] px-4 py-3 text-base font-extrabold text-[#111111]"
                >
                  Sudah check-in hari ini
                  {lastCheckinTodayAt ? ` pukul ${formatJamWib(lastCheckinTodayAt)} WIB` : ""} —
                  check-in ulang setelah 00.00 WIB.
                </div>
              )}

              {errorMsg && (
                <div
                  role="alert"
                  className="mt-3 rounded-lg border-2 border-[#111111] bg-[#FEF2F2] px-4 py-3 text-base font-medium text-[#991B1B]"
                >
                  {errorMsg}
                </div>
              )}

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                <button
                  type="button"
                  disabled={busy || isCheckinLocked}
                  onClick={() => void handleAction("diterima")}
                  className="min-h-[56px] rounded-lg bg-[#2FD27A] px-4 py-3 text-base font-semibold text-[#111111] hover:opacity-90 disabled:cursor-not-allowed disabled:bg-[#E2E8F0] disabled:text-[#64748B]"
                >
                  {banMatch
                    ? "Check-in Dikunci"
                    : isCheckedInToday
                      ? "Sudah Check-in Hari Ini"
                      : "Check-In"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleAction("ditolak")}
                  className="min-h-[56px] rounded-lg border-2 border-[#111111] bg-white px-4 py-3 text-base font-semibold text-[#B91C1C] hover:bg-[#FEF2F2] disabled:opacity-50"
                >
                  Tolak
                </button>
                {!warga.is_banned ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setBanReasonInput("");
                      setShowBanFormModal(true);
                    }}
                    className="min-h-[56px] rounded-lg bg-[#FF4D4D] px-4 py-3 text-base font-semibold text-white hover:bg-[#B91C1C] disabled:opacity-50"
                  >
                    Ban Warga
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleUnban(warga.id)}
                    className="min-h-[56px] rounded-lg border-2 border-[#475569] bg-white px-4 py-3 text-base font-semibold text-[#111111] hover:bg-[#F1F5F9] disabled:opacity-50"
                  >
                    Cabut Ban (Unban)
                  </button>
                )}
              </div>
            </div>

            <div className="border-t border-[#111111] pt-5">
              <div className="flex flex-wrap items-center gap-3">
                <h3 className="text-lg font-semibold text-[#111111]">
                  Statistik & Riwayat Kunjungan
                </h3>
                <span className="rounded-lg border border-[#6EE7B7] bg-[#ECFDF5] px-3 py-1 text-sm font-semibold text-[#065F46]">
                  Total Masuk: {warga.total_kunjungan}x
                </span>
                {warga.total_ditolak > 0 && (
                  <span className="rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] px-3 py-1 text-sm font-semibold text-[#991B1B]">
                    Ditolak: {warga.total_ditolak}x
                  </span>
                )}
              </div>

              {warga.riwayat_kunjungan.length === 0 ? (
                <p className="mt-3 text-base text-[#475569]">
                  Belum ada riwayat kunjungan sebelumnya.
                </p>
              ) : (
                <ul className="mt-4 divide-y divide-[#111111]/30 rounded-[10px] border-[2px] border-[#111111]">
                  {warga.riwayat_kunjungan.map((item) => (
                    <li
                      key={item.id}
                      className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div>
                        <p className="text-base font-medium text-[#111111]">
                          {formatTanggalIndo(item.waktu_masuk)}
                        </p>
                        <p className="text-sm font-medium text-[#475569]">
                          Petugas: <span className="font-semibold text-[#111111]">{item.petugas_nama || "-"}</span>
                        </p>
                        {item.nomor_undian && (
                          <p className="font-mono text-sm font-semibold text-[#111111]">
                            No. Undian: {item.nomor_undian}
                          </p>
                        )}
                        {item.catatan && (
                          <p className="text-sm text-[#475569]">Catatan: {item.catatan}</p>
                        )}
                      </div>
                      <span
                        className={`inline-flex w-fit rounded-lg px-3 py-1 text-sm font-semibold ${
                          item.status === "diterima"
                            ? "bg-[#ECFDF5] text-[#065F46]"
                            : "bg-[#FEF2F2] text-[#991B1B]"
                        }`}
                      >
                        {item.status === "diterima" ? "Diizinkan" : "Ditolak"}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        )}
        </div>
      </div>

      {/* Big Red Ban Warning Modal */}
      {showBanPopup && warga && banMatch && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#111111]/75 p-4"
        >
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border-4 border-[#111111] bg-white p-6">
            <p className="text-sm font-bold uppercase tracking-wider text-[#B91C1C]">
              Peringatan Keamanan Gerbang
            </p>
            <h2 className="mt-1 text-2xl font-bold text-[#991B1B]">
              {banMatch.matched_by === "face"
                ? "DITOLAK — WAJAH TERDETEKSI MIRIP WARGA DI-BAN"
                : "DITOLAK — WARGA SEDANG DI-BAN (NIK Terdaftar)"}
            </h2>

            {banMatch.similarity !== null && (
              <p className="mt-2 inline-block rounded-lg bg-[#FEF2F2] px-3 py-1 font-mono text-base font-bold text-[#991B1B]">
                Skor Kemiripan Wajah: {(banMatch.similarity * 100).toFixed(1)}%
              </p>
            )}

            <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded-[10px] border-[2px] border-[#111111] bg-[#FFF6E0] p-3">
                <p className="mb-2 text-sm font-semibold text-[#475569]">Foto Saat Ini</p>
                {warga.face_photo ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={warga.face_photo}
                    alt="Foto wajah baru"
                    className="h-48 w-full rounded object-cover"
                  />
                ) : (
                  <div className="flex h-48 items-center justify-center text-sm text-[#64748B]">
                    Tidak ada foto
                  </div>
                )}
                <p className="mt-2 text-base font-bold text-[#111111]">{warga.nama}</p>
                <p className="font-mono text-sm text-[#475569]">{warga.nik}</p>
              </div>

              <div className="rounded-lg border-2 border-[#111111] bg-[#FEF2F2] p-3">
                <p className="mb-2 text-sm font-semibold text-[#991B1B]">Foto Warga Asli Di-ban</p>
                {banMatch.matched_warga.face_photo ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={banMatch.matched_warga.face_photo}
                    alt="Foto warga di-ban"
                    className="h-48 w-full rounded object-cover"
                  />
                ) : (
                  <div className="flex h-48 items-center justify-center text-sm text-[#991B1B]">
                    Tidak ada foto
                  </div>
                )}
                <p className="mt-2 text-base font-bold text-[#991B1B]">
                  {banMatch.matched_warga.nama}
                </p>
                <p className="font-mono text-sm text-[#991B1B]">{banMatch.matched_warga.nik}</p>
              </div>
            </div>

            <div className="mt-4 rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] p-4">
              <p className="text-sm font-semibold text-[#991B1B]">Alasan Ban:</p>
              <p className="mt-1 text-base font-bold text-[#7F1D1D]">
                {banMatch.matched_warga.ban_reason || "-"}
              </p>
            </div>

            <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-between">
              <button
                type="button"
                onClick={() => void handleUnban(banMatch.matched_warga.id)}
                className="min-h-[48px] rounded-[10px] border-[2px] border-[#111111] bg-white px-5 py-2.5 text-base font-semibold text-[#111111] hover:bg-[#F1F5F9]"
              >
                Cabut Ban (Unban)
              </button>
              <button
                type="button"
                onClick={() => setShowBanPopup(false)}
                className="min-h-[48px] rounded-lg bg-[#FF4D4D] px-6 py-2.5 text-base font-semibold text-white hover:bg-[#B91C1C]"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Lightbox Fullscreen Preview Modal */}
      {lightboxImg && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxImg(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#111111]/90 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-4xl space-y-3 rounded-xl bg-white p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-base font-bold text-[#111111]">{lightboxImg.title}</p>
              <button
                type="button"
                onClick={() => setLightboxImg(null)}
                className="min-h-[44px] rounded-[10px] border-[2px] border-[#111111] px-4 text-sm font-semibold text-[#111111]"
              >
                Tutup
              </button>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={lightboxImg.src}
              alt={lightboxImg.title}
              className="max-h-[75vh] w-full rounded-lg object-contain"
            />
          </div>
        </div>
      )}

      {/* Verifikasi Wajah Modal (Rear Camera) */}
      {showVerifyModal && warga && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#111111]/70 p-4"
        >
          <div className="max-h-[90vh] w-full max-w-lg space-y-4 overflow-y-auto rounded-[12px] border-[3px] border-[#111111] shadow-[4px_4px_0_#111111] bg-white p-6">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xl font-bold text-[#111111]">Verifikasi Wajah Langsung</h2>
              <button
                type="button"
                onClick={() => setShowVerifyModal(false)}
                className="min-h-[40px] rounded-[10px] border-[2px] border-[#111111] px-3 text-sm font-semibold text-[#111111]"
              >
                Tutup
              </button>
            </div>

            <LiveFaceCamera
              label="Foto Wajah di Depan Petugas"
              value={verifyPhoto}
              onChange={(url) => {
                setVerifyPhoto(url);
                setVerifyResult(null);
              }}
              defaultFacing="environment"
              requireLiveness={false}
            />

            {warga.golden_ticket && (
              <div
                role="status"
                className="flex flex-col gap-3 rounded-[12px] border-[3px] border-[#111111] bg-[#FFC700] p-4 text-[#111111] shadow-[4px_4px_0_#111111] sm:flex-row sm:items-center"
              >
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border-[3px] border-[#111111] bg-white">
                  <svg
                    className="h-7 w-7 text-[#111111]"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <path d="M12 2l2.9 6.26L22 9.27l-5 4.87L18.18 22 12 18.56 5.82 22 7 14.14l-5-4.87 7.1-1.01L12 2z" />
                  </svg>
                </div>
                <div>
                  <p className="font-display text-xl font-extrabold uppercase tracking-tight">
                    DAPAT GOLDEN TICKET
                  </p>
                  <p className="text-sm font-bold text-[#111111]/85">
                    {warga.golden_ticket_by ? `Ditandai oleh @${warga.golden_ticket_by}` : "Terdaftar sebagai penerima Golden Ticket"}
                    {warga.golden_ticket_at
                      ? ` · ${formatTanggalIndo(warga.golden_ticket_at)}`
                      : ""}
                  </p>
                </div>
              </div>
            )}

            {verifyResult && (
              <div
                className={`rounded-lg border-2 p-4 text-base font-bold ${
                  verifyResult.matched
                    ? "border-[#111111] bg-[#ECFDF5] text-[#065F46]"
                    : "border-[#111111] bg-[#FEF2F2] text-[#991B1B]"
                }`}
              >
                {verifyResult.matched
                  ? `Wajah Cocok (${(verifyResult.similarity * 100).toFixed(1)}%)`
                  : `Wajah Berbeda! Hati-hati penggunaan QR/KTP orang lain (${(verifyResult.similarity * 100).toFixed(1)}%)`}
              </div>
            )}

            <button
              type="button"
              disabled={!verifyPhoto || verifyBusy}
              onClick={() => void handleVerifyFaceSubmit()}
              className="min-h-[52px] w-full rounded-lg bg-[#2FD27A] px-5 py-3 text-base font-semibold text-[#111111] hover:opacity-90 disabled:bg-[#E2E8F0] disabled:text-[#64748B]"
            >
              {verifyBusy ? "Membandingkan Wajah..." : "Cocokkan Wajah Sekarang"}
            </button>
          </div>
        </div>
      )}

      {/* Ban Reason Form Modal */}
      {showBanFormModal && warga && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#111111]/60 p-4"
        >
          <form
            onSubmit={handleConfirmBan}
            className="w-full max-w-md rounded-[12px] border-[3px] border-[#111111] shadow-[4px_4px_0_#111111] bg-white p-6"
          >
            <h2 className="text-xl font-bold text-[#111111]">Ban Warga</h2>
            <p className="mt-1 text-base text-[#475569]">
              Warga: <span className="font-semibold text-[#111111]">{warga.nama}</span>
            </p>
            <div className="mt-4">
              <label htmlFor="ban-reason" className="block text-base font-medium text-[#111111]">
                Alasan Ban <span className="text-[#B91C1C]">*</span>
              </label>
              <textarea
                id="ban-reason"
                required
                rows={3}
                value={banReasonInput}
                onChange={(e) => setBanReasonInput(e.target.value)}
                placeholder="Contoh: Rusuh / membuat keributan"
                className="mt-1.5 w-full rounded-[10px] border-[2px] border-[#111111] bg-white px-3.5 py-2.5 text-base text-[#111111] focus:border-[#111111] focus:outline-none"
              />
            </div>
            <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => setShowBanFormModal(false)}
                className="min-h-[48px] rounded-[10px] border-[2px] border-[#111111] bg-white px-5 py-2.5 text-base font-medium text-[#111111] hover:bg-[#F1F5F9]"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={busy}
                className="min-h-[48px] rounded-lg bg-[#FF4D4D] px-5 py-2.5 text-base font-semibold text-white hover:bg-[#B91C1C]"
              >
                Konfirmasi Ban
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}

function InfoRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <span className="text-sm text-[#64748B]">{label}: </span>
      <span className={`font-medium text-[#111111] ${mono ? "font-mono" : ""}`}>{value}</span>
    </div>
  );
}

export default function PetugasDashboardPage() {
  return (
    <Suspense
      fallback={
        <main className="min-h-screen overflow-x-hidden bg-[#FFF6E0] px-4 py-12 text-center text-base text-[#475569]">
          Memuat dashboard petugas...
        </main>
      }
    >
      <PetugasDashboardContent />
    </Suspense>
  );
}
