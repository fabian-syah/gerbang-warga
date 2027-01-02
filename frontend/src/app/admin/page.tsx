"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  adminBanWarga,
  adminBulkDeleteWarga,
  adminCacheLocationLabels,
  adminCreatePetugas,
  adminDeleteLog,
  adminDeletePetugas,
  adminDeleteUndianWinner,
  adminDeleteWarga,
  adminDrawUndian,
  adminGetGolden,
  adminGetLocationAnalytics,
  adminGetUndian,
  adminGetWargaDetail,
  adminListAuditLogs,
  adminListBans,
  adminListLogs,
  adminListPetugas,
  adminListWarga,
  adminResetUndian,
  adminSetGoldenTicket,
  adminUnbanWarga,
  adminUpdatePetugas,
  adminUpdateWarga,
  clearPetugasToken,
  getAdminStats,
  getPetugasMe,
  getPetugasToken,
  petugasLogout,
} from "@/lib/api";
import { QuotaWidget } from "@/components/QuotaWidget";
import { useQuotaStatus } from "@/hooks/useQuotaStatus";
import { useRealtimeEvents } from "@/hooks/useRealtimeEvents";
import { downloadQrPng } from "@/lib/qr";
import type {
  AdminBanItem,
  AdminGoldenOverview,
  AdminLogItem,
  AdminPetugasItem,
  AdminStats,
  AdminUndianResponse,
  AdminWargaItem,
  AuditLogItem,
  LocationAnalyticsResponse,
  PetugasSession,
  UndianPemenangItem,
} from "@/types/ocr";

type Tab =
  | "ringkasan"
  | "warga"
  | "petugas"
  | "bans"
  | "logs"
  | "undian"
  | "golden"
  | "lokasi"
  | "audit";

