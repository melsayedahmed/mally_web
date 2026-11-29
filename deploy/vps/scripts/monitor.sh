#!/usr/bin/env bash
# Host job (systemd: mally-monitor.timer, every 5 minutes). Read-only health checks for Mally:
# containers, API + database health, disk, memory, nightly backup, mirror, encrypted copy, daily jobs.
# Alerts stay local: one line per problem in the journal (journalctl -t mally-alert), and the full
# result in /var/lib/mally-monitor/status.json (pulled by the owner's Windows task, which raises a
# Windows event, and read-only by the API for the admin status page). No email or external message is
# sent. Prints no secrets. Runs as root only for the checks that need it (listed below, at "v2").
set -uo pipefail
VPS=${VPS:-/opt/mally/deploy/vps}
OUT=${OUT:-/var/lib/mally-monitor}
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
disk=$(df --output=pcent / | tail -1 | tr -dc 0-9); [ "$disk" -lt "${DISK_ALERT_PCT:-75}" ] || add "disk ${disk}% used (alert at ${DISK_ALERT_PCT:-75}%)"
mem=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo); [ "$mem" -gt 1024 ] || add "memory available ${mem}MB"
# Nightly backup (written by the backup container), its mirror, and the encrypted copy
read -r bst bts bname < "$VPS/backups/.status" 2>/dev/null || bst=missing
[ "$bst" = ok ] || add "nightly backup status: ${bst} ${bname:-}"
[ "$bst" = ok ] && [ "$(age_h "$bts")" -gt 26 ] && add "nightly backup is $(age_h "$bts")h old"
[ "$bst" = ok ] && { [ -s "/var/backups/mally/mirror/${bname}" ] || add "mirror copy missing: ${bname}"; }
read -r est ets ename < /var/backups/mally/encrypted/.status 2>/dev/null || est=missing
[ "$est" = ok ] || add "encrypted backup status: ${est} ${ename:-}"
[ "$est" = ok ] && [ "$(age_h "$ets")" -gt 27 ] && add "encrypted backup is $(age_h "$ets")h old"
# Backup storage: the dumps on this server (nightly + event dumps, the mirror, the encrypted sets) must stay under
# BACKUP_BUDGET_PCT of the root filesystem, warned well before the disk itself is full.
disk_total=$(df --output=size -B1 / | tail -1 | tr -dc 0-9)
backup_bytes=$(du -sb "$VPS/backups" /var/backups/mally 2>/dev/null | awk '{s+=$1} END{printf "%.0f", s}')
[ -n "$disk_total" ] && [ "$disk_total" -gt 0 ] && [ $(( backup_bytes * 100 / disk_total )) -ge "${BACKUP_BUDGET_PCT:-20}" ] \
  && add "backups use $(( backup_bytes * 100 / disk_total ))% of the disk (budget ${BACKUP_BUDGET_PCT:-20}%)"
# Event dumps (pre-deploy / pre-migration …) and their retention (scripts/backup-retention.sh, weekly).
event_count=$(find "$VPS/backups" /var/backups/mally/mirror -maxdepth 1 -type f -regextype posix-extended -regex '.*/(pre-deploy|pre-migration|pre-redeploy|manual)-.*\.dump' 2>/dev/null | wc -l)
event_bytes=$(find "$VPS/backups" /var/backups/mally/mirror -maxdepth 1 -type f -regextype posix-extended -regex '.*/(pre-deploy|pre-migration|pre-redeploy|manual)-.*\.dump' -printf '%s\n' 2>/dev/null | awk '{s+=$1} END{printf "%.0f", s}')
ret=$(jq -c . "$OUT/retention.json" 2>/dev/null || echo null)
if systemctl is-enabled mally-backup-retention.timer >/dev/null 2>&1; then
  rts=$(jq -r '.checked_at // empty' <<<"$ret" 2>/dev/null || true)
  [ "$(jq -r '.status // "missing"' <<<"$ret" 2>/dev/null)" = failed ] && add "backup retention failed"
  { [ -z "$rts" ] || [ "$(age_h "$rts")" -gt 200 ]; } && add "backup retention has not run for 8 days"
