/**
 * «عم فلوس»: a short comment on each expense, a few minutes after it is recorded, in the tone the account chose,
 * delivered as an ordinary notification (the phone and the browser are woken as for any new notification).
 *
 * - Written by rules, not AI (uncleMoneyComment in @pfm/shared): nothing leaves the server.
 * - Off until the account turns it on; only expenses recorded after that are commented (never the past).
 * - Each expense is handled once: a row in uncle_money_comments claims it (unique per expense) before anything is
 *   sent, so two servers or two ticks never comment it twice. Deleted before its turn: nothing is sent.
 * - Limits: UNCLE_MONEY_DAILY_CAP comments a day; expenses recorded in bulk (an import) and transfer fees are
 *   skipped; an expense older than STALE_MINUTES when its turn comes (the server was down) is skipped rather than
 *   commented late.
 * - Read-only towards every financial record: it writes only its own rows and the notification.
 */
import {
  UNCLE_MONEY_DAILY_CAP,
  UNCLE_MONEY_DELAY_MINUTES,
  type UncleMoneyFacts,
  type UncleMoneySettings,
  type UncleMoneyTone,
  type uncleMoneyUpdateSchema,
  uncleMoneyComment,
} from '@pfm/shared';
import type { z } from 'zod';
import type { Database, Queryable } from '../db/client';
import { runAsTenant } from '../db/tenant';
import type { FcmConfig } from '../lib/fcm';
import type { VapidConfig } from '../lib/web-push';
import { wakeUserDevices } from './mobile-push.service';
import { notify } from './notifications.service';
import { pushToUser } from './push.service';

const TICK_MS = 30_000;
const STALE_MINUTES = 30;
/** More expenses than this recorded within one minute = an import or a bulk entry: not commented. */
const BULK_PER_MINUTE = 5;
const MAX_PER_TICK = 20;

export interface UncleMoneyDeps {
  db: Database;
  fcm: FcmConfig | null;
  vapid: VapidConfig | null;
  timezone: string;
}

// ---------------------------------------------------------------- settings

interface SettingsRow {
  enabled: boolean;
  tone: UncleMoneyTone;
}

