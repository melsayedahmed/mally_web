-- Mally: separate owning the schema from running the API (security audit 2026-11-29, M1). Run ONCE, as the
-- database superuser, in the app database, with the API and cron STOPPED, right before the migrate job applies
-- migration 0124 (which grants the runtime role its privileges):
--   MIGRATION_DB_PASSWORD=<new secret> psql -v ON_ERROR_STOP=1 -U mally -d mally -f scripts/owner-separation.sql
-- The password comes from the environment (\getenv), never from the command line. Rollback:
-- scripts/owner-separation-rollback.sql.
--
-- Before:  mally_app (the API's login) owns every table, function and sequence: it can ALTER / DROP them, disable
--          triggers (the audit logs' append-only guard), and it changes the schema when it starts.
-- After:   mally_owner   owns everything; LOGIN only for the migrate job (no superuser, no BYPASSRLS, no CREATEROLE)
--          mally_runtime the API's privileges (migration 0124): data, append-only audit, no DDL, no TRUNCATE
--          mally_app     the API's login: member of mally_runtime and pfm_app, owns nothing, cannot CREATE in public,
--                        BYPASSRLS for the API's own platform work (sign-in, admin, scheduled jobs) — exactly the
--                        row access it had as the tables' owner; every user request still switches to pfm_app,
--                        which row-level security limits to that user.
\getenv owner_pw MIGRATION_DB_PASSWORD
\if :{?owner_pw}
\else
  \echo 'MIGRATION_DB_PASSWORD is not set'
  \quit
\endif

BEGIN;

-- Refuse to run twice, or on a database where the API's login does not own the schema's tables.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = 'mally_owner' AND c.relnamespace = 'public'::regnamespace) THEN
    RAISE EXCEPTION 'mally_owner owns the schema already: the separation was done (see owner-separation-rollback.sql to undo it)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mally_app') THEN
    RAISE EXCEPTION 'mally_app does not exist: run scripts/least-privilege.sql first';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
               AND pg_get_userbyid(c.relowner) <> 'mally_app') THEN
    RAISE EXCEPTION 'some tables in public are not owned by mally_app: stop and check before separating';
  END IF;
END $$;

-- 1. The schema owner (migrations only). Kept, without login, by a rollback: then it is reused.
SELECT NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mally_owner') AS create_owner \gset
\if :create_owner
CREATE ROLE mally_owner;
\endif
ALTER ROLE mally_owner LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION INHERIT
  CONNECTION LIMIT 5 PASSWORD :'owner_pw';
GRANT CONNECT, TEMPORARY ON DATABASE mally TO mally_owner;
GRANT USAGE, CREATE ON SCHEMA public TO mally_owner;
-- Migrations may act as a user (seeding a workspace) like the API does.
GRANT pfm_app TO mally_owner WITH INHERIT TRUE, SET TRUE;

-- 2. Everything mally_app owns now belongs to mally_owner (tables with their indexes and sequences, views,
--    functions — including the SECURITY DEFINER ones, which keep running as the owner — and types). Grants that
--    mally_app made as the owner (e.g. to pfm_app) are kept, with mally_owner as their grantor.
REASSIGN OWNED BY mally_app TO mally_owner;

-- 3. The runtime group role (migration 0124 creates it too when missing, and grants it its privileges).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mally_runtime') THEN
    CREATE ROLE mally_runtime NOLOGIN;
  END IF;
END $$;
GRANT mally_runtime TO mally_app;

-- 4. The API's login: no more DDL in public; row access for platform work as before (as the owner it bypassed RLS).
REVOKE CREATE ON SCHEMA public FROM mally_app;
GRANT USAGE ON SCHEMA public TO mally_app;
ALTER ROLE mally_app BYPASSRLS;

-- 5. Objects the migrate job creates later get the runtime's data privileges (0124 states the same for its runner).
ALTER DEFAULT PRIVILEGES FOR ROLE mally_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO mally_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE mally_owner IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO mally_runtime;

-- What changed (no secrets): owners of the public schema's tables, and the logins' attributes.
SELECT pg_get_userbyid(relowner) AS owner, count(*) AS tables FROM pg_class
 WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') GROUP BY 1;
SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcanlogin FROM pg_roles WHERE rolname IN ('mally_owner', 'mally_app', 'mally_runtime', 'pfm_app') ORDER BY 1;

COMMIT;
