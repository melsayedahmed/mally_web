-- Mally: undo scripts/owner-separation.sql (back to mally_app owning the schema). Run as the database superuser,
-- with the API and cron stopped, then start the PREVIOUS image (MIGRATE_ON_START unset, the API migrates itself):
--   psql -v ON_ERROR_STOP=1 -U mally -d mally -f scripts/owner-separation-rollback.sql
-- mally_owner and mally_runtime are kept (without objects and without login) so a later separation can reuse them;
-- migration 0124's grants to mally_runtime stay but no login uses them.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mally_owner') THEN
    RAISE EXCEPTION 'mally_owner does not exist: nothing to roll back';
  END IF;
END $$;

REASSIGN OWNED BY mally_owner TO mally_app;
GRANT USAGE, CREATE ON SCHEMA public TO mally_app;
ALTER ROLE mally_app NOBYPASSRLS;
REVOKE mally_runtime FROM mally_app;
ALTER ROLE mally_owner NOLOGIN;
ALTER DEFAULT PRIVILEGES FOR ROLE mally_owner IN SCHEMA public REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM mally_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE mally_owner IN SCHEMA public REVOKE USAGE, SELECT ON SEQUENCES FROM mally_runtime;

SELECT pg_get_userbyid(relowner) AS owner, count(*) AS tables FROM pg_class
 WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') GROUP BY 1;

COMMIT;
