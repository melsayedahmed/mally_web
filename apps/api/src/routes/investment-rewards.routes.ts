import { today } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import type { MarketData } from '../market-data/provider';
import { type RewardAvailability, pointsHistory, rewardsSummary, rewardsView } from '../services/stock-rewards.service';

const historyQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

/**
 * Stock-market tasks, challenges, achievements and points (signed-in user's
 * own scope). Reads only: there is no endpoint that accepts points or a
 * completion claim — the server derives every award from the user's records
 * and recorded interactions (awarding anything due on each read).
 */
export function investmentRewardsRoutes(app: FastifyInstance, db: Database, market: MarketData) {
  const availability = (): RewardAvailability => ({ prices: market.state === 'active', news: market.news?.state === 'active' });
  app.get('/api/investments/rewards', async () => ({ data: await rewardsView(db, today(), availability()) }));
  app.get('/api/investments/rewards/summary', async () => ({ data: await rewardsSummary(db, today(), availability()) }));
  app.get('/api/investments/rewards/history', async (req) => ({ data: await pointsHistory(db, validate(historyQuery, req.query)) }));
}
