/**
 * Gamification engine. Runs in the signed-in user's request scope; every
 * write goes through the database functions of migration 0018 (award_xp,
 * record_financial_activity, unlock_achievement, save_challenge_progress,
 * notify_progress), which act only for that user and enforce amounts, caps
 * and once-only rules. This module decides *when* to call them, from the
 * user's own records:
 *
 * - after a meaningful action (see actions.ts): streak + XP + evaluation;
 * - when the summary is read: daily visit + evaluation (catches time-based
 *   challenges and backfills achievements for existing data).
 *
 * Evaluation = one metrics query, the month totals for savings, one period
 * query for challenges — no per-record loops.
 */
import {
  ACHIEVEMENTS,
  type AchievementState,
  CHALLENGES,
  CHALLENGE_REQUIREMENT_LABELS,
  type ChallengeDef,
  type ChallengeHistoryEntry,
  type ChallengeRequirement,
  type ChallengeState,
  FinancialRuleError,
  type GamificationMetric,
  type GamificationSummary,
  type XpMilestoneProgress,
  LEAGUE_LABELS,
  type League,
  type LeaderboardResponse,
  type LeaderboardVisibility,
  type LockedChallenge,
  Money,
  type SavingsGoalsInput,
  type SavingsGoalsState,
  STREAK_GOALS,
  STREAK_MILESTONES,
  type StreakDetail,
  type StreakQuery,
  type XpCategory,
  type XpEntry,
  type XpHistoryQuery,
  type XpPage,
  addMonths,
  daysBetween,
  levelInfo,
  periodLabel,
  today,
  xpActionLabel,
  xpForLevel,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import type { GamificationEvent } from './actions';
import { budgetMonth, budgetMonthsRun, featureDays, monthlyTargetFor, percentOf, recordMetrics, savingsMetrics, savingsTargets } from './metrics';
import { spendingSource } from '../repositories/spending.repo';

// ---------------------------------------------------------------- dates

/** Weeks start on Saturday (the Egyptian working week). */
export function weekStart(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 1) % 7));
  return d.toISOString().slice(0, 10);
}
const plusDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const monthOf = (day: string) => day.slice(0, 7);
const monthStart = (day: string) => `${monthOf(day)}-01`;

// ---------------------------------------------------------------- database calls

interface ProfileRow {
  total_xp: number;
  league: League;
  streak_current: number;
  streak_best: number;
  streak_started: string | null;
  streak_last_day: string | null;
  level_seen: number;
  leaderboard_visibility: LeaderboardVisibility;
}

/**
 * The account's XP lock (migration 0118), to the end of the transaction. Every write to the account's
 * gamification rows takes it first — award_xp() and the streak take it in the database, the writes below take
 * it here — so two transactions of one account can never hold the profile and the lock the other way round.
 * Taking it again in the same transaction never waits.
 */
async function lockXp(q: Queryable): Promise<void> {
  await q.query('SELECT gamification_lock()');
}

/** Lock errors a transaction can be chosen for and simply run again: deadlock, lock not available, serialization. */
const RETRYABLE = new Set(['40P01', '55P03', '40001']);

/**
 * `fn` in a savepoint of the current transaction (a nested transaction), run once more if it was stopped by a lock
 * error: the savepoint is undone first, so nothing of the stopped run remains, and every write here is once-only
 * (dedupe keys), so a second run never awards twice. Any other error, or a second lock error, is thrown as is.
 */
async function retryOnLockError<T>(q: Queryable, fn: (t: Queryable) => Promise<T>): Promise<T> {
  const once = () => ('transaction' in q && typeof (q as Database).transaction === 'function' ? (q as Database).transaction(fn) : fn(q));
  try {
    return await once();
  } catch (err) {
    if (!RETRYABLE.has((err as { code?: string }).code ?? '')) throw err;
    return once();
  }
}

async function profile(q: Queryable): Promise<ProfileRow> {
  const { rows } = await q.query<ProfileRow>('SELECT * FROM gamification_profile()');
  return rows[0]!;
}

export async function award(q: Queryable, action: string, o: { refType?: string; refId?: string; period?: string; metadata?: object } = {}): Promise<number> {
  const { rows } = await q.query<{ xp: number }>('SELECT award_xp($1, $2, $3, $4, $5::jsonb) AS xp', [
    action,
    o.refType ?? null,
    o.refId ?? null,
    o.period ?? null,
    JSON.stringify(o.metadata ?? {}),
  ]);
  return rows[0]?.xp ?? 0;
}

/**
 * Award inside a save's own transaction (so a failed save earns nothing), in a
 * savepoint: an award that fails never fails the save — it only earns nothing.
 */
export async function awardWithSave(q: Queryable, action: string): Promise<number> {
  await q.query('SAVEPOINT xp_award');
  try {
    const xp = await award(q, action);
    await q.query('RELEASE SAVEPOINT xp_award');
    return xp;
  } catch {
    await q.query('ROLLBACK TO SAVEPOINT xp_award');
    return 0;
  }
}

async function notifyProgress(q: Queryable, type: string, title: string, message: string, dedupe: string, actionUrl = '/progress') {
  await q.query('SELECT notify_progress($1, $2, $3, $4, $5)', [type, title, message, actionUrl, dedupe]);
}

