#!/bin/sh
set -eu

# PostgreSQL backup and restore helper (never embeds credentials).
# Usage:
#   DATABASE_URL=... ./scripts/db-backup-restore.sh backup /path/to/backup.sql
#   DATABASE_URL=... ./scripts/db-backup-restore.sh restore /path/to/backup.sql

MODE="${1:-}"
FILE="${2:-}"

if [ -z "${DATABASE_URL:-}" ] || [ -z "$MODE" ] || [ -z "$FILE" ]; then
  echo "Usage: DATABASE_URL=... $0 <backup|restore> <file>" >&2
  exit 1
fi

case "$MODE" in
  backup)
    pg_dump --no-owner --no-privileges --clean --if-exists "$DATABASE_URL" > "$FILE"
    ;;
  restore)
    psql -v ON_ERROR_STOP=1 "$DATABASE_URL" < "$FILE"
    ;;
  *)
    echo "Unknown mode: $MODE" >&2
    exit 1
    ;;
esac
