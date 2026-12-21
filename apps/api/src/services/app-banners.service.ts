/**
 * App banners (the ticket on the phone app's home, above «أحدث العمليات») and «ملخص السنة».
 *
 * - The administrator lists, adds, edits, turns off and removes banners (owner's connection, admin routes).
 * - Each phone asks which banner to show now (the signed-in account's connection, read only): the active one
 *   whose days include today, the highest priority first, then the newest. A «ملخص السنة» banner also says how
 *   many of the year's records the account has and whether its story is open.
 * - The year's story: every figure from the account's own records, in the account's currency (other currencies'
 *   wallets are left out, as in every report's default view). Read only: nothing is written.
 */
import {
  type AppBanner,
  type CurrentAppBanner,
  FinanceDecimal,
  Money,
  type YearReview,
  type YearReviewCategory,
  appBannerProblems,
  type appBannerCreateSchema,
  type appBannerUpdateSchema,
  levelInfo,
  today,
  yearPersona,
  yearUncleLine,
} from '@pfm/shared';
import type { z } from 'zod';
import type { Queryable } from '../db/client';
import { NotFoundError, ValidationError } from '../lib/errors';
import { mapRow, mapRows } from '../lib/rows';
import { spendingSource } from '../repositories/spending.repo';
import { resolveView, viewJoin } from './currency.service';

const COLUMNS = `id, title, body, cta_label, side_label, trim(background_color) AS background_color, trim(text_color) AS text_color,
  trim(accent_color) AS accent_color, action, action_target, year::int AS year, min_transactions, locked_body, locked_cta_label,
  to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on, priority, active, created_at, updated_at`;

/** Field → column, in the order the forms send them. */
const WRITABLE = [
  ['title', 'title'],
  ['body', 'body'],
  ['ctaLabel', 'cta_label'],
  ['sideLabel', 'side_label'],
  ['backgroundColor', 'background_color'],
  ['textColor', 'text_color'],
  ['accentColor', 'accent_color'],
  ['action', 'action'],
  ['actionTarget', 'action_target'],
  ['year', 'year'],
  ['minTransactions', 'min_transactions'],
  ['lockedBody', 'locked_body'],
  ['lockedCtaLabel', 'locked_cta_label'],
  ['startsOn', 'starts_on'],
  ['endsOn', 'ends_on'],
  ['priority', 'priority'],
  ['active', 'active'],
] as const;

/** The records that open a year's story when its banner names none. */
export const DEFAULT_YEAR_REVIEW_MIN = 30;

// ---------------------------------------------------------------- administrator

export async function listBanners(q: Queryable): Promise<AppBanner[]> {
  const { rows } = await q.query(`SELECT ${COLUMNS} FROM app_banners ORDER BY active DESC, ends_on DESC, priority DESC, id DESC`);
  return mapRows<AppBanner>(rows);
}

export async function getBanner(q: Queryable, id: number): Promise<AppBanner> {
  const { rows } = await q.query(`SELECT ${COLUMNS} FROM app_banners WHERE id = $1`, [id]);
  if (!rows[0]) throw new NotFoundError('الإعلان غير موجود');
  return mapRow<AppBanner>(rows[0]);
}

export async function createBanner(q: Queryable, input: z.output<typeof appBannerCreateSchema>, adminId: number): Promise<AppBanner> {
  const cols = WRITABLE.map(([, c]) => c);
  const params: unknown[] = WRITABLE.map(([k]) => input[k]);
  params.push(adminId);
  const { rows } = await q.query(
    `INSERT INTO app_banners (${cols.join(', ')}, created_by) VALUES (${params.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING ${COLUMNS}`,
    params,
  );
  return mapRow<AppBanner>(rows[0]!);
}

export async function updateBanner(q: Queryable, id: number, patch: z.output<typeof appBannerUpdateSchema>): Promise<AppBanner> {
  const current = await getBanner(q, id);
  // The rules between fields, on the banner as it will be.
  const problems = appBannerProblems({ ...current, ...patch });
  if (Object.keys(problems).length) throw new ValidationError(problems);
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [key, column] of WRITABLE) {
    if (patch[key] === undefined) continue;
    params.push(patch[key]);
    sets.push(`${column} = $${params.length}`);
  }
  if (sets.length === 0) return current;
  params.push(id);
  const { rows } = await q.query(`UPDATE app_banners SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING ${COLUMNS}`, params);
  return mapRow<AppBanner>(rows[0]!);
}

