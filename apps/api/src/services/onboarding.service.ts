/**
 * First-run onboarding, stored on the account (users table) so it resumes on
 * any device: the step the wizard is on, the profile, what the user wants to
 * track, and whether starting balances were saved or skipped.
 *
 * Starting balances are optional. When entered they become real records owned
 * by the user (created under their row-level security scope):
 *   cash → opening balance of the "كاش" wallet (as of today)
 *   bank → a new bank wallet "البنك" with that opening balance
 *   gold → a gold holding recorded today at its current value (no wallet is charged)
 * They are created at most once (guarded by a row lock on the account).
 * Skipping creates nothing.
 */
import {
  type OnboardingState,
  type TrackingOption,
  goldTransactionCreateSchema,
  t as tl,
  today,
  walletCreateSchema,
  walletUpdateSchema,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { asTenantWithin } from '../db/tenant';
import { HttpError } from '../lib/errors';
import * as gold from './gold.service';
import * as wallets from './wallet.service';

interface Row {
  onboarding_step: number;
  onboarding_completed_at: Date | null;
  onboarding_data: { tracking?: TrackingOption[]; initialPositionSaved?: boolean; initialPositionSkipped?: boolean };
  full_name: string | null;
  display_name: string | null;
  country: string;
}

const toState = (r: Row): OnboardingState => ({
  step: r.onboarding_step,
  completed: r.onboarding_completed_at !== null,
  completedAt: r.onboarding_completed_at ? new Date(r.onboarding_completed_at).toISOString() : null,
  profile: { fullName: r.full_name, displayName: r.display_name, country: r.country },
  tracking: r.onboarding_data.tracking ?? [],
  initialPositionSaved: r.onboarding_data.initialPositionSaved === true,
  initialPositionSkipped: r.onboarding_data.initialPositionSkipped === true,
});

const COLUMNS = 'onboarding_step, onboarding_completed_at, onboarding_data, full_name, display_name, country';

export async function getState(q: Queryable, userId: number): Promise<OnboardingState> {
  const { rows } = await q.query<Row>(`SELECT ${COLUMNS} FROM users WHERE id = $1`, [userId]);
  if (!rows[0]) throw new HttpError(401, 'UNAUTHORIZED', 'انتهت الجلسة، سجّل الدخول مرة أخرى');
  return toState(rows[0]);
}

export interface Progress {
  step: number;
  profile?: { fullName?: string | null; displayName?: string | null; country: string };
  tracking?: TrackingOption[];
  initialPositionSkipped?: boolean;
}

/** Save the wizard's progress (every step, so a refresh or another device resumes here). */
export async function saveProgress(q: Queryable, userId: number, p: Progress): Promise<OnboardingState> {
  const data: Record<string, unknown> = {};
  if (p.tracking) data.tracking = p.tracking;
  if (p.initialPositionSkipped !== undefined) data.initialPositionSkipped = p.initialPositionSkipped;
  const { rows } = await q.query<Row>(
    `UPDATE users
        SET onboarding_step = CASE WHEN onboarding_completed_at IS NULL THEN $2 ELSE onboarding_step END,
            full_name = CASE WHEN $3 THEN $4 ELSE full_name END,
            display_name = CASE WHEN $3 THEN $5 ELSE display_name END,
            country = CASE WHEN $3 THEN $6 ELSE country END,
            onboarding_data = onboarding_data || $7::jsonb
      WHERE id = $1
      RETURNING ${COLUMNS}`,
    [userId, p.step, Boolean(p.profile), p.profile?.fullName ?? null, p.profile?.displayName ?? null, p.profile?.country ?? 'EG', JSON.stringify(data)],
  );
  return toState(rows[0]!);
}

export interface InitialPosition {
  cash?: string | null;
  bank?: string | null;
  goldGrams?: string | null;
  goldValue?: string | null;
}

/** Create the starting-balance records once, in one transaction with the "saved" marker. */
export async function saveInitialPosition(db: Database, userId: number, input: InitialPosition): Promise<{ state: OnboardingState; created: string[] }> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM users WHERE id = $1 FOR UPDATE`, [userId]);
    if (!rows[0]) throw new HttpError(401, 'UNAUTHORIZED', 'انتهت الجلسة، سجّل الدخول مرة أخرى');
    if (rows[0].onboarding_data.initialPositionSaved) {
      throw new HttpError(409, 'CONFLICT', 'تم حفظ الأرصدة الافتتاحية من قبل. عدّلها من صفحات المحافظ والذهب.');
    }
    const date = today();
    const created = await asTenantWithin(tx, userId, async (t) => {
      const done: string[] = [];
      // Same validation and rules as the regular forms.
      if (input.cash) {
        const { rows: cash } = await t.query<{ id: number }>(`SELECT id FROM wallets WHERE name IN ('كاش', $1) AND type = 'cash' ORDER BY id LIMIT 1`, [tl('كاش')]);
        if (cash[0]) await wallets.updateWallet(t, cash[0].id, walletUpdateSchema.parse({ openingBalance: input.cash, openingDate: date }));
        else await wallets.createWallet(t, walletCreateSchema.parse({ name: tl('كاش'), type: 'cash', openingBalance: input.cash, openingDate: date }));
        done.push('cash');
      }
      if (input.bank) {
        await wallets.createWallet(t, walletCreateSchema.parse({ name: tl('البنك'), type: 'bank', openingBalance: input.bank, openingDate: date }));
        done.push('bank');
      }
      if (input.goldGrams && input.goldValue) {
        await gold.createPurchase(
          t,
          goldTransactionCreateSchema.parse({
            date,
            weightGrams: input.goldGrams,
            purchasePrice: input.goldValue,
            description: 'رصيد افتتاحي (الإعداد الأول)',
          }),
        );
        done.push('gold');
      }
      return done;
    });
    const { rows: updated } = await tx.query<Row>(
      `UPDATE users SET onboarding_data = onboarding_data || jsonb_build_object('initialPositionSaved', $2::boolean, 'initialPositionSkipped', false)
        WHERE id = $1 RETURNING ${COLUMNS}`,
      [userId, created.length > 0],
    );
    return { state: toState(updated[0]!), created };
  });
}

export async function complete(q: Queryable, userId: number): Promise<OnboardingState> {
  const { rows } = await q.query<Row>(
    `UPDATE users SET onboarding_completed_at = coalesce(onboarding_completed_at, now()), onboarding_step = 6
      WHERE id = $1 RETURNING ${COLUMNS}`,
    [userId],
  );
  return toState(rows[0]!);
}
