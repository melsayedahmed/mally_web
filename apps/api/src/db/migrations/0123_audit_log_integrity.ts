import type { Migration } from './types';

/**
 * Tamper-proof audit logs (security audit 2026-11-29, M2): the security log (security_events) and the admin
 * support audit (admin_actions).
 *
 * 1. Append-only, for every role including the table owner: UPDATE, DELETE and TRUNCATE are refused by triggers
 *    (admin_actions already refused UPDATE/DELETE since 0086). Nothing in the app ever changes or removes these rows;
 *    an account's deletion keeps its security events (they carry no foreign key) as the retention policy says.
 *    The runtime login is also stripped of those privileges, and of the right to disable the triggers, once it no
 *    longer owns the tables (deploy/vps/scripts/owner-separation.sql).
 * 2. Tamper evidence: a host job (deploy/vps/scripts/audit-anchor.sh, hourly) seals the rows that have settled
 *    (older than 10 minutes, so no transaction still writing them is missed) into an "anchor": the SHA-256 of the
 *    previous anchor's digest followed by every new row in a fixed text form. Anchors form a chain, are themselves
 *    append-only, and are copied off the server (the monitoring folder, pulled to the owner's Windows machine), so a
 *    row changed or removed afterwards — even by a superuser who disables the triggers — no longer matches its
 *    anchor, and rewritten anchors no longer match the off-server copy. audit_log_verify() recomputes the chain.
 *
 * Neither function is granted to the app role: only the database superuser (the host job) runs them.
 */
