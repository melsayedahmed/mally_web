#!/usr/bin/env bash
# Automatic deployment of one tested commit of main (called by GitHub Actions, see .github/workflows/ci.yml).
#
# Installed as root-owned /usr/local/sbin/mally-ci-deploy by install-ci-deploy.sh. The GitHub runner logs in
# as the unprivileged user mally-deploy, whose key can only run this script (forced command + one sudo rule),
# and asks for one of:
#   check  <40-hex commit>   read-only: would this commit deploy? (exit 0 yes, 3 needs approval, 4 manual)
#   deploy <40-hex commit>   deploy it: checks, previous images kept, verified backup, start, health, rollback
#   status                   the deployed commit and the last deployment's result
#
# Exit codes: 0 deployed (or already deployed) · 1 failed, rolled back, previous version running ·
#             2 failed and NOT rolled back / rollback failed: needs a person · 3 a migration needs approval ·
#             4 needs a manual deploy (infrastructure files changed, or the server is not in a clean state) ·
#             5 refused (bad request, commit not on main, older than the deployed one, another deploy running)
#
# Never: runs a migration (the app applies migrations at start, so a commit with a new or changed migration
# is refused before anything changes), restores or touches the database's data, changes nginx, the firewall,
# SSH, Tamleha, DNS, Neon or Vercel, or sends email (MAIL_DAILY_LIMIT must stay 0).
set -euo pipefail
umask 077
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C

REPO=${MALLY_REPO:-/opt/mally}
VPS="$REPO/deploy/vps"
LOG_DIR=/var/log/mally-deploy
STATE_DIR=/var/lib/mally-deploy
LOCK=/run/lock/mally-deploy.lock
KEEP_IMAGES=3            # previous app/web image pairs kept for rollback
HEALTH_WAIT=${MALLY_HEALTH_WAIT:-180}  # seconds for the new app container to report healthy
MIGRATIONS_DIR=apps/api/src/db/migrations
# Changes to these need a person: they affect the database container, backups or the host, not just the app.
MANUAL_PATHS='^deploy/vps/(docker-compose[^/]*\.yml|postgresql\.conf|pg_hba\.conf|initdb/|systemd/|scripts/(backup-[^/]*|restore\.sh|least-privilege[^/]*))'
INSTALLED=/usr/local/sbin/mally-ci-deploy

say() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*"; }
die() { local code=$1; shift; say "STOP: $*"; exit "$code"; }

# ---- the request -------------------------------------------------------------------------------------------
# From SSH it arrives in SSH_ORIGINAL_COMMAND (sudo allows no arguments); the detached run gets arguments.
if [ $# -gt 0 ]; then request="$*"; else request=${SSH_ORIGINAL_COMMAND:-}; fi
read -r action sha extra <<<"$request" || true
[ "${action:-}" != _run ] || [ $# -gt 0 ] || die 5 "unknown request"
case "${action:-}" in
  check|deploy|_run) [[ "${sha:-}" =~ ^[0-9a-f]{40}$ && -z "${extra:-}" ]] || die 5 "expected: $action <40-character commit id>" ;;
  status) [ -z "${sha:-}" ] || die 5 "status takes no argument" ;;
  *) die 5 "unknown request (allowed: check <sha>, deploy <sha>, status)" ;;
esac
[ "$(id -u)" = 0 ] || die 5 "must run as root (through sudo)"

mkdir -p "$LOG_DIR" "$STATE_DIR"

if [ "$action" = status ]; then
  echo "deployed: $(git -C "$REPO" log -1 --format='%H %s')"
  [ -f "$STATE_DIR/last" ] && echo "last run: $(cat "$STATE_DIR/last")"
  exit 0
fi

# ---- deploy: run detached, so a dropped SSH connection or a cancelled job never stops it halfway ----------
if [ "$action" = deploy ]; then
  log="$LOG_DIR/$(date -u +%Y%m%d-%H%M%S)-${sha:0:12}.log"
  rc_file="$log.exit"
  MALLY_RC_FILE="$rc_file" setsid "$0" _run "$sha" >"$log" 2>&1 </dev/null &
  pid=$!
  tail -n +1 --pid="$pid" -f "$log" || true
  wait "$pid" 2>/dev/null || true
  [ -f "$rc_file" ] || { echo "no result recorded; see $log"; exit 2; }
  exit "$(cat "$rc_file")"
