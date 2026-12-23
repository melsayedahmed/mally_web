/**
 * Gamification API (signed-in user's scope). Nothing here accepts XP,
 * levels, achievements, challenge completion or league data from the
 * client: they are computed on the server and written only by the database
 * functions of migration 0018. The only user-chosen values are the
 * leaderboard visibility, acknowledging the level-up screen, the user's own
 * savings targets and completing a monthly review — none of which grants
 * anything by itself: challenges judge them against the user's records.
 */
import { gamificationSettingsSchema, leaderboardQuerySchema, monthlyReviewSchema, savingsGoalsSchema, streakQuerySchema, xpHistoryQuerySchema } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import * as engine from '../gamification/engine';
import { cachedRead } from '../lib/cached-read';
import { validate } from '../lib/validate';

const SUMMARY_TTL_MS = 120_000;

export function gamificationRoutes(app: FastifyInstance, db: Database) {
  /**
   * Level, streak, league, challenges, achievements, recent XP (also evaluates time-based progress). Reused while the
   * account changes nothing (lib/user-cache.ts): its first read of the day still records the visit and evaluates, any
   * change of its own retires the kept answer, and other accounts' moves (league ranks) show within SUMMARY_TTL_MS.
   */
  app.get('/api/gamification', async (req) => ({ data: await cachedRead(req, SUMMARY_TTL_MS, () => engine.summary(db)) }));

  /** «السلسلة»: the streak, its goals and the active days of a month (read-only). */
  app.get('/api/gamification/streak', async (req) => ({ data: await engine.streakDetail(db, validate(streakQuerySchema, req.query)) }));

  app.get('/api/gamification/xp', async (req) => ({ data: await engine.xpHistory(db, validate(xpHistoryQuerySchema, req.query)) }));

  app.get('/api/gamification/leaderboard', async (req) => {
    const { scope, period } = validate(leaderboardQuerySchema, req.query);
    return { data: await engine.leaderboard(db, scope, period) };
  });

  app.put('/api/gamification/settings', async (req) => {
    const { leaderboardVisibility } = validate(gamificationSettingsSchema, req.body);
    await engine.setVisibility(db, leaderboardVisibility);
    return { data: { leaderboardVisibility } };
  });

  /** The user's savings targets (monthly target, emergency fund); returns the updated goals. */
  app.put('/api/gamification/goals', async (req) => {
    await engine.setSavingsGoals(db, validate(savingsGoalsSchema, req.body));
    return { data: (await engine.evaluate(db)).goals };
  });

  /** Complete the review of this month or last month (the monthly review challenge counts it). */
  app.post('/api/gamification/reviews/monthly', async (req) => ({
    data: await engine.completeMonthlyReview(db, validate(monthlyReviewSchema, req.body)),
  }));

  app.post('/api/gamification/level-up/seen', async () => {
    await engine.acknowledgeLevel(db);
    return { data: { ok: true } };
  });
}
