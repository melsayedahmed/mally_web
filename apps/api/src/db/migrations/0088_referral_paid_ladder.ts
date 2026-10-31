import type { Migration } from './types';

/**
 * Paid-referral rewards on a cumulative ladder: 2 eligible paid referrals →
 * 1 month of Pro, 5 → 3 months, 10 → 6, 20 → 12, then 12 more at every
 * doubling (40, 80, …). Ledger rows use milestone 'paid_ladder', one per
 * rung reached (unique per account and rung, as before).
 *
 * Rewards already granted under the previous rule (one month per 2 paid
 * subscribers, milestone 'paid') stay and count toward the ladder: a rung
 * grants only what the ladder's cumulative months exceed what was already
 * granted — so it may grant 0 months. Such a rung is still recorded (months
 * 0, no Pro period) so it is reached once and never again.
 *
 * Constraint changes only (no row changes): milestone may be 'paid_ladder';
 * months 0–12; user_plan_id empty exactly when months is 0. Existing rows
 * (registrations and paid, months 1, with their Pro period) satisfy them.
 */
export const migration: Migration = {
  id: '0088_referral_paid_ladder',
  sql: /* sql */ `
ALTER TABLE referral_rewards DROP CONSTRAINT referral_rewards_milestone_check;
ALTER TABLE referral_rewards ADD CONSTRAINT referral_rewards_milestone_check CHECK (milestone IN ('registrations', 'paid', 'paid_ladder'));
ALTER TABLE referral_rewards DROP CONSTRAINT referral_rewards_months_check;
ALTER TABLE referral_rewards ADD CONSTRAINT referral_rewards_months_check CHECK (months BETWEEN 0 AND 12 AND (milestone = 'paid_ladder' OR months = 1));
ALTER TABLE referral_rewards ALTER COLUMN user_plan_id DROP NOT NULL;
ALTER TABLE referral_rewards ADD CONSTRAINT ck_referral_rewards_plan CHECK ((months = 0) = (user_plan_id IS NULL));
`,
};
