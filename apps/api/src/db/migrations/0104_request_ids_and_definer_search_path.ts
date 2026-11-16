import type { Migration } from './types';

/**
 * Security audit 2026-11-16.
 *
 * SEC-05 — duplicate-submission protection for the money records that still lacked it: loans,
 * debts (including installment loans), association installment payments and bank certificates.
 * Each gets an optional request_id (the client's UUID for one submission); a retry of the same
 * submission returns the record already saved instead of creating a second one. The unique index
 * per user is the backstop when two identical requests race. Existing rows keep NULL (no change).
 *
 * SEC-17 — every SECURITY DEFINER function searches public and then pg_temp, so a temporary
 * object can never shadow a table or function such a function uses. Ordinary (invoker)
 * functions are left unchanged: they run with the caller's own rights, and a SET clause would
 * stop PostgreSQL from inlining app_user_id() inside the Row Level Security policies.
 *
 * No existing row, policy or grant changes (table-level grants already cover new columns).
 */
export const migration: Migration = {
  id: '0104_request_ids_and_definer_search_path',
  sql: /* sql */ `
ALTER TABLE loans ADD COLUMN request_id UUID;
ALTER TABLE debts ADD COLUMN request_id UUID;
ALTER TABLE association_payments ADD COLUMN request_id UUID;
ALTER TABLE bank_certificates ADD COLUMN request_id UUID;
CREATE UNIQUE INDEX uq_loans_request ON loans (user_id, request_id) WHERE request_id IS NOT NULL;
CREATE UNIQUE INDEX uq_debts_request ON debts (user_id, request_id) WHERE request_id IS NOT NULL;
CREATE UNIQUE INDEX uq_association_payments_request ON association_payments (user_id, request_id) WHERE request_id IS NOT NULL;
CREATE UNIQUE INDEX uq_bank_certificates_request ON bank_certificates (user_id, request_id) WHERE request_id IS NOT NULL;

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', f);
  END LOOP;
END $$;
`,
};
