import type { Migration } from './types';

/**
 * The API's runtime privileges, separate from owning the schema (security audit 2026-11-29, M1).
 *
 * Until now the API's login (mally_app) OWNED every table: it could ALTER or DROP any of them, disable the audit
 * logs' triggers, and change the schema at startup. Now (deploy/vps/scripts/owner-separation.sql, run once by the
 * database superuser before this migration):
 *   - mally_owner  owns the schema and runs the migrations (the "migrate" job); never used by the running API;
 *   - mally_runtime (this group role) holds exactly what the running API needs, granted here explicitly:
 *       data:      SELECT, INSERT, UPDATE, DELETE on the tables; USAGE/SELECT on the sequences; EXECUTE on functions;
 *       audit:     the security log and the admin audit may only be read and appended to (no UPDATE / DELETE);
 *                  the anchors only read (the host job seals them as the superuser); the migration history only read;
 *       never:     CREATE in the schema, TRUNCATE, ownership, or the audit sealing functions;
 *   - mally_app    the API's login: a member of mally_runtime and of pfm_app (per-request row-level security).
 * Tables created by later migrations get the same data privileges automatically (default privileges of the role
 * that runs the migrations); a migration that creates an audit table revokes UPDATE / DELETE itself.
 *
 * The role is created here when missing (local development, tests); on the VPS the superuser script creates it first.
 * No row, table or existing privilege changes.
 */
export const migration: Migration = {
  id: '0124_runtime_role',
  sql: /* sql */ `
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mally_runtime') THEN
    CREATE ROLE mally_runtime NOLOGIN;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO mally_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO mally_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO mally_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO mally_runtime;

-- Audit logs: read and append only. Anchors and the migration history: read only.
REVOKE UPDATE, DELETE ON security_events, admin_actions FROM mally_runtime;
REVOKE INSERT, UPDATE, DELETE ON audit_log_anchors, schema_migrations FROM mally_runtime;
-- Sealing and verifying the audit logs is the host job's (as the superuser), never the API's.
REVOKE EXECUTE ON FUNCTION audit_log_digest(TEXT, BIGINT, BIGINT, TEXT), audit_log_anchor(TEXT, INTERVAL), audit_log_verify(TEXT) FROM mally_runtime;

-- Objects later migrations create (as the role running them) get the runtime's data privileges.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO mally_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO mally_runtime;
`,
};
