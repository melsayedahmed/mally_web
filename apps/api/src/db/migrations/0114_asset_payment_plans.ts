import type { Migration } from './types';

/**
 * Asset payment plans: buying any asset (an apartment, a villa, land, a shop, a
 * Time Share…) in installments, with a schedule as free as a real contract, and
 * the payments made against it.
 *
 * - asset_payment_series: a repeating rule (every 1, 3, 6, 12 or n months, a
 *   count, a start date, a day of the month). Its payments are written as lines
 *   when the rule is saved; each line can then be changed on its own.
 * - asset_payment_lines: the schedule. Each line has a kind (booking, contract,
 *   down payment, installment, construction stage, delivery, maintenance deposit,
 *   maintenance, final / balloon, admin fees, other fees, custom…), a component
 *   (principal = the price; maintenance; fee — kept apart in every total), an
 *   amount and a discount, and either a fixed due date or a date relative to the
 *   delivery (n months / days after it). Rescheduling keeps the previous date.
 * - asset_payments: what was paid — on a date, an amount, and per payment either
 *   from a wallet ('wallet') or outside the app's wallets ('external': recorded
 *   on the asset only). From a wallet, the principal part is an 'asset_payment'
 *   wallet movement (not an expense, like buying a certificate) and the
 *   maintenance / fee part one expense under the system category «صيانة ورسوم
 *   الأصول». request_id makes a retried payment return the first one. A payment
 *   is never edited or deleted: it is reversed (reversed_at + reason, its expense
 *   removed) and, when corrected, replaced by a new one (replaces_id).
 * - asset_payment_allocations: which lines a payment paid, part by part (partial,
 *   several payments per line, one payment over several lines, early payment).
 * - asset_documents: the contract, receipts, photos — PDF or images, at most
 *   2 MB each (20 per asset, checked by the API), kept in the database like
 *   payment proofs.
 * - asset_updates: dated notes and news about the asset.
 *
 * Everything is the user's own (row-level security) and audited. Additive: no
 * existing table, row or balance changes — the wallet_movements view only gains
 * the new 'asset_payment' rows (there are none yet).
 */
