import type { Migration } from './types';

/**
 * Savings clouds funded from (and paid back to) the portfolio's own cash —
 * the investment wallet — like moving money between cash and a cloud in a
 * broker app. Until now a cloud deposit came from a personal wallet or from
 * outside the app, never from the portfolio's cash, so cash moved into a
 * cloud stayed counted as cash as well.
 *
 * - investment_cloud_transactions.from_portfolio_cash: the deposit came from
 *   the portfolio's cash / the withdrawal went back to it (never with a
 *   personal wallet). Existing rows are false: their meaning is unchanged.
 * - investment_transactions: two types recorded only by the clouds workflow —
 *   cloud_deposit (cash → cloud) and cloud_withdrawal (cloud → cash) — each
 *   pointing at exactly one cloud transaction (cloud_transaction_id, unique),
 *   so the portfolio's ledger moves the cash once, checked like any purchase
 *   (cash never below zero). No asset, quantity, fee, tax or wallet.
 * Additive: no existing row changes.
 */
export const migration: Migration = {
  id: '0061_cloud_portfolio_cash',
  sql: /* sql */ `
ALTER TABLE investment_cloud_transactions
  ADD COLUMN from_portfolio_cash BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT chk_investment_cloud_transactions_portfolio_cash CHECK (NOT from_portfolio_cash OR (wallet_id IS NULL AND type IN ('deposit', 'withdrawal'))),
  ADD CONSTRAINT uq_investment_cloud_transactions_user_id UNIQUE (user_id, id);

ALTER TABLE investment_transactions DROP CONSTRAINT investment_transactions_type_check;
ALTER TABLE investment_transactions ADD CONSTRAINT investment_transactions_type_check
  CHECK (type IN ('deposit', 'withdrawal', 'buy', 'sell', 'dividend', 'fee', 'tax', 'subscription_payment', 'subscription_refund', 'rights_sale', 'cloud_deposit', 'cloud_withdrawal'));
ALTER TABLE investment_transactions
  ADD COLUMN cloud_transaction_id INTEGER,
  ADD CONSTRAINT fk_investment_transactions_cloud FOREIGN KEY (user_id, cloud_transaction_id) REFERENCES investment_cloud_transactions (user_id, id),
  ADD CONSTRAINT chk_investment_transactions_cloud CHECK ((type IN ('cloud_deposit', 'cloud_withdrawal')) = (cloud_transaction_id IS NOT NULL));
ALTER TABLE investment_transactions DROP CONSTRAINT chk_investment_transactions_shape;
ALTER TABLE investment_transactions ADD CONSTRAINT chk_investment_transactions_shape CHECK (
  (type IN ('buy', 'sell', 'rights_sale') AND asset_id IS NOT NULL AND quantity IS NOT NULL AND unit_price IS NOT NULL
     AND gross_amount = round(quantity * unit_price, 2))
  OR (type = 'dividend' AND asset_id IS NOT NULL AND quantity IS NULL AND unit_price IS NULL)
  OR (type IN ('deposit', 'withdrawal') AND asset_id IS NULL AND quantity IS NULL AND unit_price IS NULL AND fees = 0 AND taxes = 0)
  OR (type IN ('fee', 'tax') AND quantity IS NULL AND unit_price IS NULL AND fees = 0 AND taxes = 0)
  OR (type IN ('subscription_payment', 'subscription_refund') AND subscription_id IS NOT NULL AND asset_id IS NULL AND quantity IS NULL AND unit_price IS NULL AND fees = 0 AND taxes = 0)
  OR (type IN ('cloud_deposit', 'cloud_withdrawal') AND asset_id IS NULL AND quantity IS NULL AND unit_price IS NULL AND fees = 0 AND taxes = 0
     AND wallet_id IS NULL AND subscription_id IS NULL)
);
-- One ledger entry per cloud transaction: a transfer moves the cash exactly once.
CREATE UNIQUE INDEX uq_investment_transactions_cloud ON investment_transactions (cloud_transaction_id) WHERE cloud_transaction_id IS NOT NULL;
`,
};
