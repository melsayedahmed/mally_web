import type { Migration } from './types';

/**
 * Deleting an account removes all of its data (ON DELETE CASCADE from users).
 * The audit trigger must not log those cascaded deletes: the audit rows would
 * reference the account being removed and violate fk_audit_log_user.
 *
 * delete_user_account(id) marks the transaction, deletes the user and lets
 * the cascade remove every record, without audit noise. It runs only with the
 * API's own rights (never granted to pfm_app).
 */
export const migration: Migration = {
  id: '0014_account_deletion',
  sql: /* sql */ `
CREATE OR REPLACE FUNCTION audit_row_change() RETURNS trigger AS $$
BEGIN
  -- Rows removed because their whole account is being deleted are not audited.
  IF TG_OP = 'DELETE' AND current_setting('app.deleting_user', true) = OLD.user_id::text THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'DELETE' THEN
    INSERT INTO audit_log (user_id, table_name, row_id, action, old_data)
    VALUES (OLD.user_id, TG_TABLE_NAME, OLD.id, 'DELETE', to_jsonb(OLD));
    RETURN OLD;
  ELSE
    INSERT INTO audit_log (user_id, table_name, row_id, action, old_data, new_data)
    VALUES (NEW.user_id, TG_TABLE_NAME, NEW.id, 'UPDATE', to_jsonb(OLD), to_jsonb(NEW));
    RETURN NEW;
  END IF;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION delete_user_account(target INTEGER) RETURNS BOOLEAN
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('app.deleting_user', target::text, true);
  DELETE FROM users WHERE id = target;
  PERFORM set_config('app.deleting_user', '', true);
  RETURN FOUND;
END
$$;
REVOKE ALL ON FUNCTION delete_user_account(INTEGER) FROM PUBLIC;
`,
};
