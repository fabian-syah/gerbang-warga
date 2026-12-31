export type JobStatus = "pending" | "processing" | "done" | "failed";

export interface OcrResult {
  nik: string | null;
  nama: string | null;
  tempat_lahir: string | null;
  tanggal_lahir: string | null;
  jenis_kelamin: string | null;
  alamat: string | null;
  rt_rw: string | null;
  kel_desa: string | null;
  kecamatan: string | null;
  agama: string | null;
  status_perkawinan: string | null;
  pekerjaan: string | null;
  warnings: string[];
}

export interface OcrJobResponse {
  job_id: string;
  status: JobStatus;
  result?: OcrResult | null;
  error?: string | null;
}

export interface ResidentPayload {
  nik: string;
  nama: string;
  consent: boolean;
  face_base64?: string;
  ktp_base64?: string;
  edited_after_ocr?: boolean;
  edited_fields?: string[];
  liveness_challenge?: string;
  tempat_lahir?: string;
  tanggal_lahir?: string;
  jenis_kelamin?: string;
  alamat?: string;
  rt_rw?: string;
  kel_desa?: string;
  kecamatan?: string;
  agama?: string;
  status_perkawinan?: string;
  pekerjaan?: string;
  reg_latitude?: number;
  reg_longitude?: number;
  reg_accuracy?: number;
  reg_location_label?: string;
}

export interface AnakPayload {
  nama: string;
  usia: number;
  nama_ibu?: string;
  consent_guardian: boolean;
  guardian_name?: string;
  face_base64: string;
  kia_base64?: string;
  reg_latitude?: number;
  reg_longitude?: number;
  reg_accuracy?: number;
  reg_location_label?: string;
}

export interface QuotaStatus {
  dewasa_count: number;
  dewasa_limit: number;
  dewasa_remaining: number;
  dewasa_closed: boolean;
  anak_count: number;
  anak_limit: number;
  anak_remaining: number;
  anak_closed: boolean;
  total_count: number;
  total_limit: number;
  all_closed: boolean;
}

export interface ResidentResponse {
  id: string;
  qr_token: string;
  qr_issued_at?: string | null;
  qr_expires_at?: string | null;
  nama: string;
  nik_masked: string;
  kind?: "dewasa" | "anak";
  age_years?: number | null;
  quota_number?: number | null;
  quota_limit?: number | null;
}

export type StaffRole = "petugas" | "admin" | "booth";

export interface PetugasSession {
  id: string;
  username: string;
  nama: string;
  role: StaffRole;
  booth_name?: string | null;
}

export interface BoothLookupResponse {
  id: string;
  kind: "dewasa" | "anak";
  age_years: number | null;
  guardian_name?: string | null;
  created_at?: string | null;
  nama: string;
  alamat_ringkas: string | null;
  rt_rw: string | null;
  foto_wajah: string | null;
  thumbnail_url: string | null;
  nomor_undian: string | null;
  last_checkin_at: string | null;
  is_golden_ticket: boolean;
  golden_ticket: boolean;
  golden_ticket_at: string | null;
  golden_ticket_by: string | null;
  golden_ticket_by_id: string | null;
  golden_ticket_by_name: string | null;
  golden_ticket_by_role: string | null;
  golden_ticket_booth_name: string | null;
}

export interface BoothGoldenUpdateResponse {
  ok: boolean;
  id: string;
  is_golden_ticket: boolean;
  golden_ticket: boolean;
  golden_ticket_at: string | null;
  golden_ticket_by: string | null;
  golden_ticket_by_id: string | null;
  golden_ticket_by_name: string | null;
  golden_ticket_by_role: string | null;
  golden_ticket_booth_name: string | null;
}

export interface AdminGoldenItem {
  id: string;
  kind: "dewasa" | "anak";
  age_years: number | null;
  qr_token: string | null;
  nik: string;
  nama: string;
  golden_ticket: boolean;
  golden_ticket_at: string | null;
  golden_ticket_by: string | null;
}

export interface AdminGoldenOverview {
  total_golden: number;
  total_dewasa: number;
  total_anak: number;
  items: AdminGoldenItem[];
}

export interface AdminStats {
  total_warga: number;
  total_dewasa?: number;
  total_anak?: number;
  kunjungan_hari_ini: number;
  total_banned: number;
  total_petugas: number;
}

export interface AdminPetugasItem {
  id: string;
  username: string;
  nama: string;
  role: StaffRole;
  booth_name?: string | null;
  created_at: string;
  total_didaftarkan?: number;
  total_discan?: number;
}

export interface MyWargaItem {
  id: string;
  kind?: "dewasa" | "anak";
  quota_number?: number | null;
  qr_token: string | null;
  nama: string;
  nik: string;
  foto_wajah_url: string | null;
  is_banned: boolean;
  ban_reason: string | null;
  sumber: "didaftarkan" | "discan" | "keduanya";
  last_action_at: string;
  last_status: "diterima" | "ditolak" | null;
  total_kunjungan_oleh_saya: number;
}

