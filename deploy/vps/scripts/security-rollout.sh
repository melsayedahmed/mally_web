#!/usr/bin/env bash
# Step 3 of SECURITY-ROLLOUT-2026-11-29.md: owner separation + migrations 0121–0126 + the new images, with a stop
# point after every phase and an automatic rollback. The ONLY step of the rollout with API downtime.
#
#   bash scripts/security-rollout.sh preflight <target-sha>    read-only: every precondition, changes nothing
#   setsid nohup bash scripts/security-rollout.sh run <target-sha> > /dev/null 2>&1 &     (then: tail -f the log)
#   bash scripts/security-rollout.sh rollback                  manual rollback to the release recorded by `run`
#
# Run it on the server (SSH to this VPS drops connections: `run` must not depend on the session; it logs to
# /var/log/mally-deploy/security-rollout-<ts>.log and leaves its state in /var/lib/mally-rollout/state).
# Touches only the Mally compose project (app, cron, migrate, web) and the Mally database. Never Tamleha's
# containers, nginx, the firewall or SSH. Prints no secret.
#
# Phases of `run` (downtime = from D1 until the new API is healthy):
#   P1 preflight            read-only                                      fail → stop, nothing changed
#   P2 checkout + images    git ff-only, tag prev-<sha12>, build            fail → git back, nothing else changed
#   D1 stop app + cron      ── API down from here ──
#   D2 dump + verify        pg_dump -Fc after the stop (nothing newer)    fail → start the old containers
#   D3 owner separation     one transaction                               fail → start the old containers
#   D4 migrations           as mally_owner (one-shot `migrate`)           fail → full rollback
#   D5 new app              up --wait (healthy) + https health 200         fail → full rollback
#   D6 web + cron           up --wait, https / 200                         fail → full rollback
#   P7 stability window     90 s: health 200 and no container restart     fail → full rollback
#   P8 checks               ownership, roles, Tamleha untouched            report only
set -uo pipefail
set +x
umask 022 # git on the server: never leave tracked files unreadable for the containers (deploy lessons)

