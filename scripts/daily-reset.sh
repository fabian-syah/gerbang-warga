#!/usr/bin/env bash
set -euo pipefail

# Gerbang Warga — Daily Reset Script (run via crontab at 00:00 WIB / 17:00 UTC)
# Example crontab entry:
#   0 17 * * * /opt/gerbang-warga/scripts/daily-reset.sh >> /var/log/gerbang-daily-reset.log 2>&1

BACKUP_DIR="${BACKUP_DIR:-/root/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
TIMESTAMP="$(TZ=Asia/Jakarta date +%Y%m%d)"
BACKUP_FILE="${BACKUP_DIR}/gerbang-${TIMESTAMP}.sql"

# Load DATABASE_URL from .env if not already present in environment
if [[ -z "${DATABASE_URL:-}" ]]; then
  for env_path in /opt/gerbang-warga/rust-backend/.env /opt/gerbang-warga/.env; do
    if [[ -f "${env_path}" ]]; then
      set -a
      # shellcheck disable=SC1090
      source "${env_path}"
      set +a
      break
    fi
  done
fi

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "[$(date -u +%FT%TZ)] ERROR: DATABASE_URL is not set." >&2
  exit 1
fi

mkdir -p "${BACKUP_DIR}"

echo "[$(date -u +%FT%TZ)] Starting PostgreSQL backup -> ${BACKUP_FILE}"
pg_dump "${DATABASE_URL}" > "${BACKUP_FILE}"
gzip -f "${BACKUP_FILE}"

echo "[$(date -u +%FT%TZ)] Pruning backups older than ${RETENTION_DAYS} days"
find "${BACKUP_DIR}" -name "gerbang-*.sql*" -type f -mtime +"${RETENTION_DAYS}" -delete

echo "[$(date -u +%FT%TZ)] Running daily reset (preserving petugas & audit_logs, NOT flushing Redis)"
psql "${DATABASE_URL}" -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
TRUNCATE TABLE undian_pemenang, kunjungan, residents RESTART IDENTITY;
ALTER SEQUENCE IF EXISTS nomor_undian_anak_seq RESTART WITH 1;
ALTER SEQUENCE IF EXISTS nomor_undian_dewasa_seq RESTART WITH 1;
ALTER SEQUENCE IF EXISTS nomor_undian_seq RESTART WITH 1;
COMMIT;
SQL

echo "[$(date -u +%FT%TZ)] Daily reset completed successfully."