fi

# ---- shared checks (check and _run) ------------------------------------------------------------------------
if [ "$action" = _run ]; then  # the detached run records its exit code next to its log, whatever happens
  rc_file=${MALLY_RC_FILE:?}
  result() { echo "$1" >"$rc_file"; echo "$(date -u +%FT%TZ) ${sha:0:12} exit=$1 $2" >"$STATE_DIR/last"; }
  # shellcheck disable=SC2154  # rc is assigned inside the trap
  trap 'rc=$?; [ -f "$rc_file" ] || result "$rc" "stopped (see log)"' EXIT
fi
cd "$VPS"
set -a; . ./.env; set +a
export PGPASSWORD="${POSTGRES_PASSWORD:?POSTGRES_PASSWORD missing in .env}"
DOMAIN="${APP_DOMAIN:?APP_DOMAIN missing in .env}"
WEB_LOCAL="http://127.0.0.1:${WEB_PORT:-8080}"

exec 9>"$LOCK"
flock -n 9 || die 5 "another deployment is running"

psql_ro() { docker compose exec -T -e PGPASSWORD postgres psql -U "${POSTGRES_USER:-mally}" -d "${POSTGRES_DB:-mally}" -XAt -v ON_ERROR_STOP=1 -c "$1"; }

preflight() {
  say "request: $action ${sha:0:12}"
  [ -z "$(git -C "$REPO" status --porcelain --untracked-files=no)" ] || die 4 "the server's working tree has local changes"
  [ "$(git -C "$REPO" symbolic-ref --short HEAD 2>/dev/null)" = main ] || die 4 "the server is not on branch main"
  # Production settings (checked on every request, also when the commit is already deployed).
  [ "$(grep -hE '^MAIL_DAILY_LIMIT=' .env app.env 2>/dev/null | tail -1)" = MAIL_DAILY_LIMIT=0 ] || die 4 "MAIL_DAILY_LIMIT is not 0 in the server settings"
  docker compose config --quiet || die 4 "docker compose configuration is invalid"
  for c in app web postgres; do
    [ -n "$(docker compose ps -q --status running "$c")" ] || die 4 "service $c is not running before the deployment"
  done
  git -C "$REPO" fetch --quiet origin main
  git -C "$REPO" cat-file -e "$sha^{commit}" 2>/dev/null || die 5 "commit ${sha:0:12} not found on GitHub main"
  git -C "$REPO" merge-base --is-ancestor "$sha" origin/main || die 5 "commit ${sha:0:12} is not on main"
  PREV=$(git -C "$REPO" rev-parse HEAD)
  local code_ids db_ids pending changed
  db_ids=$(psql_ro "SELECT id FROM schema_migrations ORDER BY id") || die 2 "cannot read schema_migrations"
  MIGRATIONS_BEFORE=$(echo "$db_ids" | grep -c . || true)
  if [ "$PREV" = "$sha" ]; then say "already deployed: ${sha:0:12}"; return 0; fi
  if git -C "$REPO" merge-base --is-ancestor "$sha" "$PREV"; then  # a later push already deployed past it
    say "a newer commit (${PREV:0:12}) is already deployed; ${sha:0:12} is included in it — nothing to do"
    [ "$action" != _run ] || result 0 "superseded by ${PREV:0:12}"
    exit 0
  fi
  git -C "$REPO" merge-base --is-ancestor "$PREV" "$sha" || die 5 "${sha:0:12} is older than or diverged from the deployed ${PREV:0:12}"
  say "deployed now: ${PREV:0:12} → target: ${sha:0:12} ($(git -C "$REPO" rev-list --count "$PREV..$sha") commits)"

  # Migrations: the app applies them when it starts, so any new or changed one stops here.
  code_ids=$(git -C "$REPO" ls-tree --name-only "$sha" "$MIGRATIONS_DIR/" | sed -nE 's#^.*/(0[0-9]{3}_[A-Za-z0-9_]+)\.ts$#\1#p' | sort)
  pending=$(comm -23 <(echo "$code_ids") <(echo "$db_ids" | sort) | tr '\n' ' ')
  changed=$(git -C "$REPO" diff --name-only --diff-filter=MDR "$PREV" "$sha" -- "$MIGRATIONS_DIR/" | grep -E '/0[0-9]{3}_' | tr '\n' ' ' || true)
  [ -z "$pending" ] || die 3 "MIGRATION APPROVAL REQUIRED: new migration(s) $pending— nothing was changed. Back up, review and apply them by hand, then re-run the deployment."
  [ -z "$changed" ] || die 3 "MIGRATION APPROVAL REQUIRED: existing migration file(s) changed: $changed— nothing was changed."
  say "migrations: none new ($MIGRATIONS_BEFORE applied, all in the code)"

  # Infrastructure files: deployed by a person (database container, backups, host units, this script).
  local infra
  infra=$(git -C "$REPO" diff --name-only "$PREV" "$sha" | grep -E "$MANUAL_PATHS" | tr '\n' ' ' || true)
  [ -z "$infra" ] || die 4 "MANUAL DEPLOY REQUIRED: infrastructure file(s) changed: $infra"
  # This script is installed by a person; a commit that changes it waits for the new copy to be installed.
  if [ -f "$INSTALLED" ] && ! git -C "$REPO" show "$sha:deploy/vps/scripts/ci-deploy.sh" 2>/dev/null | cmp -s - "$INSTALLED"; then
    die 4 "MANUAL STEP REQUIRED: deploy/vps/scripts/ci-deploy.sh changed; install it first (install-ci-deploy.sh)"
  fi
  say "preflight ok"
}

