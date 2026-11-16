#!/usr/bin/env bash
# Host job (systemd: mally-monitor.timer, every 5 minutes). Read-only health checks for Mally:
# containers, API + database health, disk, memory, nightly backup, mirror, encrypted copy, daily jobs.
# Alerts stay local: one line per problem in the journal (journalctl -t mally-alert), and the full
# result in /var/lib/mally-monitor/status.json (pulled by the owner's Windows task, which raises a
# Windows event). No email or external message is sent. Prints no secrets.
set -uo pipefail
VPS=${VPS:-/opt/mally/deploy/vps}
OUT=/var/lib/mally-monitor
mkdir -p "$OUT"; chmod 755 "$OUT"
problems=()
add() { problems+=("$1"); }
now=$(date +%s)
age_h() { echo $(( (now - $(date -d "$1" +%s 2>/dev/null || echo 0)) / 3600 )); }

# Containers
for c in mally-app-1 mally-postgres-1 mally-web-1 mally-cron-1 mally-backup-1; do
  st=$(docker inspect -f '{{.State.Status}}{{if .State.Health}}/{{.State.Health.Status}}{{end}}' "$c" 2>/dev/null || echo missing)
  case "$st" in running|running/healthy) ;; *) add "container $c: $st" ;; esac
done
# API and database through Caddy (as the public site sees it)
h=$(curl -s -m 10 -H 'Host: mally-finance.com' http://127.0.0.1:8080/api/health || true)
echo "$h" | grep -q '"database":"ok"' || add "health check failed"
# Disk and memory
disk=$(df --output=pcent / | tail -1 | tr -dc 0-9); [ "$disk" -lt 85 ] || add "disk ${disk}% used"
mem=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo); [ "$mem" -gt 1024 ] || add "memory available ${mem}MB"
# Nightly backup (written by the backup container), its mirror, and the encrypted copy
read -r bst bts bname < "$VPS/backups/.status" 2>/dev/null || bst=missing
[ "$bst" = ok ] || add "nightly backup status: ${bst} ${bname:-}"
[ "$bst" = ok ] && [ "$(age_h "$bts")" -gt 26 ] && add "nightly backup is $(age_h "$bts")h old"
[ "$bst" = ok ] && { [ -s "/var/backups/mally/mirror/${bname}" ] || add "mirror copy missing: ${bname}"; }
read -r est ets ename < /var/backups/mally/encrypted/.status 2>/dev/null || est=missing
[ "$est" = ok ] || add "encrypted backup status: ${est} ${ename:-}"
[ "$est" = ok ] && [ "$(age_h "$ets")" -gt 27 ] && add "encrypted backup is $(age_h "$ets")h old"
# Daily jobs: the newest run must be ok and under 26 hours old
set -a; . "$VPS/.env"; set +a
last=$(PGPASSWORD="$POSTGRES_PASSWORD" docker exec -e PGPASSWORD mally-postgres-1 psql -h 127.0.0.1 -U "${POSTGRES_USER:-mally}" -d "${POSTGRES_DB:-mally}" -XAt \
  -c "SELECT status || ' ' || to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') FROM job_runs WHERE job = 'daily' ORDER BY started_at DESC LIMIT 1" 2>/dev/null || true)
unset POSTGRES_PASSWORD CRON_SECRET
jst=${last%% *}; jts=${last#* }
[ "$jst" = ok ] || add "daily jobs last status: ${jst:-unknown}"
[ -n "$jts" ] && [ "$(age_h "$jts")" -gt 26 ] && add "daily jobs last ran $(age_h "$jts")h ago"

state=ok; [ ${#problems[@]} -eq 0 ] || state=alert
json_list=$(printf '%s\n' "${problems[@]:-}" | sed '/^$/d; s/\\/\\\\/g; s/"/\\"/g; s/.*/"&"/' | paste -sd, -)
printf '{"state":"%s","checked_at":"%s","disk_pct":%s,"mem_available_mb":%s,"backup":"%s %s","encrypted":"%s %s","daily_jobs":"%s","problems":[%s]}\n' \
  "$state" "$(date -u +%FT%TZ)" "$disk" "$mem" "$bst" "${bname:-}" "$est" "${ename:-}" "${last:-unknown}" "$json_list" > "$OUT/status.json.part"
mv "$OUT/status.json.part" "$OUT/status.json"; chmod 644 "$OUT/status.json"
# Journal: every problem on every run while it lasts; a recovery line once.
prev=$(cat "$OUT/.last-state" 2>/dev/null || echo ok)
for p in "${problems[@]:-}"; do [ -n "$p" ] && logger -t mally-alert -p daemon.err "$p"; done
[ "$state" = ok ] && [ "$prev" = alert ] && logger -t mally-alert -p daemon.notice "recovered: all checks ok"
echo "$state" > "$OUT/.last-state"
echo "$state ${problems[*]:-}"
