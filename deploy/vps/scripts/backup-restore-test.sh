#!/usr/bin/env bash
# Run by a person, as root (NOT scheduled: an automatic restore test is not set up). Proves the newest nightly dump can really be restored:
# it is loaded into a THROWAWAY PostgreSQL in a container with no network, its data in memory (tmpfs), then
# counted (tables, applied migrations) and thrown away with the container. Production's database, its
# container, volumes and files are never touched; the dump is mounted read-only.
#
# Runs as root because the dumps are in a root-only directory (0700) and starting a container needs the Docker
# API (root-equivalent); the restore itself runs inside the container, with its limits below.
# Result: /var/lib/mally-monitor/restore-test.json (read-only by the status page; counts and names only) and
# one line in the journal (journalctl -t mally-restore-test). Prints no secrets.
set -uo pipefail
umask 022
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
VPS=${VPS:-/opt/mally/deploy/vps}
SRC=$VPS/backups
OUT=${OUT:-/var/lib/mally-monitor}
IMAGE=postgres:${PG_MAJOR:-18}
LIMIT=${RESTORE_TIMEOUT:-900}
NAME=mally-restore-test
mkdir -p "$OUT"
start=$(date +%s)

write() { # status, dump, tables, migrations, last migration, error
  jq -nc --arg s "$1" --arg at "$(date -u +%FT%TZ)" --arg dump "$2" --argjson dur $(( $(date +%s) - start )) \
    --arg tables "$3" --arg migs "$4" --arg last "$5" --arg err "$6" \
    '{v:1, status:$s, tested_at:$at, dump:(if $dump=="" then null else $dump end), duration_s:$dur,
      tables:(if $tables=="" then null else ($tables|tonumber) end), migrations:(if $migs=="" then null else ($migs|tonumber) end),
      last_migration:(if $last=="" then null else $last end), error:(if $err=="" then null else $err end)}' > "$OUT/restore-test.json.part" \
    && mv "$OUT/restore-test.json.part" "$OUT/restore-test.json" && chmod 644 "$OUT/restore-test.json"
  logger -t mally-restore-test -p "daemon.$([ "$1" = ok ] && echo notice || echo err)" "restore test $1: ${2:-no dump} tables=${3:-?} migrations=${4:-?} ${6:-}"
  echo "restore test $1: ${2:-no dump} tables=${3:-?} migrations=${4:-?} last=${5:-?} ${6:-}"
}

# The newest dump the nightly job marked verified (its .status), else the newest file.
read -r bst _ bname < "$SRC/.status" 2>/dev/null || bst=missing
if [ "$bst" = ok ] && [ -s "$SRC/$bname" ]; then dump=$bname; else dump=$(ls -t "$SRC"/mally-*.dump 2>/dev/null | head -1 | xargs -r basename); fi
[ -n "${dump:-}" ] || { write failed "" "" "" "" "no nightly dump found"; exit 1; }
docker image inspect "$IMAGE" >/dev/null 2>&1 || { write failed "$dump" "" "" "" "image $IMAGE not present (not pulled automatically)"; exit 1; }
docker rm -f "$NAME" >/dev/null 2>&1 || true

# Inside: a fresh cluster in tmpfs (socket only, no TCP), the roles the schema grants to, the restore, the counts.
inner='set -euo pipefail
D=/var/lib/postgresql/restore
mkdir -p "$D" && chown postgres:postgres "$D"
gosu postgres initdb -D "$D" -U postgres --auth=trust >/dev/null
gosu postgres pg_ctl -D "$D" -w -l /tmp/pg.log -o "-c listen_addresses= -c unix_socket_directories=/tmp -c fsync=off -c full_page_writes=off" start >/dev/null
q() { psql -h /tmp -U postgres -XAtq -v ON_ERROR_STOP=1 "$@"; }
q -c "CREATE ROLE pfm_app NOLOGIN" -c "CREATE ROLE mally_app LOGIN" -c "CREATE ROLE mally_runtime NOLOGIN" -c "CREATE ROLE mally_owner NOLOGIN" -c "CREATE DATABASE restoretest"
pg_restore -h /tmp -U postgres -d restoretest --no-owner --exit-on-error /dump.dump
echo "COUNTS $(q -d restoretest -c "SELECT count(*) FROM pg_tables WHERE schemaname = '"'"'public'"'"'") $(q -d restoretest -c "SELECT count(*) FROM schema_migrations") $(q -d restoretest -c "SELECT max(id) FROM schema_migrations")"'

outf=$(mktemp)
timeout "$LIMIT" docker run --rm --name "$NAME" --pull never --network none \
  --memory 1g --cpus 1 --pids-limit 256 --security-opt no-new-privileges:true \
  --cap-drop ALL --cap-add CHOWN --cap-add SETUID --cap-add SETGID --cap-add FOWNER --cap-add DAC_OVERRIDE \
  --read-only --tmpfs /var/lib/postgresql:size=4g --tmpfs /tmp:size=256m --tmpfs /var/run/postgresql \
  -v "$SRC/$dump:/dump.dump:ro" --entrypoint bash "$IMAGE" -c "$inner" >"$outf" 2>&1
rc=$?
docker rm -f "$NAME" >/dev/null 2>&1 || true
counts=$(grep '^COUNTS ' "$outf" | tail -1)
if [ "$rc" = 0 ] && [ -n "$counts" ]; then
  read -r _ tables migs last <<<"$counts"
  rm -f "$outf"
  write ok "$dump" "$tables" "$migs" "$last" ""
  exit 0
fi
# The error's last line only (pg_restore names the failing object; no data is printed).
err=$( [ "$rc" = 124 ] && echo "timed out after ${LIMIT}s" || grep -iE 'error|fatal' "$outf" | tail -1 | cut -c1-250 )
rm -f "$outf"
write failed "$dump" "" "" "" "${err:-exit $rc}"
exit 1