fi
# Audit log integrity (scripts/audit-anchor.sh, hourly): a failed check is an alert, and so is a check that stopped running.
audit=$(jq -c . "$OUT/audit-integrity.json" 2>/dev/null || echo null)
if systemctl is-enabled mally-audit-anchor.timer >/dev/null 2>&1; then
  ats=$(jq -r '.checked_at // empty' <<<"$audit" 2>/dev/null || true)
  [ "$(jq -r '.status // "missing"' <<<"$audit" 2>/dev/null)" = failed ] && add "AUDIT LOG INTEGRITY: $(jq -r '.problem // "check failed"' <<<"$audit")"
  { [ -z "$ats" ] || [ "$(age_h "$ats")" -gt 3 ]; } && add "audit log check has not run for 3 hours"
fi
[ "$event_count" -gt "${EVENT_DUMPS_MAX:-20}" ] && add "event dumps accumulating: ${event_count} (retention: $(jq -r '.blocked // "not run"' <<<"$ret" 2>/dev/null))"
# Daily jobs: the newest run must be ok and under 26 hours old
set -a; . "$VPS/.env"; set +a
psql_su() { PGPASSWORD="$POSTGRES_PASSWORD" docker exec -e PGPASSWORD mally-postgres-1 psql -h 127.0.0.1 -U "${POSTGRES_USER:-mally}" -d "${POSTGRES_DB:-mally}" -XAt -c "$1" 2>/dev/null; }
last=$(psql_su "SELECT status || ' ' || to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') FROM job_runs WHERE job = 'daily' ORDER BY started_at DESC LIMIT 1" || true)
# The database as its superuser sees it (every login): sessions by state, waiting locks, the oldest open
# transaction, temporary-file bytes. Counts only — no query text, no user names.
pgstat=$(psql_su "SELECT json_build_object(
    'total', count(*) FILTER (WHERE backend_type = 'client backend'),
    'active', count(*) FILTER (WHERE backend_type = 'client backend' AND state = 'active'),
    'idle', count(*) FILTER (WHERE backend_type = 'client backend' AND state = 'idle'),
    'idle_tx', count(*) FILTER (WHERE backend_type = 'client backend' AND state LIKE 'idle in transaction%'),
    'waiting', count(*) FILTER (WHERE backend_type = 'client backend' AND wait_event_type = 'Lock'),
    'max', current_setting('max_connections')::int,
    'waiting_locks', (SELECT count(*) FROM pg_locks WHERE NOT granted),
    'oldest_xact_s', (SELECT extract(epoch FROM max(now() - xact_start))::int FROM pg_stat_activity
                       WHERE xact_start IS NOT NULL AND backend_type = 'client backend' AND pid <> pg_backend_pid()),
    'temp_bytes', (SELECT sum(temp_bytes)::bigint FROM pg_stat_database))
  FROM pg_stat_activity" | jq -c . 2>/dev/null || true)