// ---------------------------------------------------------------- after an action

/** A meaningful action happened: streak, XP for the action, evaluation, level-up notice. */
export async function onEvent(q: Queryable, ev: GamificationEvent, todayDate: string = today()): Promise<void> {
  await lockXp(q);
  const before = await profile(q);
  if (ev.feature) {
    const { rows } = await q.query<{ streak: number; started: string; advanced: boolean }>('SELECT * FROM record_financial_activity($1)', [ev.feature]);
    const s = rows[0]!;
    if (s.advanced) {
      for (const days of STREAK_MILESTONES) {
        if (s.streak < days) break;
        const xp = await award(q, `streak_${days}`, { period: s.started });
        if (xp > 0) await notifyProgress(q, 'streak', `🔥 سلسلة ${days} يوماً`, `حافظت على نشاطك المالي ${days} يوماً متتالياً وربحت ${xp} نقطة خبرة.`, `streak:${days}:${s.started}`);
      }
    }
  }
  if (ev.action) await award(q, ev.action, { refType: ev.refType, refId: ev.refId });
  await evaluate(q, todayDate);
  await levelNotice(q, before.total_xp);
}

async function levelNotice(q: Queryable, xpBefore: number) {
  const after = levelInfo((await profile(q)).total_xp);
  if (after.level > levelInfo(xpBefore).level) {
    await notifyProgress(q, 'level_up', `🎉 وصلت إلى المستوى ${after.level} — ${after.title}`, `مبروك! رحلتك المالية تتقدّم. إجمالي نقاطك ${after.totalXp.toLocaleString('en')}.`, `level:${after.level}`);
  }
}

// ---------------------------------------------------------------- evaluation

interface Counts {
  income: number;
  expenses: number;
  transfers: number;
  gold: number;
  certificates: number;
  budgets: number;
  income_plans: number;
  bank_wallets: number;
  reports_reviewed: number;
  challenges_completed: number;
  tx_today: number;
  expense_days_week: number;
  budget_days_week: number;
  tx_days_month: number;
}

async function counts(q: Queryable, day: string): Promise<Counts> {
  const week = weekStart(day);
  const { rows } = await q.query<Counts>(
    `WITH tx AS (
       SELECT created_at FROM income_transactions UNION ALL SELECT created_at FROM expense_transactions UNION ALL SELECT created_at FROM wallet_transfers
     )
     SELECT (SELECT count(*) FROM income_transactions)::int AS income,
            (SELECT count(*) FROM expense_transactions)::int AS expenses,
            (SELECT count(*) FROM wallet_transfers)::int AS transfers,
            (SELECT count(*) FROM gold_transactions)::int AS gold,
            (SELECT count(*) FROM bank_certificates)::int AS certificates,
            ((SELECT count(*) FROM budgets) + (SELECT count(*) FROM expense_categories WHERE monthly_budget IS NOT NULL))::int AS budgets,
            (SELECT count(*) FROM monthly_income_plans)::int AS income_plans,
            (SELECT count(*) FROM wallets WHERE type = 'bank' AND status <> 'archived')::int AS bank_wallets,
            (SELECT count(*) FROM gamification_activity WHERE feature = 'report')::int AS reports_reviewed,
            (SELECT count(*) FROM user_challenges WHERE completed_at IS NOT NULL)::int AS challenges_completed,
            (SELECT count(*) FROM tx WHERE created_at >= $1::date AND created_at < $1::date + 1)::int AS tx_today,
            (SELECT count(DISTINCT created_at::date) FROM expense_transactions WHERE created_at >= $2::date AND created_at < $2::date + 7)::int AS expense_days_week,
            (SELECT count(*) FROM gamification_activity WHERE feature = 'budget' AND day >= $2::date AND day < $2::date + 7)::int AS budget_days_week,
            (SELECT count(DISTINCT created_at::date) FROM tx WHERE created_at >= $3::date AND created_at < ($3::date + interval '1 month'))::int AS tx_days_month`,
    [day, week, monthStart(day)],
  );
  return rows[0]!;
}

/**
 * Income and expense totals per month for the last 13 months (savings challenge, wealth-builder achievement),
 * in the account's currency: amounts of another currency are never added to them.
 */
async function monthTotals(q: Queryable, day: string): Promise<Map<string, { income: string; expenses: string }>> {
  const from = addMonths(monthStart(day), -12);
  const { rows } = await q.query<{ m: string; income: string; expenses: string }>(
    `SELECT m, coalesce(sum(i), 0)::numeric(20,2)::text AS income, coalesce(sum(e), 0)::numeric(20,2)::text AS expenses FROM (
       SELECT to_char(t.date, 'YYYY-MM') AS m, t.amount AS i, NULL::numeric AS e
         FROM income_transactions t JOIN wallets w ON w.id = t.wallet_id WHERE t.date >= $1 AND w.currency = account_currency()
       UNION ALL
       SELECT to_char(t.date, 'YYYY-MM'), NULL, t.amount
         FROM ${await spendingSource(q)} t JOIN wallets w ON w.id = t.wallet_id WHERE t.date >= $1 AND w.currency = account_currency()
     ) t GROUP BY m`,
    [from],
  );
  return new Map(rows.map((r) => [r.m, { income: r.income, expenses: r.expenses }]));
}