# This script's own folder: before P2 the checkout does not have the new scripts yet (run them from the target's
# copy: git archive <target> deploy/vps/scripts | tar -x -C /root/security-rollout --strip-components=2).
SELF_DIR=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
REPO=${REPO:-/opt/mally}
VPS="$REPO/deploy/vps"
STATE_DIR=/var/lib/mally-rollout
STATE="$STATE_DIR/state"
LOG_DIR=/var/log/mally-deploy
HEALTH_URL=${HEALTH_URL:-https://mally-finance.com/api/health}
SITE_URL=${SITE_URL:-https://mally-finance.com/}
STABLE_SECONDS=${STABLE_SECONDS:-90}
WAIT_TIMEOUT=${WAIT_TIMEOUT:-180}

ts() { date -u +%FT%TZ; }
log() { echo "$(ts) $*"; }
die() { log "STOP: $*"; exit 1; }
state() { mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"; printf '%s=%s\n' "$1" "$2" >> "$STATE"; }
state_get() { [ -f "$STATE" ] && sed -n "s/^$1=//p" "$STATE" | tail -1; }

cd "$VPS" 2>/dev/null || { echo "no $VPS"; exit 1; }
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
# The database superuser's password and the compose settings, for this process only (never printed).
set -a
# shellcheck disable=SC1091
. ./.env
set +a
PGU=${POSTGRES_USER:-mally}
PGD=${POSTGRES_DB:-mally}
psql_su() { docker compose exec -T -e PGPASSWORD="$POSTGRES_PASSWORD" -e MIGRATION_DB_PASSWORD postgres psql -X -v ON_ERROR_STOP=1 -U "$PGU" -d "$PGD" "$@"; }
q() { psql_su -At -c "$1"; }
http() { curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$1" || echo 000; }
restarts() { docker inspect --format '{{.Name}} {{.RestartCount}} {{.State.StartedAt}}' "$@" 2>/dev/null | sort; }
tamleha() { docker ps --filter name=tamleha --format '{{.Names}} {{.ID}} {{.Status}}' | sed 's/ Up .*//' | sort; }

preflight() {
  local target=${1:?target sha}
  local bad=0 v
  ok() { log "  ok    $*"; }
  no() { log "  FAIL  $*"; bad=1; }
  log "preflight for $target"
  [ -z "$(git -C "$REPO" status --porcelain --untracked-files=no)" ] && ok "checkout clean" || no "tracked files changed in $REPO"
  git -C "$REPO" cat-file -e "$target^{commit}" 2>/dev/null && ok "target fetched" || no "target $target not fetched (git fetch first)"
  git -C "$REPO" merge-base --is-ancestor HEAD "$target" 2>/dev/null && ok "fast-forward from $(git -C "$REPO" rev-parse --short=12 HEAD)" || no "target is not a fast-forward of HEAD"
  git -C "$REPO" cat-file -e "$target:deploy/vps/scripts/owner-separation.sql" 2>/dev/null && ok "target has owner-separation.sql" || no "target has no owner-separation.sql"
  # Unreadable tracked files take postgres / Caddy down when they restart (uid 999 / 10001 read them).
  v=$(git -C "$REPO" ls-files -z | (cd "$REPO" && xargs -0 stat -c '%a %n' 2>/dev/null) | awk '$1 !~ /[4567]$/' | head -3)
  [ -z "$v" ] && ok "tracked files readable" || no "tracked files not other-readable: $v"
  APP_ENV="$VPS/app.env" DOT_ENV="$VPS/.env" bash "$SELF_DIR/app-secrets.sh" status >/dev/null 2>&1 && ok "keys present + escrowed (app-secrets.sh status)" || no "keys missing or not escrowed: bash scripts/app-secrets.sh status"
  [ "${MIGRATION_DB_USER:-}" = mally_owner ] && ok "MIGRATION_DB_USER=mally_owner" || no "MIGRATION_DB_USER is not mally_owner in .env"
  [ "${APP_DB_USER:-}" = mally_app ] && ok "APP_DB_USER=mally_app" || no "APP_DB_USER is not mally_app"
  v=$(q "SELECT count(*) FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = 'mally_owner' AND c.relnamespace = 'public'::regnamespace" 2>/dev/null)
  [ "$v" = 0 ] && ok "not separated yet" || no "mally_owner owns objects already ($v): separation done before?"
  v=$(q "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p') AND pg_get_userbyid(relowner) <> 'mally_app'" 2>/dev/null)
  [ "$v" = 0 ] && ok "every table owned by mally_app" || no "$v tables not owned by mally_app"
  v=$(q "SELECT max(id) FROM schema_migrations" 2>/dev/null)
  [[ "$v" < 0121 ]] && ok "database at $v" || no "database at $v (expected before 0121)"
  # The off-server backup of step 0: a real restore test within 24 h, and the encrypted copy.
  v=/var/lib/mally-monitor/restore-test.json
  if [ -s "$v" ] && grep -q '"status": *"ok"' "$v" && [ $(( $(date +%s) - $(stat -c %Y "$v") )) -lt 86400 ]; then ok "restore test passed < 24 h ago"; else no "no passing restore test in the last 24 h (step 0)"; fi
  v=/var/backups/mally/encrypted/.status
  [ -s "$v" ] && grep -q '^ok ' "$v" && ok "encrypted backup: $(cut -d' ' -f2- "$v")" || no "encrypted backup status not ok (step 0)"
  v=$(df --output=avail -BG / | tail -1 | tr -dc 0-9)
  [ "${v:-0}" -ge 5 ] && ok "disk: ${v}G free" || no "less than 5G free"
  [ "$(http "$HEALTH_URL")" = 200 ] && ok "API healthy now" || no "API not healthy before starting"
  # Not during the nightly dump (BACKUP_AT_UTC, 01:30) or its encryption (03:15): 01:15–01:50 and 03:05–03:35 UTC.
  v=$((10#$(date -u +%H%M)))
  if { [ "$v" -ge 115 ] && [ "$v" -le 150 ]; } || { [ "$v" -ge 305 ] && [ "$v" -le 335 ]; }; then no "inside a nightly backup window (01:15–01:50, 03:05–03:35 UTC)"; else ok "outside the backup windows"; fi
  [ "$bad" = 0 ] && log "preflight: all ok" || log "preflight: FAILED (nothing was changed)"
  return $bad
}

# Back to the recorded release. Safe to run at any phase: each step only undoes what exists.
rollback() {
  local prev prev12
  prev=$(state_get prev); prev12=${prev:0:12}
  [ -n "$prev" ] || die "no recorded previous release in $STATE"
  log "ROLLBACK to $prev12"
  docker compose stop app cron migrate 2>&1 | tail -2 || true
  # 1. The schema back to mally_app (only when it was separated).
  if [ "$(q "SELECT count(*) FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = 'mally_owner' AND c.relnamespace = 'public'::regnamespace")" != 0 ]; then
    psql_su -q -f - < scripts/owner-separation-rollback.sql > /dev/null && log "  ownership back to mally_app" || log "  ROLLBACK SQL FAILED: run scripts/owner-separation-rollback.sql by hand"
  fi
  # 2. The previous release writes security events without hash_key (whatever subset of 0121–0126 ran).
  q "DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'security_events'::regclass AND attname = 'hash_key' AND NOT attisdropped) THEN ALTER TABLE security_events ALTER COLUMN hash_key SET DEFAULT 'legacy'; END IF; END \$\$" > /dev/null && log "  security_events.hash_key default ok" || log "  could not set the hash_key default"
  # 3. Previous checkout and images (migrations 0121–0126 stay: additive, the previous release ignores them).
  git -C "$REPO" reset --keep "$prev" && log "  checkout at $prev12" || log "  git reset --keep failed: check $REPO by hand"
  for i in app web; do docker image inspect "mally-$i:prev-$prev12" >/dev/null 2>&1 && docker image tag "mally-$i:prev-$prev12" "mally-$i:latest"; done
  docker compose up -d --no-build --wait --wait-timeout "$WAIT_TIMEOUT" app 2>&1 | tail -3 || true
  docker compose up -d --no-build --wait --wait-timeout "$WAIT_TIMEOUT" web cron 2>&1 | tail -3 || true
  local h; h=$(http "$HEALTH_URL")
  log "  after rollback: health $h, site $(http "$SITE_URL")"
  state phase rolled-back
  [ "$h" = 200 ] || log "  API STILL DOWN after rollback: restore from the D2 dump ($(state_get dump)) only if data is wrong; check docker compose logs app"
}

fail_soft() { # before any database change: the old containers are only stopped, start them again
  log "FAILED at $1: starting the previous containers again (nothing in the database changed)"
  docker compose start app cron 2>&1 | tail -2 || true
  git -C "$REPO" reset --keep "$(state_get prev)" >/dev/null 2>&1 || true
  log "  health $(http "$HEALTH_URL")"; state phase "failed-$1-restored"; exit 1
}
fail_hard() { log "FAILED at $1"; rollback; exit 1; }

run() {
  local target=${1:?target sha} prev prev12 t0 t1 dump n h before after
  mkdir -p "$LOG_DIR"
  exec > >(tee -a "$LOG_DIR/security-rollout-$(date -u +%Y%m%d-%H%M%S).log") 2>&1
  preflight "$target" || exit 1
  prev=$(git -C "$REPO" rev-parse HEAD); prev12=${prev:0:12}
  mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"; : > "$STATE"; state prev "$prev"; state target "$target"; state phase P2
  before=$(tamleha)

  log "P2 checkout + images (no downtime)"
  git -C "$REPO" merge --ff-only "$target" > /dev/null || die "git merge --ff-only failed (nothing changed)"
  for i in app web; do docker image tag "mally-$i:latest" "mally-$i:prev-$prev12" || { git -C "$REPO" reset --keep "$prev"; die "could not tag mally-$i:prev-$prev12"; }; done
  if ! docker compose build --pull app web > "$STATE_DIR/build.log" 2>&1; then
    git -C "$REPO" reset --keep "$prev"; for i in app web; do docker image tag "mally-$i:prev-$prev12" "mally-$i:latest"; done
    die "image build failed (see $STATE_DIR/build.log); checkout and images back, nothing else changed"
  fi
  log "  images built; previous ones kept as prev-$prev12"

  t0=$(date +%s); state phase D1
  log "D1 stop app + cron  ── API DOWN ──"
  docker compose stop app cron 2>&1 | tail -2 || fail_soft D1

  log "D2 dump + verify"
  dump="backups/pre-migration-0121-0126-$(date -u +%Y%m%d-%H%M%S).dump"
  if docker compose exec -T -e PGPASSWORD="$POSTGRES_PASSWORD" postgres pg_dump -Fc -U "$PGU" -d "$PGD" > "$dump.part" && [ -s "$dump.part" ] &&
    docker run --rm --network none -v "$VPS/backups:/b:ro" postgres:18 pg_restore --list "/b/$(basename "$dump.part")" > /dev/null; then
    mv "$dump.part" "$dump"; chmod 600 "$dump"; state dump "$VPS/$dump"; log "  $dump ($(du -h "$dump" | cut -f1)) verified"
  else rm -f "$dump.part"; fail_soft D2; fi

  log "D3 owner separation (one transaction)"; state phase D3
  psql_su -q -f - < scripts/owner-separation.sql > "$STATE_DIR/d3.out" 2>&1 || { cat "$STATE_DIR/d3.out"; fail_soft D3; }
  # (owner-separation.sql quits with status 0 when MIGRATION_DB_PASSWORD is missing: check the result, not the status.)
  n=$(q "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p') AND relowner = 'mally_owner'::regrole" 2>/dev/null)
  [ "${n:-0}" -gt 0 ] && [ "$(q "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relowner = 'mally_app'::regrole")" = 0 ] ||
    { cat "$STATE_DIR/d3.out"; fail_soft "D3 (not separated)"; }
  log "  mally_owner owns $n tables; mally_app owns nothing"

  log "D4 migrations as mally_owner"; state phase D4
  docker compose run --rm --no-deps migrate > "$STATE_DIR/d4.out" 2>&1 || { tail -5 "$STATE_DIR/d4.out"; fail_hard D4; }
  tail -1 "$STATE_DIR/d4.out" | grep -o '"applied":\[[^]]*\]' || true
  [ "$(q "SELECT count(*) FROM schema_migrations WHERE id >= '0121'")" -ge 6 ] || fail_hard "D4 (0121–0126 not all applied)"

  log "D5 new app (MIGRATE_ON_START=false: verifies only)"; state phase D5
  docker compose up -d --no-build --wait --wait-timeout "$WAIT_TIMEOUT" app 2>&1 | tail -2 || fail_hard "D5 (app not healthy)"
  for _ in 1 2 3 4 5 6; do h=$(http "$HEALTH_URL"); [ "$h" = 200 ] && break; sleep 5; done
  [ "$h" = 200 ] || fail_hard "D5 (health $h)"
  t1=$(date +%s); state downtime_seconds $((t1 - t0))
  log "  ── API UP ── downtime $((t1 - t0)) s"

  log "D6 web + cron"; state phase D6
  docker compose up -d --no-build --wait --wait-timeout "$WAIT_TIMEOUT" web cron 2>&1 | tail -2 || fail_hard "D6 (web/cron)"
  for _ in 1 2 3 4 5 6; do h=$(http "$SITE_URL"); [ "$h" = 200 ] && break; sleep 5; done
  [ "$h" = 200 ] || fail_hard "D6 (site $h)"

  log "P7 stability window ${STABLE_SECONDS}s"; state phase P7
  local r0; r0=$(restarts mally-app-1 mally-web-1 mally-cron-1)
  for _ in $(seq 1 $((STABLE_SECONDS / 10))); do
    sleep 10
    h=$(http "$HEALTH_URL"); [ "$h" = 200 ] || fail_hard "P7 (health $h)"
    [ "$(restarts mally-app-1 mally-web-1 mally-cron-1)" = "$r0" ] || fail_hard "P7 (a container restarted)"
  done

  log "P8 checks"; state phase done
  q "SELECT pg_get_userbyid(relowner) || ': ' || count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p') GROUP BY relowner"
  q "SELECT rolname || ' super=' || rolsuper || ' bypassrls=' || rolbypassrls || ' login=' || rolcanlogin FROM pg_roles WHERE rolname IN ('mally_owner','mally_app','mally_runtime') ORDER BY 1"
  n=$(q "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relowner = 'mally_app'::regrole")
  [ "$n" = 0 ] && log "  mally_app owns nothing" || log "  WARNING: mally_app still owns $n objects"
  after=$(tamleha)
  [ "$before" = "$after" ] && log "  Tamleha containers untouched ($(echo "$before" | grep -c .))" || log "  WARNING: Tamleha containers differ: before [$before] after [$after]"
  log "done: $(git -C "$REPO" rev-parse --short=12 HEAD), API downtime $(state_get downtime_seconds) s, dump $(state_get dump)"
}

case "${1:-}" in
  preflight) preflight "${2:-}" ;;
  run) run "${2:-}" ;;
  rollback) mkdir -p "$LOG_DIR"; exec > >(tee -a "$LOG_DIR/security-rollout-rollback-$(date -u +%Y%m%d-%H%M%S).log") 2>&1; rollback ;;
  *) sed -n '4,7p' "$0"; exit 2 ;;
esac
