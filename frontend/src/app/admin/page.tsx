"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  adminBanWarga,
  adminCreateBooth,
  adminCreatePetugas,
  adminDeleteBooth,
  adminDeleteLog,
  adminDeletePetugas,
  adminDeleteUndianWinner,
  adminDeleteWarga,
  adminDrawUndian,
  adminGetGolden,
  adminGetUndian,
  adminListAuditLogs,
  adminListBans,
  adminListBooths,
  adminListLogs,
  adminListPetugas,
  adminListWarga,
  adminResetUndian,
  adminSetGoldenManual,
  adminUnbanWarga,
  adminUpdateGoldenSettings,
  adminUpdatePetugas,
  adminUpdateWarga,
  clearPetugasToken,
  getAdminStats,
  getPetugasMe,
  getPetugasToken,
  petugasLogout,
} from "@/lib/api";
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
  BoothItem,
  PetugasSession,
  UndianPemenangItem,
} from "@/types/ocr";

type Tab = "ringkasan" | "warga" | "petugas" | "bans" | "logs" | "undian" | "golden" | "audit";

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
  const [petugasItems, setPetugasItems] = useState<AdminPetugasItem[]>([]);
  const [banItems, setBanItems] = useState<AdminBanItem[]>([]);
  const [logItems, setLogItems] = useState<AdminLogItem[]>([]);
  const [auditItems, setAuditItems] = useState<AuditLogItem[]>([]);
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

  // Golden ticket & booth state
  const [goldenData, setGoldenData] = useState<AdminGoldenOverview | null>(null);
  const [goldenProbInput, setGoldenProbInput] = useState("0.05");
  const [goldenQuotaInput, setGoldenQuotaInput] = useState("100");
  const [boothItems, setBoothItems] = useState<BoothItem[]>([]);
  const [newBoothKode, setNewBoothKode] = useState("");
  const [newBoothNama, setNewBoothNama] = useState("");

  // Modals
  const [petugasModal, setPetugasModal] = useState<{
    mode: "create" | "edit";
    id?: string;
    username: string;
    nama: string;
    role: "petugas" | "admin";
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
  } | null>(null);

  const [banModal, setBanModal] = useState<{ id: string; nama: string; reason: string } | null>(
    null
  );

  useEffect(() => {
    const saved = getPetugasToken();
    if (!saved) {
      router.replace("/petugas/login");
      return;
    }
    setToken(saved);
    getPetugasMe(saved)
      .then((me) => {
        if (me.role !== "admin") {
          router.replace("/petugas");
          return;
        }
        setSession(me);
      })
      .catch(() => {
        clearPetugasToken();
        router.replace("/petugas/login");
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
          const data = await adminListWarga(authToken, {
            q: wargaQuery,
            banned: bannedParam,
            kind: wargaKindFilter,
          });
          setWargaItems(data.items);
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
          const [g, b] = await Promise.all([
            adminGetGolden(authToken),
            adminListBooths(authToken),
          ]);
          setGoldenData(g);
          setGoldenProbInput(String(g.golden_probability));
          setGoldenQuotaInput(String(g.golden_quota));
          setBoothItems(b);
        } else if (activeTab === "audit") {
          setAuditItems(await adminListAuditLogs(authToken));
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Gagal memuat data.");
      }
    },
    [wargaQuery, wargaBanFilter, wargaKindFilter, logStatus, logDate]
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

  const handleRealtimeEvent = useCallback(() => {
    if (!token || !session) return;
    void loadTabData(tab, token);
  }, [token, session, tab, loadTabData]);

  const { isLive } = useRealtimeEvents(token && session ? token : null, handleRealtimeEvent);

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
        });
        setSuccessMsg("Akun petugas berhasil ditambahkan.");
      } else if (petugasModal.id) {
        await adminUpdatePetugas(token, petugasModal.id, {
          nama: petugasModal.nama,
          role: petugasModal.role,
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
      <main className="min-h-screen bg-[#F8FAFC] px-4 py-12 text-center text-base text-[#475569]">
        Memuat dashboard admin...
      </main>
    );
  }

  if (!session) return null;

  return (
    <main className="min-h-screen bg-[#F8FAFC] px-4 py-6 sm:px-6 sm:py-10">
      <div className="mx-auto w-full max-w-6xl space-y-6">
        <header className="rounded-xl border border-[#CBD5E1] bg-white p-5 sm:p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <p className="text-sm font-semibold uppercase tracking-wide text-[#2563EB]">
                  Gerbang Warga — Admin
                </p>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                    isLive
                      ? "border-[#6EE7B7] bg-[#ECFDF5] text-[#065F46]"
                      : "border-[#CBD5E1] bg-[#F1F5F9] text-[#64748B]"
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${isLive ? "bg-[#059669]" : "bg-[#94A3B8]"}`}
                  />
                  {isLive ? "Live" : "Offline"}
                </span>
              </div>
              <h1 className="mt-1 text-2xl font-bold text-[#0F172A]">
                Dashboard Admin
              </h1>
              <p className="text-sm text-[#475569]">Masuk sebagai {session.nama}</p>
            </div>
            <div className="flex flex-wrap gap-3">
              <Link
                href="/booth"
                className="inline-flex min-h-[48px] items-center justify-center rounded-lg border-2 border-[#111111] bg-[#FFC700] px-4 py-2 text-base font-bold text-[#111111]"
              >
                Mode Booth
              </Link>
              <Link
                href="/petugas"
                className="inline-flex min-h-[48px] items-center justify-center rounded-lg border border-[#2563EB] bg-white px-4 py-2 text-base font-semibold text-[#2563EB] hover:bg-[#EFF6FF]"
              >
                Buka Scanner Petugas
              </Link>
              <button
                type="button"
                onClick={handleLogout}
                className="min-h-[48px] rounded-lg border border-[#CBD5E1] bg-white px-4 py-2 text-base font-medium text-[#0F172A] hover:bg-[#F1F5F9]"
              >
                Keluar
              </button>
            </div>
          </div>

          <nav className="mt-5 flex flex-wrap gap-2">
            {(
              [
                ["ringkasan", "Ringkasan"],
                ["warga", "Warga"],
                ["petugas", "Petugas"],
                ["bans", "Daftar Ban"],
                ["logs", "Log Kunjungan"],
                ["undian", "Undian"],
                ["golden", "Golden Ticket"],
                ["audit", "Audit Log"],
              ] as [Tab, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setSuccessMsg(null);
                  setTab(key);
                }}
                className={`min-h-[48px] rounded-lg border px-4 py-2 text-base font-semibold ${
                  tab === key
                    ? "border-[#2563EB] bg-[#2563EB] text-white"
                    : "border-[#CBD5E1] bg-[#F8FAFC] text-[#0F172A] hover:bg-[#F1F5F9]"
                }`}
              >
                {label}
              </button>
            ))}
          </nav>
        </header>

        {errorMsg && (
          <div className="rounded-xl border border-[#FCA5A5] bg-[#FEF2F2] px-5 py-4 text-base font-medium text-[#991B1B]">
            {errorMsg}
          </div>
        )}
        {successMsg && (
          <div className="rounded-xl border border-[#6EE7B7] bg-[#ECFDF5] px-5 py-4 text-base font-medium text-[#065F46]">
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
          <section className="space-y-4 rounded-xl border border-[#CBD5E1] bg-white p-5 sm:p-6">
            <div className="flex flex-col gap-3 sm:flex-row">
              <input
                type="text"
                value={wargaQuery}
                onChange={(e) => setWargaQuery(e.target.value)}
                placeholder="Cari Nama atau NIK..."
                className="min-h-[48px] flex-1 rounded-lg border border-[#CBD5E1] bg-white px-4 py-2 text-base text-[#0F172A]"
              />
              <select
                value={wargaKindFilter}
                onChange={(e) =>
                  setWargaKindFilter(e.target.value as "all" | "dewasa" | "anak")
                }
                className="min-h-[48px] rounded-lg border border-[#CBD5E1] bg-white px-4 py-2 text-base text-[#0F172A]"
              >
                <option value="all">Semua Kategori</option>
                <option value="dewasa">Dewasa (KTP)</option>
                <option value="anak">Anak</option>
              </select>
              <select
                value={wargaBanFilter}
                onChange={(e) =>
                  setWargaBanFilter(e.target.value as "all" | "banned" | "active")
                }
                className="min-h-[48px] rounded-lg border border-[#CBD5E1] bg-white px-4 py-2 text-base text-[#0F172A]"
              >
                <option value="all">Semua Status</option>
                <option value="active">Aktif</option>
                <option value="banned">Di-ban</option>
              </select>
            </div>

            <div className="space-y-3">
              {wargaItems.length === 0 ? (
                <p className="py-6 text-center text-base text-[#475569]">Tidak ada data warga.</p>
              ) : (
                wargaItems.map((w) => (
                  <div
                    key={w.id}
                    className="flex flex-col gap-3 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-4 lg:flex-row lg:items-center lg:justify-between"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-lg font-bold text-[#0F172A]">{w.nama}</p>
                        <span
                          className={`rounded px-2 py-0.5 text-xs font-bold uppercase ${
                            w.kind === "anak"
                              ? "bg-[#4D7CFF] text-white"
                              : "bg-[#E2E8F0] text-[#0F172A]"
                          }`}
                        >
                          {w.kind === "anak" ? `Anak${w.age_years ? ` (${w.age_years} th)` : ""}` : "Dewasa"}
                        </span>
                        {w.is_banned && (
                          <span className="rounded bg-[#DC2626] px-2 py-0.5 text-xs font-bold text-white">
                            DI-BAN
                          </span>
                        )}
                      </div>
                      <p className="font-mono text-base text-[#475569]">
                        {w.nik || (w.kind === "anak" ? "Tanpa NIK (Anak)" : "-")}
                      </p>
                      {w.is_banned && w.ban_reason && (
                        <p className="text-sm text-[#991B1B]">Alasan: {w.ban_reason}</p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {w.qr_token && (
                        <button
                          type="button"
                          onClick={() => void downloadQrPng(w.qr_token!, w.nama)}
                          className="min-h-[44px] rounded-lg border border-[#2563EB] bg-white px-3 text-sm font-semibold text-[#2563EB]"
                        >
                          Download QR
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          if (!token) return;
                          try {
                            await adminSetGoldenManual(token, w.id, "grant");
                            setSuccessMsg(`Golden ticket diberikan manual kepada ${w.nama}.`);
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : "Gagal memberi golden.");
                          }
                        }}
                        className="min-h-[44px] rounded-lg border border-[#111111] bg-[#FFC700] px-3 text-sm font-bold text-[#111111]"
                      >
                        Beri Golden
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
                          })
                        }
                        className="min-h-[44px] rounded-lg border border-[#CBD5E1] bg-white px-3 text-sm font-semibold text-[#0F172A]"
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
                          className="min-h-[44px] rounded-lg border border-[#059669] bg-white px-3 text-sm font-semibold text-[#059669]"
                        >
                          Unban
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setBanModal({ id: w.id, nama: w.nama, reason: "" })}
                          className="min-h-[44px] rounded-lg bg-[#DC2626] px-3 text-sm font-semibold text-white"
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
                        className="min-h-[44px] rounded-lg border border-[#DC2626] bg-white px-3 text-sm font-semibold text-[#DC2626]"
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

        {/* TAB 3: PETUGAS */}
        {tab === "petugas" && (
          <section className="space-y-4 rounded-xl border border-[#CBD5E1] bg-white p-5 sm:p-6">
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() =>
                  setPetugasModal({
                    mode: "create",
                    username: "",
                    nama: "",
                    role: "petugas",
                    password: "",
                  })
                }
                className="min-h-[48px] rounded-lg bg-[#059669] px-5 py-2 text-base font-semibold text-white"
              >
                Tambah Petugas
              </button>
            </div>

            <div className="space-y-3">
              {petugasItems.map((p) => (
                <div
                  key={p.id}
                  className="flex flex-col gap-3 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="text-lg font-bold text-[#0F172A]">{p.nama}</p>
                      <span
                        className={`rounded px-2 py-0.5 text-xs font-bold uppercase ${
                          p.role === "admin"
                            ? "bg-[#2563EB] text-white"
                            : "bg-[#E2E8F0] text-[#0F172A]"
                        }`}
                      >
                        {p.role}
                      </span>
                    </div>
                    <p className="font-mono text-sm text-[#475569]">@{p.username}</p>
                    <p className="mt-1 text-sm text-[#475569]">
                      Didaftarkan: <span className="font-semibold text-[#0F172A]">{p.total_didaftarkan ?? 0}</span>
                      {" · "}
                      Discan: <span className="font-semibold text-[#0F172A]">{p.total_discan ?? 0}</span>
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
                          password: "",
                        })
                      }
                      className="min-h-[44px] rounded-lg border border-[#CBD5E1] bg-white px-4 text-sm font-semibold text-[#0F172A]"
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
                        className="min-h-[44px] rounded-lg border border-[#DC2626] bg-white px-4 text-sm font-semibold text-[#DC2626]"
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
          <section className="space-y-3 rounded-xl border border-[#CBD5E1] bg-white p-5 sm:p-6">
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
                    className="min-h-[48px] shrink-0 rounded-lg bg-white px-4 text-base font-semibold text-[#0F172A] border border-[#CBD5E1]"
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
          <section className="space-y-4 rounded-xl border border-[#CBD5E1] bg-white p-5 sm:p-6">
            <div className="flex flex-col gap-3 sm:flex-row">
              <select
                value={logStatus}
                onChange={(e) => setLogStatus(e.target.value)}
                className="min-h-[48px] rounded-lg border border-[#CBD5E1] bg-white px-4 text-base text-[#0F172A]"
              >
                <option value="">Semua Status</option>
                <option value="diterima">Diizinkan Masuk</option>
                <option value="ditolak">Ditolak</option>
              </select>
              <input
                type="date"
                value={logDate}
                onChange={(e) => setLogDate(e.target.value)}
                className="min-h-[48px] rounded-lg border border-[#CBD5E1] bg-white px-4 text-base text-[#0F172A]"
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
                    className="flex flex-col gap-2 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div>
                      <p className="text-base font-bold text-[#0F172A]">
                        {l.warga_nama}{" "}
                        <span className="font-mono text-sm font-normal text-[#475569]">
                          ({l.warga_nik})
                        </span>
                      </p>
                      <p className="text-sm text-[#475569]">
                        {formatTanggalIndo(l.waktu_masuk)} — Petugas: {l.petugas_nama || "-"}
                      </p>
                      {l.catatan && (
                        <p className="text-sm text-[#0F172A]">Catatan: {l.catatan}</p>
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
                        className="min-h-[40px] rounded-lg border border-[#DC2626] bg-white px-3 text-sm font-semibold text-[#DC2626]"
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
              <div className="rounded-xl border border-[#CBD5E1] bg-white p-5">
                <p className="text-sm font-medium text-[#475569]">Total Peserta Undian</p>
                <p className="mt-1 font-mono text-3xl font-bold text-[#0F172A]">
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

            <div className="rounded-xl border border-[#CBD5E1] bg-white p-5 sm:p-6">
              <h2 className="text-xl font-semibold text-[#0F172A]">Panel Kocok Undian</h2>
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
                  className="min-h-[48px] flex-1 rounded-lg border border-[#CBD5E1] bg-white px-4 py-2.5 text-base text-[#0F172A] placeholder-[#94A3B8] focus:border-[#2563EB] focus:outline-none disabled:bg-[#F1F5F9]"
                />
                <button
                  type="button"
                  disabled={drawing || (undianData?.sisa_peserta ?? 0) === 0}
                  onClick={() => void handleDrawUndian()}
                  className="min-h-[48px] rounded-lg bg-[#059669] px-6 py-2.5 text-base font-semibold text-white hover:bg-[#047857] disabled:cursor-not-allowed disabled:bg-[#CBD5E1] disabled:text-[#64748B]"
                >
                  {drawing ? "Mengocok..." : "Kocok Pemenang"}
                </button>
              </div>

              {(drawing || drawPreview || lastWinner) && (
                <div
                  className={`mt-5 rounded-xl border-2 p-6 text-center ${
                    lastWinner && !drawing
                      ? "border-[#059669] bg-[#ECFDF5]"
                      : "border-[#2563EB] bg-[#EFF6FF]"
                  }`}
                >
                  <p className="text-sm font-semibold uppercase tracking-wide text-[#475569]">
                    {drawing ? "Sedang Mengocok Nomor..." : "Pemenang Resmi Undian"}
                  </p>
                  <p className="mt-2 font-mono text-4xl font-bold text-[#0F172A] sm:text-5xl">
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

            <div className="rounded-xl border border-[#CBD5E1] bg-white p-5 sm:p-6">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <h2 className="text-xl font-semibold text-[#0F172A]">Riwayat Pemenang</h2>
                {(undianData?.pemenang.length ?? 0) > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleResetUndian()}
                    className="min-h-[44px] rounded-lg border-2 border-[#DC2626] bg-white px-4 py-2 text-sm font-semibold text-[#DC2626] hover:bg-[#FEF2F2]"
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
                      className="flex flex-col gap-3 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-4 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div>
                        <p className="text-base font-bold text-[#0F172A]">
                          <span className="mr-2 rounded bg-[#059669] px-2 py-0.5 font-mono text-sm text-white">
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
                        className="min-h-[40px] w-fit rounded-lg border border-[#FCA5A5] bg-white px-3 py-1.5 text-sm font-semibold text-[#DC2626] hover:bg-[#FEF2F2]"
                      >
                        Hapus
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-4 rounded-xl border border-[#CBD5E1] bg-white p-5 sm:p-6">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <h2 className="text-xl font-semibold text-[#0F172A]">Daftar Peserta Undian</h2>
                <input
                  type="text"
                  value={undianSearch}
                  onChange={(e) => setUndianSearch(e.target.value)}
                  placeholder="Cari nama, NIK, atau nomor undian..."
                  className="min-h-[48px] w-full rounded-lg border border-[#CBD5E1] bg-white px-4 py-2 text-base text-[#0F172A] placeholder-[#94A3B8] focus:border-[#2563EB] focus:outline-none sm:max-w-sm"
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
                        <tr className="border-b border-[#CBD5E1] bg-[#F8FAFC] text-sm font-semibold text-[#475569]">
                          <th className="px-3 py-3">No. Undian</th>
                          <th className="px-3 py-3">Nama</th>
                          <th className="px-3 py-3">NIK</th>
                          <th className="px-3 py-3">Waktu Check-in</th>
                          <th className="px-3 py-3">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0]">
                        {filtered.map((p) => (
                          <tr key={p.kunjungan_id} className="hover:bg-[#F8FAFC]">
                            <td className="px-3 py-3 font-mono font-bold text-[#1D4ED8]">
                              {p.nomor_undian}
                            </td>
                            <td className="px-3 py-3 font-medium text-[#0F172A]">{p.nama}</td>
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
        {/* TAB: GOLDEN TICKET & BOOTH */}
        {tab === "golden" && (
          <section className="space-y-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
              <div className="rounded-xl border border-[#CBD5E1] bg-white p-5">
                <p className="text-sm font-medium text-[#475569]">Kuota Total</p>
                <p className="mt-1 font-mono text-3xl font-bold text-[#0F172A]">
                  {goldenData?.golden_quota ?? 0}
                </p>
              </div>
              <div className="rounded-xl border-2 border-[#111111] bg-[#FFC700] p-5">
                <p className="text-sm font-bold text-[#111111]">Diberikan</p>
                <p className="mt-1 font-mono text-3xl font-extrabold text-[#111111]">
                  {goldenData?.golden_given ?? 0}
                </p>
              </div>
              <div className="rounded-xl border border-[#6EE7B7] bg-[#ECFDF5] p-5">
                <p className="text-sm font-medium text-[#065F46]">Sudah Ditukar</p>
                <p className="mt-1 font-mono text-3xl font-bold text-[#065F46]">
                  {goldenData?.golden_redeemed ?? 0}
                </p>
              </div>
              <div className="rounded-xl border border-[#93C5FD] bg-[#EFF6FF] p-5">
                <p className="text-sm font-medium text-[#1E3A8A]">Sisa Kuota</p>
                <p className="mt-1 font-mono text-3xl font-bold text-[#1E3A8A]">
                  {goldenData?.golden_remaining ?? 0}
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-[#CBD5E1] bg-white p-5 sm:p-6">
              <h2 className="text-xl font-semibold text-[#0F172A]">Pengaturan Peluang & Kuota</h2>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!token) return;
                  setErrorMsg(null);
                  setSuccessMsg(null);
                  try {
                    const p = Number.parseFloat(goldenProbInput);
                    const q = Number.parseInt(goldenQuotaInput, 10);
                    await adminUpdateGoldenSettings(token, p, q);
                    setSuccessMsg("Pengaturan Golden Ticket berhasil disimpan.");
                    await loadTabData("golden", token);
                  } catch (err) {
                    setErrorMsg(err instanceof Error ? err.message : "Gagal menyimpan pengaturan.");
                  }
                }}
                className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3"
              >
                <div>
                  <label className="block text-sm font-semibold text-[#0F172A]">
                    Peluang (0–1, mis. 0.05 = 5%)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max="1"
                    value={goldenProbInput}
                    onChange={(e) => setGoldenProbInput(e.target.value)}
                    className="mt-1 min-h-[48px] w-full rounded-lg border border-[#CBD5E1] bg-white px-3 font-mono text-base text-[#0F172A]"
                  />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-[#0F172A]">
                    Kuota Total Golden Ticket
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={goldenQuotaInput}
                    onChange={(e) => setGoldenQuotaInput(e.target.value)}
                    className="mt-1 min-h-[48px] w-full rounded-lg border border-[#CBD5E1] bg-white px-3 font-mono text-base text-[#0F172A]"
                  />
                </div>
                <div className="flex items-end">
                  <button
                    type="submit"
                    className="min-h-[48px] w-full rounded-lg bg-[#059669] px-5 text-base font-semibold text-white hover:bg-[#047857]"
                  >
                    Simpan Pengaturan
                  </button>
                </div>
              </form>
            </div>

            <div className="rounded-xl border border-[#CBD5E1] bg-white p-5 sm:p-6">
              <h2 className="text-xl font-semibold text-[#0F172A]">Daftar Booth</h2>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!token || !newBoothKode.trim() || !newBoothNama.trim()) return;
                  try {
                    await adminCreateBooth(token, {
                      kode: newBoothKode.trim(),
                      nama: newBoothNama.trim(),
                      aktif: true,
                    });
                    setNewBoothKode("");
                    setNewBoothNama("");
                    setSuccessMsg("Booth berhasil ditambahkan.");
                    await loadTabData("golden", token);
                  } catch (err) {
                    setErrorMsg(err instanceof Error ? err.message : "Gagal menambah booth.");
                  }
                }}
                className="mt-4 flex flex-col gap-3 sm:flex-row"
              >
                <input
                  type="text"
                  value={newBoothKode}
                  onChange={(e) => setNewBoothKode(e.target.value)}
                  placeholder="Kode (mis. B1)"
                  className="min-h-[48px] rounded-lg border border-[#CBD5E1] bg-white px-3 font-mono text-base text-[#0F172A] sm:w-40"
                />
                <input
                  type="text"
                  value={newBoothNama}
                  onChange={(e) => setNewBoothNama(e.target.value)}
                  placeholder="Nama booth (mis. Booth Utara)"
                  className="min-h-[48px] flex-1 rounded-lg border border-[#CBD5E1] bg-white px-3 text-base text-[#0F172A]"
                />
                <button
                  type="submit"
                  className="min-h-[48px] rounded-lg bg-[#2563EB] px-5 text-base font-semibold text-white hover:bg-[#1D4ED8]"
                >
                  Tambah Booth
                </button>
              </form>

              <div className="mt-4 space-y-2">
                {boothItems.length === 0 ? (
                  <p className="text-sm text-[#475569]">Belum ada booth terdaftar.</p>
                ) : (
                  boothItems.map((b) => (
                    <div
                      key={b.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] px-4 py-3"
                    >
                      <div>
                        <span className="font-mono font-bold text-[#0F172A]">{b.kode}</span>
                        <span className="mx-2 text-[#94A3B8]">—</span>
                        <span className="font-medium text-[#0F172A]">{b.nama}</span>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!token) return;
                          await adminDeleteBooth(token, b.id);
                          await loadTabData("golden", token);
                        }}
                        className="min-h-[38px] rounded-lg border border-[#FCA5A5] bg-white px-3 text-sm font-semibold text-[#DC2626]"
                      >
                        Hapus
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="rounded-xl border border-[#CBD5E1] bg-white p-5 sm:p-6">
              <h2 className="text-xl font-semibold text-[#0F172A]">Pemegang Golden Ticket</h2>
              {(goldenData?.items.length ?? 0) === 0 ? (
                <p className="py-6 text-center text-base text-[#475569]">
                  Belum ada warga yang mendapatkan Golden Ticket.
                </p>
              ) : (
                <div className="mt-4 space-y-2">
                  {goldenData?.items.map((g) => (
                    <div
                      key={g.id}
                      className="flex flex-col gap-2 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-4 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div>
                        <p className="font-bold text-[#0F172A]">
                          {g.nama}{" "}
                          <span className="ml-1 rounded bg-[#E2E8F0] px-2 py-0.5 text-xs uppercase text-[#0F172A]">
                            {g.kind}
                          </span>
                        </p>
                        <p className="font-mono text-xs text-[#475569]">
                          {g.qr_token} ·{" "}
                          {g.redeemed_at
                            ? `Ditukar ${formatTanggalIndo(g.redeemed_at)}${g.redeemed_booth ? ` di ${g.redeemed_booth}` : ""}`
                            : "Belum ditukar"}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!token) return;
                          await adminSetGoldenManual(token, g.id, "revoke");
                          setSuccessMsg(`Golden ticket dicabut dari ${g.nama}.`);
                          await loadTabData("golden", token);
                        }}
                        className="min-h-[40px] w-fit rounded-lg border border-[#FCA5A5] bg-white px-3 text-sm font-semibold text-[#DC2626]"
                      >
                        Cabut Golden
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}
        {/* TAB 6: AUDIT LOG (APPEND-ONLY) */}
        {tab === "audit" && (
          <section className="space-y-3 rounded-xl border border-[#CBD5E1] bg-white p-5 sm:p-6">
            <div>
              <h2 className="text-xl font-semibold text-[#0F172A]">Audit Log Aksi Sensitif</h2>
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
                    className="rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="rounded bg-[#0F172A] px-2.5 py-0.5 font-mono text-xs font-bold text-white">
                        {a.action}
                      </span>
                      <span className="text-xs text-[#64748B]">
                        {formatTanggalIndo(a.created_at)}
                      </span>
                    </div>
                    <p className="mt-1.5 text-sm text-[#0F172A]">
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

      {/* Modal Tambah / Edit Petugas */}
      {petugasModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/60 p-4">
          <form
            onSubmit={submitPetugasModal}
            className="w-full max-w-md space-y-4 rounded-xl border border-[#CBD5E1] bg-white p-6"
          >
            <h2 className="text-xl font-bold text-[#0F172A]">
              {petugasModal.mode === "create" ? "Tambah Petugas" : "Edit Akun Petugas"}
            </h2>
            {petugasModal.mode === "create" && (
              <div>
                <label className="block text-sm font-medium text-[#0F172A]">Username</label>
                <input
                  required
                  value={petugasModal.username}
                  onChange={(e) =>
                    setPetugasModal({ ...petugasModal, username: e.target.value })
                  }
                  className="mt-1 min-h-[48px] w-full rounded-lg border border-[#CBD5E1] bg-white px-3 text-base text-[#0F172A] placeholder-[#64748B]"
                />
              </div>
            )}
            <div>
              <label className="block text-sm font-medium text-[#0F172A]">Nama</label>
              <input
                required
                value={petugasModal.nama}
                onChange={(e) => setPetugasModal({ ...petugasModal, nama: e.target.value })}
                className="mt-1 min-h-[48px] w-full rounded-lg border border-[#CBD5E1] bg-white px-3 text-base text-[#0F172A] placeholder-[#64748B]"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-[#0F172A]">Role</label>
              <select
                value={petugasModal.role}
                onChange={(e) =>
                  setPetugasModal({
                    ...petugasModal,
                    role: e.target.value as "petugas" | "admin",
                  })
                }
                className="mt-1 min-h-[48px] w-full rounded-lg border border-[#CBD5E1] bg-white px-3 text-base text-[#0F172A]"
              >
                <option value="petugas">petugas</option>
                <option value="admin">admin</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-[#0F172A]">
                Password {petugasModal.mode === "edit" && "(kosongkan jika tidak diubah)"}
              </label>
              <input
                type="password"
                required={petugasModal.mode === "create"}
                value={petugasModal.password}
                onChange={(e) =>
                  setPetugasModal({ ...petugasModal, password: e.target.value })
                }
                className="mt-1 min-h-[48px] w-full rounded-lg border border-[#CBD5E1] bg-white px-3 text-base text-[#0F172A] placeholder-[#64748B]"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPetugasModal(null)}
                className="min-h-[48px] rounded-lg border border-[#CBD5E1] bg-white px-4 text-base font-medium text-[#0F172A] hover:bg-[#F1F5F9]"
              >
                Batal
              </button>
              <button
                type="submit"
                className="min-h-[48px] rounded-lg bg-[#2563EB] px-5 text-base font-semibold text-white"
              >
                Simpan
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Edit Warga */}
      {wargaEditModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/60 p-4">
          <form
            onSubmit={submitWargaEdit}
            className="max-h-[90vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-xl border border-[#CBD5E1] bg-white p-6"
          >
            <h2 className="text-xl font-bold text-[#0F172A]">Edit Biodata Warga</h2>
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
                <label className="block text-sm font-medium text-[#0F172A]">{label}</label>
                <input
                  required={field === "nik" || field === "nama"}
                  value={wargaEditModal[field]}
                  onChange={(e) =>
                    setWargaEditModal({ ...wargaEditModal, [field]: e.target.value })
                  }
                  className="mt-1 min-h-[48px] w-full rounded-lg border border-[#CBD5E1] bg-white px-3 text-base text-[#0F172A]"
                />
              </div>
            ))}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setWargaEditModal(null)}
                className="min-h-[48px] rounded-lg border border-[#CBD5E1] bg-white px-4 text-base font-medium text-[#0F172A] hover:bg-[#F1F5F9]"
              >
                Batal
              </button>
              <button
                type="submit"
                className="min-h-[48px] rounded-lg bg-[#2563EB] px-5 text-base font-semibold text-white"
              >
                Simpan
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Ban Warga */}
      {banModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/60 p-4">
          <form
            onSubmit={submitBan}
            className="w-full max-w-md space-y-4 rounded-xl border border-[#CBD5E1] bg-white p-6"
          >
            <h2 className="text-xl font-bold text-[#0F172A]">Ban Warga</h2>
            <p className="text-base text-[#475569]">
              Warga: <span className="font-semibold text-[#0F172A]">{banModal.nama}</span>
            </p>
            <div>
              <label className="block text-sm font-medium text-[#0F172A]">Alasan Ban</label>
              <textarea
                required
                rows={3}
                value={banModal.reason}
                onChange={(e) => setBanModal({ ...banModal, reason: e.target.value })}
                className="mt-1 w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-base text-[#0F172A]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setBanModal(null)}
                className="min-h-[48px] rounded-lg border border-[#CBD5E1] bg-white px-4 text-base font-medium text-[#0F172A] hover:bg-[#F1F5F9]"
              >
                Batal
              </button>
              <button
                type="submit"
                className="min-h-[48px] rounded-lg bg-[#DC2626] px-5 text-base font-semibold text-white"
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
        danger ? "border-[#FCA5A5] bg-[#FEF2F2]" : "border-[#CBD5E1] bg-white"
      }`}
    >
      <p className={`text-sm font-medium ${danger ? "text-[#991B1B]" : "text-[#475569]"}`}>
        {label}
      </p>
      <p
        className={`mt-1 font-mono text-3xl font-bold ${
          danger ? "text-[#DC2626]" : "text-[#0F172A]"
        }`}
      >
        {value}
      </p>
    </div>
  );
}
