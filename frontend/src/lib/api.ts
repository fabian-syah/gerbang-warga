import type {
  AdminBanItem,
  AdminGoldenOverview,
  AdminLogItem,
  AdminPetugasItem,
  AdminStats,
  AdminUndianResponse,
  AdminWargaItem,
  AnakPayload,
  AuditLogItem,
  BoothGoldenUpdateResponse,
  BoothLookupResponse,
  MyWargaItem,
  OcrJobResponse,
  PetugasLoginResponse,
  PetugasSession,
  QuotaStatus,
  ResidentPayload,
  ResidentResponse,
  StaffRole,
  UndianPemenangItem,
  WargaDetailResponse,
} from "@/types/ocr";

// Empty string "" means same-origin relative `/api/...` (production default behind Nginx subdomains).
// Do NOT use `|| "http://localhost"` because "" is falsy in JS.
export const API_BASE_URL = (process.env.NEXT_PUBLIC_API_URL ?? "").trim().replace(/\/+$/, "");

export function getPetugasToken(): string | null {
  // Sessions are stored strictly in HttpOnly host-only cookies set by the API.
  return null;
}

export function setPetugasToken(_token: string) {
  // No-op: session cookie is managed exclusively via Set-Cookie from API.
}

export function clearPetugasToken() {
  // No-op: logout clears the HttpOnly cookie via POST /api/v1/petugas/logout.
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
    const target = API_BASE_URL || "origin ini";
    throw new Error(
      `Tidak dapat terhubung ke server (${target}). Pastikan backend aktif dan alamat API benar.`
    );
  }
  if (err instanceof Error) throw err;
  throw new Error("Terjadi kesalahan jaringan yang tidak diketahui.");
}

export async function getPublicConfig(): Promise<{ require_head_turn: boolean }> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/config/public`, {
      credentials: "include",
    });
    if (!res.ok) return { require_head_turn: false };
    return (await res.json()) as { require_head_turn: boolean };
  } catch {
    return { require_head_turn: false };
  }
}

export async function submitOcrJob(file: File, consent: boolean): Promise<{ job_id: string }> {
  const formData = new FormData();
  formData.append("consent", consent ? "true" : "false");
  formData.append("image", file);

  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/ocr/jobs`, {
      method: "POST",
      credentials: "include",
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
      credentials: "include",
      signal,
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as OcrJobResponse;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    handleNetworkError(err);
  }
}

