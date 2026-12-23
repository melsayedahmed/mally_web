/**
 * Reminders that need the app's own figures, not a single query: each account's numbers are computed in its own
 * row-level security scope by the same code its pages use, and the notifications are written by the system
 * connection (as every reminder is). Part of the daily job; safe to run any number of times (dedupe keys).
 *
 * Asset installments (an apartment, a car… bought in installments; a line's date may follow the handover):
 *   what is left of each line — a week before (2–7 days), tomorrow, today, and once when it passed (1–7 days ago).
 * Payday (a salary schedule): on the expected day while nothing was received, and the day after if still nothing.
 * Investment goals and life events (active ones; life events only while the account is Pro): the highest milestone reached (half way, reached), once each; and
 *   a month (25–30 days) and a week (1–7 days) before the target date while it isn't reached.
 */
import { type IsoDate, Money, addDays, daysBetween, formatMoney } from '@pfm/shared';
import type { Database } from '../db/client';
import { runAsTenant } from '../db/tenant';
import type { MarketData } from '../market-data/provider';
import { plansFor } from './asset-plans.service';
import { planState } from './billing.service';
import { listGoals } from './investment-planning.service';
import { overview as lifeEventsOverview } from './life-events.service';
import { type NewNotification, notify } from './notifications.service';
import { paymentsBetween } from './salary.service';

const day = (n: number) => (n === 1 ? 'يوم واحد' : n === 2 ? 'يومين' : n <= 10 ? `${n} أيام` : `${n} يوماً`);
const whenIn = (d: number) => (d === 0 ? 'اليوم' : d === 1 ? 'غداً' : `خلال ${day(d)}`);

interface Candidate {
  id: number;
  currency: string;
  assets: boolean;
  payday: boolean;
  goals: boolean;
  events: boolean;
}

/** Milestone and target-date notices of a goal-like record (an investment goal or a life event). */
function goalNotices(
  g: { key: string; name: string; percent: number | null; reached: boolean; daysLeft: number | null; targetDate: IsoDate | null; remaining: string | null; url: string },
  money: (v: string) => string,
): NewNotification[] {
  const out: NewNotification[] = [];
  const metadata = { date: g.targetDate, percent: g.percent };
  if (g.reached) {
    out.push({ category: 'progress', type: 'goal_reached', title: `وصلت لهدف «${g.name}»`, message: `مبروك! هدف «${g.name}» اكتمل.`, actionUrl: g.url, metadata, dedupeKey: `${g.key}:reached` });
    return out;
  }
  if (g.percent !== null && g.percent >= 50) {
    out.push({
      category: 'progress',
      type: 'goal_halfway',
      title: `نص الطريق لـ«${g.name}»`,
      message: `وصلت ${Math.floor(g.percent)}٪ من هدف «${g.name}»${g.remaining ? `، فاضل ${money(g.remaining)}` : ''}. كمّل!`,
      actionUrl: g.url,
      metadata,
      dedupeKey: `${g.key}:half`,
    });
  }
  const d = g.daysLeft;
  if (d !== null && g.targetDate && ((d >= 25 && d <= 30) || (d >= 1 && d <= 7))) {
    const stage = d >= 25 ? 'month' : 'week';
    out.push({
      category: 'financial',
      type: 'goal_deadline',
      title: `موعد «${g.name}» ${stage === 'month' ? 'بعد شهر' : 'قرب'}`,
      message: `فاضل ${day(d)} على موعد «${g.name}» (${g.targetDate})${g.percent !== null ? ` ووصلت ${Math.floor(g.percent)}٪` : ''}${g.remaining ? `؛ المتبقي ${money(g.remaining)}` : ''}.`,
      actionUrl: g.url,
      metadata: { ...metadata, daysLeft: d },
      dedupeKey: `${g.key}:deadline:${stage}:${g.targetDate}`,
    });
  }
  return out;
}