/** Savings rate in whole percent (floor), or null without income. */
function savingsRate(t: { income: string; expenses: string } | undefined): number | null {
  if (!t || !Money.of(t.income).isPositive()) return null;
  const saved = Money.of(t.income).minus(t.expenses);
  if (!saved.isPositive()) return 0;
  // Whole percent, computed on exact cents with integer arithmetic.
  const cents = (m: Money) => BigInt(m.toString().replace('.', ''));
  return Number((cents(saved) * 100n) / cents(Money.of(t.income)));
}

/** Longest run of consecutive complete months with income > expenses, in the last 12 months. */
function positiveMonthsRun(totals: Map<string, { income: string; expenses: string }>, day: string): number {
  let best = 0;
  let run = 0;
  for (let i = 12; i >= 1; i--) {
    const m = addMonths(monthStart(day), -i).slice(0, 7);
    const t = totals.get(m);
    if (t && Money.of(t.income).isPositive() && Money.of(t.income).gt(t.expenses)) best = Math.max(best, ++run);
    else run = 0;
  }
  return best;
}

interface Evaluation {
  challenges: ChallengeState[];
  locked: LockedChallenge[];
  history: ChallengeHistoryEntry[];
  achievements: AchievementState[];
  goals: SavingsGoalsState;
}

interface Period {
  key: string;
  startsOn: string | null;
  endsOn: string | null;
}

function periodOfChallenge(c: Pick<ChallengeDef, 'kind'>, day: string): Period {
  switch (c.kind) {
    case 'daily':
      return { key: day, startsOn: day, endsOn: day };
    case 'weekly':
      return { key: weekStart(day), startsOn: weekStart(day), endsOn: plusDays(weekStart(day), 6) };
    case 'monthly':
      return { key: monthOf(day), startsOn: monthStart(day), endsOn: plusDays(addMonths(monthStart(day), 1), -1) };
    default:
      return { key: 'once', startsOn: null, endsOn: null };
  }
}

/** A stable pick from `items` for one user and period (FNV-1a of the seed). */
function pick<T>(items: T[], seed: string): T {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return items[h % items.length]!;
}

interface ChallengeRow {
  challenge: string;
  period_key: string;
  progress: number;
  target: number;
  completed_at: Date | null;
  updated_at: Date;
}

const toPeriod = (month: string): { year: number; month: number } => ({ year: Number(month.slice(0, 4)), month: Number(month.slice(5, 7)) });

/**
 * Evaluate the user's challenges and achievements from their records and
 * grant what is due — idempotently: progress is stored per challenge and
 * period, XP goes through award_xp() (one ledger row per dedupe key) and
 * achievements through unlock_achievement() (once). Safe to run on every
 * request and to retry.
 *
 * Assignment: every period gets the eligible core challenges plus one
 * rotating challenge, picked from the eligible pool by a hash of the user and
 * period and stored (as its progress row) the first time it is evaluated, so
 * refreshing or signing in again never changes or duplicates it. Monthly and
 * long-term challenges are assigned when eligible. A challenge whose
 * requirement the user doesn't meet is listed as locked, with the reason.
 *
 * Completion is final: a reward is never taken back (the XP ledger is
 * append-only). Challenges that depend on amounts (savings, budgets) are
 * judged only on a completed month, so later edits within the month can't
 * leave a false completion; each period and milestone pays once.
 */
