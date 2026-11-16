-- Mally: the API's least-privilege login (no superuser, no BYPASSRLS). Run once, as the superuser, in the app database.
--   APP_PW=<new secret> psql -v ON_ERROR_STOP=1 -U mally -d mally -f scripts/least-privilege.sql
-- The password comes from the APP_PW environment variable (\getenv), never from the command line.
\getenv app_pw APP_PW
\if :{?app_pw}
\else
  \echo 'APP_PW is not set'
  \quit
\endif

BEGIN;

-- 1. The runtime login: no superuser, no BYPASSRLS, cannot create databases or roles, no replication.
CREATE ROLE mally_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION INHERIT
  CONNECTION LIMIT 60 PASSWORD :'app_pw';

-- 2. Per-request isolation: the app runs `SET LOCAL ROLE pfm_app` (db/tenant.ts), which needs SET.
GRANT pfm_app TO mally_app WITH INHERIT TRUE, SET TRUE;

-- 3. Database and schema: connect, temp tables, and CREATE in public for future migrations.
GRANT CONNECT, TEMPORARY ON DATABASE mally TO mally_app;
GRANT USAGE, CREATE ON SCHEMA public TO mally_app;

-- 4. Ownership of every application object in public moves from the superuser to mally_app.
--    ALTER TABLE ... OWNER also moves the table's indexes and owned (serial/identity) sequences.
--    Existing GRANTs to pfm_app are kept (their grantor becomes the new owner).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.oid::regclass AS obj, c.relkind FROM pg_class c
           WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  LOOP
    EXECUTE format('ALTER %s %s OWNER TO mally_app',
      CASE r.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'TABLE' END, r.obj);
  END LOOP;
  -- Sequences not owned by a column (none today; kept for completeness).
  FOR r IN SELECT c.oid::regclass AS obj FROM pg_class c
           WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S'
             AND pg_get_userbyid(c.relowner) <> 'mally_app'
  LOOP
    EXECUTE format('ALTER SEQUENCE %s OWNER TO mally_app', r.obj);
  END LOOP;
  -- Functions (incl. the 14 SECURITY DEFINER ones: they now run as mally_app, not as a superuser).
  FOR r IN SELECT p.oid::regprocedure AS obj, p.prokind FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
  LOOP
    EXECUTE format('ALTER %s %s OWNER TO mally_app', CASE r.prokind WHEN 'p' THEN 'PROCEDURE' WHEN 'a' THEN 'AGGREGATE' ELSE 'FUNCTION' END, r.obj);
  END LOOP;
  -- Standalone types (enums, domains, composites), if any.
  FOR r IN SELECT t.oid::regtype AS obj, t.typtype FROM pg_type t
           WHERE t.typnamespace = 'public'::regnamespace AND t.typtype IN ('e', 'd', 'c')
             AND NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.reltype = t.oid)
  LOOP
    EXECUTE format('ALTER %s %s OWNER TO mally_app', CASE r.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END, r.obj);
  END LOOP;
END $$;

COMMIT;