export const migration: Migration = {
  id: '0114_asset_payment_plans',
  sql: /* sql */ `
CREATE TABLE asset_payment_series (
  id              INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  asset_id        INTEGER       NOT NULL,
  kind            TEXT          NOT NULL CHECK (kind ~ '^[a-z_]{1,40}$'),
  component       TEXT          NOT NULL CHECK (component IN ('principal', 'maintenance', 'fee')),
  label           TEXT          NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 120),
  amount          NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  interval_months SMALLINT      NOT NULL CHECK (interval_months BETWEEN 1 AND 120),
  count           SMALLINT      NOT NULL CHECK (count BETWEEN 1 AND 600),
  start_date      DATE          NOT NULL,
  day_of_month    SMALLINT      CHECK (day_of_month BETWEEN 1 AND 31),
  notes           TEXT          CHECK (char_length(notes) <= 500),
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_asset_payment_series_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_asset_payment_series_asset FOREIGN KEY (user_id, asset_id) REFERENCES assets (user_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_asset_payment_series_asset ON asset_payment_series (asset_id);

CREATE TABLE asset_payment_lines (
  id               INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id          INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  asset_id         INTEGER       NOT NULL,
  series_id        INTEGER,
  kind             TEXT          NOT NULL CHECK (kind ~ '^[a-z_]{1,40}$'),
  component        TEXT          NOT NULL CHECK (component IN ('principal', 'maintenance', 'fee')),
  label            TEXT          NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 120),
  amount           NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  discount         NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (discount >= 0 AND discount <= amount),
  due_date         DATE,
  relative_to      TEXT          CHECK (relative_to IN ('delivery')),
  relative_months  SMALLINT      NOT NULL DEFAULT 0 CHECK (relative_months BETWEEN -120 AND 600),
  relative_days    SMALLINT      NOT NULL DEFAULT 0 CHECK (relative_days BETWEEN -366 AND 366),
  rescheduled_from DATE,
  notes            TEXT          CHECK (char_length(notes) <= 500),
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_asset_payment_lines_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_asset_payment_lines_asset FOREIGN KEY (user_id, asset_id) REFERENCES assets (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_asset_payment_lines_series FOREIGN KEY (user_id, series_id) REFERENCES asset_payment_series (user_id, id) ON DELETE SET NULL (series_id),
  CONSTRAINT ck_asset_payment_lines_date CHECK ((due_date IS NOT NULL) <> (relative_to IS NOT NULL))
);
CREATE INDEX idx_asset_payment_lines_asset ON asset_payment_lines (asset_id, due_date, id);

CREATE TABLE asset_payments (
  id               INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id          INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  asset_id         INTEGER       NOT NULL,
  date             DATE          NOT NULL,
  amount           NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  principal_amount NUMERIC(14,2) NOT NULL CHECK (principal_amount >= 0),
  cost_amount      NUMERIC(14,2) NOT NULL CHECK (cost_amount >= 0),
  method           TEXT          NOT NULL CHECK (method IN ('wallet', 'external')),
  wallet_id        INTEGER,
  cost_expense_id  INTEGER,
  request_id       UUID,
  replaces_id      INTEGER,
  notes            TEXT          CHECK (char_length(notes) <= 500),
  reversed_at      TIMESTAMPTZ,
  reversal_reason  TEXT          CHECK (char_length(reversal_reason) <= 300),
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_asset_payments_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_asset_payments_asset FOREIGN KEY (user_id, asset_id) REFERENCES assets (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_asset_payments_wallet FOREIGN KEY (user_id, wallet_id) REFERENCES wallets (user_id, id),
  CONSTRAINT fk_asset_payments_cost_expense FOREIGN KEY (user_id, cost_expense_id) REFERENCES expense_transactions (user_id, id) ON DELETE SET NULL (cost_expense_id),
  CONSTRAINT fk_asset_payments_replaces FOREIGN KEY (user_id, replaces_id) REFERENCES asset_payments (user_id, id),
  CONSTRAINT ck_asset_payments_parts CHECK (principal_amount + cost_amount = amount),
  CONSTRAINT ck_asset_payments_method CHECK ((method = 'wallet') = (wallet_id IS NOT NULL)),
  CONSTRAINT ck_asset_payments_cost CHECK (cost_expense_id IS NULL OR method = 'wallet'),
  CONSTRAINT ck_asset_payments_reversal CHECK ((reversed_at IS NULL) = (reversal_reason IS NULL))
);
CREATE INDEX idx_asset_payments_asset ON asset_payments (asset_id, date, id);
CREATE UNIQUE INDEX uq_asset_payments_request ON asset_payments (user_id, request_id) WHERE request_id IS NOT NULL;
CREATE UNIQUE INDEX uq_asset_payments_cost_expense ON asset_payments (cost_expense_id) WHERE cost_expense_id IS NOT NULL;

CREATE TABLE asset_payment_allocations (
  user_id    INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  payment_id INTEGER       NOT NULL,
  line_id    INTEGER       NOT NULL,
  amount     NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  PRIMARY KEY (payment_id, line_id),
  CONSTRAINT fk_asset_payment_allocations_payment FOREIGN KEY (user_id, payment_id) REFERENCES asset_payments (user_id, id) ON DELETE CASCADE,
  -- A line is removed only when no payment that is not reversed paid it (checked by the API); a reversed payment keeps its row.
  CONSTRAINT fk_asset_payment_allocations_line FOREIGN KEY (user_id, line_id) REFERENCES asset_payment_lines (user_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_asset_payment_allocations_line ON asset_payment_allocations (line_id);

CREATE TABLE asset_documents (
  id           INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  asset_id     INTEGER     NOT NULL,
  name         TEXT        NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  content_type TEXT        NOT NULL CHECK (content_type IN ('application/pdf', 'image/png', 'image/jpeg', 'image/webp')),
  size         INTEGER     NOT NULL CHECK (size > 0 AND size <= 2097152),
  data         BYTEA       NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_asset_documents_asset FOREIGN KEY (user_id, asset_id) REFERENCES assets (user_id, id) ON DELETE CASCADE,
  CONSTRAINT ck_asset_documents_size CHECK (octet_length(data) = size)
);
CREATE INDEX idx_asset_documents_asset ON asset_documents (asset_id, id);

CREATE TABLE asset_updates (
  id         INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  asset_id   INTEGER     NOT NULL,
  date       DATE        NOT NULL,
  text       TEXT        NOT NULL CHECK (char_length(btrim(text)) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_asset_updates_asset FOREIGN KEY (user_id, asset_id) REFERENCES assets (user_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_asset_updates_asset ON asset_updates (asset_id, date DESC, id DESC);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['asset_payment_series', 'asset_payment_lines', 'asset_payments', 'asset_payment_allocations', 'asset_documents', 'asset_updates'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
  -- Documents are not audited: the audit log would copy each file (up to 2 MB) on delete.
  FOREACH t IN ARRAY ARRAY['asset_payment_series', 'asset_payment_lines', 'asset_payments', 'asset_updates'] LOOP
    EXECUTE format('CREATE TRIGGER trg_%1$s_audit AFTER UPDATE OR DELETE ON %1$I FOR EACH ROW EXECUTE FUNCTION audit_row_change()', t);
  END LOOP;
END $$;
CREATE TRIGGER trg_asset_payment_lines_updated_at BEFORE UPDATE ON asset_payment_lines FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Lines, series, documents and updates are edited and removed; a payment is only ever reversed (two columns),
-- and its allocations stay as the history of what it paid.
GRANT SELECT, INSERT, UPDATE, DELETE ON asset_payment_series, asset_payment_lines, asset_documents, asset_updates TO pfm_app;
GRANT SELECT, INSERT ON asset_payments, asset_payment_allocations TO pfm_app;
GRANT UPDATE (reversed_at, reversal_reason, cost_expense_id) ON asset_payments TO pfm_app;

-- As 0093, plus the principal paid on an asset from a wallet (not an expense: money becomes the asset).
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
   WHERE p.income_transaction_id IS NULL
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
   WHERE e.method = 'external' AND e.reversed_at IS NULL
  UNION ALL
  SELECT 'asset_payment', p.id, p.wallet_id, p.date, p.principal_amount, a.name, p.created_at
    FROM asset_payments p JOIN assets a ON a.id = p.asset_id
   WHERE p.method = 'wallet' AND p.reversed_at IS NULL AND p.principal_amount > 0;
`,
};
