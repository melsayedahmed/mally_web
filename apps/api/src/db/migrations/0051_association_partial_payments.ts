import type { Migration } from './types';

/**
 * Partial installment payments for associations (الجمعيات).
 *
 * An installment may now be paid in several payments: association_payments
 * keeps one row per payment (each linked to its own expense of the amount
 * actually paid), so the one-row-per-installment key goes. An installment
 * counts as paid once its payments add up to the installment amount.
 *
 * Existing data: every recorded payment was a whole installment (the amount
 * had to equal the installment, and the installment amount can't change once
 * payments exist), so each existing installment's payments already add up to
 * it and it stays paid. No row is changed.
 *
 * Guard: the payments of one installment never exceed the installment amount
 * (checked by a trigger as well as in the service, which locks the
 * association row so concurrent payments can't both take the same remainder).
 */
export const migration: Migration = {
  id: '0051_association_partial_payments',
  sql: /* sql */ `
ALTER TABLE association_payments DROP CONSTRAINT IF EXISTS uq_association_payments_installment;
CREATE INDEX idx_association_payments_installment ON association_payments (association_id, installment_number, id);

CREATE FUNCTION assert_association_installment_not_overpaid() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  installment NUMERIC(14,2);
  paid        NUMERIC(20,2);
BEGIN
  SELECT installment_amount INTO installment FROM associations WHERE id = NEW.association_id;
  SELECT COALESCE(sum(amount), 0) INTO paid
    FROM association_payments
   WHERE association_id = NEW.association_id AND installment_number = NEW.installment_number AND id <> NEW.id;
  IF paid + NEW.amount > installment THEN
    RAISE EXCEPTION 'association installment % overpaid: % + % > %', NEW.installment_number, paid, NEW.amount, installment
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_association_payments_not_overpaid
  BEFORE INSERT OR UPDATE OF amount, installment_number, association_id ON association_payments
  FOR EACH ROW EXECUTE FUNCTION assert_association_installment_not_overpaid();
`,
};