health() {  # $1 = expected migration count; prints each check; returns non-zero on the first failure
  local ok=1 st='' body code
  for _ in $(seq 1 $((HEALTH_WAIT / 3))); do
    st=$(docker compose ps app --format '{{.Health}}' 2>/dev/null || true)
    [ "$st" = healthy ] && break
    sleep 3
  done
  say "  app container: ${st:-missing}"; [ "$st" = healthy ] || ok=0
  [ -n "$(docker compose ps -q --status running web)" ] && say "  web container: running" || { say "  web container: NOT running"; ok=0; }
  [ -n "$(docker compose ps -q --status running cron)" ] && say "  cron container: running" || { say "  cron container: NOT running"; ok=0; }
  body=$(curl -fsS -m 10 "https://$DOMAIN/api/health" 2>/dev/null || true)
  say "  public /api/health: ${body:-no answer}"; [[ "$body" == *'"status":"ok"'*'"database":"ok"'* ]] || ok=0
  body=$(curl -fsS -m 10 -H "Host: $DOMAIN" "$WEB_LOCAL/api/health" 2>/dev/null || true)
  [[ "$body" == *'"database":"ok"'* ]] && say "  local /api/health: database ok" || { say "  local /api/health: FAILED"; ok=0; }
  code=$(curl -s -m 10 -o /dev/null -w '%{http_code}' "https://$DOMAIN/api/auth/session" || true)
  say "  session endpoint (no cookie → 200): $code"; [ "$code" = 200 ] || ok=0
  code=$(curl -s -m 10 -o /dev/null -w '%{http_code}' "https://$DOMAIN/api/wallets" || true)
  say "  protected API without a session (→ 401): $code"; [ "$code" = 401 ] || ok=0
  # Sign-in end to end (database lookup + password check) with an address that cannot exist (.invalid):
  # no account is created or changed; expected 401 INVALID_CREDENTIALS.
  body=$(curl -s -m 15 -w '|%{http_code}' -X POST -H 'Content-Type: application/json' -H "Origin: https://$DOMAIN" \
    -d '{"email":"deploy-health-check@mally-deploy.invalid","password":"not-a-real-password-0"}' "https://$DOMAIN/api/auth/login" || true)
  say "  sign-in with a non-existent account (→ 401 INVALID_CREDENTIALS): ${body##*|}"
  [[ "${body##*|}" = 401 && "$body" == *INVALID_CREDENTIALS* ]] || ok=0
  code=$(curl -s -m 10 -o /dev/null -w '%{http_code}' "https://$DOMAIN/" || true)
  say "  web app /: $code"; [ "$code" = 200 ] || ok=0
  code=$(docker compose exec -T app printenv MAIL_DAILY_LIMIT 2>/dev/null </dev/null || true)
  say "  MAIL_DAILY_LIMIT in the app: ${code:-unset}"; [ "$code" = 0 ] || ok=0
  code=$(psql_ro "SELECT count(*) FROM schema_migrations" 2>/dev/null || echo '?')
  say "  migrations applied: $code (expected $1)"; [ "$code" = "$1" ] || ok=0
  [ "$ok" = 1 ]
}

