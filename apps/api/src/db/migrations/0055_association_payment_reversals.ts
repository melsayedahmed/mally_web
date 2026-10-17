import type { Migration } from './types';

/**
 * Reversing an association installment payment (التراجع عن الدفعة).
 *
 * A reversed payment stays in association_payments — its date, amount, wallet,
 * installment and notes unchanged — with reversed_at, an optional reason and
 * the id of the expense it had created (reversed_expense_id). That expense
 * leaves the ledger, so the wallet, expense reports, budgets and the dashboard
 * stop counting it through the paths they already read; the audit trigger on
 * expense_transactions keeps a full copy of it in audit_log.
 *
 * Every total (paid installments, the open installment, the overpayment guard)
 * counts only payments that are not reversed. A reversed payment is final: it
 * can't be edited or un-reversed (only re-numbered with its installment).
 *
 * Existing data: no row is changed; every existing payment is active.
 */
export const migration: Migration = {
  id: '0055_association_payment_reversals',
  sql: /* sql */ `
ALTER TABLE association_payments
  ALTER COLUMN expense_transaction_id DROP NOT NULL,
  ADD COLUMN reversed_at         TIMESTAMPTZ,
  ADD COLUMN reversal_reason     TEXT CHECK (length(reversal_reason) <= 300),
  ADD COLUMN reversed_expense_id INTEGER,
  ADD CONSTRAINT chk_association_payments_reversal CHECK (
    (reversed_at IS NULL AND expense_transaction_id IS NOT NULL AND reversed_expense_id IS NULL AND reversal_reason IS NULL)
    OR (reversed_at IS NOT NULL AND expense_transaction_id IS NULL AND reversed_expense_id IS NOT NULL)
  );

COMMENT ON COLUMN association_payments.reversed_at IS 'When the payment was reversed (NULL: active). A reversed payment counts nowhere and is kept for the history.';
COMMENT ON COLUMN association_payments.reversal_reason IS 'Optional reason the user gave for the reversal.';
COMMENT ON COLUMN association_payments.reversed_expense_id IS 'The expense this payment had created, removed from the ledger on reversal (its copy is in audit_log).';

-- Only active payments count towards an installment.
CREATE OR REPLACE FUNCTION assert_association_installment_not_overpaid() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  installment NUMERIC(14,2);
  paid        NUMERIC(20,2);
BEGIN
  IF NEW.reversed_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  SELECT installment_amount INTO installment FROM associations WHERE id = NEW.association_id;
  SELECT COALESCE(sum(amount), 0) INTO paid
    FROM association_payments
   WHERE association_id = NEW.association_id AND installment_number = NEW.installment_number AND id <> NEW.id AND reversed_at IS NULL;
  IF paid + NEW.amount > installment THEN
    RAISE EXCEPTION 'association installment % overpaid: % + % > %', NEW.installment_number, paid, NEW.amount, installment
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- A reversed payment is final: nothing but its installment number (re-numbering) may change.
CREATE FUNCTION assert_association_payment_reversal_final() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.reversed_at IS NOT NULL AND (
       NEW.reversed_at IS DISTINCT FROM OLD.reversed_at OR NEW.reversal_reason IS DISTINCT FROM OLD.reversal_reason
       OR NEW.reversed_expense_id IS DISTINCT FROM OLD.reversed_expense_id OR NEW.expense_transaction_id IS DISTINCT FROM OLD.expense_transaction_id
       OR NEW.amount IS DISTINCT FROM OLD.amount OR NEW.date IS DISTINCT FROM OLD.date OR NEW.wallet_id IS DISTINCT FROM OLD.wallet_id
       OR NEW.notes IS DISTINCT FROM OLD.notes OR NEW.association_id IS DISTINCT FROM OLD.association_id) THEN
    RAISE EXCEPTION 'association payment % is reversed and can no longer change', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_association_payments_reversal_final
  BEFORE UPDATE ON association_payments
  FOR EACH ROW EXECUTE FUNCTION assert_association_payment_reversal_final();

CREATE INDEX idx_association_payments_active ON association_payments (association_id, installment_number) WHERE reversed_at IS NULL;
`,
};
