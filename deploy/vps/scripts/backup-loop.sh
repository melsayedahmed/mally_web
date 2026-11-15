#!/usr/bin/env bash
# The backup container: once a day at BACKUP_AT_UTC, a custom-format pg_dump of the whole
# database into /backups (mally-YYYYMMDD-HHMMSS.dump), checked with pg_restore --list, then
# dumps older than BACKUP_KEEP_DAYS are removed. Copy ./backups off the server too (see README).
set -uo pipefail
at="${BACKUP_AT_UTC:-01:30}"
keep="${BACKUP_KEEP_DAYS:-14}"
mkdir -p /backups

run_backup() {
  local ts file
  ts="$(date -u +%Y%m%d-%H%M%S)"
  file="/backups/mally-${ts}.dump"
  if pg_dump -Fc --no-owner -f "${file}.part" && pg_restore --list "${file}.part" >/dev/null; then
    mv "${file}.part" "$file"
    echo "$(date -u +%FT%TZ) backup ok: $(basename "$file") ($(du -h "$file" | cut -f1))"
    find /backups -name 'mally-*.dump' -mtime +"$keep" -delete
  else
    rm -f "${file}.part"
    echo "$(date -u +%FT%TZ) BACKUP FAILED" >&2
  fi
}

echo "backups daily at ${at} UTC, keeping ${keep} days"
while true; do
  now=$(date -u +%s)
  next=$(date -u -d "today ${at}" +%s)
  [ "$next" -le "$now" ] && next=$(date -u -d "tomorrow ${at}" +%s)
  sleep $((next - now))
  run_backup
done