[ -n "$pgstat" ] || pgstat=null
unset POSTGRES_PASSWORD CRON_SECRET APP_DB_PASSWORD
jst=${last%% *}; jts=${last#* }
[ "$jst" = ok ] || add "daily jobs last status: ${jst:-unknown}"
[ -n "$jts" ] && [ "$(age_h "$jts")" -gt 26 ] && add "daily jobs last ran $(age_h "$jts")h ago"

# The last restore test (scripts/backup-restore-test.sh, run by a person — not scheduled): a failure is an alert.
rst=$(jq -r '.status // "missing"' "$OUT/restore-test.json" 2>/dev/null || echo missing)
[ "$rst" = failed ] && add "restore test failed: $(jq -r '.error // ""' "$OUT/restore-test.json" 2>/dev/null)"

# For the status page (v2). Only what needs root is read here, each for a stated reason:
#   containers / exits  the Docker API (its socket is root-equivalent, so it is never given to a container):
#                       state, health, restarts, CPU and memory use, Docker's disk usage (hourly)
#   database sessions   as the database superuser (its password is in the root-only .env), counts only (above)
#   backups             their status files are in root-only directories (0700)
#   firewall, fail2ban  ufw and fail2ban-client need root; service states and pending updates are read here too
#   commits             the deployment checkout belongs to root
# CPU, memory, load, disks, network and the certificate are read by the unprivileged host-metrics.sh instead.
iso() { [ -n "${1:-}" ] && date -u -d "$1" +%FT%TZ 2>/dev/null || echo ""; }
# Human sizes ("1.5GiB", "300MB", "0B") in bytes; null when unreadable.
tobytes() {
  awk -v s="$1" 'BEGIN {
    if (!match(s, /^[0-9.]+/)) { print "null"; exit }
    n = substr(s, 1, RLENGTH); u = substr(s, RLENGTH + 1)
    f["B"] = 1; f["kB"] = 1e3; f["KB"] = 1e3; f["MB"] = 1e6; f["GB"] = 1e9; f["TB"] = 1e12
    f["KiB"] = 1024; f["MiB"] = 1048576; f["GiB"] = 1073741824; f["TiB"] = 1099511627776
    printf "%.0f", n * ((u in f) ? f[u] : 1) }'
}
stats=$(timeout 20 docker stats --no-stream --format '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}' 2>/dev/null || true)
containers=$(for c in mally-app-1 mally-postgres-1 mally-web-1 mally-cron-1 mally-backup-1; do
  row=$(grep "^$c|" <<<"$stats" || true); cpu=null; used=null; limit=null
  if [ -n "$row" ]; then
    IFS='|' read -r _ cpu_s mem_s <<<"$row"
    cpu=$(tr -d '% ' <<<"$cpu_s"); [[ "$cpu" =~ ^[0-9.]+$ ]] || cpu=null
    used=$(tobytes "$(sed 's| */.*||; s| ||g' <<<"$mem_s")"); limit=$(tobytes "$(sed 's|.*/ *||; s| ||g' <<<"$mem_s")")
  fi
  docker inspect -f '{{json .State}}|{{.RestartCount}}|{{.Config.Image}}' "$c" 2>/dev/null \
    | jq -Rc --arg n "$c" --argjson cpu "$cpu" --argjson used "$used" --argjson limit "$limit" 'split("|") as $p | ($p[0] | fromjson) as $s |
        {name:$n, status:$s.Status, health:($s.Health.Status // null), restarts:($p[1] | tonumber), image:$p[2],
         started_at:$s.StartedAt, failing_streak:($s.Health.FailingStreak // null), oom_killed:$s.OOMKilled, exit_code:$s.ExitCode,
         cpu_pct:$cpu, mem_used_bytes:$used, mem_limit_bytes:$limit}' \
    || jq -nc --arg n "$c" '{name:$n, status:"missing", health:null, restarts:0}'
done | jq -sc .)
# Exits with an error code (not 0 or 143, a clean stop) of Mally's containers in the last 24 hours. Docker keeps only
# its last 256 events in memory (health checks fill that in about 8 minutes), so each run reads the events since the
# previous run and keeps the error exits in a ledger (epoch, container, exit code) pruned to 24 hours.
exits_ledger="$OUT/.exits.tsv"; exits_since="$OUT/.exits-since"
last=$(cat "$exits_since" 2>/dev/null || true); [[ "$last" =~ ^[0-9]+$ ]] && [ "$last" -le "$now" ] || last=$((now - 86400))
if ev=$(timeout 20 docker events --since "$last" --until "$now" --filter label=com.docker.compose.project=mally --filter event=die \
  --format '{{.Time}}	{{.Actor.Attributes.name}}	{{.Actor.Attributes.exitCode}}' 2>/dev/null); then
  { cat "$exits_ledger" 2>/dev/null || true; printf '%s\n' "$ev" | awk -F'\t' 'NF == 3 && $3 != "" && $3 != 0 && $3 != 143'; } \
    | awk -F'\t' -v cut=$((now - 86400)) 'NF == 3 && $1 >= cut' | sort -u > "$exits_ledger.part" \
    && mv "$exits_ledger.part" "$exits_ledger" && echo "$now" > "$exits_since"
  exits=$(wc -l < "$exits_ledger" 2>/dev/null || echo null)
else exits=null; fi
# Docker's disk usage (images, containers, volumes, build cache) — measured once an hour: it walks the storage.
dfcache="$OUT/.docker-df.json"
if [ ! -s "$dfcache" ] || [ $(( now - $(stat -c %Y "$dfcache") )) -ge 3600 ]; then
  if dfraw=$(timeout 60 docker system df --format '{{.Type}}|{{.TotalCount}}|{{.Size}}|{{.Reclaimable}}' 2>/dev/null) && [ -n "$dfraw" ]; then
    while IFS='|' read -r ty cnt sz rec; do
      jq -nc --arg t "$ty" --arg c "$cnt" --argjson s "$(tobytes "$sz")" --argjson r "$(tobytes "${rec%% *}")" '{type:$t, count:($c | tonumber? // null), bytes:$s, reclaimable:$r}'
    done <<<"$dfraw" | jq -sc --arg at "$(date -u +%FT%TZ)" '{checked_at:$at, rows:.}' > "$dfcache.part" && mv "$dfcache.part" "$dfcache"
  fi
fi
docker_df=$(jq -c . "$dfcache" 2>/dev/null || echo null)
fw=$(ufw status 2>/dev/null | awk 'NR==1{print $2}'); case "$fw" in active|inactive) ;; *) fw=null ;; esac
f2b=null
if jails=$(fail2ban-client status 2>/dev/null | sed -n 's/.*Jail list:[[:space:]]*//p'); then
  banned=0; n=0
  for j in ${jails//,/ }; do
    n=$((n + 1)); b=$(fail2ban-client status "$j" 2>/dev/null | awk -F: '/Currently banned/{gsub(/[^0-9]/,"",$2); print $2+0}')
    banned=$((banned + ${b:-0}))
  done
  f2b=$(jq -nc --argjson j "$n" --argjson b "$banned" '{jails:$j, banned:$b}')
fi
# Services security depends on, pending updates (cached hourly: apt-check reads the package lists) and a waiting
# reboot. Said, never acted on: nothing is installed, restarted or rebooted here.
svc() { local s; s=$(systemctl is-active "$1" 2>/dev/null || true); case "$s" in active) echo true ;; inactive|failed) echo false ;; *) echo null ;; esac; }
ssh_active=$(svc ssh); [ "$ssh_active" = null ] && ssh_active=$(svc sshd)
services=$(jq -nc --argjson f "$(svc fail2ban)" --argjson s "$ssh_active" --argjson d "$(svc docker)" '{fail2ban:$f, ssh:$s, docker:$d}')
updcache="$OUT/.updates"
if [ -x /usr/lib/update-notifier/apt-check ] && { [ ! -s "$updcache" ] || [ $(( now - $(stat -c %Y "$updcache") )) -ge 3600 ]; }; then
  u=$(timeout 60 /usr/lib/update-notifier/apt-check 2>&1 >/dev/null | tail -1 || true)
  [[ "$u" =~ ^[0-9]+\;[0-9]+$ ]] && echo "$u" > "$updcache"
