#!/usr/bin/env bash
# Download all of Mally's data from Neon, on your computer, with Docker (no local PostgreSQL needed).
#   SOURCE_URL='postgresql://…?sslmode=require' ./deploy/vps/scripts/dump-neon.sh [out-dir]
# Use Neon's DIRECT (unpooled) connection string (DATABASE_URL_UNPOOLED). Pass it in the
# environment, never as an argument, so it stays out of shell history and process lists.
# Writes, outside the repository by default:
#   mally-<ts>.dump      custom format, for pg_restore (the one to restore from)
#   mally-<ts>.sql       plain SQL, readable
#   mally-<ts>.counts    row count of every table, to compare after the restore
set -euo pipefail
: "${SOURCE_URL:?set SOURCE_URL to the Neon direct connection string}"
out="${1:-$HOME/mally-backups}"
mkdir -p "$out"
ts="$(date -u +%Y%m%d-%H%M%S)"

pg() { docker run --rm -e SOURCE_URL -v "$out:/out" "postgres:$1" "${@:2}"; }

# The client must be at least the server's major version.
major="$(pg 17 bash -c 'psql "$SOURCE_URL" -Atc "SHOW server_version_num"' | cut -c1-2)"
echo "Neon PostgreSQL major version: $major"

pg "$major" bash -c "pg_dump \"\$SOURCE_URL\" -Fc --no-owner -n public -f /out/mally-$ts.dump"
pg "$major" bash -c "pg_dump \"\$SOURCE_URL\" --no-owner -n public -f /out/mally-$ts.sql"
pg "$major" bash -c "psql \"\$SOURCE_URL\" -Atc \"SELECT format('%s %s', relname, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', relname), false, true, '')))[1]::text) FROM pg_class WHERE relkind IN ('r','p') AND relnamespace = 'public'::regnamespace ORDER BY relname\" > /out/mally-$ts.counts"
pg "$major" pg_restore --list "/out/mally-$ts.dump" >/dev/null

echo "done → $out"
ls -lh "$out"/mally-"$ts".*
echo "tables: $(wc -l < "$out/mally-$ts.counts")"