export async function evaluate(q: Queryable, day: string = today()): Promise<Evaluation> {
  // Progress and achievement rows are written below, then XP awarded: the lock first (one order).
  await lockXp(q);
  const week = weekStart(day);
  const month = monthOf(day);
  const prevMonth = addMonths(monthStart(day), -1).slice(0, 7);
  const [c, x, feats, rules, unlockedRows, prof, targets, rowsBefore, uid] = await Promise.all([
    counts(q, day),
    recordMetrics(q, day),
    featureDays(q, day, week, monthStart(day)),
    xpRules(q),
    q.query<{ achievement: string; unlocked_at: Date }>('SELECT achievement, unlocked_at FROM user_achievements'),
    profile(q),
    savingsTargets(q),
    q.query<ChallengeRow>('SELECT challenge, period_key, progress, target, completed_at, updated_at FROM user_challenges'),
    q.query<{ id: number }>('SELECT app_user_id() AS id'),
  ]);
  await award(q, 'onboarding_completed');
  const [months, sv] = await Promise.all([monthTotals(q, day), savingsMetrics(q, prevMonth, targets.emergencyStartedAt)]);
  const unlocked = new Map(unlockedRows.rows.map((r) => [r.achievement, new Date(r.unlocked_at).toISOString()]));
  const xpOf = (action: string) => rules.get(action)?.xp ?? 0;
  const row = (key: string, period: string) => rowsBefore.rows.find((r) => r.challenge === key && r.period_key === period);
  const completedAt = (key: string, period: string) => {
    const r = row(key, period);
    return r?.completed_at ? new Date(r.completed_at).toISOString() : null;
  };

  // ---------------- what applies to this user
  const emergencyPercent = percentOf(sv.emergencySaved, targets.emergencyTarget);
  const eligible: Record<ChallengeRequirement, boolean> = {
    savingsWallet: sv.wallets > 0,
    monthlySavingsTarget: monthlyTargetFor(targets, month) !== null || monthlyTargetFor(targets, prevMonth) !== null,
    emergencyFund: targets.emergencyTarget !== null,
    debts: x.debts > 0,
    openDebts: x.open_debts > 0,
    budgets: c.budgets > 0,
  };
  const isEligible = (ch: ChallengeDef) => !ch.requires || eligible[ch.requires];

  const assigned: ChallengeDef[] = [];
  const locked: LockedChallenge[] = [];
  const newRotations: ChallengeDef[] = [];
  const lock = (ch: ChallengeDef) =>
    locked.push({
      key: ch.key,
      kind: ch.kind,
      title: ch.title,
      description: ch.description,
      category: ch.category,
      difficulty: ch.difficulty,
      xp: xpOf(`challenge_${ch.key}`),
      reason: CHALLENGE_REQUIREMENT_LABELS[ch.requires!],
    });
  for (const kind of ['daily', 'weekly', 'monthly', 'once'] as const) {
    const defs = CHALLENGES.filter((ch) => ch.kind === kind);
    for (const ch of defs) {
      if (ch.rotation === 'rotating') continue;
      if (isEligible(ch) || row(ch.key, periodOfChallenge(ch, day).key)) assigned.push(ch);
      else lock(ch);
    }
    const pool = defs.filter((ch) => ch.rotation === 'rotating');
    if (!pool.length) continue;
    const period = periodOfChallenge({ kind }, day).key;
    const kept = pool.find((ch) => row(ch.key, period));
    const eligiblePool = pool.filter(isEligible);
    const chosen = kept ?? (eligiblePool.length ? pick(eligiblePool, `${uid.rows[0]!.id}:${kind}:${period}`) : null);
    if (chosen) {
      assigned.push(chosen);
      if (!kept) newRotations.push(chosen);
    }
    for (const ch of pool) if (!isEligible(ch) && ch !== chosen) lock(ch);
  }

  // ---------------- progress
  const feature = (ch: ChallengeDef) => {
    const f = feats.get(ch.feature ?? '');
    return ch.kind === 'daily' ? (f?.today ?? 0) : ch.kind === 'weekly' ? (f?.week ?? 0) : (f?.month ?? 0);
  };
  const progressOf = (ch: ChallengeDef): number => {
    switch (ch.metric) {
      case 'transactionsLogged':
        return c.tx_today;
      case 'expensesLogged':
        return x.expenses_today;
      case 'expenseDays':
        return c.expense_days_week;
      case 'budgetReviewDays':
        return c.budget_days_week;
      case 'transactionDays':
        return c.tx_days_month;
      case 'featureDays':
        return feature(ch);
      case 'savingsDays':
        return ch.kind === 'weekly' ? sv.contributionDays.filter((d) => d >= week && d <= plusDays(week, 6)).length : sv.contributionDays.length;
      case 'reviews':
        return x.reviews_month;
      case 'activeDays':
        return x.active_days;
      case 'hasSalarySchedule':
        return x.has_salary_schedule ? 1 : 0;
      case 'emergencyPercent':
        return emergencyPercent ?? 0;
      case 'verifiedRepayments':
        return x.verified_repayments;
      case 'hasBudget':
        return c.budgets > 0 ? 1 : 0;
      case 'assetSetup':
        return (c.bank_wallets > 0 ? 1 : 0) + (c.gold + c.certificates > 0 ? 1 : 0);
      case 'hasIncomePlan':
        return c.income_plans > 0 ? 1 : 0;
      // Judged on a whole month (see settle below); this is the month so far.
      case 'savingsRatePercent':
        return savingsRate(months.get(month)) ?? 0;
      case 'savingsVsTarget':
        return percentOf(sv.netByMonth.get(month) ?? '0', monthlyTargetFor(targets, month)) ?? 0;
      case 'withinBudget':
        return 0;
    }
  };
  /** A completed month's result for a challenge judged after its period; null when it didn't apply that month. */
  const settle = async (ch: ChallengeDef, m: string): Promise<{ value: number; detail: string } | null> => {
    if (ch.metric === 'savingsRatePercent') {
      const rate = savingsRate(months.get(m));
      return rate === null ? null : { value: rate, detail: `ادّخرت ${rate}% من دخلك في ${periodText(m)}` };
    }
    if (ch.metric === 'savingsVsTarget') {
      const target = monthlyTargetFor(targets, m);
      const pct = percentOf(sv.netByMonth.get(m) ?? '0', target);
      return pct === null ? null : { value: pct, detail: `حققت هدف الادخار في ${periodText(m)}` };
    }
    if (ch.metric === 'withinBudget') {
      if (c.budgets === 0) return null;
      const b = await budgetMonth(q, toPeriod(m));
      return b.budgeted ? { value: b.withinAll ? 1 : 0, detail: `التزمت بكل ميزانياتك في ${periodText(m)}` } : null;
    }
    return null;
  };
  // Shown for the current month of a budget challenge: on track until a budget is exceeded.
  const budgetNow = eligible.budgets && assigned.some((ch) => ch.metric === 'withinBudget') ? await budgetMonth(q, toPeriod(month)) : null;

  const challenges: ChallengeState[] = [];
  for (const ch of assigned) {
    const period = periodOfChallenge(ch, day);
    let progress = progressOf(ch);
    if (ch.metric === 'withinBudget') progress = budgetNow?.withinAll ? 1 : 0;
    let completed = completedAt(ch.key, period.key);
    if (ch.settlesAfterPeriod) {
      // The month that just ended is judged now; the current month only shows progress.
      if (!completedAt(ch.key, prevMonth)) {
        const result = await settle(ch, prevMonth);
        if (result && result.value >= ch.target) {
          await q.query('SELECT save_challenge_progress($1, $2, $3, $4)', [ch.key, prevMonth, result.value, ch.target]);
          const xp = await award(q, `challenge_${ch.key}`, { period: prevMonth });
          if (xp > 0) await notifyProgress(q, 'challenge_completed', `🏁 أكملت تحدي «${ch.title}»`, `${result.detail} وربحت ${xp} نقطة خبرة.`, `challenge:${ch.key}:${prevMonth}`);
        }
      }
    } else if (!completed) {
      const nowDone = (await q.query<{ done: boolean }>('SELECT save_challenge_progress($1, $2, $3, $4) AS done', [ch.key, period.key, progress, ch.target])).rows[0]!.done;
      if (progress >= ch.target) {
        const xp = await award(q, `challenge_${ch.key}`, { period: period.key });
        completed = nowDone || xp > 0 ? new Date().toISOString() : completedAt(ch.key, period.key);
        if (xp > 0) await notifyProgress(q, 'challenge_completed', `🏁 أكملت تحدي «${ch.title}»`, `ربحت ${xp} نقطة خبرة.`, `challenge:${ch.key}:${period.key}`);
      } else if (ch.kind === 'weekly' && ch.target > 1 && progress === ch.target - 1) {
        await notifyProgress(q, 'challenge_near', `🔥 تحديك الأسبوعي يكاد يكتمل`, `«${ch.title}»: ${progress} من ${ch.target}. خطوة واحدة وتربح ${xpOf(`challenge_${ch.key}`)} نقطة.`, `challenge-near:${ch.key}:${period.key}`);
      }
    }
    challenges.push({
      key: ch.key,
      kind: ch.kind,
      title: ch.title,
      description: ch.description,
      category: ch.category,
      difficulty: ch.difficulty,
      startsOn: period.startsOn,
      progress: Math.min(progress, ch.target),
      target: ch.target,
      unit: ch.unit,
      xp: xpOf(`challenge_${ch.key}`),
      periodKey: period.key,
      endsOn: period.endsOn,
      daysLeft: period.endsOn ? daysBetween(day, period.endsOn) : null,
      completed: completed !== null,
      completedAt: completed,
      settlesAfterPeriod: ch.settlesAfterPeriod ?? false,
    });
  }
  // One notice a week when the week's challenges are new (never per day: no spam).
  const newWeekly = newRotations.find((ch) => ch.kind === 'weekly');
  if (newWeekly) {
    await notifyProgress(q, 'challenge_new', '🎯 تحديات أسبوع جديد', `تحدي هذا الأسبوع: «${newWeekly.title}» — ${xpOf(`challenge_${newWeekly.key}`)} نقطة خبرة.`, `challenge-new:weekly:${week}`, '/progress?tab=challenges');
  }

  // ---------------- achievements (after challenges: some depend on them)
  const after = await q.query<{ completed: number; long_term: number }>(
    `SELECT count(*) FILTER (WHERE completed_at IS NOT NULL)::int AS completed,
            count(*) FILTER (WHERE completed_at IS NOT NULL AND period_key = 'once')::int AS long_term FROM user_challenges`,
  );
  const level = levelInfo((await profile(q)).total_xp).level;
  const budgetRun = !unlocked.has('budget_master') && eligible.budgets ? await budgetMonthsRun(q, monthStart(day), 3) : 0;
  const metric = (m: GamificationMetric): number => {
    switch (m) {
      case 'records':
        return c.income + c.expenses + c.transfers + c.gold + c.certificates;
      case 'transactions':
        return c.income + c.expenses;
      case 'budgets':
        return c.budgets;
      case 'gold':
        return c.gold;
      case 'certificates':
        return c.certificates;
      case 'incomePlans':
        return c.income_plans;
      case 'reportsReviewed':
        return c.reports_reviewed;
      case 'bestStreak':
        return prof.streak_best;
      case 'level':
        return level;
      case 'positiveMonthsRun':
        return positiveMonthsRun(months, day);
      case 'toolsUsed':
        return (c.budgets > 0 ? 1 : 0) + (c.income_plans > 0 ? 1 : 0) + (c.reports_reviewed > 0 ? 1 : 0);
      case 'challengesCompleted':
        return after.rows[0]!.completed;
      case 'assetSetup':
        return (c.bank_wallets > 0 ? 1 : 0) + (c.gold + c.certificates > 0 ? 1 : 0);
      case 'savingsContributionDays':
        return sv.contributionDays.length;
      case 'emergencyPercent':
        return emergencyPercent ?? 0;
      case 'budgetMonthsRun':
        return budgetRun;
      case 'debtsCleared':
        return x.debts_cleared;
      case 'monthlyReviews':
        return x.review_months;
      case 'longTermChallenges':
        return after.rows[0]!.long_term;
    }
  };
  const achievements: AchievementState[] = [];
  for (const a of ACHIEVEMENTS) {
    const value = metric(a.metric);
    let at = unlocked.get(a.key) ?? null;
    if (!at && value >= a.target) {
      if ((await q.query<{ ok: boolean }>('SELECT unlock_achievement($1) AS ok', [a.key])).rows[0]!.ok) {
        at = new Date().toISOString();
        const xp = await award(q, `achievement_${a.key}`);
        await notifyProgress(q, 'achievement', `🏆 إنجاز جديد: ${a.name}`, `${a.description}${xp > 0 ? ` (+${xp} نقطة خبرة)` : ''}`, `achievement:${a.key}`);
      }
    }
    achievements.push({
      key: a.key,
      name: a.name,
      description: a.description,
      icon: a.icon,
      category: a.category,
      rarity: a.rarity,
      xp: xpOf(`achievement_${a.key}`),
      progress: Math.min(value, a.target),
      target: a.target,
      unlockedAt: at,
      unlockedPercent: null,
    });
  }

  // ---------------- history: past periods, completed or ended without completion (newest first)
  const current = new Set(challenges.map((ch) => `${ch.key}|${ch.periodKey}`));
  const defs = new Map(CHALLENGES.map((ch) => [ch.key, ch]));
  const { rows: past } = await q.query<ChallengeRow>(
    `SELECT challenge, period_key, progress, target, completed_at, updated_at FROM user_challenges
      ORDER BY coalesce(completed_at, updated_at) DESC LIMIT 60`,
  );
  const history: ChallengeHistoryEntry[] = [];
  for (const r of past) {
    const ch = defs.get(r.challenge);
    if (!ch || current.has(`${r.challenge}|${r.period_key}`)) continue;
    if (ch.kind === 'once' && !r.completed_at) continue;
    history.push({
      key: ch.key,
      kind: ch.kind,
      title: ch.title,
      category: ch.category,
      periodKey: r.period_key,
      status: r.completed_at ? 'completed' : 'expired',
      completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
      progress: Math.min(r.progress, r.target),
      target: r.target,
      xp: xpOf(`challenge_${ch.key}`),
    });
    if (history.length >= 30) break;
  }

  const nextMonth = addMonths(monthStart(day), 1).slice(0, 7);
  const pending = targets.monthly.find((r) => r.period === nextMonth);
  return {
    challenges,
    locked,
    history,
    achievements,
    goals: {
      savingsWallets: sv.wallets,
      monthlySavingsTarget: monthlyTargetFor(targets, month),
      monthlyTargetNext: pending && pending.amount !== monthlyTargetFor(targets, month) ? { amount: pending.amount, from: nextMonth } : null,
      savedThisMonth: sv.netByMonth.get(month) ?? '0.00',
      emergencyFundTarget: targets.emergencyTarget,
      emergencySaved: sv.emergencySaved,
      emergencyPercent,
      emergencyStartedAt: targets.emergencyStartedAt,
    },
  };
}

