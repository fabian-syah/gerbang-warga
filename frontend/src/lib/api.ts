import type {
  OcrJobResponse,
  PetugasLoginResponse,
  PetugasSession,
  ResidentPayload,
  ResidentResponse,
  WargaDetailResponse,
} from "@/types/ocr";

export const API_BASE_URL = (process.env.NEXT_PUBLIC_API_URL || "http://localhost").replace(/\/+$/, "");
const TOKEN_KEY = "gw_petugas_token";

export function getPetugasToken(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(TOKEN_KEY);
}

export function setPetugasToken(token: string) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(TOKEN_KEY, token);
}

export function clearPetugasToken() {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  status: number;
  code?: string;
  banReason?: string;
  matchedBy?: string;
  similarity?: number;

  constructor(
    message: string,
    status: number,
    code?: string,
    extra?: { banReason?: string; matchedBy?: string; similarity?: number }
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.banReason = extra?.banReason;
    this.matchedBy = extra?.matchedBy;
    this.similarity = extra?.similarity;
  }
}

async function parseApiError(res: Response): Promise<ApiError> {
  try {
    const data = await res.json();
    const code = typeof data?.code === "string" ? data.code : undefined;
    const extra = {
      banReason: typeof data?.ban_reason === "string" ? data.ban_reason : undefined,
      matchedBy: typeof data?.matched_by === "string" ? data.matched_by : undefined,
      similarity: typeof data?.similarity === "number" ? data.similarity : undefined,
    };
    if (typeof data?.message === "string" && data.message.trim()) {
      return new ApiError(data.message, res.status, code, extra);
    }
    if (typeof data?.detail === "string" && data.detail.trim()) {
      return new ApiError(data.detail, res.status, code, extra);
    }
    if (typeof data?.error === "string" && data.error.trim()) {
      return new ApiError(data.error, res.status, code, extra);
    }
  } catch {
    // ignore parse error
  }
  return new ApiError(`Permintaan gagal (HTTP ${res.status}).`, res.status);
}

async function parseErrorMessage(res: Response): Promise<string> {
  return (await parseApiError(res)).message;
}

function handleNetworkError(err: unknown): never {
  if (err instanceof TypeError) {
    throw new Error(
      `Tidak dapat terhubung ke server (${API_BASE_URL}). Pastikan backend aktif dan alamat API benar.`
    );
  }
  if (err instanceof Error) throw err;
  throw new Error("Terjadi kesalahan jaringan yang tidak diketahui.");
}

export async function submitOcrJob(file: File, consent: boolean): Promise<{ job_id: string }> {
  const formData = new FormData();
  formData.append("consent", consent ? "true" : "false");
  formData.append("image", file);

  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/ocr/jobs`, {
      method: "POST",
      body: formData,
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as { job_id: string };
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function getOcrJob(jobId: string, signal?: AbortSignal): Promise<OcrJobResponse> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/ocr/jobs/${encodeURIComponent(jobId)}`, {
      method: "GET",
      signal,
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as OcrJobResponse;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    handleNetworkError(err);
  }
}

export async function getPublicConfig(): Promise<{ require_head_turn: boolean }> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/config/public`);
    if (!res.ok) return { require_head_turn: false };
    return (await res.json()) as { require_head_turn: boolean };
  } catch {
    return { require_head_turn: false };
  }
}

export async function createAnak(
  payload: import("@/types/ocr").AnakPayload,
  petugasToken?: string | null
): Promise<ResidentResponse> {
  const endpoint = petugasToken
    ? `${API_BASE_URL}/api/v1/petugas/warga/anak/daftar-langsung`
    : `${API_BASE_URL}/api/v1/warga/anak/daftar`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (petugasToken) {
    headers.Authorization = `Bearer ${petugasToken}`;
  }
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as ResidentResponse;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function createResident(
  payload: ResidentPayload,
  petugasToken?: string | null
): Promise<ResidentResponse> {
  const endpoint = petugasToken
    ? `${API_BASE_URL}/api/v1/petugas/warga/daftar-langsung`
    : `${API_BASE_URL}/api/v1/warga/daftar`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (petugasToken) {
    headers.Authorization = `Bearer ${petugasToken}`;
  }
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as ResidentResponse;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function petugasLogin(
  username: string,
  password: string
): Promise<PetugasLoginResponse> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/petugas/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as PetugasLoginResponse;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function petugasLogout(token: string): Promise<void> {
  try {
    await fetch(`${API_BASE_URL}/api/v1/petugas/logout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // ignore logout network errors
  }
}

