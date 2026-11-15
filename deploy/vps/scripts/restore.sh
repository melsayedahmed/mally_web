#!/usr/bin/env bash
# Run on the VPS, from deploy/vps, with postgres up (docker compose up -d postgres) and the app stopped:
#   ./scripts/restore.sh /path/mally-<ts>.dump [/path/mally-<ts>.counts]
# Restores into an EMPTY database (refuses otherwise), owned by POSTGRES_USER, keeping the
# dump's GRANTs to pfm_app (created by initdb/01-roles.sh). Then compares every table's row
# count with the .counts file written by dump-neon.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
# psql inside the container uses scram too; hand it the password through the environment (not argv).
export PGPASSWORD="${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD in .env}"
dump="${1:?path to the .dump file}"
counts="${2:-${dump%.dump}.counts}"
user="${POSTGRES_USER:-mally}"
db="${POSTGRES_DB:-mally}"
sql() { docker compose exec -T -e PGPASSWORD postgres psql -v ON_ERROR_STOP=1 -U "$user" -d "$db" -Atc "$1"; }

existing="$(sql "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'")"
if [ "$existing" != "0" ]; then
  echo "The database already has $existing tables — refusing to restore over it." >&2
  exit 1
fi

docker compose cp "$dump" postgres:/tmp/restore.dump
# --no-owner: everything is owned by POSTGRES_USER. GRANTs to Neon's own roles (if any) fail
# harmlessly and are listed; GRANTs to pfm_app apply.
docker compose exec -T -e PGPASSWORD postgres pg_restore -U "$user" -d "$db" --no-owner /tmp/restore.dump 2> restore-errors.log || true
docker compose exec -T postgres rm -f /tmp/restore.dump
if [ -s restore-errors.log ]; then
  echo "pg_restore reported (review; role errors for Neon roles are expected):"
  grep -E 'error:' restore-errors.log | sed -E 's/^/  /' | head -30
fi

echo "tables restored: $(sql "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'")"
echo "last migration: $(sql "SELECT max(id) FROM schema_migrations")"
echo "pfm_app can read users' data: $(sql "SELECT has_table_privilege('pfm_app', 'expense_transactions', 'SELECT')")"

if [ -f "$counts" ]; then
  bad=0
  while read -r table want; do
    got="$(sql "SELECT count(*) FROM public.\"$table\"")"
    if [ "$got" != "$want" ]; then echo "  MISMATCH $table: dump $want, restored $got"; bad=1; fi
  done < "$counts"
  [ "$bad" = 0 ] && echo "row counts: all $(wc -l < "$counts") tables match" || { echo "row counts differ — do not switch the app" >&2; exit 1; }
fi