// ---------------------------------------------------------------- savings targets and monthly reviews

/**
 * Save the user's savings targets. A first monthly target applies from this
 * month; once a target is in force, a change applies from next month (so a
 * month's target can't be lowered to win it). The emergency fund counts
 * savings added after it is first set; changing its amount keeps that start.
 */
export async function setSavingsGoals(q: Queryable, input: SavingsGoalsInput, day: string = today()): Promise<void> {
  const month = monthOf(day);
  const nextMonth = addMonths(monthStart(day), 1).slice(0, 7);
  const targets = await savingsTargets(q);
  const current = monthlyTargetFor(targets, month);
  const wanted = input.monthlySavingsTarget;
  if (wanted === current) {
    await q.query('DELETE FROM savings_monthly_targets WHERE period > $1', [month]);
  } else {
    const from = current === null ? month : nextMonth;
    await q.query('DELETE FROM savings_monthly_targets WHERE period > $1', [from]);
    await q.query(
      `INSERT INTO savings_monthly_targets (period, amount) VALUES ($1, $2)
       ON CONFLICT (user_id, period) DO UPDATE SET amount = EXCLUDED.amount`,
      [from, wanted],
    );
  }
  await q.query(
    `INSERT INTO savings_goals (emergency_fund_target, emergency_started_at) VALUES ($1, CASE WHEN $1::numeric IS NULL THEN NULL ELSE now() END)
     ON CONFLICT (user_id) DO UPDATE
       SET emergency_fund_target = EXCLUDED.emergency_fund_target,
           emergency_started_at = CASE WHEN EXCLUDED.emergency_fund_target IS NULL THEN NULL
                                       ELSE coalesce(savings_goals.emergency_started_at, now()) END`,
    [input.emergencyFundTarget],
  );
}

