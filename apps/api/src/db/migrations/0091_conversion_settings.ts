import type { Migration } from './types';

/**
 * Each wallet's and card's own conversion settings, and which of them a
 * conversion applied.
 *
 * - wallet_conversion_settings: for one pair (1 base = rate quote, written
 *   the market's way — USD/EGP), the account's (or card's) own buying and
 *   selling rates — both or neither: without them the saved rates
 *   (Settings → Exchange rates) apply — and its conversion fee: a percentage
 *   of the amount on its side plus an optional fixed fee in its currency.
 *   A card's settings are on its wallet. User data: Row Level Security,
 *   user_id from the request; corrections are recorded in audit_log.
 * - wallet_transfers.rate_wallet_id: the wallet (one of the transfer's two)
 *   whose settings gave the rate. The transfer keeps its own copy of the
 *   rate (exchange_rate, rate_side) and of the fee rule (fee_rule, fee_amount,
 *   fee_payer), so changing a wallet's settings never changes a recorded
 *   transfer.
 *
 * Additive: a new table and a new empty column; no existing row changes, and
 * a wallet without settings converts exactly as before.
 */
export const migration: Migration = {
  id: '0091_conversion_settings',
  sql: /* sql */ `
CREATE TABLE wallet_conversion_settings (
  id             INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  wallet_id      INTEGER       NOT NULL,
  base_currency  CHAR(3)       NOT NULL CHECK (base_currency ~ '^[A-Z]{3}$'),
  quote_currency CHAR(3)       NOT NULL CHECK (quote_currency ~ '^[A-Z]{3}$'),
  buy_rate       NUMERIC(18,6) CHECK (buy_rate > 0),
  sell_rate      NUMERIC(18,6) CHECK (sell_rate > 0),
  fee_percent    NUMERIC(7,4)  NOT NULL DEFAULT 0 CHECK (fee_percent >= 0 AND fee_percent < 100),
  fee_fixed      NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (fee_fixed >= 0),
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT fk_wallet_conversion_settings_wallet FOREIGN KEY (user_id, wallet_id) REFERENCES wallets (user_id, id) ON DELETE CASCADE,
  CONSTRAINT uq_wallet_conversion_settings_pair UNIQUE (wallet_id, base_currency, quote_currency),
  CONSTRAINT chk_wallet_conversion_settings_pair CHECK (base_currency <> quote_currency),
  CONSTRAINT chk_wallet_conversion_settings_rates CHECK ((buy_rate IS NULL) = (sell_rate IS NULL) AND (buy_rate IS NULL OR buy_rate <= sell_rate)),
  -- A row says something: its own rates, or a fee.
  CONSTRAINT chk_wallet_conversion_settings_used CHECK (buy_rate IS NOT NULL OR fee_percent > 0 OR fee_fixed > 0)
);
CREATE INDEX idx_wallet_conversion_settings_user ON wallet_conversion_settings (user_id, wallet_id);
ALTER TABLE wallet_conversion_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON wallet_conversion_settings USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON wallet_conversion_settings TO pfm_app;
CREATE TRIGGER trg_wallet_conversion_settings_updated_at BEFORE UPDATE ON wallet_conversion_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_wallet_conversion_settings_audit AFTER UPDATE OR DELETE ON wallet_conversion_settings FOR EACH ROW EXECUTE FUNCTION audit_row_change();

ALTER TABLE wallet_transfers
  ADD COLUMN rate_wallet_id INTEGER,
  ADD CONSTRAINT fk_wallet_transfers_rate_wallet FOREIGN KEY (user_id, rate_wallet_id) REFERENCES wallets (user_id, id),
  -- Only a conversion's rate comes from a wallet's settings: one of its two wallets, and not also from a saved entry.
  ADD CONSTRAINT chk_wallet_transfers_rate_wallet CHECK (
    rate_wallet_id IS NULL
    OR (to_amount IS NOT NULL AND exchange_rate_id IS NULL AND rate_side IN ('buy', 'sell') AND rate_wallet_id IN (from_wallet_id, to_wallet_id))
  );
`,
};
