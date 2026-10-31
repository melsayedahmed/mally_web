import type { Migration } from './types';

/**
 * Multi-currency wallets and cards, exchange rates, and transfers between
 * currencies.
 *
 * - wallets.currency: the currency every amount of the wallet is in (a
 *   card's wallet: the card's currency — its limit, purchases, payments,
 *   fees and statements). Every existing wallet takes its account's
 *   currency (settings.currency_code — EGP for every account that never
 *   chose another), so nothing it holds changes meaning; new wallets default
 *   to the account's currency. Locked once the wallet has a movement
 *   (trg_wallets_currency_locked): changing it would silently turn 1,000 EGP
 *   into 1,000 USD.
 * - exchange_rates: rates the user enters (no provider), one pair each —
 *   1 base = rate quote (USD/EGP 48.50) — with the bank's buying and selling
 *   rates, an optional mid rate, and the date it is effective from. Every
 *   save is a row of the history (created_at / updated_at, corrections in
 *   audit_log). User data: Row Level Security, user_id from the request.
 * - wallet_transfers: a conversion (wallets of different currencies) keeps
 *   what reached the destination (to_amount, in its currency) and the rate
 *   applied (exchange_rate, quoted for rate_base/rate_quote), with the saved
 *   entry and side it came from. A transfer within one currency has none of
 *   them and moves `amount` to both sides, exactly as before; the database
 *   refuses a conversion between wallets of one currency and a transfer
 *   between two currencies without one (trg_wallet_transfers_currency).
 *   A rate entry a transfer applied can't be deleted (foreign key): the
 *   transfer keeps its own copy of the rate either way.
 * - credit_card_repayment_reversals: a reversed card payment that was a
 *   conversion keeps what left the paying wallet (source_amount, in
 *   source_currency) and the rate; `amount` stays what the card received.
 * - wallet_movements: the destination of a conversion receives to_amount;
 *   every other row is unchanged (to_amount is empty on every existing
 *   transfer, so every balance stays exactly the same).
 *
 * Additive: no amount or existing row changes (only wallets of an account
 * kept in a currency other than EGP get that currency, which their amounts
 * already were).
 */