/** Complete the monthly review of this month or last month (once per month). */
export async function completeMonthlyReview(q: Queryable, period: { year: number; month: number }, day: string = today()): Promise<{ period: string; reviewedAt: string }> {
  const key = `${period.year}-${String(period.month).padStart(2, '0')}`;
  const month = monthOf(day);
  const prev = addMonths(monthStart(day), -1).slice(0, 7);
  if (key !== month && key !== prev) {
    throw new FinancialRuleError('INVALID_INPUT', 'يمكن إنهاء مراجعة الشهر الحالي أو الشهر السابق فقط', { field: 'month' });
  }
  await q.query('INSERT INTO financial_reviews (period) VALUES ($1) ON CONFLICT (user_id, period) DO NOTHING', [key]);
  const { rows } = await q.query<{ reviewed_at: Date }>('SELECT reviewed_at FROM financial_reviews WHERE period = $1', [key]);
  return { period: key, reviewedAt: new Date(rows[0]!.reviewed_at).toISOString() };
}

async function reviewedMonths(q: Queryable, day: string): Promise<string[]> {
  const { rows } = await q.query<{ period: string }>('SELECT period FROM financial_reviews WHERE period >= $1 ORDER BY period', [addMonths(monthStart(day), -11).slice(0, 7)]);
  return rows.map((r) => r.period);
}

