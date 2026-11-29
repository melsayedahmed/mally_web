#!/usr/bin/env bash
# Host job (systemd: mally-audit-anchor.timer, hourly). Tamper evidence for the audit logs (migration 0123):
#   1. seals the settled rows of security_events and admin_actions into new anchors (audit_log_anchor());
#   2. appends the new anchors to /var/lib/mally-monitor/audit-anchors.jsonl — pulled off the server every day by
#      the owner's Windows task (windows/pull-backups.ps1), which refuses a copy whose earlier lines changed;
#   3. checks that the anchors in the database still match the exported copy, and recomputes the whole chain
#      (audit_log_verify()): a changed or removed row, or a changed or removed anchor, is an alert.
# Result: audit-integrity.json (read by monitor.sh and the status page) and the journal (journalctl -t mally-audit).
# Writes only those two files and the anchors table (append-only). Prints no secrets, no log contents.
set -uo pipefail
umask 022
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
VPS=${VPS:-/opt/mally/deploy/vps}
OUT=${OUT:-/var/lib/mally-monitor}
FILE=$OUT/audit-anchors.jsonl
CONTAINER=${CONTAINER:-mally-postgres-1}
LOGS=(security_events admin_actions)
mkdir -p "$OUT"; touch "$FILE"; chmod 644 "$FILE"

set -a; . "$VPS/.env"; set +a
psql_su() { PGPASSWORD="$POSTGRES_PASSWORD" docker exec -e PGPASSWORD "$CONTAINER" psql -h 127.0.0.1 -U "${POSTGRES_USER:-mally}" -d "${POSTGRES_DB:-mally}" -XAt -v ON_ERROR_STOP=1 -c "$1"; }
problems=()

# 1. Seal.
for log in "${LOGS[@]}"; do psql_su "SELECT audit_log_anchor('$log')" >/dev/null || problems+=("sealing $log failed"); done

# 2. Export the anchors the file does not have yet (in id order; one JSON object per line).
# (PostgreSQL writes json_build_object as {"id" : 3, ...}: the patterns allow spaces around the colons.)
last=$(tail -n 1 "$FILE" | sed -n 's/^{"id" *: *\([0-9]*\).*/\1/p'); last=${last:-0}
new=$(psql_su "SELECT json_build_object('id', id, 'log', log, 'form', form, 'from_id', from_id, 'upto_id', upto_id, 'row_count', row_count,
                 'prev_digest', prev_digest, 'digest', digest, 'created_at', to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'))::text
                 FROM audit_log_anchors WHERE id > $last ORDER BY id") || problems+=("exporting anchors failed")
[ -n "${new:-}" ] && printf '%s\n' "$new" >> "$FILE"

# 3a. The database's anchors must be exactly the exported ones (same ids, same digests, none missing).
db_list=$(psql_su "SELECT id || ' ' || digest FROM audit_log_anchors ORDER BY id") || problems+=("reading anchors failed")
file_list=$(sed -n 's/^{"id" *: *\([0-9]*\),.*"digest" *: *"\([0-9a-f]*\)".*/\1 \2/p' "$FILE")
[ "$db_list" = "$file_list" ] || problems+=("the anchors in the database differ from the exported copy (rewritten or removed)")

# 3b. Recompute each chain.
declare -A anchors
for log in "${LOGS[@]}"; do
  IFS='|' read -r ok n bad reason < <(psql_su "SELECT ok, anchors, coalesce(bad_anchor::text, ''), coalesce(reason, '') FROM audit_log_verify('$log')" || echo "f|0||verification query failed")
  anchors[$log]=${n:-0}
  [ "$ok" = t ] || problems+=("$log: ${reason:-not verified}${bad:+ (anchor $bad)}")
done
unset POSTGRES_PASSWORD APP_DB_PASSWORD CRON_SECRET

status=ok; [ ${#problems[@]} -eq 0 ] || status=failed
reason=$(printf '%s; ' "${problems[@]:-}" | sed 's/; $//; s/"/'"'"'/g')
printf '{"v":1,"status":"%s","checked_at":"%s","anchors":{"security_events":%d,"admin_actions":%d},"exported":%d,"problem":"%s"}\n' \
  "$status" "$(date -u +%FT%TZ)" "${anchors[security_events]:-0}" "${anchors[admin_actions]:-0}" "$(grep -c . "$FILE")" "$reason" \
  > "$OUT/audit-integrity.json.part" && mv "$OUT/audit-integrity.json.part" "$OUT/audit-integrity.json" && chmod 644 "$OUT/audit-integrity.json"
if [ "$status" = ok ]; then logger -t mally-audit -p daemon.notice "audit logs verified (${anchors[security_events]:-0} + ${anchors[admin_actions]:-0} anchors)" || true
else for p in "${problems[@]}"; do logger -t mally-audit -p daemon.err "AUDIT LOG INTEGRITY: $p" || true; done; fi
echo "audit $status ${reason}"
[ "$status" = ok ]
