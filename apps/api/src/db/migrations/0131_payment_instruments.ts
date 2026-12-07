import type { Migration } from './types';

/**
 * Payment instruments (P1·S4): the ways a wallet's money is reached — a debit or prepaid card, InstaPay, a banking
 * app, a mobile-wallet app — kept apart from the wallet that holds the money.
 *
 * - payment_instruments: one row per instrument, linked to the wallet it draws on (wallet_id, same user). It holds no
 *   balance and no opening balance: the wallet is the only thing with a balance, and wallet_movements is unchanged,
 *   so an instrument can never count money twice. Several instruments may share one wallet (a bank account's debit
 *   card and InstaPay). Kind, name (unique within its wallet among instruments not archived), optional provider and
 *   last four digits (never a full number, CVV or PIN), status (active / inactive / archived) and notes.
 * - expense_transactions.instrument_id, income_transactions.instrument_id and wallet_transfers.from_instrument_id /
 *   to_instrument_id: which instrument a record was made with (optional; same-user composite foreign keys). The
 *   record's wallet stays what moves money; the instrument only says how. Relinking an instrument to another wallet
 *   later never moves a record. The keys are NO ACTION (checked at the end of the statement), so deleting an
 *   account (users cascade) removes both sides, while an instrument in use can't be deleted on its own.
 * - Row-level security like every user table (tenant_isolation); the API role may read, add, change and delete its
 *   own instruments; changes and deletions are audited; updated_at is kept.
 *
 * Additive only: a new table and new empty columns. No existing row, amount, balance or report changes.
 */
export const migration: Migration = {
  id: '0131_payment_instruments',
  sql: /* sql */ `
CREATE TABLE payment_instruments (
  id          INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  wallet_id   INTEGER     NOT NULL,
  kind        TEXT        NOT NULL CHECK (kind IN ('debit_card', 'prepaid_card', 'instapay', 'banking_app', 'wallet_app', 'other')),
  name        TEXT        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  provider    TEXT        CHECK (length(provider) <= 60),
  last_four   CHAR(4)     CHECK (last_four ~ '^[0-9]{4}$'),
  status      TEXT        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'archived')),
  notes       TEXT        CHECK (length(notes) <= 1000),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_payment_instruments_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_payment_instruments_wallet FOREIGN KEY (user_id, wallet_id) REFERENCES wallets (user_id, id)
);
-- A name is unique within its wallet among the instruments still in use (an archived one frees its name).
CREATE UNIQUE INDEX uq_payment_instruments_name ON payment_instruments (user_id, wallet_id, normalize_name(name)) WHERE status <> 'archived';
CREATE INDEX idx_payment_instruments_wallet ON payment_instruments (user_id, wallet_id, status);
ALTER TABLE payment_instruments ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payment_instruments USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
CREATE TRIGGER trg_payment_instruments_audit AFTER UPDATE OR DELETE ON payment_instruments FOR EACH ROW EXECUTE FUNCTION audit_row_change();
CREATE TRIGGER trg_payment_instruments_updated_at BEFORE UPDATE ON payment_instruments FOR EACH ROW EXECUTE FUNCTION set_updated_at();
GRANT SELECT, INSERT, UPDATE, DELETE ON payment_instruments TO pfm_app;

ALTER TABLE expense_transactions
  ADD COLUMN instrument_id INTEGER,
  ADD CONSTRAINT fk_expense_transactions_instrument FOREIGN KEY (user_id, instrument_id) REFERENCES payment_instruments (user_id, id);
CREATE INDEX idx_expense_transactions_instrument ON expense_transactions (instrument_id) WHERE instrument_id IS NOT NULL;

ALTER TABLE income_transactions
  ADD COLUMN instrument_id INTEGER,
  ADD CONSTRAINT fk_income_transactions_instrument FOREIGN KEY (user_id, instrument_id) REFERENCES payment_instruments (user_id, id);
CREATE INDEX idx_income_transactions_instrument ON income_transactions (instrument_id) WHERE instrument_id IS NOT NULL;

ALTER TABLE wallet_transfers
  ADD COLUMN from_instrument_id INTEGER,
  ADD COLUMN to_instrument_id   INTEGER,
  ADD CONSTRAINT fk_wallet_transfers_from_instrument FOREIGN KEY (user_id, from_instrument_id) REFERENCES payment_instruments (user_id, id),
  ADD CONSTRAINT fk_wallet_transfers_to_instrument   FOREIGN KEY (user_id, to_instrument_id)   REFERENCES payment_instruments (user_id, id);
CREATE INDEX idx_wallet_transfers_from_instrument ON wallet_transfers (from_instrument_id) WHERE from_instrument_id IS NOT NULL;
CREATE INDEX idx_wallet_transfers_to_instrument ON wallet_transfers (to_instrument_id) WHERE to_instrument_id IS NOT NULL;
`,
};