// ---------------------------------------------------------------- reads

interface RuleRow {
  action: string;
  xp: number;
  category: XpCategory;
  scope: string;
  daily_cap: number | null;
  monthly_cap: number | null;
}

async function xpRules(q: Queryable): Promise<Map<string, RuleRow>> {
  const { rows } = await q.query<RuleRow>('SELECT action, xp, category, scope, daily_cap, monthly_cap FROM xp_rules WHERE enabled ORDER BY category, xp');
  return new Map(rows.map((r) => [r.action, r]));
}

interface XpRow {
  id: number;
  action: string;
  category: XpCategory;
  xp: number;
  day: string;
  created_at: Date;
}
const toEntry = (r: XpRow): XpEntry => ({
  id: r.id,
  action: r.action,
  label: xpActionLabel(r.action),
  category: r.category,
  xp: r.xp,
  day: r.day,
  createdAt: new Date(r.created_at).toISOString(),
});

export async function xpHistory(q: Queryable, f: XpHistoryQuery): Promise<XpPage> {
  const where = `($1::text IS NULL OR category = $1) AND ($2::text IS NULL OR action = $2) AND ($3::date IS NULL OR day >= $3) AND ($4::date IS NULL OR day <= $4)`;
  const params = [f.category ?? null, f.action ?? null, f.from ?? null, f.to ?? null];
  const [{ rows }, total] = await Promise.all([
    q.query<XpRow>(
      `SELECT id::int AS id, action, category, xp, day, created_at FROM xp_transactions
        WHERE ${where} AND ($5::bigint IS NULL OR id < $5) ORDER BY id DESC LIMIT $6`,
      [...params, f.before ?? null, f.limit + 1],
    ),
    q.query<{ xp: number }>(`SELECT coalesce(sum(xp), 0)::int AS xp FROM xp_transactions WHERE ${where}`, params),
  ]);
  const items = rows.slice(0, f.limit).map(toEntry);
  return { items, nextCursor: rows.length > f.limit ? items[items.length - 1]!.id : null, totalXp: total.rows[0]!.xp };
}

const periodText = (period: string) => periodLabel({ year: Number(period.slice(0, 4)), month: Number(period.slice(5, 7)) });

interface BoardRow {
  rank: number;
  name: string;
  anonymous: boolean;
  is_me: boolean;
  xp: number;
  total_xp: number;
  league: League;
  members: number;
  avatar: string | null;
}

export async function leaderboard(q: Queryable, scope: 'all' | 'league', period: string = monthOf(today())): Promise<LeaderboardResponse> {
  const prof = await profile(q);
  const own = await q.query<{ league: League }>('SELECT league FROM league_memberships WHERE period = $1', [period]);
  const league = scope === 'league' ? (own.rows[0]?.league ?? prof.league) : null;
  const { rows } = await q.query<BoardRow>('SELECT * FROM leaderboard($1, $2, 20)', [period, league]);
  const entries = rows.map((r) => {
    const info = levelInfo(r.total_xp);
    return { rank: r.rank, name: r.name, anonymous: r.anonymous, isMe: r.is_me, xp: r.xp, level: info.level, title: info.title, league: r.league, avatarKey: r.avatar };
  });
  return {
    period,
    periodLabel: periodText(period),
    scope,
    league,
    entries: entries.filter((e) => e.rank <= 20),
    me: entries.find((e) => e.isMe) ?? null,
    members: rows[0]?.members ?? 0,
    visibility: prof.leaderboard_visibility,
  };
}

/**
 * «السلسلة»: the streak as the summary counts it, its goals (with the points each milestone awards), and the
 * days of one month you were active (gamification_activity: one row per day and feature, never pruned).
 * Read-only: nothing here awards or records anything.
 */