export const migration: Migration = {
  id: '0123_audit_log_integrity',
  sql: /* sql */ `
CREATE FUNCTION audit_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- The one exception: the database copy tool resets a whole TARGET database (src/db/copy.ts, --replace), which
  -- needs TRUNCATE (a privilege the runtime login does not have). Rows are never updated or deleted.
  IF TG_OP = 'TRUNCATE' AND current_setting('mally.database_copy', true) = 'replace-target' THEN RETURN NULL; END IF;
  RAISE EXCEPTION '% is append-only (audit log): % is not allowed', TG_TABLE_NAME, TG_OP USING ERRCODE = '42501';
END
$$;

CREATE TRIGGER trg_security_events_append_only BEFORE UPDATE OR DELETE ON security_events FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
CREATE TRIGGER trg_security_events_no_truncate BEFORE TRUNCATE ON security_events FOR EACH STATEMENT EXECUTE FUNCTION audit_log_append_only();
CREATE TRIGGER trg_admin_actions_no_truncate BEFORE TRUNCATE ON admin_actions FOR EACH STATEMENT EXECUTE FUNCTION audit_log_append_only();

CREATE TABLE audit_log_anchors (
  id          BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  log         TEXT        NOT NULL CHECK (log IN ('security_events', 'admin_actions')),
  form        SMALLINT    NOT NULL DEFAULT 1 CHECK (form = 1),
  from_id     BIGINT      NOT NULL CHECK (from_id >= 0),
  upto_id     BIGINT      NOT NULL,
  row_count   INTEGER     NOT NULL CHECK (row_count >= 0),
  prev_digest TEXT        NOT NULL CHECK (prev_digest ~ '^[0-9a-f]{64}$'),
  digest      TEXT        NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (upto_id > from_id),
  UNIQUE (log, upto_id)
);
CREATE TRIGGER trg_audit_log_anchors_append_only BEFORE UPDATE OR DELETE ON audit_log_anchors FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
CREATE TRIGGER trg_audit_log_anchors_no_truncate BEFORE TRUNCATE ON audit_log_anchors FOR EACH STATEMENT EXECUTE FUNCTION audit_log_append_only();

/* The digest of rows (p_from, p_upto] of a log after p_prev, in the fixed text form 1 (one line per row, in id order;
   times in UTC to the microsecond, so the session's timezone never changes a digest). */
CREATE FUNCTION audit_log_digest(p_log TEXT, p_from BIGINT, p_upto BIGINT, p_prev TEXT)
RETURNS TABLE (row_count INTEGER, digest TEXT)
LANGUAGE plpgsql STABLE SET search_path = public SET timezone = 'UTC' AS $$
BEGIN
  IF p_log = 'security_events' THEN
    RETURN QUERY
      SELECT count(*)::int, encode(sha256(convert_to(p_prev || coalesce(string_agg(concat_ws('|',
               e.id, to_char(e.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), coalesce(e.user_id::text, ''), e.kind,
               coalesce(e.subject_hash, ''), coalesce(e.client_hash, ''), e.hash_key, e.detail::text), E'\\n' ORDER BY e.id), ''), 'UTF8')), 'hex')
        FROM security_events e WHERE e.id > p_from AND e.id <= p_upto;
  ELSIF p_log = 'admin_actions' THEN
    RETURN QUERY
      SELECT count(*)::int, encode(sha256(convert_to(p_prev || coalesce(string_agg(concat_ws('|',
               a.id, to_char(a.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), a.admin_id, a.target_user_id, a.entity_type, a.entity_id,
               a.action, a.reason, a.outcome, coalesce(a.error_code, ''), a.summary::text, coalesce(a.request_id, '')), E'\\n' ORDER BY a.id), ''), 'UTF8')), 'hex')
        FROM admin_actions a WHERE a.id > p_from AND a.id <= p_upto;
  ELSE
    RAISE EXCEPTION 'unknown audit log %', p_log;
  END IF;
END
$$;

/* Seal the settled rows written since the last anchor of p_log. Returns the new anchor's id, or NULL (nothing new). */
CREATE FUNCTION audit_log_anchor(p_log TEXT, p_settle INTERVAL DEFAULT '10 minutes') RETURNS BIGINT
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  last_upto BIGINT;
  last_digest TEXT;
  upto BIGINT;
  d RECORD;
  new_id BIGINT;
BEGIN
  -- One sealer at a time per log.
  PERFORM pg_advisory_xact_lock(hashtext('audit_log_anchor:' || p_log));
  SELECT a.upto_id, a.digest INTO last_upto, last_digest FROM audit_log_anchors a WHERE a.log = p_log ORDER BY a.upto_id DESC LIMIT 1;
  last_upto := coalesce(last_upto, 0);
  last_digest := coalesce(last_digest, repeat('0', 64));
  IF p_log = 'security_events' THEN
    SELECT max(e.id) INTO upto FROM security_events e WHERE e.created_at < now() - p_settle;
  ELSIF p_log = 'admin_actions' THEN
    SELECT max(a.id) INTO upto FROM admin_actions a WHERE a.created_at < now() - p_settle;
  ELSE
    RAISE EXCEPTION 'unknown audit log %', p_log;
  END IF;
  IF upto IS NULL OR upto <= last_upto THEN RETURN NULL; END IF;
  SELECT * INTO d FROM audit_log_digest(p_log, last_upto, upto, last_digest);
  INSERT INTO audit_log_anchors (log, from_id, upto_id, row_count, prev_digest, digest)
  VALUES (p_log, last_upto, upto, d.row_count, last_digest, d.digest) RETURNING id INTO new_id;
  RETURN new_id;
END
$$;

/* Recompute every anchor of p_log in order. ok = false names the first anchor that no longer matches its rows
   (a row changed or removed) or does not continue the chain (an anchor changed or removed). */
CREATE FUNCTION audit_log_verify(p_log TEXT) RETURNS TABLE (ok BOOLEAN, anchors INTEGER, bad_anchor BIGINT, reason TEXT)
LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  a RECORD;
  d RECORD;
  prev_upto BIGINT := 0;
  prev_digest TEXT := repeat('0', 64);
  n INTEGER := 0;
BEGIN
  FOR a IN SELECT * FROM audit_log_anchors x WHERE x.log = p_log ORDER BY x.upto_id LOOP
    n := n + 1;
    IF a.from_id <> prev_upto OR a.prev_digest <> prev_digest THEN
      RETURN QUERY SELECT false, n, a.id, 'the anchor chain is broken (an anchor was changed or removed)'::text; RETURN;
    END IF;
    SELECT * INTO d FROM audit_log_digest(p_log, a.from_id, a.upto_id, a.prev_digest);
    IF d.digest <> a.digest OR d.row_count <> a.row_count THEN
      RETURN QUERY SELECT false, n, a.id, 'rows sealed by this anchor were changed or removed'::text; RETURN;
    END IF;
    prev_upto := a.upto_id;
    prev_digest := a.digest;
  END LOOP;
  RETURN QUERY SELECT true, n, NULL::bigint, NULL::text;
END
$$;

REVOKE ALL ON FUNCTION audit_log_digest(TEXT, BIGINT, BIGINT, TEXT), audit_log_anchor(TEXT, INTERVAL), audit_log_verify(TEXT) FROM PUBLIC;
`,
};