export async function getPetugasMe(token: string): Promise<PetugasSession> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/petugas/me`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as PetugasSession;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function lookupWargaByQr(
  token: string,
  qrOrId: string
): Promise<WargaDetailResponse> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/petugas/scan/${encodeURIComponent(qrOrId.trim())}`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      }
    );
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as WargaDetailResponse;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function checkinWarga(
  token: string,
  wargaId: string,
  catatan?: string,
  nomorUndian?: string
): Promise<void> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/petugas/warga/${encodeURIComponent(wargaId)}/checkin`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          catatan: catatan || null,
          nomor_undian: nomorUndian?.trim() || null,
        }),
      }
    );
    if (!res.ok) throw await parseApiError(res);
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function verifyWargaFace(
  token: string,
  wargaId: string,
  faceBase64: string
): Promise<{ matched: boolean; similarity: number; threshold: number }> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/petugas/warga/${encodeURIComponent(wargaId)}/verify-face`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ face_base64: faceBase64 }),
      }
    );
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as { matched: boolean; similarity: number; threshold: number };
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminListAuditLogs(
  token: string
): Promise<import("@/types/ocr").AuditLogItem[]> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/audit-logs`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw await parseApiError(res);
    const data = (await res.json()) as { items: import("@/types/ocr").AuditLogItem[] };
    return data.items;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function tolakWarga(
  token: string,
  wargaId: string,
  catatan?: string
): Promise<void> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/petugas/warga/${encodeURIComponent(wargaId)}/tolak`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ catatan: catatan || null }),
      }
    );
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function banWarga(
  token: string,
  wargaId: string,
  reason: string
): Promise<void> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/petugas/warga/${encodeURIComponent(wargaId)}/ban`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ reason }),
      }
    );
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function unbanWarga(token: string, wargaId: string): Promise<void> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/petugas/warga/${encodeURIComponent(wargaId)}/unban`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }
    );
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function recordKunjungan(
  token: string,
  payload: { warga_id: string; status: "diterima" | "ditolak"; catatan?: string }
): Promise<{ id: string; status: string; waktu_masuk: string }> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/petugas/kunjungan`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as { id: string; status: string; waktu_masuk: string };
  } catch (err) {
    handleNetworkError(err);
  }
}

import type {
  AdminBanItem,
  AdminLogItem,
  AdminPetugasItem,
  AdminStats,
  AdminWargaItem,
} from "@/types/ocr";

export async function getPublicQrByNik(
  nik: string
): Promise<{ qr_token: string; nama_masked: string }> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/warga/qr-by-nik/${encodeURIComponent(nik.trim())}`,
      { method: "GET" }
    );
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as { qr_token: string; nama_masked: string };
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function getAdminStats(token: string): Promise<AdminStats> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/stats`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as AdminStats;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminListPetugas(token: string): Promise<AdminPetugasItem[]> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/petugas`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    const data = (await res.json()) as { items: AdminPetugasItem[] };
    return data.items;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminCreatePetugas(
  token: string,
  payload: { username: string; nama: string; password: string; role: "petugas" | "admin" }
): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/petugas`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminUpdatePetugas(
  token: string,
  id: string,
  payload: { nama: string; role: "petugas" | "admin"; password?: string }
): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/petugas/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminDeletePetugas(token: string, id: string): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/petugas/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminListWarga(
  token: string,
  params: { q?: string; banned?: boolean | null; kind?: "all" | "dewasa" | "anak" }
): Promise<{ total: number; items: AdminWargaItem[] }> {
  const qs = new URLSearchParams();
  if (params.q?.trim()) qs.set("q", params.q.trim());
  if (typeof params.banned === "boolean") qs.set("banned", String(params.banned));
  if (params.kind && params.kind !== "all") qs.set("kind", params.kind);
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/warga?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as { total: number; items: AdminWargaItem[] };
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminUpdateWarga(
  token: string,
  id: string,
  payload: Record<string, string | undefined> & { nik: string; nama: string }
): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/warga/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminDeleteWarga(token: string, id: string): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/warga/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminListBans(token: string): Promise<AdminBanItem[]> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/bans`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    const data = (await res.json()) as { items: AdminBanItem[] };
    return data.items;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminBanWarga(token: string, id: string, reason: string): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/warga/${encodeURIComponent(id)}/ban`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ reason }),
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminUnbanWarga(token: string, id: string): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/warga/${encodeURIComponent(id)}/unban`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminListLogs(
  token: string,
  params: { status?: string; date?: string }
): Promise<AdminLogItem[]> {
  const qs = new URLSearchParams();
  if (params.status) qs.set("status", params.status);
  if (params.date) qs.set("date", params.date);
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/logs?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    const data = (await res.json()) as { items: AdminLogItem[] };
    return data.items;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminDeleteLog(token: string, id: string): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/logs/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

import type { MyWargaItem } from "@/types/ocr";

export async function getMyWarga(
  token: string,
  params: { search?: string; filter?: "semua" | "didaftarkan" | "discan" | "diban" }
): Promise<MyWargaItem[]> {
  const qs = new URLSearchParams();
  if (params.search?.trim()) qs.set("search", params.search.trim());
  if (params.filter) qs.set("filter", params.filter);
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/petugas/my-warga?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw await parseApiError(res);
    const data = (await res.json()) as { items: MyWargaItem[] };
    return data.items;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function getMyWargaDetail(
  token: string,
  id: string
): Promise<WargaDetailResponse> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/petugas/my-warga/${encodeURIComponent(id)}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as WargaDetailResponse;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminGetUndian(
  token: string
): Promise<import("@/types/ocr").AdminUndianResponse> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/undian`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as import("@/types/ocr").AdminUndianResponse;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminDrawUndian(
  token: string,
  hadiah?: string
): Promise<import("@/types/ocr").UndianPemenangItem> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/undian/draw`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ hadiah: hadiah?.trim() || null }),
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as import("@/types/ocr").UndianPemenangItem;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminDeleteUndianWinner(token: string, id: string): Promise<void> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/admin/undian/winners/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      }
    );
    if (!res.ok) throw await parseApiError(res);
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminResetUndian(token: string): Promise<{ ok: boolean; deleted: number }> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/undian/reset`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as { ok: boolean; deleted: number };
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function listActiveBooths(token: string): Promise<import("@/types/ocr").BoothItem[]> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/booths`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw await parseApiError(res);
    const data = (await res.json()) as { items: import("@/types/ocr").BoothItem[] };
    return data.items;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function selectPetugasBooth(
  token: string,
  boothId: string
): Promise<{ ok: boolean; booth_id: string; booth_nama: string }> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/petugas/booth`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ booth_id: boothId }),
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as { ok: boolean; booth_id: string; booth_nama: string };
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function boothScan(
  token: string,
  qrToken: string,
  boothId?: string
): Promise<import("@/types/ocr").BoothScanResponse> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/booth/scan`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ token: qrToken, booth_id: boothId || null }),
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as import("@/types/ocr").BoothScanResponse;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function boothRedeem(
  token: string,
  qrToken: string,
  boothId?: string
): Promise<{ ok: boolean; redeemed_at: string; redeemed_booth: string | null }> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/booth/redeem`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ token: qrToken, booth_id: boothId || null }),
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as { ok: boolean; redeemed_at: string; redeemed_booth: string | null };
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminGetGolden(
  token: string
): Promise<import("@/types/ocr").AdminGoldenOverview> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/golden`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as import("@/types/ocr").AdminGoldenOverview;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminUpdateGoldenSettings(
  token: string,
  goldenProbability: number,
  goldenQuota: number
): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/golden/settings`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        golden_probability: goldenProbability,
        golden_quota: goldenQuota,
      }),
    });
    if (!res.ok) throw await parseApiError(res);
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminSetGoldenManual(
  token: string,
  residentId: string,
  action: "grant" | "revoke"
): Promise<void> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/admin/golden/${encodeURIComponent(residentId)}/set`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action }),
      }
    );
    if (!res.ok) throw await parseApiError(res);
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminListBooths(token: string): Promise<import("@/types/ocr").BoothItem[]> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/booths`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw await parseApiError(res);
    const data = (await res.json()) as { items: import("@/types/ocr").BoothItem[] };
    return data.items;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminCreateBooth(
  token: string,
  payload: { kode: string; nama: string; aktif: boolean }
): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/booths`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw await parseApiError(res);
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminUpdateBooth(
  token: string,
  id: string,
  payload: { kode: string; nama: string; aktif: boolean }
): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/booths/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw await parseApiError(res);
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminDeleteBooth(token: string, id: string): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/booths/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw await parseApiError(res);
  } catch (err) {
    handleNetworkError(err);
  }
}
