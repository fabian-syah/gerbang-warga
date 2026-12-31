export const ADULT_MIN_AGE = 17;
export const ADULT_MAX_AGE = 60;

export type AgeCheckResult =
  | {
      status: "empty";
    }
  | {
      status: "invalid";
      message: string;
    }
  | {
      status: "ok";
      age: number;
      eligible: boolean;
      message: string;
    };

function parseDob(raw: string): { year: number; month: number; day: number } | null {
  const s = raw.trim();
  if (!s) return null;

  let year: number;
  let month: number;
  let day: number;

  // YYYY-MM-DD or YYYY/MM/DD
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s);
  if (m) {
    year = Number(m[1]);
    month = Number(m[2]);
    day = Number(m[3]);
  } else {
    // DD-MM-YYYY or DD/MM/YYYY
    m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(s);
    if (!m) return null;
    day = Number(m[1]);
    month = Number(m[2]);
    year = Number(m[3]);
  }

  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  // Validate real calendar date (e.g., reject 31-02-2000)
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }

  return { year, month, day };
}

function getTodayWib(): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const year = Number(parts.find((p) => p.type === "year")?.value ?? 0);
  const month = Number(parts.find((p) => p.type === "month")?.value ?? 0);
  const day = Number(parts.find((p) => p.type === "day")?.value ?? 0);
  return { year, month, day };
}

/**
 * Parse tanggal lahir (DD-MM-YYYY, DD/MM/YYYY, or YYYY-MM-DD) and calculate
 * exact age against today's date in Asia/Jakarta (WIB).
 */
export function calculateAgeWib(tanggalLahir: string): AgeCheckResult {
  const trimmed = (tanggalLahir ?? "").trim();
  if (!trimmed) {
    return { status: "empty" };
  }

  const dob = parseDob(trimmed);
  if (!dob) {
    return {
      status: "invalid",
      message: "Format tanggal lahir tidak valid. Gunakan DD-MM-YYYY (contoh: 14-01-2002).",
    };
  }

  const today = getTodayWib();
  let age = today.year - dob.year;
  if (today.month < dob.month || (today.month === dob.month && today.day < dob.day)) {
    age -= 1;
  }

  if (age < 0) {
    return {
      status: "invalid",
      message: "Tanggal lahir tidak boleh melebihi tanggal hari ini.",
    };
  }

  const eligible = age >= ADULT_MIN_AGE && age <= ADULT_MAX_AGE;
  if (!eligible) {
    return {
      status: "ok",
      age,
      eligible: false,
      message: `Pendaftaran khusus untuk usia ${ADULT_MIN_AGE} sampai ${ADULT_MAX_AGE} tahun. Usia terdeteksi: ${age} tahun.`,
    };
  }

  return {
    status: "ok",
    age,
    eligible: true,
    message: `Usia: ${age} tahun • Memenuhi syarat`,
  };
}