export async function deleteBanner(q: Queryable, id: number): Promise<AppBanner> {
  const { rows } = await q.query(`DELETE FROM app_banners WHERE id = $1 RETURNING ${COLUMNS}`, [id]);
  if (!rows[0]) throw new NotFoundError('الإعلان غير موجود');
  return mapRow<AppBanner>(rows[0]);
}

// ---------------------------------------------------------------- the phone

const yearRange = (year: number) => ({ start: `${year}-01-01`, endExclusive: `${year + 1}-01-01` });

/** The account's incomes and expenses recorded in the year (every currency). */
export async function yearTransactions(q: Queryable, year: number): Promise<number> {
  const r = yearRange(year);
  const { rows } = await q.query<{ n: number }>(
    `SELECT ((SELECT count(*) FROM expense_transactions WHERE date >= $1 AND date < $2)
           + (SELECT count(*) FROM income_transactions WHERE date >= $1 AND date < $2))::int AS n`,
    [r.start, r.endExclusive],
  );
  return rows[0]!.n;
}

/** The banner this account's phone shows today, or null. */
export async function currentBanner(q: Queryable, todayDate = today()): Promise<CurrentAppBanner | null> {
  const { rows } = await q.query(
    `SELECT ${COLUMNS} FROM app_banners WHERE active AND starts_on <= $1 AND ends_on >= $1 ORDER BY priority DESC, id DESC LIMIT 1`,
    [todayDate],
  );
  if (!rows[0]) return null;
  const banner = mapRow<AppBanner>(rows[0]);
  let yearReview: CurrentAppBanner['yearReview'] = null;
  if (banner.action === 'year_review' && banner.year) {
    const transactions = await yearTransactions(q, banner.year);
    const required = banner.minTransactions ?? DEFAULT_YEAR_REVIEW_MIN;
    yearReview = { year: banner.year, transactions, required, ready: transactions >= required };
  }
  return { banner, version: `${banner.id}-${new Date(banner.updatedAt).getTime()}`, yearReview };
}

/** How many records open a year's story: its banner's (the active one, or the newest), or the default. */
async function requiredFor(q: Queryable, year: number): Promise<number> {
  const { rows } = await q.query<{ n: number | null }>(
    `SELECT min_transactions AS n FROM app_banners WHERE action = 'year_review' AND year = $1 ORDER BY active DESC, id DESC LIMIT 1`,
    [year],
  );
  return rows[0]?.n ?? DEFAULT_YEAR_REVIEW_MIN;
}

const pct = (part: Money, whole: Money) => {
  const r = part.ratioTo(whole);
  return r === null ? null : r.times(100).toDecimalPlaces(1, FinanceDecimal.ROUND_HALF_UP).toNumber();
};