async function noticesFor(db: Database, c: Candidate, market: MarketData, today: IsoDate, onError: (err: unknown) => void): Promise<NewNotification[]> {
  const money = (v: string) => formatMoney(v, { currency: c.currency, lang: 'ar' });
  // Life events are a Pro feature: an account whose Pro ended keeps its plans, and gets no reminders of them.
  const events = c.events && (await planState(db, c.id)).pro;
  return runAsTenant(db, c.id, async (t) => {
    const out: NewNotification[] = [];
    // Each part on its own: one that fails (reported) never keeps the account's other reminders from being sent.
    const part = async (on: boolean, fn: () => Promise<void>) => {
      if (!on) return;
      try {
        await t.transaction(fn); // a savepoint: a failed part is rolled back alone
      } catch (err) {
        onError(err);
      }
    };

    await part(c.assets, async () => {
      const { rows } = await t.query<{ id: number; name: string; details: Record<string, unknown> | null }>(
        `SELECT a.id, a.name, a.details FROM assets a WHERE a.status = 'owned' AND EXISTS (SELECT 1 FROM asset_payment_lines l WHERE l.asset_id = a.id) ORDER BY a.id`,
      );
      const plans = await plansFor(t, rows.map((r) => ({ id: r.id, details: r.details ?? {} })), today);
      for (const a of rows) {
        for (const l of plans.get(a.id)?.lines ?? []) {
          if (!l.resolvedDate || !Money.of(l.remaining).isPositive()) continue;
          const date = l.resolvedDate;
          const d = daysBetween(today, date);
          if (d > 7 || d < -7) continue;
          const stage = d < 0 ? 'overdue' : d === 0 ? 'today' : d === 1 ? 'tomorrow' : 'week';
          const part = Money.of(l.remaining).lt(l.net) ? `المتبقي ${money(l.remaining)} من ${money(l.net)}` : money(l.remaining);
          out.push({
            category: 'financial',
            type: d < 0 ? 'asset_installment_overdue' : 'asset_installment_due',
            title: d < 0 ? `قسط «${a.name}» متأخر` : d === 0 ? `قسط «${a.name}» مستحق اليوم` : `قسط «${a.name}» قريب`,
            message:
              d < 0
                ? `مر موعد «${l.label}» لـ«${a.name}» (${date}) ولم يُدفع بالكامل (${part}).`
                : `«${l.label}» لـ«${a.name}» (${part}) يستحق ${whenIn(d)} (${date}).`,
            actionUrl: `/assets/${a.id}`,
            metadata: { assetId: a.id, lineId: l.id, dueDate: date, remaining: l.remaining, daysLeft: d },
            dedupeKey: `asset:${a.id}:${l.id}:${stage}:${date}`,
          });
        }
      }
    });

    await part(c.payday, async () => {
      const { payments } = await paymentsBetween(t, addDays(today, -1), today, today);
      for (const p of payments) {
        if (!Money.of(p.received).isZero()) continue;
        const expected = p.expectedAmount ? money(p.expectedAmount) : null;
        if (p.expectedDate === today) {
          const planned = Money.of(p.totals.planned).isPositive() ? ` مخطط عليه ${money(p.totals.planned)}${p.totals.remainingPlanned ? ` ويفضل ${money(p.totals.remainingPlanned)}` : ''}.` : '';
          out.push({
            category: 'financial',
            type: 'payday_today',
            title: 'النهارده يوم القبض',
            message: `المرتب المتوقع${expected ? ` ${expected}` : ''} النهارده.${planned} سجّله أول ما ينزل.`,
            actionUrl: '/payday',
            metadata: { date: p.expectedDate, scheduledDate: p.scheduledDate },
            dedupeKey: `payday:${p.scheduledDate}:today`,
          });
        } else if (p.expectedDate === addDays(today, -1)) {
          out.push({
            category: 'financial',
            type: 'payday_missed',
            title: 'المرتب نزل؟',
            message: `كان متوقع المرتب${expected ? ` (${expected})` : ''} امبارح (${p.expectedDate}) ولسه ما اتسجّلش. لو نزل سجّله، ولو اتأخر عدّل موعده.`,
            actionUrl: '/payday',
            metadata: { date: p.expectedDate, scheduledDate: p.scheduledDate },
            dedupeKey: `payday:${p.scheduledDate}:missed`,
          });
        }
      }
    });

    await part(c.goals, async () => {
      for (const g of await listGoals(t, market, today)) {
        if (g.state === 'archived' || g.progress.current === null) continue;
        out.push(
          ...goalNotices(
            {
              key: `inv-goal:${g.id}`,
              name: g.name,
              percent: g.progress.percent === null ? null : Number(g.progress.percent),
              reached: g.progress.reached,
              daysLeft: g.progress.daysLeft,
              targetDate: g.targetDate,
              remaining: g.progress.remaining,
              url: '/investments/goals',
            },
            money,
          ),
        );
      }
    });

    await part(events, async () => {
      const { events: list } = await lifeEventsOverview(t, today, market);
      for (const e of list) {
        if (e.status !== 'active') continue;
        const f = e.figures;
        out.push(
          ...goalNotices(
            {
              key: `life-event:${e.id}`,
              name: e.name,
              percent: Number(f.percent),
              reached: f.reached,
              daysLeft: f.daysLeft,
              targetDate: e.targetDate,
              remaining: Money.of(f.remaining).isPositive() ? f.remaining : null,
              url: `/life-events?event=${e.id}`,
            },
            (v) => formatMoney(v, { currency: e.currency, lang: 'ar' }),
          ),
        );
      }
    });
    return out;
  });
}

/** Every active account with something to remind of (the daily job). One account's failure never stops the others. */
export async function plannedReminders(
  db: Database,
  market: MarketData,
  today: IsoDate,
  onError?: (userId: number, err: unknown) => void,
  userId: number | null = null,
): Promise<{ users: number; created: number }> {
  const { rows } = await db.query<Candidate & { currency: string | null }>(
    `SELECT u.id, coalesce(btrim(st.currency_code), 'EGP') AS currency,
            EXISTS (SELECT 1 FROM asset_payment_lines l JOIN assets a ON a.id = l.asset_id WHERE l.user_id = u.id AND a.status = 'owned') AS assets,
            EXISTS (SELECT 1 FROM salary_schedules s WHERE s.user_id = u.id) AS payday,
            EXISTS (SELECT 1 FROM investment_goals g WHERE g.user_id = u.id AND g.status = 'active') AS goals,
            EXISTS (SELECT 1 FROM life_events e WHERE e.user_id = u.id AND e.status = 'active') AS events
       FROM users u LEFT JOIN settings st ON st.user_id = u.id
      WHERE u.status = 'active' AND ($1::int IS NULL OR u.id = $1)
      ORDER BY u.id`,
    [userId],
  );
  const out = { users: 0, created: 0 };
  for (const c of rows) {
    if (!c.assets && !c.payday && !c.goals && !c.events) continue;
    try {
      const notices = await noticesFor(db, { ...c, currency: c.currency ?? 'EGP' }, market, today, (err) => onError?.(c.id, err));
      out.users++;
      for (const n of notices) if (await notify(db, c.id, n)) out.created++;
    } catch (err) {
      onError?.(c.id, err);
    }
  }
  return out;
}
