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
  type ChallengeDef,
  type ChallengeState,
  type GamificationMetric,
  type GamificationSummary,
  LEAGUE_LABELS,
  type League,
  type LeaderboardResponse,
  type LeaderboardVisibility,
  Money,
  STREAK_MILESTONES,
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
import type { Queryable } from '../db/client';
import type { GamificationEvent } from './actions';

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

async function notifyProgress(q: Queryable, type: string, title: string, message: string, dedupe: string, actionUrl = '/progress') {
  await q.query('SELECT notify_progress($1, $2, $3, $4, $5)', [type, title, message, actionUrl, dedupe]);
}

// ---------------------------------------------------------------- after an action

/** A meaningful action happened: streak, XP for the action, evaluation, level-up notice. */
export async function onEvent(q: Queryable, ev: GamificationEvent, todayDate: string = today()): Promise<void> {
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

/** Income and expense totals per month for the last 13 months (savings challenge, wealth-builder achievement). */
async function monthTotals(q: Queryable, day: string): Promise<Map<string, { income: string; expenses: string }>> {
  const from = addMonths(monthStart(day), -12);
  const { rows } = await q.query<{ m: string; income: string; expenses: string }>(
    `SELECT m, coalesce(sum(i), 0)::numeric(20,2)::text AS income, coalesce(sum(e), 0)::numeric(20,2)::text AS expenses FROM (
       SELECT to_char(date, 'YYYY-MM') AS m, amount AS i, NULL::numeric AS e FROM income_transactions WHERE date >= $1
       UNION ALL
       SELECT to_char(date, 'YYYY-MM'), NULL, amount FROM expense_transactions WHERE date >= $1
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
  achievements: AchievementState[];
}

function periodOfChallenge(c: ChallengeDef, day: string): { key: string; endsOn: string | null } {
  switch (c.kind) {
    case 'daily':
      return { key: day, endsOn: day };
    case 'weekly':
      return { key: weekStart(day), endsOn: plusDays(weekStart(day), 6) };
    case 'monthly':
      return { key: monthOf(day), endsOn: plusDays(addMonths(monthStart(day), 1), -1) };
    default:
      return { key: 'once', endsOn: null };
  }
}

export async function evaluate(q: Queryable, day: string = today()): Promise<Evaluation> {
  const [c, rules, unlockedRows, prof] = await Promise.all([
    counts(q, day),
    xpRules(q),
    q.query<{ achievement: string; unlocked_at: Date }>('SELECT achievement, unlocked_at FROM user_achievements'),
    profile(q),
  ]);
  await award(q, 'onboarding_completed');
  const unlocked = new Map(unlockedRows.rows.map((r) => [r.achievement, new Date(r.unlocked_at).toISOString()]));
  const needsMonths = !unlocked.has('wealth_builder') || CHALLENGES.some((ch) => ch.metric === 'savingsRatePercent');
  const months = needsMonths ? await monthTotals(q, day) : new Map();
  const xpOf = (action: string) => rules.get(action)?.xp ?? 0;

  // ---------------- challenges
  const challengeMetric = (ch: ChallengeDef): number => {
    switch (ch.metric) {
      case 'transactionsLogged':
        return c.tx_today;
      case 'expenseDays':
        return c.expense_days_week;
      case 'budgetReviewDays':
        return c.budget_days_week;
      case 'transactionDays':
        return c.tx_days_month;
      case 'savingsRatePercent':
        return savingsRate(months.get(monthOf(day))) ?? 0;
      case 'hasBudget':
        return c.budgets > 0 ? 1 : 0;
      case 'assetSetup':
        return (c.bank_wallets > 0 ? 1 : 0) + (c.gold + c.certificates > 0 ? 1 : 0);
      case 'hasIncomePlan':
        return c.income_plans > 0 ? 1 : 0;
    }
  };
  const done = await q.query<{ challenge: string; period_key: string; completed_at: Date }>(
    'SELECT challenge, period_key, completed_at FROM user_challenges WHERE completed_at IS NOT NULL',
  );
  const completedAt = (key: string, period: string) => {
    const r = done.rows.find((x) => x.challenge === key && x.period_key === period);
    return r ? new Date(r.completed_at).toISOString() : null;
  };

  const challenges: ChallengeState[] = [];
  for (const ch of CHALLENGES) {
    const period = periodOfChallenge(ch, day);
    const progress = challengeMetric(ch);
    let completed = completedAt(ch.key, period.key);
    if (ch.settlesAfterPeriod) {
      // The month that just ended is judged now; the current month only shows progress.
      const prev = addMonths(monthStart(day), -1).slice(0, 7);
      const prevRate = savingsRate(months.get(prev));
      if (prevRate !== null && prevRate >= ch.target && !completedAt(ch.key, prev)) {
        await q.query('SELECT save_challenge_progress($1, $2, $3, $4)', [ch.key, prev, prevRate, ch.target]);
        const xp = await award(q, `challenge_${ch.key}`, { period: prev });
        if (xp > 0) await notifyProgress(q, 'challenge_completed', `🏁 أكملت تحدي «${ch.title}»`, `ادّخرت ${prevRate}% من دخلك في ${prev} وربحت ${xp} نقطة خبرة.`, `challenge:${ch.key}:${prev}`);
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

  // ---------------- achievements (after challenges: some depend on them)
  const level = levelInfo((await profile(q)).total_xp).level;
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
        return c.challenges_completed + challenges.filter((x) => x.completed && !done.rows.some((d) => d.challenge === x.key && d.period_key === x.periodKey)).length;
      case 'assetSetup':
        return (c.bank_wallets > 0 ? 1 : 0) + (c.gold + c.certificates > 0 ? 1 : 0);
      case 'goalsCompleted':
        return 0;
    }
  };
  const achievements: AchievementState[] = [];
  for (const a of ACHIEVEMENTS) {
    if (a.available === false) continue;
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
  return { challenges, achievements };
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
}

export async function leaderboard(q: Queryable, scope: 'all' | 'league', period: string = monthOf(today())): Promise<LeaderboardResponse> {
  const prof = await profile(q);
  const own = await q.query<{ league: League }>('SELECT league FROM league_memberships WHERE period = $1', [period]);
  const league = scope === 'league' ? (own.rows[0]?.league ?? prof.league) : null;
  const { rows } = await q.query<BoardRow>('SELECT * FROM leaderboard($1, $2, 20)', [period, league]);
  const entries = rows.map((r) => {
    const info = levelInfo(r.total_xp);
    return { rank: r.rank, name: r.name, anonymous: r.anonymous, isMe: r.is_me, xp: r.xp, level: info.level, title: info.title, league: r.league };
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

export async function summary(q: Queryable, day: string = today()): Promise<GamificationSummary> {
  const before = await profile(q);
  await award(q, 'daily_visit');
  const ev = await evaluate(q, day);
  await levelNotice(q, before.total_xp);
  const [prof, recent, rules, board] = await Promise.all([
    profile(q),
    q.query<XpRow>('SELECT id::int AS id, action, category, xp, day, created_at FROM xp_transactions ORDER BY id DESC LIMIT 6'),
    xpRules(q),
    leaderboard(q, 'league', monthOf(day)),
  ]);
  const level = levelInfo(prof.total_xp);
  const activeToday = prof.streak_last_day === day;
  const alive = prof.streak_last_day !== null && (activeToday || prof.streak_last_day === plusDays(day, -1));
  const current = alive ? prof.streak_current : 0;
  const period = monthOf(day);
  const own = await q.query<{ xp: number; league: League }>('SELECT xp, league FROM league_memberships WHERE period = $1', [period]);
  const league = own.rows[0]?.league ?? prof.league;
  return {
    level,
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
    achievements: ev.achievements,
    rules: [...rules.values()]
      .filter((r) => !r.action.startsWith('challenge_') && !r.action.startsWith('achievement_'))
      .map((r) => ({ action: r.action, label: xpActionLabel(r.action), xp: r.xp, category: r.category, scope: r.scope, dailyCap: r.daily_cap, monthlyCap: r.monthly_cap })),
  };
}


export async function acknowledgeLevel(q: Queryable): Promise<void> {
  const prof = await profile(q);
  await q.query('UPDATE gamification_profiles SET level_seen = $1', [levelInfo(prof.total_xp).level]);
}

export async function setVisibility(q: Queryable, visibility: LeaderboardVisibility): Promise<void> {
  await profile(q);
  await q.query('UPDATE gamification_profiles SET leaderboard_visibility = $1', [visibility]);
}

