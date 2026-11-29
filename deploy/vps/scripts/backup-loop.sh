#!/usr/bin/env bash
# The backup container: once a day at BACKUP_AT_UTC, a custom-format pg_dump of the whole
# database into /backups (mally-YYYYMMDD-HHMMSS.dump), checked with pg_restore --list, then
# copied to a second directory (/backups-mirror, a separate host directory) and checked again.
# Dumps older than BACKUP_KEEP_DAYS are removed only after today's dump is verified in both places.
# Files are private (umask 077: root only). The outcome is written to /backups/.status for the
# monitor (scripts/monitor.sh), which raises an alert when it is missing, failed or older than a day.
# The host then encrypts the newest dump for the off-server copy (scripts/backup-encrypt.sh).
set -uo pipefail
umask 077
at="${BACKUP_AT_UTC:-01:30}"
keep="${BACKUP_KEEP_DAYS:-14}"
# Never fewer than this many nightly dumps per directory, however old (e.g. after a long backup outage).
min_keep="${BACKUP_MIN_KEEP:-3}"
mirror=/backups-mirror
mkdir -p /backups

# Remove nightly dumps older than $keep days from $1, but always keep the newest $min_keep (event dumps such as
# pre-deploy-* are never touched here: scripts/backup-retention.sh handles them).
prune() {
  ls -t "$1"/mally-*.dump 2>/dev/null | tail -n +"$(( min_keep + 1 ))" | while read -r f; do
    [ -n "$(find "$f" -maxdepth 0 -mtime +"$keep" 2>/dev/null)" ] && rm -f -- "$f" && echo "$(date -u +%FT%TZ) pruned $(basename "$f")"
  done
}

status() { printf '%s %s %s\n' "$1" "$(date -u +%FT%TZ)" "${2:-}" > /backups/.status.part && mv /backups/.status.part /backups/.status; }

run_backup() {
  local ts file name
  ts="$(date -u +%Y%m%d-%H%M%S)"
  name="mally-${ts}.dump"
  file="/backups/${name}"
  if pg_dump -Fc --no-owner -f "${file}.part" && pg_restore --list "${file}.part" >/dev/null; then
    mv "${file}.part" "$file"
    echo "$(date -u +%FT%TZ) backup ok: ${name} ($(du -h "$file" | cut -f1))"
  else
    rm -f "${file}.part"
    echo "$(date -u +%FT%TZ) BACKUP FAILED" >&2
    status failed "pg_dump"
    return 1
  fi
  if [ -d "$mirror" ]; then
    if cp "$file" "${mirror}/${name}.part" && cmp -s "$file" "${mirror}/${name}.part" && mv "${mirror}/${name}.part" "${mirror}/${name}"; then
      echo "$(date -u +%FT%TZ) mirror ok: ${mirror}/${name}"
      prune "$mirror"
    else
      rm -f "${mirror}/${name}.part"
      echo "$(date -u +%FT%TZ) MIRROR COPY FAILED" >&2
      status failed "mirror ${name}"
      return 1
    fi
  fi
  prune /backups
  status ok "$name"
}

echo "backups daily at ${at} UTC, keeping ${keep} days"
[ "${1:-}" = "--now" ] && { run_backup; exit $?; }
while true; do
  now=$(date -u +%s)
  next=$(date -u -d "today ${at}" +%s)
  [ "$next" -le "$now" ] && next=$(date -u -d "tomorrow ${at}" +%s)
  sleep $((next - now))
  run_backup
done