export async function createAnak(
  payload: AnakPayload,
  isPetugasMode?: string | boolean | null
): Promise<ResidentResponse> {
  const endpoint = isPetugasMode
    ? `${API_BASE_URL}/api/v1/petugas/warga/anak/daftar-langsung`
    : `${API_BASE_URL}/api/v1/warga/anak/daftar`;
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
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
  isPetugasMode?: string | boolean | null
): Promise<ResidentResponse> {
  const endpoint = isPetugasMode
    ? `${API_BASE_URL}/api/v1/petugas/warga/daftar-langsung`
    : `${API_BASE_URL}/api/v1/warga/daftar`;
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as ResidentResponse;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function getQuotaStatus(): Promise<QuotaStatus> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/quota`, { cache: "no-store" });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as QuotaStatus;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function getPublicQrByNik(
  nik: string
): Promise<{
  qr_token: string;
  qr_issued_at?: string | null;
  qr_expires_at?: string | null;
  is_expired?: boolean;
  nama_masked: string;
}> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/warga/qr-by-nik/${encodeURIComponent(nik)}`, {
      credentials: "include",
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as {
      qr_token: string;
      qr_issued_at?: string | null;
      qr_expires_at?: string | null;
      is_expired?: boolean;
      nama_masked: string;
    };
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
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as PetugasLoginResponse;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function petugasLogout(_token?: string): Promise<void> {
  try {
    await fetch(`${API_BASE_URL}/api/v1/petugas/logout`, {
      method: "POST",
      credentials: "include",
    });
  } catch {
    // ignore network error on logout
  }
}

export async function getPetugasMe(_token?: string): Promise<PetugasSession> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/petugas/me`, {
      credentials: "include",
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as PetugasSession;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function lookupWargaByQr(
  _token: string,
  qrOrNik: string,
  signal?: AbortSignal
): Promise<WargaDetailResponse> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/petugas/scan/${encodeURIComponent(qrOrNik)}`, {
      credentials: "include",
      signal,
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as WargaDetailResponse;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    handleNetworkError(err);
  }
}

export async function fastCheckinWarga(
  qrOrId: string,
  catatan?: string,
  nomorUndian?: string
): Promise<{
  ok: boolean;
  id: string;
  warga_id: string;
  nama: string;
  kind: "dewasa" | "anak";
  quota_number: number | null;
  status: string;
  waktu_masuk: string;
  nomor_undian: string | null;
  petugas_nama: string;
}> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/petugas/checkin-fast`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        qr_or_id: qrOrId.trim(),
        catatan: catatan?.trim() || undefined,
        nomor_undian: nomorUndian?.trim() || undefined,
      }),
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as {
      ok: boolean;
      id: string;
      warga_id: string;
      nama: string;
      kind: "dewasa" | "anak";
      quota_number: number | null;
      status: string;
      waktu_masuk: string;
      nomor_undian: string | null;
      petugas_nama: string;
    };
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function checkinWarga(
  _token: string,
  wargaId: string,
  catatan?: string,
  nomorUndian?: string
): Promise<{
  id: string;
  warga_id: string;
  status: string;
  nomor_undian: string | null;
  waktu_masuk: string;
  petugas_nama?: string;
}> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/petugas/warga/${encodeURIComponent(wargaId)}/checkin`,
      {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          catatan: catatan || null,
          nomor_undian: nomorUndian?.trim() || null,
        }),
      }
    );
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as {
      id: string;
      warga_id: string;
      status: string;
      nomor_undian: string | null;
      waktu_masuk: string;
      petugas_nama?: string;
    };
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function verifyWargaFace(
  _token: string,
  wargaId: string,
  faceBase64: string
): Promise<{ matched: boolean; similarity: number; threshold: number }> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/petugas/warga/${encodeURIComponent(wargaId)}/verify-face`,
      {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ face_base64: faceBase64 }),
      }
    );
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as { matched: boolean; similarity: number; threshold: number };
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function tolakWarga(
  _token: string,
  wargaId: string,
  catatan?: string
): Promise<void> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/petugas/warga/${encodeURIComponent(wargaId)}/tolak`,
      {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ catatan: catatan || null }),
      }
    );
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function banWarga(
  _token: string,
  wargaId: string,
  reason: string
): Promise<void> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/petugas/warga/${encodeURIComponent(wargaId)}/ban`,
      {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      }
    );
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function unbanWarga(_token: string, wargaId: string): Promise<void> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/petugas/warga/${encodeURIComponent(wargaId)}/unban`,
      {
        method: "POST",
        credentials: "include",
      }
    );
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function getMyWarga(
  _token: string,
  params: { search?: string; filter?: "semua" | "didaftarkan" | "discan" | "diban" }
): Promise<MyWargaItem[]> {
  const qs = new URLSearchParams();
  if (params.search?.trim()) qs.set("search", params.search.trim());
  if (params.filter) qs.set("filter", params.filter);
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/petugas/my-warga?${qs.toString()}`, {
      credentials: "include",
    });
    if (!res.ok) throw await parseApiError(res);
    const data = (await res.json()) as { items: MyWargaItem[] };
    return data.items;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function getMyWargaDetail(
  _token: string,
  id: string
): Promise<WargaDetailResponse> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/petugas/my-warga/${encodeURIComponent(id)}`, {
      credentials: "include",
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as WargaDetailResponse;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function getAdminStats(_token?: string): Promise<AdminStats> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/stats`, {
      credentials: "include",
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as AdminStats;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminListAuditLogs(_token?: string): Promise<AuditLogItem[]> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/audit-logs`, {
      credentials: "include",
    });
    if (!res.ok) throw await parseApiError(res);
    const data = (await res.json()) as { items: AuditLogItem[] };
    return data.items;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminListPetugas(_token?: string): Promise<AdminPetugasItem[]> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/petugas`, {
      credentials: "include",
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    const data = (await res.json()) as { items: AdminPetugasItem[] };
    return data.items;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminCreatePetugas(
  _token: string,
  payload: {
    username: string;
    nama: string;
    password: string;
    role: StaffRole;
    booth_name?: string;
  }
): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/petugas`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminUpdatePetugas(
  _token: string,
  id: string,
  payload: { username?: string; nama?: string; password?: string; role?: StaffRole; booth_name?: string }
): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/petugas/${encodeURIComponent(id)}`, {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminDeletePetugas(_token: string, id: string): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/petugas/${encodeURIComponent(id)}`, {
      method: "DELETE",
      credentials: "include",
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminListWarga(
  _token: string,
  params: {
    q?: string;
    banned?: boolean | null;
    kind?: "all" | "dewasa" | "anak";
    golden?: boolean | null;
    page?: number;
    limit?: number;
  }
): Promise<{
  total: number;
  page: number;
  limit: number;
  total_pages: number;
  items: AdminWargaItem[];
}> {
  const qs = new URLSearchParams();
  if (params.q?.trim()) qs.set("q", params.q.trim());
  if (typeof params.banned === "boolean") qs.set("banned", String(params.banned));
  if (params.kind && params.kind !== "all") qs.set("kind", params.kind);
  if (typeof params.golden === "boolean") qs.set("golden", String(params.golden));
  if (params.page && params.page > 0) qs.set("page", String(params.page));
  if (params.limit && params.limit > 0) qs.set("limit", String(params.limit));
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/warga?${qs.toString()}`, {
      credentials: "include",
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as {
      total: number;
      page: number;
      limit: number;
      total_pages: number;
      items: AdminWargaItem[];
    };
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminUpdateWarga(
  _token: string,
  id: string,
  payload: Record<string, string | undefined> & { nik: string; nama: string }
): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/warga/${encodeURIComponent(id)}`, {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminGetWargaDetail(id: string): Promise<{
  id: string;
  kind: "dewasa" | "anak";
  face_photo: string | null;
  thumbnail_url: string | null;
  ktp_photo: string | null;
  kia_photo: string | null;
}> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/warga/${encodeURIComponent(id)}/detail`, {
      credentials: "include",
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as {
      id: string;
      kind: "dewasa" | "anak";
      face_photo: string | null;
      thumbnail_url: string | null;
      ktp_photo: string | null;
      kia_photo: string | null;
    };
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminDeleteWarga(_token: string, id: string): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/warga/${encodeURIComponent(id)}`, {
      method: "DELETE",
      credentials: "include",
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminBulkDeleteWarga(
  ids: string[]
): Promise<{ ok: boolean; deleted: number }> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/warga/bulk-delete`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as { ok: boolean; deleted: number };
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminGetLocationAnalytics(): Promise<
  import("@/types/ocr").LocationAnalyticsResponse
> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/analytics/locations`, {
      credentials: "include",
      cache: "no-store",
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as import("@/types/ocr").LocationAnalyticsResponse;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminCacheLocationLabels(
  updates: { ids: string[]; label: string }[]
): Promise<{ ok: boolean; updated: number }> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/analytics/locations/cache`, {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ updates }),
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as { ok: boolean; updated: number };
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminBanWarga(
  _token: string,
  id: string,
  reason: string
): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/warga/${encodeURIComponent(id)}/ban`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason }),
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminUnbanWarga(_token: string, id: string): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/warga/${encodeURIComponent(id)}/unban`, {
      method: "POST",
      credentials: "include",
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminListBans(_token?: string): Promise<AdminBanItem[]> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/bans`, {
      credentials: "include",
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    const data = (await res.json()) as { items: AdminBanItem[] };
    return data.items;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminListLogs(
  _token: string,
  params: { status?: string; date?: string }
): Promise<AdminLogItem[]> {
  const qs = new URLSearchParams();
  if (params.status) qs.set("status", params.status);
  if (params.date) qs.set("date", params.date);
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/logs?${qs.toString()}`, {
      credentials: "include",
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    const data = (await res.json()) as { items: AdminLogItem[] };
    return data.items;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminDeleteLog(_token: string, id: string): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/logs/${encodeURIComponent(id)}`, {
      method: "DELETE",
      credentials: "include",
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminGetUndian(_token?: string): Promise<AdminUndianResponse> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/undian`, {
      credentials: "include",
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as AdminUndianResponse;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminDrawUndian(
  _token: string,
  hadiah?: string
): Promise<UndianPemenangItem> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/undian/draw`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hadiah: hadiah?.trim() || null }),
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as UndianPemenangItem;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminDeleteUndianWinner(_token: string, id: string): Promise<void> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/admin/undian/winners/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        credentials: "include",
      }
    );
    if (!res.ok) throw await parseApiError(res);
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminResetUndian(
  _token?: string
): Promise<{ ok: boolean; deleted: number }> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/undian/reset`, {
      method: "POST",
      credentials: "include",
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as { ok: boolean; deleted: number };
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function boothLookupWarga(
  qrOrId: string,
  signal?: AbortSignal
): Promise<BoothLookupResponse> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/booth/lookup/${encodeURIComponent(qrOrId.trim())}`,
      { credentials: "include", signal }
    );
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as BoothLookupResponse;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    handleNetworkError(err);
  }
}

export async function boothSetGoldenTicket(
  residentId: string,
  isGoldenTicket: boolean
): Promise<BoothGoldenUpdateResponse> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/booth/warga/${encodeURIComponent(residentId)}/golden`,
      {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_golden_ticket: isGoldenTicket }),
      }
    );
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as BoothGoldenUpdateResponse;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminGetGolden(_token?: string): Promise<AdminGoldenOverview> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/admin/golden`, {
      credentials: "include",
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as AdminGoldenOverview;
  } catch (err) {
    handleNetworkError(err);
  }
}

export async function adminSetGoldenTicket(
  _token: string,
  residentId: string,
  goldenTicket: boolean
): Promise<{
  ok: boolean;
  id: string;
  golden_ticket: boolean;
  golden_ticket_at: string | null;
  golden_ticket_by: string | null;
}> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/v1/admin/warga/${encodeURIComponent(residentId)}/golden`,
      {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ golden_ticket: goldenTicket }),
      }
    );
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as {
      ok: boolean;
      id: string;
      golden_ticket: boolean;
      golden_ticket_at: string | null;
      golden_ticket_by: string | null;
    };
  } catch (err) {
    handleNetworkError(err);
  }
}
