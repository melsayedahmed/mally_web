/**
 * Getting started (see @pfm/shared getting-started.ts): each step is read
 * from the account's own records under its row-level security, and the two
 * choices (checklist hidden, tour seen) are kept in the account's onboarding
 * data next to the setup wizard's, so they follow it to every device.
 */
import { FIRST_USE_HINTS, type FirstUseHintId, GETTING_STARTED_STEPS, type GettingStartedState, type GettingStartedStep, type GettingStartedUpdate, TOUR_AUTO_DAYS } from '@pfm/shared';
import type { Database } from '../db/client';
import { runAsTenant } from '../db/tenant';

interface Stored {
  gettingStartedDismissed?: boolean;
  tourSeenAt?: string;
  /** First-use hint ids already shown (nothing else). */
  hintsSeen?: unknown;
}

/** A wallet of the user's own: an opening balance, or one added after the account's starter wallets. */
const STEP_SQL: Record<GettingStartedStep, string> = {
  wallet: `EXISTS (SELECT 1 FROM wallets w WHERE w.opening_balance <> 0 OR w.created_at > $1::timestamptz + interval '2 minutes')`,
  income: 'EXISTS (SELECT 1 FROM income_transactions)',
  expense: 'EXISTS (SELECT 1 FROM expense_transactions)',
  budget: 'EXISTS (SELECT 1 FROM budgets) OR EXISTS (SELECT 1 FROM expense_categories WHERE monthly_budget IS NOT NULL)',
  record: `(EXISTS (SELECT 1 FROM bank_certificates) OR EXISTS (SELECT 1 FROM associations) OR EXISTS (SELECT 1 FROM gold_transactions)
           OR EXISTS (SELECT 1 FROM loans) OR EXISTS (SELECT 1 FROM debts) OR EXISTS (SELECT 1 FROM credit_cards)
           OR EXISTS (SELECT 1 FROM recurring_transactions) OR EXISTS (SELECT 1 FROM assets))`,
};

export async function getState(db: Database, userId: number): Promise<GettingStartedState> {
  const { rows } = await db.query<{ created_at: Date; onboarding_completed_at: Date | null; onboarding_data: Stored }>(
    'SELECT created_at, onboarding_completed_at, onboarding_data FROM users WHERE id = $1',
    [userId],
  );
  const user = rows[0]!;
  const steps = await runAsTenant(db, userId, async (t) => {
    const r = await t.query<Record<GettingStartedStep, boolean>>(
      `SELECT ${GETTING_STARTED_STEPS.map((s) => `${STEP_SQL[s]} AS "${s}"`).join(', ')}`,
      [user.created_at],
    );
    return r.rows[0]!;
  });
  const done = GETTING_STARTED_STEPS.filter((s) => steps[s]).length;
  const total = GETTING_STARTED_STEPS.length;
  const stored = user.onboarding_data ?? {};
  const dismissed = stored.gettingStartedDismissed === true;
  const tourSeen = typeof stored.tourSeenAt === 'string';
  const setUp = user.onboarding_completed_at !== null;
  const recent = setUp && Date.now() - user.onboarding_completed_at!.getTime() < TOUR_AUTO_DAYS * 86_400_000;
  return {
    steps,
    done,
    total,
    complete: done === total,
    dismissed,
    showChecklist: setUp && !dismissed && done < total,
    showTour: recent && !tourSeen,
    tourSeen,
    // Only known ids, whatever the stored value holds.
    hintsSeen: Array.isArray(stored.hintsSeen) ? FIRST_USE_HINTS.filter((h): h is FirstUseHintId => (stored.hintsSeen as unknown[]).includes(h)) : [],
  };
}

/** Hide or show the checklist again; mark the tour seen, or unseen to replay it; remember a first-use hint as shown (once, idempotent). */
export async function update(db: Database, userId: number, input: GettingStartedUpdate): Promise<GettingStartedState> {
  const patch: Record<string, unknown> = {};
  if (input.dismissed !== undefined) patch.gettingStartedDismissed = input.dismissed;
  await db.query(
    `UPDATE users
        SET onboarding_data = (coalesce(onboarding_data, '{}'::jsonb) || $2::jsonb)
                              ${input.tourSeen === undefined ? '' : input.tourSeen ? `|| jsonb_build_object('tourSeenAt', now())` : `- 'tourSeenAt'`}
                              ${
                                input.hintSeen === undefined
                                  ? ''
                                  : `|| CASE WHEN jsonb_typeof(onboarding_data->'hintsSeen') = 'array' AND onboarding_data->'hintsSeen' ? $3::text THEN '{}'::jsonb
                                             ELSE jsonb_build_object('hintsSeen', (CASE WHEN jsonb_typeof(onboarding_data->'hintsSeen') = 'array' THEN onboarding_data->'hintsSeen' ELSE '[]'::jsonb END) || to_jsonb($3::text)) END`
                              }
      WHERE id = $1`,
    input.hintSeen === undefined ? [userId, JSON.stringify(patch)] : [userId, JSON.stringify(patch), input.hintSeen],
  );
  return getState(db, userId);
}
