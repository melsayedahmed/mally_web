-- Rollback of least-privilege.sql. Run as the superuser `mally`, AFTER pointing DATABASE_URL back to `mally`
-- and restarting the app (mally_app must have no open connections, or DROP ROLE fails).
--   psql -v ON_ERROR_STOP=1 -U mally -d mally -f scripts/least-privilege-rollback.sql
BEGIN;

-- Everything mally_app owns in this database (including objects created by later migrations)
-- goes back to mally; then its remaining privileges are removed and the role is dropped.
REASSIGN OWNED BY mally_app TO mally;
DROP OWNED BY mally_app;          -- revokes its grants (database, schema) in this database
DROP ROLE mally_app;

COMMIT;
