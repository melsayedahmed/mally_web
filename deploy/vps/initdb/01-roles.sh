#!/usr/bin/env bash
# Runs once, when the data volume is created. The app switches every request to the restricted
# role pfm_app (Row Level Security, migration 0013), so the login role must be a member of it.
# Creating it before a restore lets the dump's GRANTs to pfm_app apply as they are.
set -euo pipefail
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pfm_app') THEN
    CREATE ROLE pfm_app NOLOGIN;
  END IF;
END $$;
SQL
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c "GRANT pfm_app TO \"$POSTGRES_USER\";"
# Only the owner may create objects in public (PostgreSQL 15+ default; stated for clarity).
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c "REVOKE CREATE ON SCHEMA public FROM PUBLIC;"