export const migration: Migration = {
  id: '0090_multi_currency',
  sql: /* sql */ `
-- ------------------------------------------------------------------ wallets

-- A constant default first (no table rewrite, no trigger fires), then only the wallets of
-- accounts kept in another currency, then the account's currency for every new wallet.
ALTER TABLE wallets ADD COLUMN currency CHAR(3) NOT NULL DEFAULT 'EGP' CONSTRAINT chk_wallets_currency CHECK (currency ~ '^[A-Z]{3}$');
UPDATE wallets w SET currency = s.currency_code
  FROM settings s
 WHERE s.user_id = w.user_id AND s.currency_code <> 'EGP';
ALTER TABLE wallets ALTER COLUMN currency SET DEFAULT account_currency();

CREATE FUNCTION wallets_currency_locked() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.currency IS DISTINCT FROM OLD.currency AND EXISTS (SELECT 1 FROM wallet_movements m WHERE m.wallet_id = OLD.id) THEN
    RAISE EXCEPTION 'wallet % has records: its currency cannot change', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER trg_wallets_currency_locked BEFORE UPDATE OF currency ON wallets
  FOR EACH ROW EXECUTE FUNCTION wallets_currency_locked();

-- ------------------------------------------------------------------ exchange rates

CREATE TABLE exchange_rates (
  id             INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  base_currency  CHAR(3)       NOT NULL CHECK (base_currency ~ '^[A-Z]{3}$'),
  quote_currency CHAR(3)       NOT NULL CHECK (quote_currency ~ '^[A-Z]{3}$'),
  effective_date DATE          NOT NULL,
  buy_rate       NUMERIC(18,6) NOT NULL CHECK (buy_rate > 0),
  sell_rate      NUMERIC(18,6) NOT NULL CHECK (sell_rate > 0),
  mid_rate       NUMERIC(18,6) CHECK (mid_rate > 0),
  notes          TEXT          CHECK (length(notes) <= 300),
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_exchange_rates_user_id UNIQUE (user_id, id),
  CONSTRAINT chk_exchange_rates_pair CHECK (base_currency <> quote_currency),
  CONSTRAINT chk_exchange_rates_spread CHECK (buy_rate <= sell_rate)
);
CREATE INDEX idx_exchange_rates_pair ON exchange_rates (user_id, base_currency, quote_currency, effective_date DESC, created_at DESC);
ALTER TABLE exchange_rates ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON exchange_rates USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON exchange_rates TO pfm_app;
CREATE TRIGGER trg_exchange_rates_updated_at BEFORE UPDATE ON exchange_rates FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_exchange_rates_audit AFTER UPDATE OR DELETE ON exchange_rates FOR EACH ROW EXECUTE FUNCTION audit_row_change();

-- ------------------------------------------------------------------ conversions

ALTER TABLE wallet_transfers
  ADD COLUMN to_amount        NUMERIC(14,2) CHECK (to_amount > 0),
  ADD COLUMN exchange_rate    NUMERIC(18,6) CHECK (exchange_rate > 0),
  ADD COLUMN rate_base        CHAR(3)       CHECK (rate_base ~ '^[A-Z]{3}$'),
  ADD COLUMN rate_quote       CHAR(3)       CHECK (rate_quote ~ '^[A-Z]{3}$'),
  ADD COLUMN rate_side        TEXT          CHECK (rate_side IN ('buy', 'sell', 'mid', 'custom')),
  ADD COLUMN exchange_rate_id INTEGER,
  ADD CONSTRAINT fk_wallet_transfers_exchange_rate FOREIGN KEY (user_id, exchange_rate_id) REFERENCES exchange_rates (user_id, id),
  -- A conversion has all of them (a saved entry is optional); a transfer within one currency has none.
  ADD CONSTRAINT chk_wallet_transfers_conversion CHECK (
    (to_amount IS NULL AND exchange_rate IS NULL AND rate_base IS NULL AND rate_quote IS NULL AND rate_side IS NULL AND exchange_rate_id IS NULL)
    OR (to_amount IS NOT NULL AND exchange_rate IS NOT NULL AND rate_base IS NOT NULL AND rate_quote IS NOT NULL AND rate_base <> rate_quote AND rate_side IS NOT NULL)
  );
CREATE INDEX idx_wallet_transfers_exchange_rate ON wallet_transfers (exchange_rate_id) WHERE exchange_rate_id IS NOT NULL;

CREATE FUNCTION wallet_transfers_currency_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  src CHAR(3);
  dst CHAR(3);
BEGIN
  SELECT currency INTO src FROM wallets WHERE id = NEW.from_wallet_id;
  SELECT currency INTO dst FROM wallets WHERE id = NEW.to_wallet_id;
  IF src = dst THEN
    IF NEW.to_amount IS NOT NULL THEN
      RAISE EXCEPTION 'a transfer within one currency (%) has no conversion', src USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.to_amount IS NULL OR NOT ((NEW.rate_base = src AND NEW.rate_quote = dst) OR (NEW.rate_base = dst AND NEW.rate_quote = src)) THEN
    RAISE EXCEPTION 'a transfer from % to % needs the amount received and the rate of that pair', src, dst USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER trg_wallet_transfers_currency BEFORE INSERT OR UPDATE ON wallet_transfers
  FOR EACH ROW EXECUTE FUNCTION wallet_transfers_currency_check();

-- A reversed card payment keeps what the card received (amount, in the card's currency, as
-- before) and, for a conversion, what left the paying wallet in its currency and the rate.
ALTER TABLE credit_card_repayment_reversals
  ADD COLUMN source_amount   NUMERIC(14,2) CHECK (source_amount > 0),
  ADD COLUMN source_currency CHAR(3)       CHECK (source_currency ~ '^[A-Z]{3}$'),
  ADD COLUMN exchange_rate   NUMERIC(18,6) CHECK (exchange_rate > 0),
  ADD COLUMN rate_base       CHAR(3)       CHECK (rate_base ~ '^[A-Z]{3}$'),
  ADD COLUMN rate_quote      CHAR(3)       CHECK (rate_quote ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT chk_credit_card_repayment_reversals_conversion CHECK (
    (source_amount IS NULL) = (exchange_rate IS NULL) AND (source_amount IS NULL) = (source_currency IS NULL)
    AND (source_amount IS NULL) = (rate_base IS NULL) AND (source_amount IS NULL) = (rate_quote IS NULL)
  );

-- ------------------------------------------------------------------ ledger view

-- As 0070, with the destination of a conversion receiving to_amount (coalesce: every other transfer unchanged).
CREATE OR REPLACE VIEW wallet_movements WITH (security_invoker = true) AS
  SELECT 'income'::text AS kind, id AS source_id, wallet_id, date, amount, description, created_at
    FROM income_transactions
  UNION ALL
  SELECT 'expense', id, wallet_id, date, amount, description, created_at
    FROM expense_transactions
  UNION ALL
  SELECT 'transfer_in', id, to_wallet_id, date, coalesce(to_amount, amount), notes, created_at
    FROM wallet_transfers
  UNION ALL
  SELECT 'transfer_out', id, from_wallet_id, date, amount, notes, created_at
    FROM wallet_transfers
  UNION ALL
  SELECT 'loan_given', id, wallet_id, date, principal, borrower_name, created_at
    FROM loans WHERE affects_wallet
  UNION ALL
  SELECT 'loan_repayment_received', r.id, r.wallet_id, r.date, r.amount, l.borrower_name, r.created_at
    FROM loan_repayments r JOIN loans l ON l.id = r.loan_id
  UNION ALL
  SELECT 'debt_received', id, wallet_id, date, principal, lender_name, created_at
    FROM debts WHERE affects_wallet
  UNION ALL
  SELECT 'debt_repayment', r.id, r.wallet_id, coalesce(r.wallet_date, r.date), coalesce(r.wallet_amount, r.amount), d.lender_name, r.created_at
    FROM debt_repayments r JOIN debts d ON d.id = r.debt_id
   WHERE r.wallet_id IS NOT NULL AND coalesce(r.wallet_amount, r.amount) > 0
  UNION ALL
  SELECT CASE WHEN type = 'buy' THEN 'gold_purchase' ELSE 'gold_sale' END,
         id, wallet_id, date, purchase_price, description, created_at
    FROM gold_transactions WHERE wallet_id IS NOT NULL
  UNION ALL
  SELECT 'certificate_purchase', id, wallet_id, start_date, principal, bank_name || ' - ' || name, created_at
    FROM bank_certificates WHERE wallet_id IS NOT NULL
  UNION ALL
  SELECT 'certificate_redemption', id, redemption_wallet_id, redeemed_date, principal, bank_name || ' - ' || name, created_at
    FROM bank_certificates WHERE redemption_wallet_id IS NOT NULL AND redeemed_date IS NOT NULL
  UNION ALL
  SELECT 'association_payout', p.id, p.wallet_id, p.date, p.amount, a.name, p.created_at
    FROM association_payouts p JOIN associations a ON a.id = p.association_id
  UNION ALL
  SELECT CASE WHEN t.type = 'deposit' THEN 'investment_funding' ELSE 'investment_return' END,
         t.id, t.wallet_id, t.trade_date, t.net_amount, p.name, t.created_at
    FROM investment_transactions t JOIN investment_portfolios p ON p.id = t.portfolio_id
   WHERE t.wallet_id IS NOT NULL AND t.reversed_at IS NULL AND t.type IN ('deposit', 'withdrawal')
  UNION ALL
  SELECT CASE WHEN t.type = 'deposit' THEN 'cloud_funding' ELSE 'cloud_return' END,
         t.id, t.wallet_id, t.date, t.amount, c.name, t.created_at
    FROM investment_cloud_transactions t JOIN investment_clouds c ON c.id = t.cloud_id
   WHERE t.wallet_id IS NOT NULL AND t.reversed_at IS NULL AND t.type IN ('deposit', 'withdrawal')
  UNION ALL
  SELECT 'card_external_payment', e.id, c.wallet_id, e.date, e.amount, 'سداد قسط بدون محفظة — ' || p.description, e.created_at
    FROM credit_card_installment_payments e
    JOIN credit_card_installments l ON l.id = e.line_id
    JOIN credit_card_installment_plans p ON p.id = l.plan_id
    JOIN credit_cards c ON c.id = p.card_id
   WHERE e.method = 'external' AND e.reversed_at IS NULL;
`,
};