export async function streakDetail(q: Queryable, f: StreakQuery, day: string = today()): Promise<StreakDetail> {
  const month = f.month ?? monthOf(day);
  const start = `${month}-01`;
  const [prof, rules, days, totals] = await Promise.all([
    profile(q),
    xpRules(q),
    q.query<{ day: string }>(
      "SELECT DISTINCT to_char(day, 'YYYY-MM-DD') AS day FROM gamification_activity WHERE day >= $1::date AND day < ($1::date + interval '1 month') ORDER BY 1",
      [start],
    ),
    q.query<{ n: number; first: string | null }>("SELECT count(DISTINCT day)::int AS n, to_char(min(day), 'YYYY-MM-DD') AS first FROM gamification_activity"),
  ]);
  const activeToday = prof.streak_last_day === day;
  const alive = prof.streak_last_day !== null && (activeToday || prof.streak_last_day === plusDays(day, -1));
  const current = alive ? prof.streak_current : 0;
  return {
    current,
    best: prof.streak_best,
    activeToday,
    lastDay: prof.streak_last_day,
    nextMilestone: STREAK_MILESTONES.find((m) => m > current) ?? null,
    startedOn: alive ? prof.streak_started : null,
    goals: STREAK_GOALS.map((d) => ({ days: d, reached: current >= d, xp: rules.get(`streak_${d}`)?.xp ?? null })),
    month,
    activeDays: days.rows.map((r) => r.day),
    totalActiveDays: totals.rows[0]?.n ?? 0,
    firstActiveDay: totals.rows[0]?.first ?? null,
  };
}

export async function summary(q: Queryable, day: string = today()): Promise<GamificationSummary> {
  // The summary's writes (daily visit, evaluation, level notice) in a savepoint, run once more after a lock error,
  // so a transaction chosen as a deadlock victim does not fail the page; any other failure still does.
  const ev = await retryOnLockError(q, async (t) => {
    await lockXp(t);
    const before = await profile(t);
    await award(t, 'daily_visit');
    const result = await evaluate(t, day);
    await levelNotice(t, before.total_xp);
    return result;
  });
  const [prof, recent, rules, board, reviewed] = await Promise.all([
    profile(q),
    q.query<XpRow>('SELECT id::int AS id, action, category, xp, day, created_at FROM xp_transactions ORDER BY id DESC LIMIT 6'),
    xpRules(q),
    leaderboard(q, 'league', monthOf(day)),
    reviewedMonths(q, day),
  ]);
  const level = levelInfo(prof.total_xp);
  const milestone = await milestoneProgress(q, prof.total_xp);
  const activeToday = prof.streak_last_day === day;
  const alive = prof.streak_last_day !== null && (activeToday || prof.streak_last_day === plusDays(day, -1));
  const current = alive ? prof.streak_current : 0;
  const period = monthOf(day);
  const own = await q.query<{ xp: number; league: League }>('SELECT xp, league FROM league_memberships WHERE period = $1', [period]);
  const league = own.rows[0]?.league ?? prof.league;
  return {
    level,
    milestone,
    streak: {
      current,
      best: prof.streak_best,
      activeToday,
      lastDay: prof.streak_last_day,
      nextMilestone: STREAK_MILESTONES.find((m) => m > current) ?? null,
    },
    league: {
      league,
      label: LEAGUE_LABELS[league],
      period,
      periodLabel: periodText(period),
      periodXp: own.rows[0]?.xp ?? 0,
      rank: board.me?.rank ?? null,
      members: board.members,
      endsOn: plusDays(addMonths(monthStart(day), 1), -1),
    },
    visibility: prof.leaderboard_visibility,
    pendingLevelUp:
      level.level > prof.level_seen
        ? { level: level.level, title: level.title, previousLevel: prof.level_seen, xpSinceLevelSeen: level.totalXp - xpForLevel(prof.level_seen) }
        : null,
    recentXp: recent.rows.map(toEntry),
    challenges: ev.challenges,
    lockedChallenges: ev.locked,
    challengeHistory: ev.history,
    achievements: ev.achievements,
    goals: ev.goals,
    reviewedMonths: reviewed,
    rules: [...rules.values()]
      .filter((r) => !r.action.startsWith('challenge_') && !r.action.startsWith('achievement_'))
      .map((r) => ({ action: r.action, label: xpActionLabel(r.action), xp: r.xp, category: r.category, scope: r.scope, dailyCap: r.daily_cap, monthlyCap: r.monthly_cap })),
  };
}


/** The next XP milestone (xp_milestones, migration 0089) and the progress from the one before it. */
async function milestoneProgress(q: Queryable, total: number): Promise<XpMilestoneProgress | null> {
  const { rows } = await q.query<{ next: number | null; bonus: number | null; previous: number }>(
    `SELECT n.threshold AS next, n.bonus, coalesce((SELECT max(u.threshold) FROM xp_milestones_upto($1) u), 0)::int AS previous
       FROM (SELECT 1) one LEFT JOIN xp_next_milestone($1) n ON true`,
    [total],
  );
  const r = rows[0];
  if (!r || r.next === null || r.bonus === null) return null;
  const span = r.next - r.previous;
  return { previous: r.previous, next: r.next, bonus: r.bonus, progressPercent: span > 0 ? Math.min(100, Math.floor(((total - r.previous) / span) * 100)) : 0 };
}

export async function acknowledgeLevel(q: Queryable): Promise<void> {
  await lockXp(q);
  const prof = await profile(q);
  await q.query('UPDATE gamification_profiles SET level_seen = $1', [levelInfo(prof.total_xp).level]);
}

export async function setVisibility(q: Queryable, visibility: LeaderboardVisibility): Promise<void> {
  await lockXp(q);
  await profile(q);
  await q.query('UPDATE gamification_profiles SET leaderboard_visibility = $1', [visibility]);
}

