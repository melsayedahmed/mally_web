/**
 * Gamification API (signed-in user's scope). Nothing here accepts XP,
 * levels, achievements, challenge completion or league data from the
 * client: they are computed on the server and written only by the database
 * functions of migration 0018. The only user-chosen values are the
 * leaderboard visibility and acknowledging the level-up screen.
 */
import { gamificationSettingsSchema, leaderboardQuerySchema, xpHistoryQuerySchema } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import * as engine from '../gamification/engine';
import { validate } from '../lib/validate';

export function gamificationRoutes(app: FastifyInstance, db: Database) {
  /** Level, streak, league, challenges, achievements, recent XP (also evaluates time-based progress). */
  app.get('/api/gamification', async () => ({ data: await engine.summary(db) }));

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

  app.post('/api/gamification/level-up/seen', async () => {
    await engine.acknowledgeLevel(db);
    return { data: { ok: true } };
  });
}
