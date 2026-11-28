/**
 * Platform-wide gamification jobs and analytics (API owner rights; never
 * reachable from a user request):
 * - finalizeLeagues(): closes last month's leagues (promotion / demotion,
 *   LEAGUE_RULES) once; run by the daily job.
 * - gamificationStats(): admin analytics and abuse flags (aggregates; flags
 *   are for review, nothing is acted on automatically).
 */
import {
  ACHIEVEMENTS,
  CHALLENGES,
  type GamificationAdminStats,
  LEAGUE_LABELS,
  LEAGUE_RULES,
  LEAGUES,
  LEVEL_THRESHOLDS,
  type League,
  LEADERBOARD_VISIBILITIES,
  type LeaderboardVisibility,
  type Rarity,
  addMonths,
  stageForLevel,
  today,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { notify } from '../services/notifications.service';

const monthStart = (day: string) => `${day.slice(0, 7)}-01`;

/**
 * This month's league rows follow each account's league. XP earned before the previous month is
 * closed (the daily job runs in the morning; XP from midnight creates this month's row) records the
 * league the account had then, so a row is moved when closing moves its account. Run on every
 * daily job, it also corrects rows left on the old league before this existed. Only the league of
 * the current month's rows changes — never their XP, nor any closed month.
 */
async function followLeagues(tx: Queryable, currentPeriod: string): Promise<void> {
  await tx.query(
    `UPDATE league_memberships m SET league = p.league FROM gamification_profiles p
      WHERE p.user_id = m.user_id AND m.period = $1 AND m.league <> p.league`,
    [currentPeriod],
  );
}

/** Close the previous month's leagues (idempotent). Returns the period closed, or null. */
export async function finalizeLeagues(db: Database, day: string = today()): Promise<{ period: string; promoted: number; demoted: number } | null> {
  const current = monthStart(day).slice(0, 7);
  const period = addMonths(monthStart(day), -1).slice(0, 7);
  return db.transaction(async (tx) => {
    const claimed = await tx.query<{ period: string }>('INSERT INTO league_periods (period) VALUES ($1) ON CONFLICT DO NOTHING RETURNING period', [period]);
    if (!claimed.rows[0]) {
      await followLeagues(tx, current);
      return null;
    }
    let promoted = 0;
    let demoted = 0;
    const moves: { userId: number; from: League; to: League }[] = [];

    for (const [i, league] of LEAGUES.entries()) {
      const { rows } = await tx.query<{ user_id: number; xp: number }>(
        'SELECT user_id, xp FROM league_memberships WHERE period = $1 AND league = $2 ORDER BY xp DESC, user_id',
        [period, league],
      );
      const n = rows.length;
      const up = i < LEAGUES.length - 1 ? Math.ceil((n * LEAGUE_RULES.promoteTopPercent) / 100) : 0;
      const down = i > 0 && n >= LEAGUE_RULES.minMembersForDemotion ? Math.floor((n * LEAGUE_RULES.demoteBottomPercent) / 100) : 0;
      const minXp = league === 'diamond' ? Infinity : LEAGUE_RULES.promoteMinXp[league];
      for (const [rank0, r] of rows.entries()) {
        let outcome: 'promoted' | 'stayed' | 'demoted' = 'stayed';
        if (rank0 < up && r.xp >= minXp) outcome = 'promoted';
        else if (rank0 >= n - down) outcome = 'demoted';
        await tx.query('UPDATE league_memberships SET final_rank = $3, outcome = $4 WHERE user_id = $1 AND period = $2', [r.user_id, period, rank0 + 1, outcome]);
        if (outcome !== 'stayed') moves.push({ userId: r.user_id, from: league, to: LEAGUES[outcome === 'promoted' ? i + 1 : i - 1]! });
      }
    }
    // Members above bronze who earned nothing last month move down one league.
    if (LEAGUE_RULES.demoteInactive) {
      const { rows } = await tx.query<{ user_id: number; league: League }>(
        `SELECT p.user_id, p.league FROM gamification_profiles p
          WHERE p.league <> 'bronze' AND p.created_at < $2::date
            AND NOT EXISTS (SELECT 1 FROM league_memberships m WHERE m.user_id = p.user_id AND m.period = $1)`,
        [period, `${addMonths(`${period}-01`, 1)}`],
      );
      for (const r of rows) moves.push({ userId: r.user_id, from: r.league, to: LEAGUES[LEAGUES.indexOf(r.league) - 1]! });
    }
    for (const m of moves) {
      // The account's XP lock before its profile row, as every write to a profile (migration 0118).
      await tx.query('SELECT pg_advisory_xact_lock(4711, $1)', [m.userId]);
      await tx.query('UPDATE gamification_profiles SET league = $2 WHERE user_id = $1', [m.userId, m.to]);
      const up = LEAGUES.indexOf(m.to) > LEAGUES.indexOf(m.from);
      if (up) promoted++;
      else demoted++;
      await notify(tx, m.userId, {
        category: 'progress',
        type: up ? 'league_promoted' : 'league_demoted',
        title: up ? `🏆 صعدت إلى ${LEAGUE_LABELS[m.to]}` : `انتقلت إلى ${LEAGUE_LABELS[m.to]}`,
        message: up ? `أداؤك في ${period} وضعك بين الأوائل. استمر!` : `بداية جديدة هذا الشهر — كل نشاط مالي يقرّبك من الصعود مجدداً.`,
        actionUrl: '/progress?tab=leaderboard',
        dedupeKey: `league:${period}`,
      });
    }
    await followLeagues(tx, current);
    return { period, promoted, demoted };
  });
}

// ---------------------------------------------------------------- admin analytics

export async function gamificationStats(q: Queryable): Promise<GamificationAdminStats> {
  const [totals, challenges, achievements, levels, streaks, leagues, visibility, spikes, caps, dups, heavy] = await Promise.all([
    q.query<{ xp: number; today: number; profiles: number; active: number; xp30: number }>(
      `SELECT coalesce((SELECT sum(xp) FROM xp_transactions), 0)::int AS xp,
              coalesce((SELECT sum(xp) FROM xp_transactions WHERE day = current_date), 0)::int AS today,
              (SELECT count(*) FROM gamification_profiles)::int AS profiles,
              (SELECT count(DISTINCT user_id) FROM xp_transactions WHERE day > current_date - 30)::int AS active,
              coalesce((SELECT sum(xp) FROM xp_transactions WHERE day > current_date - 30), 0)::int AS xp30`,
    ),
    q.query<{ challenge: string; completions: number; active: number }>(
      `SELECT challenge, count(*) FILTER (WHERE completed_at >= date_trunc('month', current_date))::int AS completions,
              count(*) FILTER (WHERE completed_at IS NULL AND updated_at > now() - interval '7 days')::int AS active
         FROM user_challenges GROUP BY challenge`,
    ),
    q.query<{ achievement: string; n: number }>('SELECT achievement, count(*)::int AS n FROM user_achievements GROUP BY achievement ORDER BY n DESC LIMIT 8'),
    q.query<{ level: number; users: number }>(
      `SELECT (SELECT max(i) FROM unnest($1::int[]) WITH ORDINALITY AS t(x, i) WHERE t.x <= p.total_xp)::int AS level, count(*)::int AS users
         FROM gamification_profiles p GROUP BY 1 ORDER BY 1`,
      [LEVEL_THRESHOLDS],
    ),
    q.query<{ active: number; avg: string | null; longest: number | null }>(
      `SELECT count(*)::int AS active, round(avg(streak_current), 1)::text AS avg, max(streak_current)::int AS longest
         FROM gamification_profiles WHERE streak_last_day >= current_date - 1 AND streak_current > 0`,
    ),
    q.query<{ league: League; users: number }>('SELECT league, count(*)::int AS users FROM gamification_profiles GROUP BY league'),
    q.query<{ v: LeaderboardVisibility; users: number }>('SELECT leaderboard_visibility AS v, count(*)::int AS users FROM gamification_profiles GROUP BY 1'),
    q.query<{ user_id: number; email: string; today: number; avg: number }>(
      `WITH d AS (SELECT user_id, day, sum(xp) AS xp FROM xp_transactions WHERE day > current_date - 30 GROUP BY user_id, day)
       SELECT t.user_id, u.email, t.xp::int AS today, coalesce(round(avg(h.xp)), 0)::int AS avg
         FROM d t JOIN users u ON u.id = t.user_id LEFT JOIN d h ON h.user_id = t.user_id AND h.day < current_date
        WHERE t.day = current_date
        GROUP BY t.user_id, u.email, t.xp
       HAVING t.xp >= 300 AND t.xp > 3 * coalesce(avg(h.xp), 0)
        ORDER BY t.xp DESC LIMIT 10`,
    ),
    q.query<{ user_id: number; email: string; action: string; attempts: number }>(
      `SELECT d.user_id, u.email, d.action, sum(d.attempts)::int AS attempts FROM xp_denials d JOIN users u ON u.id = d.user_id
        WHERE d.day > current_date - 7 AND d.reason IN ('daily_cap', 'monthly_cap') GROUP BY 1, 2, 3 ORDER BY attempts DESC LIMIT 10`,
    ),
    q.query<{ user_id: number; email: string; action: string; attempts: number }>(
      `SELECT d.user_id, u.email, d.action, sum(d.attempts)::int AS attempts FROM xp_denials d JOIN users u ON u.id = d.user_id
        WHERE d.day > current_date - 7 AND d.reason IN ('duplicate', 'reference') GROUP BY 1, 2, 3 ORDER BY attempts DESC LIMIT 10`,
    ),
    q.query<{ user_id: number; email: string; created: number }>(
      `SELECT e.user_id, u.email, count(*)::int AS created FROM activity_events e JOIN users u ON u.id = e.user_id
        WHERE e.kind = 'created' AND e.created_at > now() - interval '1 day' GROUP BY 1, 2 HAVING count(*) > 100 ORDER BY created DESC LIMIT 10`,
    ),
  ]);
  const t = totals.rows[0]!;
  const titleOf = (key: string) => CHALLENGES.find((c) => c.key === key)?.title ?? key;
  const ach = (key: string) => ACHIEVEMENTS.find((a) => a.key === key);
  return {
    totals: {
      xpAwarded: t.xp,
      xpToday: t.today,
      profiles: t.profiles,
      activeUsers30d: t.active,
      avgXpPerActiveUser: t.active ? Math.floor(t.xp30 / t.active) : 0,
    },
    challenges: {
      activeNow: challenges.rows.reduce((s, r) => s + r.active, 0),
      completedThisMonth: challenges.rows.reduce((s, r) => s + r.completions, 0),
      byChallenge: challenges.rows.map((r) => ({ key: r.challenge, title: titleOf(r.challenge), completions: r.completions })).sort((a, b) => b.completions - a.completions),
    },
    topAchievements: achievements.rows.map((r) => ({ key: r.achievement, name: ach(r.achievement)?.name ?? r.achievement, rarity: (ach(r.achievement)?.rarity ?? 'common') as Rarity, unlocked: r.n })),
    levels: levels.rows.map((r) => ({ level: r.level, title: stageForLevel(r.level).title, users: r.users })),
    streaks: { active: streaks.rows[0]!.active, averageActive: Number(streaks.rows[0]!.avg ?? 0), longestCurrent: streaks.rows[0]!.longest ?? 0 },
    leagues: LEAGUES.map((l) => ({ league: l, label: LEAGUE_LABELS[l], users: leagues.rows.find((r) => r.league === l)?.users ?? 0 })),
    participation: LEADERBOARD_VISIBILITIES.map((v) => ({ visibility: v, users: visibility.rows.find((r) => r.v === v)?.users ?? 0 })),
    flags: {
      xpSpikes: spikes.rows.map((r) => ({ userId: r.user_id, email: r.email, xpToday: r.today, avgDaily: r.avg })),
      capHits: caps.rows.map((r) => ({ userId: r.user_id, email: r.email, action: r.action, attempts: r.attempts })),
      duplicateAttempts: dups.rows.map((r) => ({ userId: r.user_id, email: r.email, action: r.action, attempts: r.attempts })),
      heavyRecordCreation: heavy.rows.map((r) => ({ userId: r.user_id, email: r.email, created: r.created })),
    },
  };
}