function formatTanggalIndo(iso: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("id-ID", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function AdminDashboardPage() {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [session, setSession] = useState<PetugasSession | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [tab, setTab] = useState<Tab>("ringkasan");

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [stats, setStats] = useState<AdminStats | null>(null);
  const [wargaItems, setWargaItems] = useState<AdminWargaItem[]>([]);
  const [wargaQuery, setWargaQuery] = useState("");
  const [wargaBanFilter, setWargaBanFilter] = useState<"all" | "banned" | "active">("all");
  const [wargaKindFilter, setWargaKindFilter] = useState<"all" | "dewasa" | "anak">("all");
  const [wargaGoldenFilter, setWargaGoldenFilter] = useState<"all" | "golden" | "regular">("all");
  const [wargaPage, setWargaPage] = useState(1);
  const [wargaLimit, setWargaLimit] = useState(20);
  const [wargaTotal, setWargaTotal] = useState(0);
  const [wargaTotalPages, setWargaTotalPages] = useState(1);
  const [goldenDrafts, setGoldenDrafts] = useState<Record<string, boolean>>({});
  const [petugasItems, setPetugasItems] = useState<AdminPetugasItem[]>([]);
  const [banItems, setBanItems] = useState<AdminBanItem[]>([]);
  const [logItems, setLogItems] = useState<AdminLogItem[]>([]);
  const [auditItems, setAuditItems] = useState<AuditLogItem[]>([]);
  const [locationData, setLocationData] = useState<LocationAnalyticsResponse | null>(null);
  const [locationSort, setLocationSort] = useState<"ramai" | "terdekat" | "terjauh">("ramai");
  const [resolvingLocations, setResolvingLocations] = useState(false);
  const [resolveProgress, setResolveProgress] = useState<string>("");
  const [logStatus, setLogStatus] = useState("");
  const [logDate, setLogDate] = useState("");

  // Undian state
  const [undianData, setUndianData] = useState<AdminUndianResponse | null>(null);
  const [undianSearch, setUndianSearch] = useState("");
  const [hadiahInput, setHadiahInput] = useState("");
  const [drawing, setDrawing] = useState(false);
  const [drawPreview, setDrawPreview] = useState<{ nomor_undian: string; nama: string } | null>(null);
  const [lastWinner, setLastWinner] = useState<UndianPemenangItem | null>(null);
  const rollIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Golden ticket checklist state
  const [goldenData, setGoldenData] = useState<AdminGoldenOverview | null>(null);

  // Modals
  const [petugasModal, setPetugasModal] = useState<{
    mode: "create" | "edit";
    id?: string;
    username: string;
    nama: string;
    role: "petugas" | "admin" | "booth";
    booth_name: string;
    password: string;
  } | null>(null);

  const [wargaEditModal, setWargaEditModal] = useState<{
    id: string;
    nik: string;
    nama: string;
    alamat: string;
    rt_rw: string;
    kel_desa: string;
    kecamatan: string;
    pekerjaan: string;
    golden_ticket: boolean;
    initial_golden_ticket: boolean;
  } | null>(null);

  const [banModal, setBanModal] = useState<{ id: string; nama: string; reason: string } | null>(
    null
  );

  const [selectedWargaIds, setSelectedWargaIds] = useState<string[]>([]);
  const [bulkDeleteBusy, setBulkDeleteBusy] = useState(false);
  const [showBulkDeleteModal, setShowBulkDeleteModal] = useState(false);

  const allVisibleSelected =
    wargaItems.length > 0 && wargaItems.every((item) => selectedWargaIds.includes(item.id));

  function toggleSelectAllVisible() {
    if (allVisibleSelected) {
      const visibleSet = new Set(wargaItems.map((i) => i.id));
      setSelectedWargaIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      setSelectedWargaIds((prev) => {
        const merged = new Set(prev);
        for (const item of wargaItems) merged.add(item.id);
        return Array.from(merged);
      });
    }
  }

  function toggleSelectWarga(id: string) {
    setSelectedWargaIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  async function handleConfirmBulkDelete() {
    if (!token || selectedWargaIds.length === 0 || bulkDeleteBusy) return;
    setBulkDeleteBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await adminBulkDeleteWarga(selectedWargaIds);
      setShowBulkDeleteModal(false);
      setSelectedWargaIds([]);
      await loadTabData("warga", token);
      void refreshQuota();
      setSuccessMsg(`${res.deleted} data warga berhasil dihapus.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Gagal menghapus data warga terpilih.");
    } finally {
      setBulkDeleteBusy(false);
    }
  }

  const [wargaDetailModal, setWargaDetailModal] = useState<AdminWargaItem | null>(null);
  const [detailPhotos, setDetailPhotos] = useState<{
    loading: boolean;
    face_photo: string | null;
    thumbnail_url: string | null;
    ktp_photo: string | null;
    kia_photo: string | null;
  }>({ loading: false, face_photo: null, thumbnail_url: null, ktp_photo: null, kia_photo: null });
  const [lightboxImg, setLightboxImg] = useState<{ src: string; title: string } | null>(null);

  function openWargaDetail(w: AdminWargaItem) {
    setWargaDetailModal(w);
    setDetailPhotos({
      loading: true,
      face_photo: null,
      thumbnail_url: null,
      ktp_photo: null,
      kia_photo: null,
    });
    adminGetWargaDetail(w.id)
      .then((res) => {
        setDetailPhotos({
          loading: false,
          face_photo: res.face_photo,
          thumbnail_url: res.thumbnail_url,
          ktp_photo: res.ktp_photo,
          kia_photo: res.kia_photo,
        });
      })
      .catch(() => {
        setDetailPhotos({
          loading: false,
          face_photo: null,
          thumbnail_url: null,
          ktp_photo: null,
          kia_photo: null,
        });
      });
  }

  useEffect(() => {
    setToken("cookie");
    getPetugasMe()
      .then((me) => {
        if (me.role !== "admin") {
          router.replace("/petugas/login?next=/admin");
          return;
        }
        setSession(me);
      })
      .catch(() => {
        router.replace("/petugas/login?next=/admin");
      })
      .finally(() => setLoadingAuth(false));
  }, [router]);

  const loadTabData = useCallback(
    async (activeTab: Tab, authToken: string) => {
      setErrorMsg(null);
      try {
        if (activeTab === "ringkasan") {
          setStats(await getAdminStats(authToken));
        } else if (activeTab === "warga") {
          const bannedParam =
            wargaBanFilter === "all" ? null : wargaBanFilter === "banned";
          const goldenParam =
            wargaGoldenFilter === "all" ? null : wargaGoldenFilter === "golden";
          const data = await adminListWarga(authToken, {
            q: wargaQuery,
            banned: bannedParam,
            kind: wargaKindFilter,
            golden: goldenParam,
            page: wargaPage,
            limit: wargaLimit,
          });
          setWargaItems(data.items);
          setWargaTotal(data.total);
          setWargaTotalPages(Math.max(1, data.total_pages || Math.ceil(data.total / wargaLimit) || 1));
          setGoldenDrafts(
            Object.fromEntries(data.items.map((item) => [item.id, Boolean(item.golden_ticket)]))
          );
        } else if (activeTab === "petugas") {
          setPetugasItems(await adminListPetugas(authToken));
        } else if (activeTab === "bans") {
          setBanItems(await adminListBans(authToken));
        } else if (activeTab === "logs") {
          setLogItems(
            await adminListLogs(authToken, { status: logStatus, date: logDate })
          );
        } else if (activeTab === "undian") {
          setUndianData(await adminGetUndian(authToken));
        } else if (activeTab === "golden") {
          setGoldenData(await adminGetGolden(authToken));
        } else if (activeTab === "lokasi") {
          setLocationData(await adminGetLocationAnalytics());
        } else if (activeTab === "audit") {
          setAuditItems(await adminListAuditLogs(authToken));
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Gagal memuat data.");
      }
    },
    [
      wargaQuery,
      wargaBanFilter,
      wargaKindFilter,
      wargaGoldenFilter,
      wargaPage,
      wargaLimit,
      logStatus,
      logDate,
    ]
  );

  useEffect(() => {
    if (token && session) {
      void loadTabData(tab, token);
    }
  }, [token, session, tab, loadTabData]);

  useEffect(() => {
    return () => {
      if (rollIntervalRef.current) clearInterval(rollIntervalRef.current);
    };
  }, []);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { quota, refresh: refreshQuota } = useQuotaStatus(15000);

  const handleRealtimeEvent = useCallback(() => {
    if (!token || !session) return;
    void loadTabData(tab, token);
    void refreshQuota();
  }, [token, session, tab, loadTabData, refreshQuota]);

  const { isLive } = useRealtimeEvents(Boolean(session), handleRealtimeEvent);

  async function handleDrawUndian() {
    if (!token || drawing) return;
    const pool = (undianData?.peserta ?? []).filter((p) => !p.sudah_menang && !p.is_banned);
    if (pool.length === 0) {
      setErrorMsg("Tidak ada peserta undian yang tersisa untuk dikocok.");
      return;
    }

    setErrorMsg(null);
    setSuccessMsg(null);
    setLastWinner(null);
    setDrawing(true);

    let idx = 0;
    rollIntervalRef.current = setInterval(() => {
      const pick = pool[Math.floor(Math.random() * pool.length)] || pool[idx % pool.length];
      idx += 1;
      setDrawPreview({ nomor_undian: pick.nomor_undian, nama: pick.nama });
    }, 90);

    try {
      const [winner] = await Promise.all([
        adminDrawUndian(token, hadiahInput.trim() || undefined),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
      if (rollIntervalRef.current) {
        clearInterval(rollIntervalRef.current);
        rollIntervalRef.current = null;
      }
      setDrawPreview({ nomor_undian: winner.nomor_undian, nama: winner.nama });
      setLastWinner(winner);
      setHadiahInput("");
      setSuccessMsg(`Selamat! Pemenang nomor ${winner.nomor_undian} (${winner.nama}).`);
      setUndianData(await adminGetUndian(token));
    } catch (err) {
      if (rollIntervalRef.current) {
        clearInterval(rollIntervalRef.current);
        rollIntervalRef.current = null;
      }
      setDrawPreview(null);
      setErrorMsg(err instanceof Error ? err.message : "Gagal mengocok undian.");
    } finally {
      setDrawing(false);
    }
  }

  async function handleDeleteWinner(id: string) {
    if (!token) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await adminDeleteUndianWinner(token, id);
      if (lastWinner?.id === id) setLastWinner(null);
      setSuccessMsg("Data pemenang berhasil dihapus.");
      setUndianData(await adminGetUndian(token));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Gagal menghapus pemenang.");
    }
  }

  async function handleResetUndian() {
    if (!token) return;
    if (!window.confirm("Reset seluruh daftar pemenang undian? Semua peserta akan bisa dikocok ulang.")) {
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await adminResetUndian(token);
      setLastWinner(null);
      setDrawPreview(null);
      setSuccessMsg(`Berhasil mereset ${res.deleted} pemenang undian.`);
      setUndianData(await adminGetUndian(token));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Gagal mereset pemenang undian.");
    }
  }

  async function handleLogout() {
    if (token) await petugasLogout(token);
    clearPetugasToken();
    router.replace("/petugas/login");
  }

  async function submitPetugasModal(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !petugasModal) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      if (petugasModal.mode === "create") {
        await adminCreatePetugas(token, {
          username: petugasModal.username,
          nama: petugasModal.nama,
          password: petugasModal.password,
          role: petugasModal.role,
          booth_name: petugasModal.role === "booth" ? petugasModal.booth_name.trim() || undefined : undefined,
        });
        setSuccessMsg("Akun petugas berhasil ditambahkan.");
      } else if (petugasModal.id) {
        await adminUpdatePetugas(token, petugasModal.id, {
          username: petugasModal.username.trim() || undefined,
          nama: petugasModal.nama,
          role: petugasModal.role,
          booth_name: petugasModal.role === "booth" ? petugasModal.booth_name.trim() || undefined : undefined,
          password: petugasModal.password.trim() || undefined,
        });
        setSuccessMsg("Akun petugas berhasil diperbarui.");
      }
      setPetugasModal(null);
      await loadTabData("petugas", token);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Gagal menyimpan akun.");
    }
  }

  async function submitWargaEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !wargaEditModal) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await adminUpdateWarga(token, wargaEditModal.id, {
        nik: wargaEditModal.nik,
        nama: wargaEditModal.nama,
        alamat: wargaEditModal.alamat,
        rt_rw: wargaEditModal.rt_rw,
        kel_desa: wargaEditModal.kel_desa,
        kecamatan: wargaEditModal.kecamatan,
        pekerjaan: wargaEditModal.pekerjaan,
      });
      if (wargaEditModal.golden_ticket !== wargaEditModal.initial_golden_ticket) {
        await adminSetGoldenTicket(token, wargaEditModal.id, wargaEditModal.golden_ticket);
      }
      setWargaEditModal(null);
      setSuccessMsg("Data warga berhasil diperbarui.");
      await loadTabData("warga", token);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Gagal memperbarui warga.");
    }
  }

  async function submitBan(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !banModal) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await adminBanWarga(token, banModal.id, banModal.reason);
      setBanModal(null);
      setSuccessMsg("Warga berhasil di-ban.");
      await loadTabData(tab, token);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Gagal mem-ban warga.");
    }
  }

  if (loadingAuth) {
    return (
      <main className="glass-ambient-bg flex min-h-screen items-center justify-center px-4 py-12">
        <div className="rounded-3xl border border-white/70 bg-white/80 px-6 py-4 text-sm font-semibold text-slate-700 shadow-sm backdrop-blur-xl">
          Memuat dashboard admin...
        </div>
      </main>
    );
  }

  if (!session) return null;

  const adminTabs: [Tab, string][] = [
    ["ringkasan", "Ringkasan"],
    ["warga", "Warga"],
    ["petugas", "Petugas"],
    ["bans", "Daftar Ban"],
    ["logs", "Log Kunjungan"],
    ["undian", "Undian"],
    ["golden", "Golden Ticket"],
    ["lokasi", "Analisa Lokasi"],
    ["audit", "Audit Log"],
  ];

  async function handleResolveLocations(forceAll = false) {
    if (!locationData || resolvingLocations) return;
    const sourceClusters = forceAll
      ? locationData.all_clusters ?? locationData.uncached_clusters
      : locationData.uncached_clusters;
    if (forceAll) {
      if (sourceClusters.length === 0) return;
      const confirmed = window.confirm(
        `Perbarui ulang nama wilayah untuk semua ${sourceClusters.length} titik area GPS? Proses memerlukan sekitar ${Math.ceil(sourceClusters.length * 1.1)} detik.`
      );
      if (!confirmed) return;
    }
    const clusters = forceAll ? sourceClusters : sourceClusters.slice(0, 20);
    if (clusters.length === 0) {
      setLocationData(await adminGetLocationAnalytics());
      return;
    }

    const cleanPrefix = (raw: string, pattern: RegExp) => raw.replace(pattern, "").trim();

    setResolvingLocations(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    const updates: { ids: string[]; label: string }[] = [];
    try {
      for (let i = 0; i < clusters.length; i++) {
        const c = clusters[i];
        setResolveProgress(`${i + 1} / ${clusters.length} selesai`);
        try {
          const resp = await fetch(
            `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
              String(c.lat)
            )}&lon=${encodeURIComponent(String(c.lng))}&zoom=16&accept-language=id`,
            { headers: { Accept: "application/json" } }
          );
          if (resp.ok) {
            const json = (await resp.json()) as {
              name?: string;
              address?: {
                road?: string;
                pedestrian?: string;
                neighbourhood?: string;
                hamlet?: string;
                village?: string;
                suburb?: string;
                quarter?: string;
                city_district?: string;
                municipality?: string;
                county?: string;
                town?: string;
                city?: string;
              };
            };
            const a = json.address ?? {};
            const road = (a.road || a.pedestrian || a.neighbourhood || a.hamlet || "").trim();
            const rawKel = (a.village || a.suburb || a.quarter || "").trim();
            const kelClean = cleanPrefix(rawKel, /^(kelurahan|kel\.?|desa)\s+/i);
            const rawKec = (a.city_district || a.municipality || "").trim();
            const kecClean = cleanPrefix(rawKec, /^(kecamatan|kec\.?)\s+/i);
            const cityFallback = (a.city || a.county || a.town || "").trim();

            const parts: string[] = [];
            if (road) parts.push(road);
            if (kelClean) parts.push(`Kel. ${kelClean}`);
            if (kecClean) {
              parts.push(`Kec. ${kecClean}`);
            } else if (cityFallback) {
              parts.push(cityFallback);
            }

            const deduped = parts.filter(
              (p, idx, arr) =>
                Boolean(p) &&
                arr.findIndex((x) => x.toLowerCase() === p.toLowerCase()) === idx
            );
            const label = deduped.join(", ");
            if (label) {
              updates.push({ ids: c.ids, label });
            }
          }
        } catch {
          // ignore individual geocode failure
        }
        // Throttle ~1.1s/request to respect Nominatim policy
        await new Promise((r) => setTimeout(r, 1100));
      }
      if (updates.length > 0) {
        const saved = await adminCacheLocationLabels(updates);
        setSuccessMsg(`${saved.updated} warga berhasil diperbarui nama wilayahnya.`);
      }
      setLocationData(await adminGetLocationAnalytics());
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Gagal memetakan wilayah.");
    } finally {
      setResolvingLocations(false);
      setResolveProgress("");
    }
  }

  const selectTab = (key: Tab) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setTab(key);
    setMobileMenuOpen(false);
  };

  return (
    <main className="glass-ambient-bg min-h-screen overflow-x-hidden px-3 py-4 sm:px-5 sm:py-6">
      {/* Mobile / Tablet Slide-Over Drawer */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Menu navigasi admin"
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
                <p className="font-display text-lg font-bold text-slate-900">Panel Admin</p>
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
              {adminTabs.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => selectTab(key)}
                  className={`flex min-h-[44px] w-full items-center rounded-2xl px-4 text-left text-sm font-semibold transition ${
                    tab === key
                      ? "bg-slate-900 text-white shadow-sm"
                      : "text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  {label}
                </button>
              ))}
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

      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-5 print:m-0 print:max-w-none print:gap-0 lg:flex-row lg:items-start">
        {/* Desktop Floating Sidebar */}
        <aside className="hidden w-72 shrink-0 flex-col gap-4 rounded-3xl border border-white/80 bg-white/80 p-5 shadow-md backdrop-blur-xl print:hidden lg:sticky lg:top-6 lg:flex">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-slate-700">
                Admin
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
              Gerbang Warga
            </h1>
            <p className="truncate text-xs font-medium text-slate-500">{session.nama}</p>
          </div>

          <QuotaWidget quota={quota} compact />

          <nav className="space-y-1">
            {adminTabs.map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => selectTab(key)}
                className={`flex min-h-[42px] w-full items-center rounded-2xl px-3.5 text-left text-sm font-semibold transition ${
                  tab === key
                    ? "bg-slate-900 text-white shadow-sm"
                    : "text-slate-700 hover:bg-slate-100/80"
                }`}
              >
                {label}
              </button>
            ))}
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
          {/* Mobile / Tablet Compact Top Bar */}
          <header className="rounded-3xl border border-white/80 bg-white/80 p-4 shadow-sm backdrop-blur-xl print:hidden lg:hidden">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className="truncate font-display text-lg font-bold text-slate-900">
                    Dashboard Admin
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
                <p className="truncate text-xs text-slate-500">{session.nama}</p>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="min-h-[42px] shrink-0 rounded-2xl bg-slate-900 px-4 text-sm font-semibold text-white"
              >
                Menu
              </button>
            </div>
            <div className="mt-3 flex gap-1.5 overflow-x-auto pb-1">
              {adminTabs.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => selectTab(key)}
                  className={`min-h-[36px] shrink-0 rounded-full px-3 text-xs font-semibold transition ${
                    tab === key
                      ? "bg-slate-900 text-white"
                      : "border border-slate-200 bg-white text-slate-700"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </header>

          {/* Quota Summary Banner on Ringkasan */}
          {tab === "ringkasan" && (
            <div className="lg:hidden">
              <QuotaWidget quota={quota} />
            </div>
          )}

        {errorMsg && (
          <div className="rounded-xl border border-[#FCA5A5] bg-[#FEF2F2] px-5 py-4 text-base font-medium text-[#991B1B] print:hidden">
            {errorMsg}
          </div>
        )}
        {successMsg && (
          <div className="rounded-xl border border-[#6EE7B7] bg-[#ECFDF5] px-5 py-4 text-base font-medium text-[#065F46] print:hidden">
            {successMsg}
          </div>
        )}

        {/* TAB 1: RINGKASAN */}
        {tab === "ringkasan" && (
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <StatCard label="Total Warga" value={stats?.total_warga ?? 0} />
            <StatCard label="Warga Dewasa (KTP)" value={stats?.total_dewasa ?? 0} />
            <StatCard label="Warga Anak" value={stats?.total_anak ?? 0} />
            <StatCard label="Kunjungan Hari Ini" value={stats?.kunjungan_hari_ini ?? 0} />
            <StatCard label="Total Warga Di-ban" value={stats?.total_banned ?? 0} danger />
            <StatCard label="Total Petugas" value={stats?.total_petugas ?? 0} />
          </section>
        )}

        {/* TAB 2: WARGA */}
        {tab === "warga" && (
          <section className="space-y-4 rounded-[12px] border-[3px] border-[#111111] shadow-[4px_4px_0_#111111] bg-white p-5 sm:p-6">
            <div className="flex flex-col gap-3 sm:flex-row">
              <input
                type="text"
                value={wargaQuery}
                onChange={(e) => {
                  setWargaQuery(e.target.value);
                  setWargaPage(1);
                }}
                placeholder="Cari Nama atau NIK..."
                className="min-h-[48px] flex-1 rounded-[10px] border-[2px] border-[#111111] bg-white px-4 py-2 text-base text-[#111111]"
              />
              <select
                value={wargaKindFilter}
                onChange={(e) => {
                  setWargaKindFilter(e.target.value as "all" | "dewasa" | "anak");
                  setWargaPage(1);
                }}
                className="min-h-[48px] rounded-[10px] border-[2px] border-[#111111] bg-white px-4 py-2 text-base text-[#111111]"
              >
                <option value="all">Semua Kategori</option>
                <option value="dewasa">Dewasa (KTP)</option>
                <option value="anak">Anak</option>
              </select>
              <select
                value={wargaBanFilter}
                onChange={(e) => {
                  setWargaBanFilter(e.target.value as "all" | "banned" | "active");
                  setWargaPage(1);
                }}
                className="min-h-[48px] rounded-[10px] border-[2px] border-[#111111] bg-white px-4 py-2 text-base text-[#111111]"
              >
                <option value="all">Semua Status</option>
                <option value="active">Aktif</option>
                <option value="banned">Di-ban</option>
              </select>
              <select
                value={wargaGoldenFilter}
                onChange={(e) => {
                  setWargaGoldenFilter(e.target.value as "all" | "golden" | "regular");
                  setWargaPage(1);
                }}
                className="min-h-[48px] rounded-[10px] border-[2px] border-[#111111] bg-white px-4 py-2 text-base text-[#111111]"
              >
                <option value="all">Semua Tiket</option>
                <option value="golden">Golden Ticket</option>
                <option value="regular">Bukan Golden</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border-[2px] border-[#111111] bg-white px-4 py-2.5">
              <label className="inline-flex cursor-pointer items-center gap-2.5 text-sm font-bold text-[#111111]">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={toggleSelectAllVisible}
                  disabled={wargaItems.length === 0}
                  className="h-4 w-4 accent-[#111111]"
                />
                Select All ({wargaItems.length} tampil)
              </label>

              {selectedWargaIds.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-[#FFC700] px-3 py-1 text-xs font-extrabold text-[#111111]">
                    {selectedWargaIds.length} warga dipilih
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedWargaIds([])}
                    className="min-h-[38px] rounded-[10px] border-[2px] border-[#111111] bg-white px-3 text-xs font-bold text-[#111111]"
                  >
                    Batal Pilih
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowBulkDeleteModal(true)}
                    className="min-h-[38px] rounded-[10px] border-[2px] border-[#111111] bg-[#FF4D4D] px-3 text-xs font-bold text-white"
                  >
                    Hapus Terpilih
                  </button>
                </div>
              )}
            </div>

            <div className="space-y-3">
              {wargaItems.length === 0 ? (
                <p className="py-6 text-center text-base text-[#475569]">Tidak ada data warga.</p>
              ) : (
                wargaItems.map((w) => (
                  <div
                    key={w.id}
                    className={`flex flex-col gap-3 rounded-[10px] border-[2px] border-[#111111] p-4 lg:flex-row lg:items-center lg:justify-between ${
                      selectedWargaIds.includes(w.id) ? "bg-[#FEF08A]" : "bg-[#FFF6E0]"
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <input
                        type="checkbox"
                        checked={selectedWargaIds.includes(w.id)}
                        onChange={() => toggleSelectWarga(w.id)}
                        aria-label={`Pilih ${w.nama}`}
                        className="mt-1.5 h-5 w-5 shrink-0 cursor-pointer accent-[#111111]"
                      />
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-lg font-bold text-[#111111]">{w.nama}</p>
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-xs font-bold uppercase ${
                              w.kind === "anak"
                                ? "bg-sky-100 text-sky-800"
                                : "bg-slate-200 text-slate-800"
                            }`}
                          >
                            {w.kind === "anak" ? `Anak${w.age_years ? ` (${w.age_years} th)` : ""}` : "Dewasa"}
                          </span>
                          {w.quota_number != null && (
                            <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 font-mono text-xs font-bold text-emerald-700 ring-1 ring-emerald-200">
                              {w.kind === "anak"
                                ? `Anak #${w.quota_number} / ${quota?.anak_limit ?? 1000}`
                                : `Dewasa #${w.quota_number} / ${quota?.dewasa_limit ?? 1000}`}
                            </span>
                          )}
                          {w.qr_expired && (
                            <span className="rounded bg-rose-100 px-2 py-0.5 text-xs font-bold text-rose-800">
                              QR EXPIRED
                            </span>
                          )}
                          {w.is_banned && (
                            <span className="rounded bg-[#FF4D4D] px-2 py-0.5 text-xs font-bold text-white">
                              DI-BAN
                            </span>
                          )}
                        </div>
                        <p className="font-mono text-base text-[#475569]">
                          {w.nik || (w.kind === "anak" ? "Tanpa NIK (Anak)" : "-")}
                        </p>
                        {w.reg_latitude != null && w.reg_longitude != null && (
                          <p className="mt-0.5 text-xs font-semibold text-slate-700">
                            Lokasi:{" "}
                            <a
                              href={`https://www.google.com/maps?q=${w.reg_latitude},${w.reg_longitude}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-blue-700 underline hover:text-blue-900"
                            >
                              {w.reg_location_label ||
                                `${w.reg_latitude.toFixed(5)}, ${w.reg_longitude.toFixed(5)}`}
                            </a>
                          </p>
                        )}
                        {w.qr_expires_at && (
                          <p className="text-xs font-medium text-slate-600">
                            QR s.d. {formatTanggalIndo(w.qr_expires_at)} WIB
                          </p>
                        )}
                        {w.is_banned && w.ban_reason && (
                          <p className="text-sm text-[#991B1B]">Alasan: {w.ban_reason}</p>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => openWargaDetail(w)}
                        className="min-h-[44px] rounded-[10px] border-[2px] border-[#111111] bg-[#4D7CFF] px-3 text-sm font-bold text-white"
                      >
                        Detail
                      </button>
                      {w.qr_token && (
                        <button
                          type="button"
                          onClick={() => void downloadQrPng(w.qr_token!, w.nama)}
                          className="min-h-[44px] rounded-[10px] border-[2px] border-[#111111] bg-white px-3 text-sm font-semibold text-[#111111]"
                        >
                          Download QR
                        </button>
                      )}
                      <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border-2 border-[#111111] bg-[#FFC700] px-3 text-sm font-bold text-[#111111]">
                        <input
                          type="checkbox"
                          checked={goldenDrafts[w.id] ?? Boolean(w.golden_ticket)}
                          onChange={(e) =>
                            setGoldenDrafts((prev) => ({ ...prev, [w.id]: e.target.checked }))
                          }
                          className="h-4 w-4 accent-[#111111]"
                        />
                        Golden Ticket
                      </label>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!token) return;
                          const nextVal = goldenDrafts[w.id] ?? Boolean(w.golden_ticket);
                          try {
                            await adminSetGoldenTicket(token, w.id, nextVal);
                            setSuccessMsg(
                              nextVal
                                ? `Golden Ticket disimpan untuk ${w.nama}.`
                                : `Golden Ticket dicabut dari ${w.nama}.`
                            );
                            await loadTabData("warga", token);
                          } catch (err) {
                            setErrorMsg(
                              err instanceof Error
                                ? err.message
                                : "Gagal menyimpan status Golden Ticket."
                            );
                          }
                        }}
                        className="min-h-[44px] rounded-[10px] border-[2px] border-[#111111] bg-[#2FD27A] px-3 text-sm font-bold text-[#111111]"
                      >
                        Simpan
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setWargaEditModal({
                            id: w.id,
                            nik: w.nik,
                            nama: w.nama,
                            alamat: w.biodata.alamat || "",
                            rt_rw: w.biodata.rt_rw || "",
                            kel_desa: w.biodata.kel_desa || "",
                            kecamatan: w.biodata.kecamatan || "",
                            pekerjaan: w.biodata.pekerjaan || "",
                            golden_ticket: Boolean(w.golden_ticket),
                            initial_golden_ticket: Boolean(w.golden_ticket),
                          })
                        }
                        className="min-h-[44px] rounded-[10px] border-[2px] border-[#111111] bg-white px-3 text-sm font-semibold text-[#111111]"
                      >
                        Edit
                      </button>
                      {w.is_banned ? (
                        <button
                          type="button"
                          onClick={async () => {
                            if (!token || !window.confirm(`Cabut ban untuk ${w.nama}?`)) return;
                            await adminUnbanWarga(token, w.id);
                            setSuccessMsg("Ban berhasil dicabut.");
                            await loadTabData("warga", token);
                          }}
                          className="min-h-[44px] rounded-[10px] border-[2px] border-[#111111] bg-white px-3 text-sm font-semibold text-[#111111]"
                        >
                          Unban
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setBanModal({ id: w.id, nama: w.nama, reason: "" })}
                          className="min-h-[44px] rounded-lg bg-[#FF4D4D] px-3 text-sm font-semibold text-white"
                        >
                          Ban
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          if (!token || !window.confirm(`Hapus permanen data ${w.nama}?`)) return;
                          await adminDeleteWarga(token, w.id);
                          setSuccessMsg("Data warga berhasil dihapus.");
                          await loadTabData("warga", token);
                        }}
                        className="min-h-[44px] rounded-[10px] border-[2px] border-[#111111] bg-white px-3 text-sm font-semibold text-[#B91C1C]"
                      >
                        Hapus
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Pagination Warga */}
            <div className="flex flex-col gap-3 border-t-2 border-dashed border-[#111111] pt-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-sm font-bold text-[#475569]">
                  {wargaTotal === 0
                    ? "0 warga"
                    : `Menampilkan ${(wargaPage - 1) * wargaLimit + 1}–${Math.min(
                        wargaPage * wargaLimit,
                        wargaTotal
                      )} dari ${wargaTotal} warga`}
                </p>
                <select
                  aria-label="Jumlah data per halaman"
                  value={wargaLimit}
                  onChange={(e) => {
                    setWargaLimit(Number(e.target.value));
                    setWargaPage(1);
                  }}
                  className="min-h-[40px] rounded-[10px] border-[2px] border-[#111111] bg-white px-2.5 text-sm font-semibold text-[#111111]"
                >
                  <option value={10}>10 / hal</option>
                  <option value={20}>20 / hal</option>
                  <option value={50}>50 / hal</option>
                  <option value={100}>100 / hal</option>
                </select>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={wargaPage <= 1}
                  onClick={() => setWargaPage((p) => Math.max(1, p - 1))}
                  className="min-h-[44px] rounded-[10px] border-[2px] border-[#111111] bg-white px-4 text-sm font-bold text-[#111111] disabled:cursor-not-allowed disabled:bg-[#E2E8F0] disabled:text-[#64748B]"
                >
                  Sebelumnya
                </button>
                <span className="px-2 font-mono text-sm font-extrabold text-[#111111]">
                  {wargaPage} / {wargaTotalPages}
                </span>
                <button
                  type="button"
                  disabled={wargaPage >= wargaTotalPages}
                  onClick={() => setWargaPage((p) => Math.min(wargaTotalPages, p + 1))}
                  className="min-h-[44px] rounded-[10px] border-[2px] border-[#111111] bg-[#FFC700] px-4 text-sm font-bold text-[#111111] disabled:cursor-not-allowed disabled:bg-[#E2E8F0] disabled:text-[#64748B]"
                >
                  Berikutnya
                </button>
              </div>
            </div>
          </section>
        )}

        {/* TAB 3: PETUGAS */}
        {tab === "petugas" && (
          <section className="space-y-4 rounded-[12px] border-[3px] border-[#111111] shadow-[4px_4px_0_#111111] bg-white p-5 sm:p-6">
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() =>
                  setPetugasModal({
                    mode: "create",
                    username: "",
                    nama: "",
                    role: "petugas",
                    booth_name: "",
                    password: "",
                  })
                }
                className="min-h-[48px] rounded-lg bg-[#2FD27A] px-5 py-2 text-base font-semibold text-[#111111]"
              >
                Tambah Petugas
              </button>
            </div>

            <div className="space-y-3">
              {petugasItems.map((p) => (
                <div
                  key={p.id}
                  className="flex flex-col gap-3 rounded-[10px] border-[2px] border-[#111111] bg-[#FFF6E0] p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="text-lg font-bold text-[#111111]">{p.nama}</p>
                      <span
                        className={`rounded px-2 py-0.5 text-xs font-bold uppercase ${
                          p.role === "admin"
                            ? "bg-[#4D7CFF] text-white"
                            : p.role === "booth"
                              ? "bg-[#FFC700] text-[#111111]"
                              : "bg-[#E2E8F0] text-[#111111]"
                        }`}
                      >
                        {p.role}
                      </span>
                    </div>
                    <p className="font-mono text-sm text-[#475569]">
                      @{p.username}
                      {p.role === "booth" && p.booth_name ? ` · ${p.booth_name}` : ""}
                    </p>
                    <p className="mt-1 text-sm text-[#475569]">
                      Didaftarkan: <span className="font-semibold text-[#111111]">{p.total_didaftarkan ?? 0}</span>
                      {" · "}
                      Discan: <span className="font-semibold text-[#111111]">{p.total_discan ?? 0}</span>
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setPetugasModal({
                          mode: "edit",
                          id: p.id,
                          username: p.username,
                          nama: p.nama,
                          role: p.role,
                          booth_name: p.booth_name ?? "",
                          password: "",
                        })
                      }
                      className="min-h-[44px] rounded-[10px] border-[2px] border-[#111111] bg-white px-4 text-sm font-semibold text-[#111111]"
                    >
                      Edit / Reset Password
                    </button>
                    {p.id !== session.id && (
                      <button
                        type="button"
                        onClick={async () => {
                          if (!token || !window.confirm(`Hapus akun ${p.username}?`)) return;
                          try {
                            await adminDeletePetugas(token, p.id);
                            setSuccessMsg("Akun berhasil dihapus.");
                            await loadTabData("petugas", token);
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : "Gagal hapus akun.");
                          }
                        }}
                        className="min-h-[44px] rounded-[10px] border-[2px] border-[#111111] bg-white px-4 text-sm font-semibold text-[#B91C1C]"
                      >
                        Hapus
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* TAB 4: DAFTAR BAN */}
        {tab === "bans" && (
          <section className="space-y-3 rounded-[12px] border-[3px] border-[#111111] shadow-[4px_4px_0_#111111] bg-white p-5 sm:p-6">
            {banItems.length === 0 ? (
              <p className="py-6 text-center text-base text-[#475569]">
                Tidak ada warga yang sedang di-ban.
              </p>
            ) : (
              banItems.map((b) => (
                <div
                  key={b.id}
                  className="flex flex-col gap-3 rounded-lg border-2 border-[#FCA5A5] bg-[#FEF2F2] p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <p className="text-lg font-bold text-[#991B1B]">{b.nama}</p>
                    <p className="font-mono text-sm text-[#991B1B]">{b.nik}</p>
                    <p className="mt-1 text-base text-[#7F1D1D]">
                      Alasan: <span className="font-semibold">{b.ban_reason || "-"}</span>
                    </p>
                    <p className="text-sm text-[#991B1B]">
                      {formatTanggalIndo(b.banned_at)} — oleh {b.banned_by_nama || "Petugas"}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!token || !window.confirm(`Cabut ban untuk ${b.nama}?`)) return;
                      await adminUnbanWarga(token, b.id);
                      setSuccessMsg("Status ban berhasil dicabut.");
                      await loadTabData("bans", token);
                    }}
                    className="min-h-[48px] shrink-0 rounded-lg bg-white px-4 text-base font-semibold text-[#111111] border border-[#111111]"
                  >
                    Cabut Ban (Unban)
                  </button>
                </div>
              ))
            )}
          </section>
        )}

        {/* TAB 5: LOG KUNJUNGAN */}
        {tab === "logs" && (
          <section className="space-y-4 rounded-[12px] border-[3px] border-[#111111] shadow-[4px_4px_0_#111111] bg-white p-5 sm:p-6">
            <div className="flex flex-col gap-3 sm:flex-row">
              <select
                value={logStatus}
                onChange={(e) => setLogStatus(e.target.value)}
                className="min-h-[48px] rounded-[10px] border-[2px] border-[#111111] bg-white px-4 text-base text-[#111111]"
              >
                <option value="">Semua Status</option>
                <option value="diterima">Diizinkan Masuk</option>
                <option value="ditolak">Ditolak</option>
              </select>
              <input
                type="date"
                value={logDate}
                onChange={(e) => setLogDate(e.target.value)}
                className="min-h-[48px] rounded-[10px] border-[2px] border-[#111111] bg-white px-4 text-base text-[#111111]"
              />
            </div>

            <div className="space-y-3">
              {logItems.length === 0 ? (
                <p className="py-6 text-center text-base text-[#475569]">
                  Belum ada log kunjungan yang cocok.
                </p>
              ) : (
                logItems.map((l) => (
                  <div
                    key={l.id}
                    className="flex flex-col gap-2 rounded-[10px] border-[2px] border-[#111111] bg-[#FFF6E0] p-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div>
                      <p className="text-base font-bold text-[#111111]">
                        {l.warga_nama}{" "}
                        <span className="font-mono text-sm font-normal text-[#475569]">
                          {l.warga_nik?.trim() ? `(${l.warga_nik.trim()})` : "(Anak)"}
                        </span>
                      </p>
                      <p className="text-sm text-[#475569]">
                        {formatTanggalIndo(l.waktu_masuk)} — Petugas: {l.petugas_nama || "-"}
                      </p>
                      {l.catatan && (
                        <p className="text-sm text-[#111111]">Catatan: {l.catatan}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-lg px-3 py-1 text-sm font-semibold ${
                          l.status === "diterima"
                            ? "bg-[#ECFDF5] text-[#065F46]"
                            : "bg-[#FEF2F2] text-[#991B1B]"
                        }`}
                      >
                        {l.status === "diterima" ? "Diizinkan" : "Ditolak"}
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!token || !window.confirm("Hapus log kunjungan ini?")) return;
                          await adminDeleteLog(token, l.id);
                          setSuccessMsg("Log kunjungan berhasil dihapus.");
                          await loadTabData("logs", token);
                        }}
                        className="min-h-[40px] rounded-[10px] border-[2px] border-[#111111] bg-white px-3 text-sm font-semibold text-[#B91C1C]"
                      >
                        Hapus
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        )}
        {/* TAB: UNDIAN */}
        {tab === "undian" && (
          <section className="space-y-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="rounded-[12px] border-[3px] border-[#111111] shadow-[4px_4px_0_#111111] bg-white p-5">
                <p className="text-sm font-medium text-[#475569]">Total Peserta Undian</p>
                <p className="mt-1 font-mono text-3xl font-bold text-[#111111]">
                  {undianData?.total_peserta ?? 0}
                </p>
              </div>
              <div className="rounded-xl border border-[#6EE7B7] bg-[#ECFDF5] p-5">
                <p className="text-sm font-medium text-[#065F46]">Sudah Menang</p>
                <p className="mt-1 font-mono text-3xl font-bold text-[#065F46]">
                  {undianData?.sudah_menang ?? 0}
                </p>
              </div>
              <div className="rounded-xl border border-[#93C5FD] bg-[#EFF6FF] p-5">
                <p className="text-sm font-medium text-[#1E3A8A]">Sisa Peserta</p>
                <p className="mt-1 font-mono text-3xl font-bold text-[#1E3A8A]">
                  {undianData?.sisa_peserta ?? 0}
                </p>
              </div>
            </div>

            <div className="rounded-[12px] border-[3px] border-[#111111] shadow-[4px_4px_0_#111111] bg-white p-5 sm:p-6">
              <h2 className="text-xl font-semibold text-[#111111]">Panel Kocok Undian</h2>
              <p className="mt-1 text-sm text-[#475569]">
                Pemenang dipilih acak dari peserta dengan nomor undian yang tidak sedang di-ban dan belum pernah menang.
              </p>

              <div className="mt-4 flex flex-col gap-3 sm:flex-row">
                <input
                  type="text"
                  value={hadiahInput}
                  onChange={(e) => setHadiahInput(e.target.value)}
                  disabled={drawing}
                  placeholder="Nama Hadiah (opsional, contoh: Sepeda Gunung / Paket Sembako)"
                  className="min-h-[48px] flex-1 rounded-[10px] border-[2px] border-[#111111] bg-white px-4 py-2.5 text-base text-[#111111] placeholder-[#94A3B8] focus:border-[#111111] focus:outline-none disabled:bg-[#F1F5F9]"
                />
                <button
                  type="button"
                  disabled={drawing || (undianData?.sisa_peserta ?? 0) === 0}
                  onClick={() => void handleDrawUndian()}
                  className="min-h-[48px] rounded-lg bg-[#2FD27A] px-6 py-2.5 text-base font-semibold text-[#111111] hover:opacity-90 disabled:cursor-not-allowed disabled:bg-[#E2E8F0] disabled:text-[#64748B]"
                >
                  {drawing ? "Mengocok..." : "Kocok Pemenang"}
                </button>
              </div>

              {(drawing || drawPreview || lastWinner) && (
                <div
                  className={`mt-5 rounded-xl border-2 p-6 text-center ${
                    lastWinner && !drawing
                      ? "border-[#111111] bg-[#ECFDF5]"
                      : "border-[#111111] bg-[#EFF6FF]"
                  }`}
                >
                  <p className="text-sm font-semibold uppercase tracking-wide text-[#475569]">
                    {drawing ? "Sedang Mengocok Nomor..." : "Pemenang Resmi Undian"}
                  </p>
                  <p className="mt-2 font-mono text-4xl font-bold text-[#111111] sm:text-5xl">
                    {lastWinner && !drawing
                      ? lastWinner.nomor_undian
                      : drawPreview?.nomor_undian ?? "-"}
                  </p>
                  <p className="mt-2 text-2xl font-bold text-[#1E3A8A]">
                    {lastWinner && !drawing ? lastWinner.nama : drawPreview?.nama ?? "-"}
                  </p>
                  {lastWinner && !drawing && lastWinner.hadiah && (
                    <p className="mt-2 text-base font-semibold text-[#065F46]">
                      Hadiah: {lastWinner.hadiah}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="rounded-[12px] border-[3px] border-[#111111] shadow-[4px_4px_0_#111111] bg-white p-5 sm:p-6">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <h2 className="text-xl font-semibold text-[#111111]">Riwayat Pemenang</h2>
                {(undianData?.pemenang.length ?? 0) > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleResetUndian()}
                    className="min-h-[44px] rounded-lg border-2 border-[#111111] bg-white px-4 py-2 text-sm font-semibold text-[#B91C1C] hover:bg-[#FEF2F2]"
                  >
                    Reset Semua Pemenang
                  </button>
                )}
              </div>

              {(undianData?.pemenang.length ?? 0) === 0 ? (
                <p className="py-6 text-center text-base text-[#475569]">
                  Belum ada pemenang yang dikocok.
                </p>
              ) : (
                <div className="mt-4 space-y-2">
                  {undianData?.pemenang.map((w) => (
                    <div
                      key={w.id}
                      className="flex flex-col gap-3 rounded-[10px] border-[2px] border-[#111111] bg-[#FFF6E0] p-4 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div>
                        <p className="text-base font-bold text-[#111111]">
                          <span className="mr-2 rounded bg-[#2FD27A] px-2 py-0.5 font-mono text-sm text-[#111111]">
                            {w.nomor_undian}
                          </span>
                          {w.nama}
                        </p>
                        <p className="mt-0.5 font-mono text-sm text-[#475569]">
                          {w.nik}
                          {w.hadiah ? ` · Hadiah: ${w.hadiah}` : ""}
                        </p>
                        <p className="text-xs text-[#64748B]">
                          Dikocok oleh @{w.drawn_by} · {formatTanggalIndo(w.drawn_at)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDeleteWinner(w.id)}
                        className="min-h-[40px] w-fit rounded-lg border border-[#FCA5A5] bg-white px-3 py-1.5 text-sm font-semibold text-[#B91C1C] hover:bg-[#FEF2F2]"
                      >
                        Hapus
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-4 rounded-[12px] border-[3px] border-[#111111] shadow-[4px_4px_0_#111111] bg-white p-5 sm:p-6">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <h2 className="text-xl font-semibold text-[#111111]">Daftar Peserta Undian</h2>
                <input
                  type="text"
                  value={undianSearch}
                  onChange={(e) => setUndianSearch(e.target.value)}
                  placeholder="Cari nama, NIK, atau nomor undian..."
                  className="min-h-[48px] w-full rounded-[10px] border-[2px] border-[#111111] bg-white px-4 py-2 text-base text-[#111111] placeholder-[#94A3B8] focus:border-[#111111] focus:outline-none sm:max-w-sm"
                />
              </div>

              {(() => {
                const q = undianSearch.trim().toLowerCase();
                const filtered = (undianData?.peserta ?? []).filter(
                  (p) =>
                    !q ||
                    p.nama.toLowerCase().includes(q) ||
                    p.nik.toLowerCase().includes(q) ||
                    p.nomor_undian.toLowerCase().includes(q)
                );
                if (filtered.length === 0) {
                  return (
                    <p className="py-6 text-center text-base text-[#475569]">
                      Tidak ada peserta undian yang cocok.
                    </p>
                  );
                }
                return (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[640px] border-collapse text-left text-base">
                      <thead>
                        <tr className="border-b border-[#111111] bg-[#FFF6E0] text-sm font-semibold text-[#475569]">
                          <th className="px-3 py-3">No. Undian</th>
                          <th className="px-3 py-3">Nama</th>
                          <th className="px-3 py-3">NIK</th>
                          <th className="px-3 py-3">Waktu Check-in</th>
                          <th className="px-3 py-3">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#111111]/30">
                        {filtered.map((p) => (
                          <tr key={p.kunjungan_id} className="hover:bg-[#FFF6E0]">
                            <td className="px-3 py-3 font-mono font-bold text-[#111111]">
                              <span>{p.nomor_undian}</span>
                              {p.is_duplicate && (
                                <span className="ml-2 inline-flex rounded bg-amber-100 px-1.5 py-0.5 font-sans text-[10px] font-bold uppercase text-amber-800 ring-1 ring-amber-300">
                                  Duplikat
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-3 font-medium text-[#111111]">{p.nama}</td>
                            <td className="px-3 py-3 font-mono text-sm text-[#475569]">{p.nik}</td>
                            <td className="px-3 py-3 text-sm text-[#475569]">
                              {formatTanggalIndo(p.waktu_masuk)}
                            </td>
                            <td className="px-3 py-3">
                              {p.sudah_menang ? (
                                <span className="inline-flex rounded-lg bg-[#ECFDF5] px-2.5 py-1 text-xs font-bold text-[#065F46]">
                                  Menang{p.hadiah ? ` (${p.hadiah})` : ""}
                                </span>
                              ) : p.is_banned ? (
                                <span className="inline-flex rounded-lg bg-[#FEF2F2] px-2.5 py-1 text-xs font-bold text-[#991B1B]">
                                  Diban
                                </span>
                              ) : (
                                <span className="inline-flex rounded-lg bg-[#EFF6FF] px-2.5 py-1 text-xs font-semibold text-[#1E3A8A]">
                                  Belum Menang
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                );
              })()}
            </div>
          </section>
        )}
        {/* TAB: GOLDEN TICKET (MANUAL CHECKLIST) */}
        {tab === "golden" && (
          <section className="space-y-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="nb-card bg-[#FFC700] p-5">
                <p className="text-sm font-bold text-[#111111]">Total Penerima Golden Ticket</p>
                <p className="mt-1 font-mono text-3xl font-extrabold text-[#111111]">
                  {goldenData?.total_golden ?? 0}
                </p>
              </div>
              <div className="nb-card bg-white p-5">
                <p className="text-sm font-bold text-[#475569]">Dewasa (KTP)</p>
                <p className="mt-1 font-mono text-3xl font-extrabold text-[#111111]">
                  {goldenData?.total_dewasa ?? 0}
                </p>
              </div>
              <div className="nb-card bg-[#4D7CFF] p-5 text-white">
                <p className="text-sm font-bold">Anak</p>
                <p className="mt-1 font-mono text-3xl font-extrabold">
                  {goldenData?.total_anak ?? 0}
                </p>
              </div>
            </div>

            <div className="nb-card bg-white p-5 sm:p-6">
              <h2 className="font-display text-xl font-extrabold text-[#111111]">
                Daftar Penerima Golden Ticket
              </h2>
              <p className="mt-1 text-sm font-medium text-[#475569]">
                Centang atau cabut status Golden Ticket melalui tab Warga atau tombol di bawah.
              </p>

              {(goldenData?.items.length ?? 0) === 0 ? (
                <p className="py-6 text-center text-base font-medium text-[#475569]">
                  Belum ada warga yang ditandai sebagai penerima Golden Ticket.
                </p>
              ) : (
                <div className="mt-4 space-y-2">
                  {goldenData?.items.map((g) => (
                    <div
                      key={g.id}
                      className="flex flex-col gap-3 rounded-[10px] border-[3px] border-[#111111] bg-[#FFF6E0] p-4 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div>
                        <p className="font-bold text-[#111111]">
                          {g.nama}{" "}
                          <span className="ml-1 rounded border border-[#111111] bg-white px-2 py-0.5 text-xs font-extrabold uppercase text-[#111111]">
                            {g.kind === "anak" ? `Anak${g.age_years ? ` (${g.age_years} th)` : ""}` : "Dewasa"}
                          </span>
                        </p>
                        <p className="mt-0.5 font-mono text-xs text-[#475569]">
                          {g.nik || g.qr_token || "-"}
                          {g.golden_ticket_by ? ` · Ditandai @${g.golden_ticket_by}` : ""}
                          {g.golden_ticket_at ? ` · ${formatTanggalIndo(g.golden_ticket_at)}` : ""}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!token) return;
                          try {
                            await adminSetGoldenTicket(token, g.id, false);
                            setSuccessMsg(`Golden Ticket dicabut dari ${g.nama}.`);
                            await loadTabData("golden", token);
                          } catch (err) {
                            setErrorMsg(
                              err instanceof Error
                                ? err.message
                                : "Gagal mencabut Golden Ticket."
                            );
                          }
                        }}
                        className="nb-btn min-h-[40px] w-fit bg-[#FF4D4D] px-4 text-sm font-extrabold text-white"
                      >
                        Cabut & Simpan
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}
        {/* TAB 6: AUDIT LOG (APPEND-ONLY) */}
        {tab === "lokasi" && (
          <section className="space-y-5 rounded-3xl border border-white/80 bg-white p-5 shadow-sm print:m-0 print:space-y-4 print:rounded-none print:border-0 print:p-0 print:shadow-none sm:p-6">
            {/* Screen Toolbar (hidden on print) */}
            <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 print:hidden sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h2 className="font-display text-2xl font-bold text-slate-900">
                  Laporan Analisa Lokasi Warga
                </h2>
                {locationData?.venue && (
                  <p className="mt-1 text-sm font-semibold text-slate-800">
                    Titik Kumpul: {locationData.venue.name} (
                    <a
                      href={`https://www.google.com/maps?q=${locationData.venue.lat},${locationData.venue.lng}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-mono text-blue-700 underline hover:text-blue-900"
                    >
                      {locationData.venue.lat}, {locationData.venue.lng}
                    </a>
                    )
                  </p>
                )}
                {locationData?.venue?.address && (
                  <p className="mt-0.5 text-xs text-slate-600">{locationData.venue.address}</p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Urutkan tabel wilayah"
                  value={locationSort}
                  onChange={(e) =>
                    setLocationSort(e.target.value as "ramai" | "terdekat" | "terjauh")
                  }
                  className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900"
                >
                  <option value="ramai">Urut: Paling Ramai</option>
                  <option value="terdekat">Urut: Terdekat</option>
                  <option value="terjauh">Urut: Terjauh</option>
                </select>
                <button
                  type="button"
                  disabled={resolvingLocations}
                  onClick={() => void handleResolveLocations(false)}
                  className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-semibold text-slate-900 hover:bg-slate-50 disabled:opacity-60"
                >
                  {resolvingLocations
                    ? resolveProgress || "Memetakan..."
                    : locationData && locationData.summary.uncached_clusters_count > 0
                      ? `Petakan Wilayah (${locationData.summary.uncached_clusters_count})`
                      : "Muat Ulang Analisa"}
                </button>
                <button
                  type="button"
                  disabled={resolvingLocations || !locationData}
                  onClick={() => void handleResolveLocations(true)}
                  className="min-h-[42px] rounded-xl border border-amber-400 bg-amber-50 px-3.5 text-sm font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-60"
                >
                  Perbarui Semua Label
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="min-h-[42px] rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800"
                >
                  Export / Cetak PDF
                </button>
              </div>
            </div>

            {/* Formal Editorial Print Header (visible on print only) */}
            <header className="hidden border-b-2 border-[#0A0A0A] pb-3 print:block">
              <h1 className="text-lg font-bold tracking-wide text-[#0A0A0A]">
                LAPORAN ANALISA SEBARAN LOKASI WARGA
              </h1>
              <p className="mt-0.5 text-xs font-semibold uppercase tracking-wider text-[#475569]">
                GERBANG WARGA — {(locationData?.venue?.name || "LAPANGAN BOLA KP TENGAH").toUpperCase()}
              </p>
              <div className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1 text-[10px] leading-snug text-[#0A0A0A]">
                <div>
                  <span className="font-semibold text-[#475569]">Alamat Titik Kumpul: </span>
                  {locationData?.venue?.address ||
                    "Jl. Batu Alam Jaya No.35, RT.7/RW.3, Batu Ampar, Kec. Kramat Jati, Jakarta Timur 13520"}
                </div>
                <div>
                  <span className="font-semibold text-[#475569]">Tanggal Data: </span>
                  {locationData ? formatTanggalIndo(locationData.generated_at) : "-"} WIB
                </div>
                <div className="tabular-nums">
                  <span className="font-semibold text-[#475569]">Koordinat: </span>
                  {locationData?.venue
                    ? `${locationData.venue.lat}, ${locationData.venue.lng}`
                    : "-6.2887145, 106.8555204"}
                </div>
                <div>
                  <span className="font-semibold text-[#475569]">Waktu Cetak: </span>
                  {formatTanggalIndo(new Date().toISOString())} WIB
                </div>
              </div>
            </header>

            {!locationData ? (
              <p className="py-8 text-center text-sm text-slate-600">Memuat analisa lokasi...</p>
            ) : (
              <div className="space-y-5 print:space-y-4">
                {/* Ringkasan Eksekutif (4 kolom sejajar) */}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 print:grid-cols-4 print:gap-2">
                  <div className="border border-slate-300 bg-white p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                      Total Warga
                    </p>
                    <p className="mt-1 font-mono text-xl font-bold tabular-nums text-[#0A0A0A]">
                      {locationData.summary.total_warga}
                    </p>
                  </div>
                  <div className="border border-slate-300 bg-white p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                      Warga Dewasa (GPS)
                    </p>
                    <p className="mt-1 font-mono text-xl font-bold tabular-nums text-[#0A0A0A]">
                      {locationData.dewasa.total_with_geo} / {locationData.dewasa.total}
                    </p>
                  </div>
                  <div className="border border-slate-300 bg-white p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                      Warga Anak (GPS)
                    </p>
                    <p className="mt-1 font-mono text-xl font-bold tabular-nums text-[#0A0A0A]">
                      {locationData.anak.total_with_geo} / {locationData.anak.total}
                    </p>
                  </div>
                  <div className="border border-slate-300 bg-white p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                      Status Pemetaan
                    </p>
                    <p className="mt-1 font-mono text-sm font-bold text-[#0A0A0A]">
                      {locationData.summary.uncached_clusters_count === 0
                        ? "Lengkap"
                        : `${locationData.summary.uncached_clusters_count} belum`}
                    </p>
                  </div>
                </div>

                {/* Ringkasan Radius Kedatangan (2 kolom sejajar, break-inside-avoid) */}
                <div className="grid grid-cols-1 gap-4 break-inside-avoid md:grid-cols-2 print:grid-cols-2 print:gap-3">
                  {[
                    {
                      title: "Warga Dewasa",
                      stats: locationData.dewasa.distance_stats,
                    },
                    {
                      title: "Warga Anak",
                      stats: locationData.anak.distance_stats,
                    },
                  ].map((card) => (
                    <div
                      key={card.title}
                      className="break-inside-avoid border border-slate-300 bg-white p-3"
                    >
                      <p className="border-b border-slate-300 pb-1.5 text-xs font-bold uppercase tracking-wide text-[#0A0A0A]">
                        Ringkasan Radius Kedatangan — {card.title}
                      </p>
                      <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                        <div>
                          <p className="text-[10px] font-semibold uppercase text-slate-500">
                            Rata-rata
                          </p>
                          <p className="whitespace-nowrap font-mono text-sm font-bold tabular-nums text-[#0A0A0A]">
                            {card.stats.avg_label}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] font-semibold uppercase text-slate-500">
                            Terdekat
                          </p>
                          <p className="whitespace-nowrap font-mono text-sm font-bold tabular-nums text-[#0A0A0A]">
                            {card.stats.min_label}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] font-semibold uppercase text-slate-500">
                            Terjauh
                          </p>
                          <p className="whitespace-nowrap font-mono text-sm font-bold tabular-nums text-[#0A0A0A]">
                            {card.stats.max_label}
                          </p>
                        </div>
                      </div>
                      <table className="mt-2.5 w-full border-collapse border border-slate-300 text-center text-[10px]">
                        <thead>
                          <tr className="bg-[#0F172A] text-white">
                            <th className="border border-slate-300 px-1 py-1 font-semibold">
                              &lt; 200 m
                            </th>
                            <th className="border border-slate-300 px-1 py-1 font-semibold">
                              200–500 m
                            </th>
                            <th className="border border-slate-300 px-1 py-1 font-semibold">
                              500 m–1 km
                            </th>
                            <th className="border border-slate-300 px-1 py-1 font-semibold">
                              &gt; 1 km
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr className="font-mono font-bold tabular-nums text-[#0A0A0A]">
                            <td className="border border-slate-300 px-1 py-1">
                              {card.stats.radius_buckets.lt_200}
                            </td>
                            <td className="border border-slate-300 px-1 py-1">
                              {card.stats.radius_buckets.b_200_500}
                            </td>
                            <td className="border border-slate-300 px-1 py-1">
                              {card.stats.radius_buckets.b_500_1000}
                            </td>
                            <td className="border border-slate-300 px-1 py-1">
                              {card.stats.radius_buckets.gt_1000}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  ))}
                </div>

                {/* Tabel 1 (Dewasa) & Tabel 2 (Anak — mulai halaman baru saat print) */}
                {[
                  {
                    title: "Tabel 1 — Sebaran Warga Dewasa (KTP)",
                    group: locationData.dewasa,
                    pageBreak: false,
                  },
                  {
                    title: "Tabel 2 — Sebaran Warga Anak",
                    group: locationData.anak,
                    pageBreak: true,
                  },
                ].map((section) => {
                  const sortedAreas = [...section.group.areas].sort((a, b) => {
                    if (locationSort === "terdekat") {
                      return a.distance_meters - b.distance_meters || b.count - a.count;
                    }
                    if (locationSort === "terjauh") {
                      return b.distance_meters - a.distance_meters || b.count - a.count;
                    }
                    return b.count - a.count || a.distance_meters - b.distance_meters;
                  });

                  return (
                    <div
                      key={section.title}
                      className={`border border-slate-300 bg-white p-3 ${
                        section.pageBreak ? "print:break-before-page" : ""
                      }`}
                    >
                      <div className="mb-2 flex items-baseline justify-between gap-2 border-b border-slate-300 pb-1.5">
                        <h3 className="text-sm font-bold uppercase tracking-wide text-[#0A0A0A]">
                          {section.title}
                        </h3>
                        <span className="font-mono text-xs font-semibold tabular-nums text-[#475569]">
                          Total berlokasi GPS: {section.group.total_with_geo}
                        </span>
                      </div>

                      {sortedAreas.length === 0 ? (
                        <p className="py-5 text-center text-xs text-slate-500">
                          Belum ada data lokasi untuk kategori ini.
                        </p>
                      ) : (
                        <table className="w-full table-fixed border-collapse text-left text-xs">
                          <colgroup>
                            <col style={{ width: "6%" }} />
                            <col style={{ width: "58%" }} />
                            <col style={{ width: "14%" }} />
                            <col style={{ width: "10%" }} />
                            <col style={{ width: "12%" }} />
                          </colgroup>
                          <thead>
                            <tr className="bg-[#0F172A] text-white">
                              <th className="border border-slate-300 px-2 py-1.5 text-center font-semibold">
                                No
                              </th>
                              <th className="border border-slate-300 px-2 py-1.5 font-semibold">
                                Nama Tempat / Wilayah
                              </th>
                              <th className="border border-slate-300 px-2 py-1.5 text-right font-semibold">
                                Jarak
                              </th>
                              <th className="border border-slate-300 px-2 py-1.5 text-right font-semibold">
                                Jumlah
                              </th>
                              <th className="border border-slate-300 px-2 py-1.5 text-right font-semibold">
                                Persentase
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {sortedAreas.map((row, idx) => (
                              <tr
                                key={`${section.title}-${row.area}`}
                                className="odd:bg-white even:bg-slate-50"
                              >
                                <td className="border border-slate-300 px-2 py-1.5 text-center font-mono tabular-nums text-[#475569]">
                                  {idx + 1}
                                </td>
                                <td className="break-words border border-slate-300 px-2 py-1.5 font-medium text-[#0A0A0A]">
                                  <a
                                    href={`https://www.google.com/maps?q=${row.lat},${row.lng}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-blue-700 hover:underline print:text-[#0A0A0A] print:no-underline"
                                  >
                                    {row.area}
                                  </a>
                                </td>
                                <td className="whitespace-nowrap border border-slate-300 px-2 py-1.5 text-right font-mono font-semibold tabular-nums text-[#0A0A0A]">
                                  {row.distance_label}
                                </td>
                                <td className="whitespace-nowrap border border-slate-300 px-2 py-1.5 text-right font-mono font-bold tabular-nums text-[#0A0A0A]">
                                  {row.count}
                                </td>
                                <td className="whitespace-nowrap border border-slate-300 px-2 py-1.5 text-right font-mono tabular-nums text-[#0A0A0A]">
                                  {row.percent.toFixed(1)}%
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {tab === "audit" && (
          <section className="space-y-3 rounded-[12px] border-[3px] border-[#111111] shadow-[4px_4px_0_#111111] bg-white p-5 sm:p-6">
            <div>
              <h2 className="text-xl font-semibold text-[#111111]">Audit Log Aksi Sensitif</h2>
              <p className="mt-1 text-sm text-[#475569]">
                Log bersifat permanen (read-only) dan tidak dapat dihapus oleh siapa pun.
              </p>
            </div>
            {auditItems.length === 0 ? (
              <p className="py-6 text-center text-base text-[#475569]">
                Belum ada catatan audit log.
              </p>
            ) : (
              <div className="space-y-2">
                {auditItems.map((a) => (
                  <div
                    key={a.id}
                    className="rounded-[10px] border-[2px] border-[#111111] bg-[#FFF6E0] p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="rounded bg-[#111111] px-2.5 py-0.5 font-mono text-xs font-bold text-white">
                        {a.action}
                      </span>
                      <span className="text-xs text-[#64748B]">
                        {formatTanggalIndo(a.created_at)}
                      </span>
                    </div>
                    <p className="mt-1.5 text-sm text-[#111111]">
                      Pelaku: <span className="font-mono font-semibold">@{a.actor_username}</span>
                      {" · "}
                      Target: <span className="font-mono">{a.target_type}:{a.target_id.slice(0, 8)}</span>
                    </p>
                    {a.detail && <p className="mt-0.5 text-sm text-[#475569]">{a.detail}</p>}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
        </div>
      </div>

      {/* Modal Tambah / Edit Petugas */}
      {petugasModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#111111]/60 p-4">
          <form
            onSubmit={submitPetugasModal}
            className="w-full max-w-md space-y-4 rounded-[12px] border-[3px] border-[#111111] shadow-[4px_4px_0_#111111] bg-white p-6"
          >
            <h2 className="text-xl font-bold text-[#111111]">
              {petugasModal.mode === "create" ? "Tambah Petugas" : "Edit Akun Petugas"}
            </h2>
            <div>
              <label className="block text-sm font-medium text-[#111111]">Username</label>
              <input
                required
                value={petugasModal.username}
                onChange={(e) =>
                  setPetugasModal({ ...petugasModal, username: e.target.value })
                }
                className="mt-1 min-h-[48px] w-full rounded-[10px] border-[2px] border-[#111111] bg-white px-3 text-base text-[#111111] placeholder-[#64748B]"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-[#111111]">Nama</label>
              <input
                required
                value={petugasModal.nama}
                onChange={(e) => setPetugasModal({ ...petugasModal, nama: e.target.value })}
                className="mt-1 min-h-[48px] w-full rounded-[10px] border-[2px] border-[#111111] bg-white px-3 text-base text-[#111111] placeholder-[#64748B]"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-[#111111]">Role</label>
              <select
                value={petugasModal.role}
                onChange={(e) =>
                  setPetugasModal({
                    ...petugasModal,
                    role: e.target.value as "petugas" | "admin" | "booth",
                  })
                }
                className="mt-1 min-h-[48px] w-full rounded-[10px] border-[2px] border-[#111111] bg-white px-3 text-base text-[#111111]"
              >
                <option value="petugas">petugas</option>
                <option value="booth">booth</option>
                <option value="admin">admin</option>
              </select>
            </div>
            {petugasModal.role === "booth" && (
              <div>
                <label className="block text-sm font-medium text-[#111111]">
                  Nama Booth (opsional)
                </label>
                <input
                  value={petugasModal.booth_name}
                  placeholder="Contoh: Booth Utama"
                  onChange={(e) =>
                    setPetugasModal({ ...petugasModal, booth_name: e.target.value })
                  }
                  className="mt-1 min-h-[48px] w-full rounded-[10px] border-[2px] border-[#111111] bg-white px-3 text-base text-[#111111] placeholder-[#64748B]"
                />
              </div>
            )}
            <div>
              <label className="block text-sm font-medium text-[#111111]">
                Password {petugasModal.mode === "edit" && "(kosongkan jika tidak diubah)"}
              </label>
              <input
                type="password"
                required={petugasModal.mode === "create"}
                value={petugasModal.password}
                onChange={(e) =>
                  setPetugasModal({ ...petugasModal, password: e.target.value })
                }
                className="mt-1 min-h-[48px] w-full rounded-[10px] border-[2px] border-[#111111] bg-white px-3 text-base text-[#111111] placeholder-[#64748B]"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPetugasModal(null)}
                className="min-h-[48px] rounded-[10px] border-[2px] border-[#111111] bg-white px-4 text-base font-medium text-[#111111] hover:bg-[#F1F5F9]"
              >
                Batal
              </button>
              <button
                type="submit"
                className="min-h-[48px] rounded-lg bg-[#4D7CFF] px-5 text-base font-semibold text-white"
              >
                Simpan
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Edit Warga */}
      {wargaEditModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#111111]/60 p-4">
          <form
            onSubmit={submitWargaEdit}
            className="max-h-[90vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-[12px] border-[3px] border-[#111111] shadow-[4px_4px_0_#111111] bg-white p-6"
          >
            <h2 className="text-xl font-bold text-[#111111]">Edit Biodata Warga</h2>
            {(
              [
                ["nik", "NIK (16 digit)"],
                ["nama", "Nama Lengkap"],
                ["alamat", "Alamat"],
                ["rt_rw", "RT / RW"],
                ["kel_desa", "Kelurahan / Desa"],
                ["kecamatan", "Kecamatan"],
                ["pekerjaan", "Pekerjaan"],
              ] as const
            ).map(([field, label]) => (
              <div key={field}>
                <label className="block text-sm font-medium text-[#111111]">{label}</label>
                <input
                  required={field === "nik" || field === "nama"}
                  value={wargaEditModal[field]}
                  onChange={(e) =>
                    setWargaEditModal({ ...wargaEditModal, [field]: e.target.value })
                  }
                  className="mt-1 min-h-[48px] w-full rounded-[10px] border-[2px] border-[#111111] bg-white px-3 text-base text-[#111111]"
                />
              </div>
            ))}
            <label className="flex cursor-pointer items-center gap-3 rounded-lg border-2 border-[#111111] bg-[#FFC700] px-4 py-3 text-base font-bold text-[#111111]">
              <input
                type="checkbox"
                checked={wargaEditModal.golden_ticket}
                onChange={(e) =>
                  setWargaEditModal({
                    ...wargaEditModal,
                    golden_ticket: e.target.checked,
                  })
                }
                className="h-5 w-5 accent-[#111111]"
              />
              <span>Golden Ticket</span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setWargaEditModal(null)}
                className="min-h-[48px] rounded-[10px] border-[2px] border-[#111111] bg-white px-4 text-base font-medium text-[#111111] hover:bg-[#F1F5F9]"
              >
                Batal
              </button>
              <button
                type="submit"
                className="min-h-[48px] rounded-lg bg-[#4D7CFF] px-5 text-base font-semibold text-white"
              >
                Simpan
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Detail Biodata Warga */}
      {showBulkDeleteModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#111111]/60 p-4"
          onClick={() => !bulkDeleteBusy && setShowBulkDeleteModal(false)}
        >
          <div
            className="w-full max-w-md space-y-4 rounded-[12px] border-[3px] border-[#111111] bg-white p-6 shadow-[4px_4px_0_#111111]"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Konfirmasi hapus massal warga"
          >
            <h2 className="text-xl font-bold text-[#111111]">Hapus Data Warga Terpilih?</h2>
            <p className="text-sm text-[#475569]">
              Anda akan menghapus permanen{" "}
              <strong className="text-[#111111]">{selectedWargaIds.length} warga</strong> beserta
              riwayat kunjungannya. Tindakan ini tercatat di Audit Log dan tidak dapat dibatalkan.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={bulkDeleteBusy}
                onClick={() => setShowBulkDeleteModal(false)}
                className="min-h-[44px] rounded-[10px] border-[2px] border-[#111111] bg-white px-4 text-sm font-bold text-[#111111]"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={bulkDeleteBusy}
                onClick={() => void handleConfirmBulkDelete()}
                className="min-h-[44px] rounded-[10px] border-[2px] border-[#111111] bg-[#FF4D4D] px-4 text-sm font-bold text-white disabled:opacity-60"
              >
                {bulkDeleteBusy ? "Menghapus..." : `Hapus ${selectedWargaIds.length} Warga`}
              </button>
            </div>
          </div>
        </div>
      )}

      {wargaDetailModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#111111]/60 p-4"
          onClick={() => setWargaDetailModal(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Detail biodata ${wargaDetailModal.nama}`}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl overflow-hidden rounded-[12px] border-[3px] border-[#111111] bg-white shadow-[6px_6px_0_#111111]"
          >
            <div className="flex items-start justify-between gap-3 border-b-[3px] border-[#111111] bg-[#FFF6E0] px-5 py-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-xl font-extrabold text-[#111111]">
                    {wargaDetailModal.nama}
                  </h2>
                  <span
                    className={`rounded border-2 border-[#111111] px-2 py-0.5 text-xs font-extrabold uppercase ${
                      wargaDetailModal.kind === "anak"
                        ? "bg-[#4D7CFF] text-white"
                        : "bg-[#2FD27A] text-[#111111]"
                    }`}
                  >
                    {wargaDetailModal.kind === "anak" ? "Anak" : "Dewasa"}
                  </span>
                  {wargaDetailModal.golden_ticket && (
                    <span className="rounded border-2 border-[#111111] bg-[#FFC700] px-2 py-0.5 text-xs font-extrabold uppercase text-[#111111]">
                      Golden Ticket
                    </span>
                  )}
                  {wargaDetailModal.is_banned && (
                    <span className="rounded border-2 border-[#111111] bg-[#FF4D4D] px-2 py-0.5 text-xs font-extrabold uppercase text-white">
                      Diblokir
                    </span>
                  )}
                </div>
                <p className="mt-0.5 font-mono text-sm font-semibold text-[#475569]">
                  {wargaDetailModal.nik ||
                    (wargaDetailModal.kind === "anak" ? "Tanpa NIK (Anak)" : "-")}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setWargaDetailModal(null)}
                className="min-h-[40px] shrink-0 rounded-[10px] border-[2px] border-[#111111] bg-white px-3 text-sm font-bold text-[#111111] hover:bg-[#F1F5F9]"
              >
                Tutup
              </button>
            </div>

            <div className="max-h-[75vh] space-y-4 overflow-y-auto p-5">
              {/* Foto Wajah & Foto KTP / KIA */}
              <div
                className={`grid grid-cols-1 gap-3 ${
                  wargaDetailModal.kind === "anak" && !detailPhotos.kia_photo
                    ? "sm:grid-cols-1"
                    : "sm:grid-cols-2"
                }`}
              >
                <div className="overflow-hidden rounded-[10px] border-[2px] border-[#111111] bg-[#FFF6E0]/60">
                  <p className="border-b-2 border-[#111111] bg-[#FFF6E0] px-3 py-1.5 text-xs font-extrabold uppercase tracking-wide text-[#475569]">
                    Foto Wajah
                  </p>
                  {detailPhotos.loading ? (
                    <div className="flex h-44 items-center justify-center text-sm font-semibold text-[#475569]">
                      Memuat foto...
                    </div>
                  ) : detailPhotos.face_photo || detailPhotos.thumbnail_url ? (
                    <button
                      type="button"
                      onClick={() =>
                        setLightboxImg({
                          src: detailPhotos.face_photo || detailPhotos.thumbnail_url || "",
                          title: `Foto Wajah — ${wargaDetailModal.nama}`,
                        })
                      }
                      className="block w-full bg-white text-left"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={detailPhotos.face_photo || detailPhotos.thumbnail_url || ""}
                        alt={`Foto wajah ${wargaDetailModal.nama}`}
                        className="h-44 w-full object-cover"
                      />
                      <span className="block bg-[#F1F5F9] px-2 py-1 text-center text-xs font-semibold text-[#475569]">
                        Klik perbesar Wajah
                      </span>
                    </button>
                  ) : (
                    <div className="flex h-44 items-center justify-center text-sm font-semibold text-[#64748B]">
                      Tidak ada foto wajah
                    </div>
                  )}
                </div>

                {wargaDetailModal.kind === "anak" && detailPhotos.kia_photo && (
                  <div className="overflow-hidden rounded-[10px] border-[2px] border-[#111111] bg-[#FFF6E0]/60">
                    <p className="border-b-2 border-[#111111] bg-[#FFF6E0] px-3 py-1.5 text-xs font-extrabold uppercase tracking-wide text-[#475569]">
                      Foto KIA / Kartu Pelajar
                    </p>
                    <button
                      type="button"
                      onClick={() =>
                        setLightboxImg({
                          src: detailPhotos.kia_photo!,
                          title: `Foto KIA / Kartu Pelajar — ${wargaDetailModal.nama}`,
                        })
                      }
                      className="block w-full bg-white text-left"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={detailPhotos.kia_photo}
                        alt={`Foto KIA / Kartu Pelajar ${wargaDetailModal.nama}`}
                        className="h-44 w-full object-cover"
                      />
                      <span className="block bg-[#F1F5F9] px-2 py-1 text-center text-xs font-semibold text-[#475569]">
                        Klik perbesar KIA / Kartu Pelajar
                      </span>
                    </button>
                  </div>
                )}

                {wargaDetailModal.kind !== "anak" && (
                  <div className="overflow-hidden rounded-[10px] border-[2px] border-[#111111] bg-[#FFF6E0]/60">
                    <p className="border-b-2 border-[#111111] bg-[#FFF6E0] px-3 py-1.5 text-xs font-extrabold uppercase tracking-wide text-[#475569]">
                      Foto KTP
                    </p>
                    {detailPhotos.loading ? (
                      <div className="flex h-44 items-center justify-center text-sm font-semibold text-[#475569]">
                        Memuat foto...
                      </div>
                    ) : detailPhotos.ktp_photo ? (
                      <button
                        type="button"
                        onClick={() =>
                          setLightboxImg({
                            src: detailPhotos.ktp_photo!,
                            title: `Foto KTP — ${wargaDetailModal.nama}`,
                          })
                        }
                        className="block w-full bg-white text-left"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={detailPhotos.ktp_photo}
                          alt={`Foto KTP ${wargaDetailModal.nama}`}
                          className="h-44 w-full object-cover"
                        />
                        <span className="block bg-[#F1F5F9] px-2 py-1 text-center text-xs font-semibold text-[#475569]">
                          Klik perbesar KTP
                        </span>
                      </button>
                    ) : (
                      <div className="flex h-44 items-center justify-center text-sm font-semibold text-[#64748B]">
                        Tidak ada foto KTP
                      </div>
                    )}
                  </div>
                )}
              </div>

              {wargaDetailModal.kind === "anak" ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {[
                    { label: "Kategori", value: "Anak (Tanpa KTP / NIK)" },
                    {
                      label: "Usia",
                      value:
                        wargaDetailModal.age_years != null
                          ? `${wargaDetailModal.age_years} tahun`
                          : "-",
                    },
                    {
                      label: "Orang Tua / Wali",
                      value: wargaDetailModal.guardian_name?.trim() || "Tidak diisi",
                    },
                    {
                      label: "Tanggal Daftar",
                      value: formatTanggalIndo(wargaDetailModal.created_at),
                    },
                    ...(wargaDetailModal.qr_expires_at
                      ? [
                          {
                            label: "Masa Berlaku QR",
                            value: `${formatTanggalIndo(wargaDetailModal.qr_expires_at)} WIB${
                              wargaDetailModal.qr_expired ? " (Kedaluwarsa)" : ""
                            }`,
                          },
                        ]
                      : []),
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="rounded-[10px] border-[2px] border-[#111111] bg-[#FFF6E0]/60 px-3 py-2"
                    >
                      <p className="text-xs font-bold uppercase tracking-wide text-[#475569]">
                        {item.label}
                      </p>
                      <p className="mt-0.5 text-base font-semibold text-[#111111]">
                        {item.value}
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {[
                    { label: "NIK", value: wargaDetailModal.nik || "-", mono: true },
                    { label: "Nama Lengkap", value: wargaDetailModal.nama || "-" },
                    {
                      label: "Tempat Lahir",
                      value: wargaDetailModal.biodata.tempat_lahir || "-",
                    },
                    {
                      label: "Tanggal Lahir",
                      value: wargaDetailModal.biodata.tanggal_lahir || "-",
                      mono: true,
                    },
                    {
                      label: "Jenis Kelamin",
                      value: wargaDetailModal.biodata.jenis_kelamin || "-",
                    },
                    { label: "Alamat", value: wargaDetailModal.biodata.alamat || "-" },
                    {
                      label: "RT / RW",
                      value: wargaDetailModal.biodata.rt_rw || "-",
                      mono: true,
                    },
                    {
                      label: "Kel / Desa",
                      value: wargaDetailModal.biodata.kel_desa || "-",
                    },
                    {
                      label: "Kecamatan",
                      value: wargaDetailModal.biodata.kecamatan || "-",
                    },
                    { label: "Agama", value: wargaDetailModal.biodata.agama || "-" },
                    {
                      label: "Status Perkawinan",
                      value: wargaDetailModal.biodata.status_perkawinan || "-",
                    },
                    {
                      label: "Pekerjaan",
                      value: wargaDetailModal.biodata.pekerjaan || "-",
                    },
                    ...Object.entries(wargaDetailModal.biodata)
                      .filter(
                        ([key, val]) =>
                          Boolean(val) &&
                          ![
                            "tempat_lahir",
                            "tanggal_lahir",
                            "jenis_kelamin",
                            "alamat",
                            "rt_rw",
                            "kel_desa",
                            "kecamatan",
                            "agama",
                            "status_perkawinan",
                            "pekerjaan",
                          ].includes(key)
                      )
                      .map(([key, val]) => ({
                        label: key.replace(/_/g, " "),
                        value: String(val),
                      })),
                    {
                      label: "Tanggal Daftar",
                      value: formatTanggalIndo(wargaDetailModal.created_at),
                    },
                    ...(wargaDetailModal.qr_expires_at
                      ? [
                          {
                            label: "Masa Berlaku QR",
                            value: `${formatTanggalIndo(wargaDetailModal.qr_expires_at)} WIB${
                              wargaDetailModal.qr_expired ? " (Kedaluwarsa)" : ""
                            }`,
                          },
                        ]
                      : []),
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="rounded-[10px] border-[2px] border-[#111111] bg-[#FFF6E0]/60 px-3 py-2"
                    >
                      <p className="text-xs font-bold uppercase tracking-wide text-[#475569]">
                        {item.label}
                      </p>
                      <p
                        className={`mt-0.5 break-words text-base font-semibold text-[#111111] ${
                          item.mono ? "font-mono" : ""
                        }`}
                      >
                        {item.value}
                      </p>
                    </div>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 border-t-2 border-dashed border-[#111111] pt-4 sm:grid-cols-2">
                <div className="rounded-[10px] border-[2px] border-[#111111] bg-white px-3 py-2">
                  <p className="text-xs font-bold uppercase tracking-wide text-[#475569]">
                    Kode Tiket QR
                  </p>
                  <p className="mt-0.5 break-all font-mono text-sm font-bold text-[#111111]">
                    {wargaDetailModal.qr_token || "-"}
                  </p>
                </div>
                <div className="rounded-[10px] border-[2px] border-[#111111] bg-white px-3 py-2">
                  <p className="text-xs font-bold uppercase tracking-wide text-[#475569]">
                    Status Golden Ticket
                  </p>
                  <p className="mt-0.5 text-sm font-bold text-[#111111]">
                    {wargaDetailModal.golden_ticket
                      ? `Ya${wargaDetailModal.golden_ticket_by ? ` — oleh ${wargaDetailModal.golden_ticket_by}` : ""}${wargaDetailModal.golden_ticket_at ? ` (${formatTanggalIndo(wargaDetailModal.golden_ticket_at)})` : ""}`
                      : "Belum mendapat Golden Ticket"}
                  </p>
                </div>
                <div className="rounded-[10px] border-[2px] border-[#111111] bg-white px-3 py-2 sm:col-span-2">
                  <p className="text-xs font-bold uppercase tracking-wide text-[#475569]">
                    Lokasi Pendaftaran (GPS)
                  </p>
                  {wargaDetailModal.reg_latitude != null &&
                  wargaDetailModal.reg_longitude != null ? (
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-sm font-semibold text-[#111111]">
                        {wargaDetailModal.reg_location_label ||
                          `${wargaDetailModal.reg_latitude.toFixed(5)}, ${wargaDetailModal.reg_longitude.toFixed(5)}`}
                        {wargaDetailModal.reg_accuracy != null
                          ? ` (±${Math.round(wargaDetailModal.reg_accuracy)}m)`
                          : ""}
                      </span>
                      <a
                        href={`https://www.google.com/maps?q=${wargaDetailModal.reg_latitude},${wargaDetailModal.reg_longitude}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[36px] items-center rounded-lg border-2 border-[#111111] bg-[#4D7CFF] px-3 text-xs font-bold text-white hover:opacity-90"
                      >
                        Buka Google Maps
                      </a>
                    </div>
                  ) : (
                    <p className="mt-0.5 text-sm font-medium text-[#64748B]">
                      Lokasi tidak tercatat
                    </p>
                  )}
                </div>
              </div>

              {wargaDetailModal.is_banned && (
                <div className="rounded-[10px] border-[2px] border-[#111111] bg-[#FEF2F2] px-4 py-3">
                  <p className="text-sm font-extrabold text-[#991B1B]">
                    Warga sedang diblokir / ban
                  </p>
                  <p className="mt-0.5 text-sm text-[#991B1B]">
                    Alasan: {wargaDetailModal.ban_reason || "-"}
                  </p>
                  {wargaDetailModal.banned_at && (
                    <p className="mt-0.5 text-xs text-[#991B1B]">
                      Waktu ban: {formatTanggalIndo(wargaDetailModal.banned_at)}
                    </p>
                  )}
                </div>
              )}

              <div className="flex flex-wrap justify-end gap-2 pt-2">
                {wargaDetailModal.qr_token && (
                  <button
                    type="button"
                    onClick={() =>
                      void downloadQrPng(wargaDetailModal.qr_token!, wargaDetailModal.nama)
                    }
                    className="min-h-[44px] rounded-[10px] border-[2px] border-[#111111] bg-[#FFC700] px-4 text-sm font-bold text-[#111111]"
                  >
                    Download QR (PNG)
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setWargaDetailModal(null)}
                  className="min-h-[44px] rounded-[10px] border-[2px] border-[#111111] bg-white px-5 text-sm font-bold text-[#111111] hover:bg-[#F1F5F9]"
                >
                  Tutup
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Lightbox Foto Wajah / KTP */}
      {lightboxImg && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[60] flex items-center justify-center bg-[#111111]/85 p-4"
          onClick={() => setLightboxImg(null)}
        >
          <div
            className="w-full max-w-3xl overflow-hidden rounded-[12px] border-[3px] border-[#111111] bg-white shadow-[6px_6px_0_#111111]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b-[3px] border-[#111111] bg-[#FFF6E0] px-4 py-3">
              <p className="text-base font-extrabold text-[#111111]">{lightboxImg.title}</p>
              <button
                type="button"
                onClick={() => setLightboxImg(null)}
                className="min-h-[40px] rounded-[10px] border-[2px] border-[#111111] bg-white px-3 text-sm font-bold text-[#111111]"
              >
                Tutup
              </button>
            </div>
            <div className="bg-[#111111] p-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={lightboxImg.src}
                alt={lightboxImg.title}
                className="mx-auto max-h-[78vh] w-auto object-contain"
              />
            </div>
          </div>
        </div>
      )}

      {/* Modal Ban Warga */}
      {banModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#111111]/60 p-4">
          <form
            onSubmit={submitBan}
            className="w-full max-w-md space-y-4 rounded-[12px] border-[3px] border-[#111111] shadow-[4px_4px_0_#111111] bg-white p-6"
          >
            <h2 className="text-xl font-bold text-[#111111]">Ban Warga</h2>
            <p className="text-base text-[#475569]">
              Warga: <span className="font-semibold text-[#111111]">{banModal.nama}</span>
            </p>
            <div>
              <label className="block text-sm font-medium text-[#111111]">Alasan Ban</label>
              <textarea
                required
                rows={3}
                value={banModal.reason}
                onChange={(e) => setBanModal({ ...banModal, reason: e.target.value })}
                className="mt-1 w-full rounded-[10px] border-[2px] border-[#111111] bg-white px-3 py-2 text-base text-[#111111]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setBanModal(null)}
                className="min-h-[48px] rounded-[10px] border-[2px] border-[#111111] bg-white px-4 text-base font-medium text-[#111111] hover:bg-[#F1F5F9]"
              >
                Batal
              </button>
              <button
                type="submit"
                className="min-h-[48px] rounded-lg bg-[#FF4D4D] px-5 text-base font-semibold text-white"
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

function StatCard({
  label,
  value,
  danger,
}: {
  label: string;
  value: number;
  danger?: boolean;
}) {
  return (
    <div
      className={`rounded-xl border p-5 ${
        danger ? "border-[#FCA5A5] bg-[#FEF2F2]" : "border-[#111111] bg-white"
      }`}
    >
      <p className={`text-sm font-medium ${danger ? "text-[#991B1B]" : "text-[#475569]"}`}>
        {label}
      </p>
      <p
        className={`mt-1 font-mono text-3xl font-bold ${
          danger ? "text-[#B91C1C]" : "text-[#111111]"
        }`}
      >
        {value}
      </p>
    </div>
  );
}