export async function getSettings(q: Queryable): Promise<UncleMoneySettings> {
  const { rows: s } = await q.query<SettingsRow>('SELECT enabled, tone FROM uncle_money_settings');
  const { rows: n } = await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM uncle_money_comments WHERE status = 'sent' AND created_at >= date_trunc('day', now())`);
  return {
    enabled: s[0]?.enabled ?? false,
    tone: s[0]?.tone ?? 'honest',
    delayMinutes: UNCLE_MONEY_DELAY_MINUTES,
    dailyCap: UNCLE_MONEY_DAILY_CAP,
    sentToday: n[0]!.n,
  };
}

/** Turn it on or off, or change the tone (turning it on again starts from now: the past is never commented). */
export async function updateSettings(q: Queryable, patch: z.infer<typeof uncleMoneyUpdateSchema>): Promise<UncleMoneySettings> {
  const current = await getSettings(q);
  const enabled = patch.enabled ?? current.enabled;
  const tone = patch.tone ?? current.tone;
  await q.query(
    `INSERT INTO uncle_money_settings (enabled, tone, enabled_at) VALUES ($1, $2, CASE WHEN $1 THEN now() END)
     ON CONFLICT (user_id) DO UPDATE SET enabled = EXCLUDED.enabled, tone = EXCLUDED.tone,
       enabled_at = CASE WHEN EXCLUDED.enabled AND NOT uncle_money_settings.enabled THEN now()
                         WHEN EXCLUDED.enabled THEN uncle_money_settings.enabled_at END`,
    [enabled, tone],
  );
  return getSettings(q);
}

// ---------------------------------------------------------------- the comment

type FactsRow = Omit<UncleMoneyFacts, 'amount' | 'monthSpent' | 'monthIncome' | 'categoryMonthSpent' | 'categoryBudget'> & {
  amount: string;
  monthSpent: string;
  monthIncome: string;
  categoryMonthSpent: string;
  categoryBudget: string | null;
};

/** The expense and its month (in the account's scope), or null when it was deleted. */
export async function factsOf(t: Queryable, expenseId: number, timezone: string): Promise<UncleMoneyFacts | null> {
  const { rows } = await t.query<FactsRow>(
    `WITH e AS (
       SELECT e.id, e.amount, e.date, e.category_id, e.created_at, c.name AS category, w.currency
         FROM expense_transactions e JOIN expense_categories c ON c.id = e.category_id JOIN wallets w ON w.id = e.wallet_id
        WHERE e.id = $1
     ), m AS (SELECT date_trunc('month', e.date)::date AS start, (date_trunc('month', e.date) + interval '1 month')::date AS next FROM e)
     SELECT e.amount::text AS amount, coalesce(e.currency, 'EGP') AS currency,
            extract(hour FROM e.created_at AT TIME ZONE $2)::int AS hour, e.category,
            (SELECT coalesce(sum(x.amount), 0)::text FROM expense_transactions x, m WHERE x.date >= m.start AND x.date < m.next) AS "monthSpent",
            (SELECT coalesce(sum(i.amount), 0)::text FROM income_transactions i, m WHERE i.date >= m.start AND i.date < m.next) AS "monthIncome",
            (SELECT coalesce(sum(x.amount), 0)::text FROM expense_transactions x, m WHERE x.category_id = e.category_id AND x.date >= m.start AND x.date < m.next) AS "categoryMonthSpent",
            (SELECT b.amount::text FROM budgets b WHERE b.category_id = e.category_id AND b.year = extract(year FROM e.date) AND b.month = extract(month FROM e.date)) AS "categoryBudget",
            (SELECT count(*)::int FROM expense_transactions x WHERE x.date = e.date) AS "expensesToday",
            (SELECT (m.next - e.date - 1)::int FROM m) AS "daysLeftInMonth"
       FROM e`,
    [expenseId, timezone],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    ...r,
    currency: r.currency === 'EGP' ? 'ج.م' : r.currency,
    amount: Number(r.amount),
    monthSpent: Number(r.monthSpent),
    monthIncome: Number(r.monthIncome),
    categoryMonthSpent: Number(r.categoryMonthSpent),
    categoryBudget: r.categoryBudget === null ? null : Number(r.categoryBudget),
  };
}

const finish = (db: Database, id: number, status: 'sent' | 'skipped', reason: string | null) =>
  db.query('UPDATE uncle_money_comments SET status = $2, reason = $3 WHERE id = $1', [id, status, reason]);

/** Comment one claimed expense. Returns what happened. */
async function commentOn(deps: UncleMoneyDeps, claim: { id: number; userId: number; expenseId: number; tone: UncleMoneyTone }): Promise<'sent' | 'skipped'> {
  const { db } = deps;
  const prep = await runAsTenant(db, claim.userId, async (t) => {
    const { rows } = await t.query<{ n: number }>(`SELECT count(*)::int AS n FROM uncle_money_comments WHERE status = 'sent' AND created_at >= date_trunc('day', now())`);
    if (rows[0]!.n >= UNCLE_MONEY_DAILY_CAP) return { skip: 'daily_cap' } as const;
    const facts = await factsOf(t, claim.expenseId, deps.timezone);
    return facts ? ({ facts } as const) : ({ skip: 'deleted' } as const);
  });
  if ('skip' in prep) {
    await finish(db, claim.id, 'skipped', prep.skip!);
    return 'skipped';
  }
  const created = await notify(db, claim.userId, {
    category: 'financial',
    type: 'uncle_money',
    title: 'عم فلوس',
    message: uncleMoneyComment(prep.facts, claim.tone, claim.expenseId),
    actionUrl: '/expenses',
    metadata: { expenseId: claim.expenseId, tone: claim.tone },
    dedupeKey: `uncle_money:${claim.expenseId}`,
  });
  await finish(db, claim.id, created ? 'sent' : 'skipped', created ? null : 'muted');
  if (created) {
    if (deps.fcm) await wakeUserDevices(db, deps.fcm, claim.userId).catch(() => undefined);
    if (deps.vapid) await pushToUser(db, deps.vapid, claim.userId).catch(() => undefined);
  }
  return created ? 'sent' : 'skipped';
}

/**
 * One pass: claim the expenses whose turn came (recorded UNCLE_MONEY_DELAY_MINUTES ago or more, after the account
 * turned it on) and comment each.
 */
export async function runUncleMoney(deps: UncleMoneyDeps): Promise<{ sent: number; skipped: number }> {
  const out = { sent: 0, skipped: 0 };
  const { db } = deps;
  // Too late: recorded long before its turn (the server was down) — handled quietly, never commented late.
  await db.query(
    `INSERT INTO uncle_money_comments (user_id, expense_id, status, reason, tone)
     SELECT e.user_id, e.id, 'skipped', 'stale', s.tone
       FROM expense_transactions e JOIN uncle_money_settings s ON s.user_id = e.user_id AND s.enabled
      WHERE e.created_at >= s.enabled_at AND e.created_at < now() - make_interval(mins => $1)
        AND e.created_at > now() - interval '2 days'
        AND NOT EXISTS (SELECT 1 FROM uncle_money_comments c WHERE c.user_id = e.user_id AND c.expense_id = e.id)
     ON CONFLICT DO NOTHING`,
    [STALE_MINUTES],
  );
  const { rows } = await db.query<{ id: number; userId: number; expenseId: number; tone: UncleMoneyTone; bulk: boolean; fee: boolean }>(
    `WITH due AS (
       SELECT e.id AS expense_id, e.user_id, s.tone, e.transfer_id IS NOT NULL AS fee,
              (SELECT count(*) FROM expense_transactions b WHERE b.user_id = e.user_id AND b.created_at BETWEEN e.created_at - interval '1 minute' AND e.created_at + interval '1 minute') > $3 AS bulk
         FROM expense_transactions e
         JOIN uncle_money_settings s ON s.user_id = e.user_id AND s.enabled
        WHERE e.created_at >= s.enabled_at
          AND e.created_at <= now() - make_interval(mins => $1)
          AND e.created_at >= now() - make_interval(mins => $2)
          AND NOT EXISTS (SELECT 1 FROM uncle_money_comments c WHERE c.user_id = e.user_id AND c.expense_id = e.id)
        ORDER BY e.created_at
        LIMIT $4
     ), claimed AS (
       INSERT INTO uncle_money_comments (user_id, expense_id, status, reason, tone)
       SELECT user_id, expense_id, CASE WHEN bulk OR fee THEN 'skipped' ELSE 'pending' END, CASE WHEN bulk THEN 'bulk' WHEN fee THEN 'fee' END, tone FROM due
       ON CONFLICT DO NOTHING
       RETURNING id, user_id, expense_id, tone, status
     )
     SELECT c.id, c.user_id AS "userId", c.expense_id AS "expenseId", c.tone, c.status <> 'pending' AS bulk, false AS fee FROM claimed c ORDER BY c.id`,
    [UNCLE_MONEY_DELAY_MINUTES, STALE_MINUTES, BULK_PER_MINUTE, MAX_PER_TICK],
  );
  for (const r of rows) {
    if (r.bulk) {
      out.skipped++;
      continue;
    }
    out[await commentOn(deps, { id: Number(r.id), userId: r.userId, expenseId: r.expenseId, tone: r.tone })]++;
  }
  return out;
}

/** Every 30 seconds while the server runs. */
export function startUncleMoney(deps: UncleMoneyDeps, opts: { onError?: (err: unknown) => void } = {}) {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    runUncleMoney(deps)
      .catch((err: unknown) => opts.onError?.(err))
      .finally(() => {
        running = false;
      });
  }, TICK_MS);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
