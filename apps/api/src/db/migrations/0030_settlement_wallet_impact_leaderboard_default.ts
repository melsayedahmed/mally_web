import type { Migration } from './types';

/**
 * 1. Loans and debts may be recorded without touching a wallet.
 *
 *    loans.affects_wallet / debts.affects_wallet (true = the existing
 *    behaviour): when false the record only tracks the receivable/liability
 *    — money that moved before the user started using the app — so it has no
 *    wallet and the ledger has no opening movement for it. Repayments are
 *    their own rows and move their wallet as always. A check ties the flag to
 *    the wallet (a wallet exactly when it affects one). Existing records all
 *    keep affects_wallet = true, so every balance stays as it was.
 *
 *    The ledger view is redefined with the two filters; every other branch is
 *    unchanged (as of 0010), and it keeps running with the caller's rights.
 *
 * 2. Leaderboard: showing one's display name is the default, and the
 *    "hidden" choice is withdrawn. Users who had chosen "hidden" asked not to
 *    be identified, so they become "anonymous" (shown as "عضو #XXXX", never by
 *    name). Existing "anonymous" rows stay: an explicit choice can't be told
 *    apart from the old default, and a name must never appear without the
 *    user choosing it. Profiles created from now on default to "public".
 *    No other profile column is touched.
 */
export const migration: Migration = {
  id: '0030_settlement_wallet_impact_leaderboard_default',
  sql: /* sql */ `
ALTER TABLE loans
  ADD COLUMN affects_wallet BOOLEAN NOT NULL DEFAULT true,
  ALTER COLUMN wallet_id DROP NOT NULL,
  ADD CONSTRAINT chk_loans_wallet_impact CHECK (affects_wallet = (wallet_id IS NOT NULL));
ALTER TABLE debts
  ADD COLUMN affects_wallet BOOLEAN NOT NULL DEFAULT true,
  ALTER COLUMN wallet_id DROP NOT NULL,
  ADD CONSTRAINT chk_debts_wallet_impact CHECK (affects_wallet = (wallet_id IS NOT NULL));

CREATE OR REPLACE VIEW wallet_movements WITH (security_invoker = true) AS
  SELECT 'income'::text AS kind, id AS source_id, wallet_id, date, amount, description, created_at
    FROM income_transactions
  UNION ALL
  SELECT 'expense', id, wallet_id, date, amount, description, created_at
    FROM expense_transactions
  UNION ALL
  SELECT 'transfer_in', id, to_wallet_id, date, amount, notes, created_at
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
  SELECT 'debt_repayment', r.id, r.wallet_id, r.date, r.amount, d.lender_name, r.created_at
    FROM debt_repayments r JOIN debts d ON d.id = r.debt_id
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
    FROM association_payouts p JOIN associations a ON a.id = p.association_id;

UPDATE gamification_profiles SET leaderboard_visibility = 'anonymous' WHERE leaderboard_visibility = 'hidden';
ALTER TABLE gamification_profiles
  ALTER COLUMN leaderboard_visibility SET DEFAULT 'public',
  DROP CONSTRAINT IF EXISTS gamification_profiles_leaderboard_visibility_check,
  ADD CONSTRAINT chk_gamification_profiles_visibility CHECK (leaderboard_visibility IN ('public', 'anonymous'));
`,
};