fi
updates=null
if [ -s "$updcache" ] && IFS=';' read -r ut us < "$updcache"; then updates=$(jq -nc --argjson t "$ut" --argjson s "$us" '{total:$t, security:$s}'); fi
[ -e /var/run/reboot-required ] && reboot=true || reboot=false
# The host's scheduled jobs: is each timer active, when it last ran, and how its last run ended.
timers=$(for t in mally-monitor mally-host-metrics mally-backup-encrypt mally-backup-retention mally-audit-anchor; do
  systemctl cat "$t.timer" >/dev/null 2>&1 || continue
  act=$(systemctl show "$t.timer" -p ActiveState --value 2>/dev/null); lt=$(systemctl show "$t.timer" -p LastTriggerUSec --value 2>/dev/null)
  res=$(systemctl show "$t.service" -p Result --value 2>/dev/null)
  jq -nc --arg u "$t" --arg a "$act" --arg l "$(iso "$lt")" --arg r "$res" '{unit:$u, active:($a == "active"), last_run_at:(if $l == "" then null else $l end), result:(if $r == "" then null else $r end)}'
done | jq -sc .)
# The nightly dumps kept on the server (count and total size).
kept=$(find "$VPS/backups" -maxdepth 1 -name 'mally-*.dump' -printf '%s\n' 2>/dev/null | awk '{n++; s+=$1} END{printf "{\"count\":%d,\"total_bytes\":%.0f}", n, s}')
deployed=$(git -C /opt/mally rev-parse HEAD 2>/dev/null || true)
main=$(timeout 15 git -C /opt/mally ls-remote --quiet origin refs/heads/main 2>/dev/null | cut -f1 || true)
# Latest updates: the checkout's commit and its recent commit messages (as the Vercel build wrote them), rewritten
# when the commit changes. Read-only git. The API publishes them only once deploys.jsonl records that commit as
# successfully deployed (services/releases.service.ts), so a deployment in progress or rolled back publishes nothing.
if [ -n "$deployed" ] && [ "$(jq -r '.sha // empty' "$OUT/release.json" 2>/dev/null)" != "$deployed" ]; then
  if GIT_OPTIONAL_LOCKS=0 timeout 20 git -C /opt/mally log -n 60 --no-merges --name-only --format='%x1e%H%x1f%B%x1d' "$deployed" 2>/dev/null \
      | jq -Rs --arg sha "$deployed" '{v:1, sha:$sha, log:.}' > "$OUT/release.json.part"; then
    mv "$OUT/release.json.part" "$OUT/release.json"; chmod 644 "$OUT/release.json"
  else
    rm -f "$OUT/release.json.part"
  fi