export interface AdminWargaItem {
  id: string;
  kind?: "dewasa" | "anak";
  quota_number?: number | null;
  age_years?: number | null;
  guardian_name?: string | null;
  qr_token: string | null;
  qr_issued_at?: string | null;
  qr_expires_at?: string | null;
  qr_expired?: boolean;
  reg_latitude?: number | null;
  reg_longitude?: number | null;
  reg_accuracy?: number | null;
  reg_location_label?: string | null;
  nik: string;
  nama: string;
  biodata: Record<string, string | undefined>;
  is_banned: boolean;
  ban_reason: string | null;
  banned_at: string | null;
  golden_ticket?: boolean;
  golden_ticket_at?: string | null;
  golden_ticket_by?: string | null;
  created_at: string;
}

export interface AdminBanItem {
  id: string;
  qr_token: string | null;
  nik: string;
  nama: string;
  ban_reason: string | null;
  banned_at: string | null;
  banned_by_nama: string | null;
}

export interface AdminLogItem {
  id: string;
  warga_id: string;
  waktu_masuk: string;
  warga_nama: string;
  warga_nik: string;
  status: "diterima" | "ditolak";
  catatan: string | null;
  petugas_nama: string | null;
}

export interface PetugasLoginResponse {
  token?: string;
  petugas: PetugasSession;
}

export interface KunjunganRecord {
  id: string;
  waktu_masuk: string;
  status: "diterima" | "ditolak";
  catatan: string | null;
  nomor_undian?: string | null;
  petugas_nama: string | null;
}

export interface BanMatch {
  matched_by: "nik" | "face" | "both";
  similarity: number | null;
  matched_warga: {
    id: string;
    nama: string;
    nik: string;
    face_photo: string | null;
    ban_reason: string | null;
    banned_at: string | null;
  };
}

export interface DuplicateFaceMatch {
  id: string;
  nama: string;
  nik: string;
  similarity: number;
  foto_wajah_url: string | null;
}

export interface AuditLogItem {
  id: string;
  actor_id: string | null;
  actor_username: string;
  action: string;
  target_type: string;
  target_id: string;
  detail: string | null;
  created_at: string;
}

export interface WargaDetailResponse {
  id: string;
  kind?: "dewasa" | "anak";
  quota_number?: number | null;
  age_years?: number | null;
  usia?: number | null;
  guardian_name?: string | null;
  qr_token: string | null;
  qr_issued_at?: string | null;
  qr_expires_at?: string | null;
  qr_expired?: boolean;
  reg_latitude?: number | null;
  reg_longitude?: number | null;
  reg_accuracy?: number | null;
  reg_location_label?: string | null;
  nik: string;
  nama: string;
  biodata: Record<string, string | undefined>;
  face_photo: string | null;
  thumbnail_url?: string | null;
  ktp_photo: string | null;
  golden_ticket?: boolean;
  golden_ticket_at?: string | null;
  golden_ticket_by?: string | null;
  edited_after_ocr: boolean;
  edited_fields: string[];
  liveness_challenge: string | null;
  is_banned: boolean;
  ban_reason: string | null;
  banned_at: string | null;
  ban_match: BanMatch | null;
  duplicate_face_match: DuplicateFaceMatch | null;
  checked_in_today?: boolean;
  last_checkin_today_at?: string | null;
  checked_in_today_at: string | null;
  created_at: string;
  total_kunjungan: number;
  total_ditolak: number;
  riwayat_kunjungan: KunjunganRecord[];
}

export interface UndianPesertaItem {
  kunjungan_id: string;
  warga_id: string;
  nama: string;
  nik: string;
  nomor_undian: string;
  is_duplicate?: boolean;
  waktu_masuk: string;
  is_banned: boolean;
  sudah_menang: boolean;
  hadiah: string | null;
}

export interface UndianPemenangItem {
  id: string;
  kunjungan_id: string;
  warga_id: string;
  nama: string;
  nik: string;
  nomor_undian: string;
  hadiah: string | null;
  drawn_by: string;
  drawn_at: string;
}

export interface AdminUndianResponse {
  total_peserta: number;
  sudah_menang: number;
  sisa_peserta: number;
  peserta: UndianPesertaItem[];
  pemenang: UndianPemenangItem[];
}

export interface LocationAnalyticsArea {
  area: string;
  count: number;
  percent: number;
  lat: number;
  lng: number;
  distance_meters: number;
  distance_label: string;
}

export interface LocationDistanceStats {
  avg_meters: number | null;
  avg_label: string;
  min_meters: number | null;
  min_label: string;
  max_meters: number | null;
  max_label: string;
  radius_buckets: {
    lt_200: number;
    b_200_500: number;
    b_500_1000: number;
    gt_1000: number;
  };
}

export interface LocationAnalyticsGroup {
  total: number;
  total_with_geo: number;
  total_without_geo: number;
  distance_stats: LocationDistanceStats;
  areas: LocationAnalyticsArea[];
}

export interface LocationUncachedCluster {
  grid_key: string;
  lat: number;
  lng: number;
  count: number;
  ids: string[];
}

export interface LocationAnalyticsResponse {
  generated_at: string;
  venue: {
    name: string;
    lat: number;
    lng: number;
    address: string;
  };
  summary: {
    total_warga: number;
    total_dewasa: number;
    total_anak: number;
    total_with_geo: number;
    total_without_geo: number;
    uncached_clusters_count: number;
    all_clusters_count?: number;
  };
  dewasa: LocationAnalyticsGroup;
  anak: LocationAnalyticsGroup;
  uncached_clusters: LocationUncachedCluster[];
  all_clusters?: LocationUncachedCluster[];
}