if [ "$action" = check ]; then
  preflight
  say "CHECK OK: ${sha:0:12} can be deployed automatically"
  exit 0
fi

# ---- _run: the deployment itself (detached; its exit code is written next to the log) --------------------
preflight
if [ "$PREV" = "$sha" ]; then
  if health "$MIGRATIONS_BEFORE"; then result 0 "already deployed, healthy"; exit 0; fi
  result 2 "already deployed but UNHEALTHY"; exit 2
fi

# 1. Keep the running images for rollback (tagged by the commit they were built from).
P=${PREV:0:12}
docker image tag mally-app:latest "mally-app:prev-$P"
docker image tag mally-web:latest "mally-web:prev-$P"
say "kept the running images as mally-app/web:prev-$P"

rollback() {  # $1 = reason
  say "ROLLBACK: $1"
  if [ "$(psql_ro 'SELECT count(*) FROM schema_migrations' 2>/dev/null || echo '?')" != "$MIGRATIONS_BEFORE" ]; then
    say "the database's migrations changed during the deployment: an automatic rollback is not safe"
    result 2 "FAILED, not rolled back (migrations changed)"; exit 2
  fi
  git -C "$REPO" reset --quiet --keep "$PREV"
  docker image tag "mally-app:prev-$P" mally-app:latest
  docker image tag "mally-web:prev-$P" mally-web:latest
  docker compose up -d --no-build app web cron 2>&1 | tail -5
  if health "$MIGRATIONS_BEFORE"; then
    say "rolled back to ${PREV:0:12}; the previous version is running and healthy (the database was not touched)"
    result 1 "FAILED, rolled back to ${PREV:0:12}"; exit 1
  fi
  say "ROLLBACK FAILED: the previous version is not healthy either"
  result 2 "FAILED, rollback unhealthy"; exit 2
}

# 2. The code.
git -C "$REPO" merge --quiet --ff-only "$sha"
say "code at $(git -C "$REPO" log -1 --format='%h %s')"

# 3. Build (the running containers are untouched until the build succeeds).
build_log="$LOG_DIR/build-${sha:0:12}.log"
docker compose build --pull app web >"$build_log" 2>&1 || { tail -20 "$build_log"; rollback "the build failed (full output: $build_log)"; }
NEW_APP=$(docker image inspect -f '{{.Id}}' mally-app:latest)
say "built mally-app ${NEW_APP:7:12}"

# 4. A verified database backup right before the switch (the same as deploy.sh; never restored automatically).
mkdir -p backups
file="backups/pre-deploy-$(date -u +%Y%m%d-%H%M%S).dump"
docker compose exec -T -e PGPASSWORD postgres pg_dump -U "${POSTGRES_USER:-mally}" -d "${POSTGRES_DB:-mally}" -Fc --no-owner >"$file.part" \
  || rollback "the pre-deploy backup failed"
docker compose exec -T postgres pg_restore --list <"$file.part" >/dev/null || rollback "the pre-deploy backup did not verify"
mv "$file.part" "$file"
say "verified backup: $file ($(du -h "$file" | cut -f1))"

# 5. Start the new version (app, web, cron only; the database and backup containers are not restarted).
docker compose up -d --no-build app web cron 2>&1 | tail -5
say "health checks:"
if ! health "$MIGRATIONS_BEFORE"; then rollback "health checks failed"; fi
[ "$(docker inspect -f '{{.Image}}' "$(docker compose ps -q app)")" = "$NEW_APP" ] || rollback "the app container is not running the new image"

# 6. Keep the newest $KEEP_IMAGES previous image pairs; older ones are removed (only these prev- tags).
for repo in mally-app mally-web; do
  docker image ls "$repo" --format '{{.CreatedAt}}|{{.Tag}}' | grep '|prev-' | sort -r | tail -n +$((KEEP_IMAGES + 1)) | cut -d'|' -f2 \
    | while read -r t; do docker image rm "$repo:$t" >/dev/null 2>&1 || true; done
done

say "DEPLOYED ${sha:0:12}; previous ${PREV:0:12} kept as mally-app/web:prev-$P"
result 0 "deployed, healthy"
exit 0