/** The year's story: every figure of the account's year. */
export async function yearReview(q: Queryable, year: number): Promise<YearReview> {
  const r = yearRange(year);
  const range = [r.start, r.endExclusive];
  const [view, spend, required, transactions] = await Promise.all([resolveView(q), spendingSource(q), requiredFor(q, year), yearTransactions(q, year)]);
  const fx = viewJoin(view, 'w');
  const sumExpr = `sum(round(t.amount * fx.factor, 2))::numeric(20,2)`;

  const [monthsExp, monthsInc, cats, topDay, biggest, days, netWorth, gold, stocks, certs, xp, profile, achievements, payouts] = await Promise.all([
    q.query<{ m: number; s: string }>(
      `SELECT extract(month FROM t.date)::int AS m, ${sumExpr} AS s FROM ${spend} t JOIN wallets w ON w.id = t.wallet_id ${fx}
        WHERE t.date >= $1 AND t.date < $2 GROUP BY 1`,
      range,
    ),
    q.query<{ m: number; s: string }>(
      `SELECT extract(month FROM t.date)::int AS m, ${sumExpr} AS s FROM income_transactions t JOIN wallets w ON w.id = t.wallet_id ${fx}
        WHERE t.date >= $1 AND t.date < $2 GROUP BY 1`,
      range,
    ),
    q.query<{ name: string; color: string; icon: string | null; amount: string; count: number }>(
      `SELECT c.name, trim(c.color) AS color, c.icon, ${sumExpr} AS amount, count(*) FILTER (WHERE t.amount > 0)::int AS count
         FROM ${spend} t JOIN wallets w ON w.id = t.wallet_id ${fx} JOIN expense_categories c ON c.id = t.category_id
        WHERE t.date >= $1 AND t.date < $2 GROUP BY c.id, c.name, c.color, c.icon HAVING sum(t.amount) > 0 ORDER BY 4 DESC, c.name LIMIT 3`,
      range,
    ),
    q.query<{ date: string; amount: string; count: number; category: string | null }>(
      `WITH d AS (
         SELECT t.date, ${sumExpr} AS amount, count(*) FILTER (WHERE t.amount > 0)::int AS count
           FROM ${spend} t JOIN wallets w ON w.id = t.wallet_id ${fx}
          WHERE t.date >= $1 AND t.date < $2 GROUP BY t.date HAVING sum(t.amount) > 0 ORDER BY 2 DESC, 1 DESC LIMIT 1)
       SELECT to_char(d.date, 'YYYY-MM-DD') AS date, d.amount, d.count,
              (SELECT c.name FROM ${spend} t JOIN wallets w ON w.id = t.wallet_id ${fx} JOIN expense_categories c ON c.id = t.category_id
                WHERE t.date = d.date GROUP BY c.id, c.name ORDER BY sum(t.amount * fx.factor) DESC, c.name LIMIT 1) AS category
         FROM d`,
      range,
    ),
    q.query<{ date: string; amount: string; description: string | null; category: string }>(
      `SELECT to_char(t.date, 'YYYY-MM-DD') AS date, round(t.amount * fx.factor, 2)::numeric(20,2) AS amount, nullif(btrim(t.description), '') AS description, c.name AS category
         FROM expense_transactions t JOIN wallets w ON w.id = t.wallet_id ${fx} JOIN expense_categories c ON c.id = t.category_id
        WHERE t.date >= $1 AND t.date < $2 ORDER BY t.amount * fx.factor DESC, t.date DESC, t.id DESC LIMIT 1`,
      range,
    ),
    // Record days, and active days (records or any other financial action) with their longest run.
    q.query<{ record_days: number; active_days: number; best: number }>(
      `WITH rec AS (SELECT date AS day FROM expense_transactions WHERE date >= $1 AND date < $2
                    UNION SELECT date FROM income_transactions WHERE date >= $1 AND date < $2),
            act AS (SELECT day FROM rec UNION SELECT day FROM gamification_activity WHERE day >= $1 AND day < $2),
            runs AS (SELECT day - (row_number() OVER (ORDER BY day))::int AS grp FROM act)
       SELECT (SELECT count(*) FROM rec)::int AS record_days, (SELECT count(*) FROM act)::int AS active_days,
              coalesce((SELECT max(n) FROM (SELECT count(*) AS n FROM runs GROUP BY grp) x), 0)::int AS best`,
      range,
    ),
    q.query<{ day: string; value: string }>(
      `(SELECT to_char(day, 'YYYY-MM-DD') AS day, net_worth::text AS value FROM net_worth_snapshots
         WHERE day >= $1 AND day < $2 AND trim(currency) = $3 ORDER BY day ASC LIMIT 1)
       UNION ALL
       (SELECT to_char(day, 'YYYY-MM-DD'), net_worth::text FROM net_worth_snapshots
         WHERE day >= $1 AND day < $2 AND trim(currency) = $3 ORDER BY day DESC LIMIT 1)`,
      [...range, view.account],
    ),
    q.query<{ gold: string; silver: string }>(
      `SELECT coalesce(sum(weight_grams) FILTER (WHERE metal = 'gold'), 0)::numeric(14,3)::text AS gold,
              coalesce(sum(weight_grams) FILTER (WHERE metal = 'silver'), 0)::numeric(14,3)::text AS silver
         FROM gold_transactions WHERE type = 'buy' AND date >= $1 AND date < $2`,
      range,
    ),
    q.query<{ buys: number; dividends: string }>(
      `SELECT count(*) FILTER (WHERE type = 'buy')::int AS buys,
              coalesce(sum(gross_amount) FILTER (WHERE type = 'dividend'), 0)::numeric(20,2)::text AS dividends
         FROM investment_transactions WHERE trade_date >= $1 AND trade_date < $2`,
      range,
    ),
    q.query<{ s: string }>(
      `SELECT coalesce(sum(amount), 0)::numeric(20,2)::text AS s FROM certificate_returns
        WHERE status = 'received' AND coalesce(received_date, due_date) >= $1 AND coalesce(received_date, due_date) < $2`,
      range,
    ),
    q.query<{ xp: number }>(`SELECT coalesce(sum(xp), 0)::int AS xp FROM xp_transactions WHERE day >= $1 AND day < $2`, range),
    q.query<{ total_xp: number }>(`SELECT total_xp FROM gamification_profiles`),
    q.query<{ n: number }>(`SELECT count(*)::int AS n FROM user_achievements WHERE unlocked_at >= $1::date AND unlocked_at < $2::date`, range),
    q.query<{ n: number }>(`SELECT count(*)::int AS n FROM association_payouts WHERE date >= $1 AND date < $2`, range),
  ]);

  const byMonth = (rows: { m: number; s: string }[]) => new Map(rows.map((x) => [x.m, x.s]));
  const exp = byMonth(monthsExp.rows);
  const inc = byMonth(monthsInc.rows);
  const months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, income: Money.of(inc.get(i + 1) ?? '0').toString(), expenses: Money.of(exp.get(i + 1) ?? '0').toString() }));
  const income = Money.sum(months.map((m) => m.income));
  const expenses = Money.sum(months.map((m) => m.expenses));
  const saved = income.minus(expenses);
  const savingsRate = income.isPositive() ? pct(saved, income) : null;

  const spentMonths = months.filter((m) => Money.of(m.expenses).isPositive());
  const pick = (better: (a: Money, b: Money) => boolean) =>
    spentMonths.length === 0 ? null : spentMonths.reduce((a, b) => (better(Money.of(b.expenses), Money.of(a.expenses)) ? b : a));
  const top = pick((a, b) => a.gt(b));
  const calm = spentMonths.length >= 2 ? pick((a, b) => a.lt(b)) : null;

  const topCategories: YearReviewCategory[] = cats.rows.map((c) => ({
    name: c.name,
    color: c.color,
    icon: c.icon,
    amount: Money.of(c.amount).toString(),
    share: pct(Money.of(c.amount), expenses) ?? 0,
    count: c.count,
  }));

  const nw = netWorth.rows;
  const netWorthOut: YearReview['netWorth'] =
    nw.length === 2 && nw[0]!.day !== nw[1]!.day
      ? {
          from: { date: nw[0]!.day, value: Money.of(nw[0]!.value).toString() },
          to: { date: nw[1]!.day, value: Money.of(nw[1]!.value).toString() },
          change: Money.of(nw[1]!.value).minus(nw[0]!.value).toString(),
          changePercent: Money.of(nw[0]!.value).isPositive() ? pct(Money.of(nw[1]!.value).minus(nw[0]!.value), Money.of(nw[0]!.value)) : null,
        }
      : null;

  const g = gold.rows[0]!;
  const s = stocks.rows[0]!;
  const certReturns = Money.of(certs.rows[0]!.s);
  const invested = Number(g.gold) > 0 || Number(g.silver) > 0 || s.buys > 0 || Money.of(s.dividends).isPositive() || certReturns.isPositive();
  const d = days.rows[0]!;
  const level = levelInfo(profile.rows[0]?.total_xp ?? 0);

  return {
    year,
    currency: view.account,
    transactions,
    required,
    ready: transactions >= required,
    recordDays: d.record_days,
    activeDays: d.active_days,
    bestStreak: d.best,
    income: income.toString(),
    expenses: expenses.toString(),
    saved: saved.toString(),
    savingsRate,
    topCategories,
    months,
    topMonth: top ? { month: top.month, expenses: top.expenses } : null,
    calmMonth: calm && calm.month !== top?.month ? { month: calm.month, expenses: calm.expenses } : null,
    topDay: topDay.rows[0] ? { ...topDay.rows[0], amount: Money.of(topDay.rows[0].amount).toString() } : null,
    biggestExpense: biggest.rows[0] ? { ...biggest.rows[0], amount: Money.of(biggest.rows[0].amount).toString() } : null,
    persona: yearPersona({
      savingsRate,
      bestStreak: d.best,
      transactions,
      topCategory: topCategories[0] ? { name: topCategories[0].name, share: topCategories[0].share } : null,
    }),
    netWorth: netWorthOut,
    investing: invested ? { goldGrams: g.gold, silverGrams: g.silver, stockBuys: s.buys, dividends: s.dividends, certificateReturns: certReturns.toString() } : null,
    progress: { xp: xp.rows[0]!.xp, level: level.level, levelTitle: level.title, achievements: achievements.rows[0]!.n, associationPayouts: payouts.rows[0]!.n },
    uncle: yearUncleLine(savingsRate, year),
  };
}