fi
bsize=null; mirror=null
if [ "$bst" = ok ]; then
  bsize=$(stat -c %s "$VPS/backups/${bname}" 2>/dev/null || echo null)
  [ -s "/var/backups/mally/mirror/${bname}" ] && mirror=true || mirror=false
fi

state=ok; [ ${#problems[@]} -eq 0 ] || state=alert
# The first fields are the ones the owner's Windows task reads; v2 adds the rest.
jq -nc \
  --arg state "$state" --arg at "$(date -u +%FT%TZ)" --argjson disk "${disk:-null}" --argjson mem "${mem:-null}" \
  --arg backup "$bst ${bname:-}" --arg encrypted "$est ${ename:-}" --arg daily "${last:-unknown}" \
  --argjson containers "${containers:-null}" --argjson exits "${exits:-null}" --arg fw "$fw" --argjson f2b "$f2b" \
  --argjson docker "${docker_df:-null}" --argjson pg "${pgstat:-null}" --argjson services "${services:-null}" \
  --argjson updates "${updates:-null}" --argjson reboot "$reboot" --argjson timers "${timers:-null}" --argjson kept "${kept:-null}" \
  --arg deployed "$deployed" --arg main "$main" \
  --argjson evc "${event_count:-0}" --argjson evb "${event_bytes:-0}" --argjson bkb "${backup_bytes:-0}" --argjson ret "${ret:-null}" --argjson audit "${audit:-null}" \
  --arg bst "$bst" --arg bat "$(iso "${bts:-}")" --arg bname "${bname:-}" --argjson bsize "$bsize" --argjson mirror "$mirror" \
  --arg est "$est" --arg eat "$(iso "${ets:-}")" --arg ename "${ename:-}" \
  '{state:$state, checked_at:$at, disk_pct:$disk, mem_available_mb:$mem, backup:$backup, encrypted:$encrypted, daily_jobs:$daily,
    problems:$ARGS.positional, v:2, containers:$containers, unexpected_exits_24h:$exits, docker_df:$docker, postgres:$pg,
    firewall:(if $fw=="null" then null else $fw end), fail2ban:$f2b, services:$services, updates:$updates, reboot_required:$reboot,
    timers:$timers, backups_kept:$kept, event_dumps_kept:{count:$evc, total_bytes:$evb}, backup_storage_bytes:$bkb, retention:$ret, audit_integrity:$audit,
    deployed_commit:(if $deployed=="" then null else $deployed end), main_commit:(if $main=="" then null else $main end),
    backup_detail:{status:(if $bst=="ok" or $bst=="failed" then $bst else "missing" end), at:(if $bat=="" then null else $bat end), name:(if $bname=="" then null else $bname end), size_bytes:$bsize, mirror:$mirror},
    encrypted_detail:{status:(if $est=="ok" or $est=="failed" then $est else "missing" end), at:(if $eat=="" then null else $eat end), name:(if $ename=="" then null else $ename end)}}' \
  --args "${problems[@]}" > "$OUT/status.json.part"
mv "$OUT/status.json.part" "$OUT/status.json"; chmod 644 "$OUT/status.json"
# Journal: every problem on every run while it lasts; a recovery line once.
prev=$(cat "$OUT/.last-state" 2>/dev/null || echo ok)
for p in "${problems[@]:-}"; do [ -n "$p" ] && logger -t mally-alert -p daemon.err "$p"; done
[ "$state" = ok ] && [ "$prev" = alert ] && logger -t mally-alert -p daemon.notice "recovered: all checks ok"
echo "$state" > "$OUT/.last-state"
echo "$state ${problems[*]:-}"
