/**
 * Market data entered in bulk (EGX upgrade, phase 1). In the signed-in user's Row Level Security scope like every
 * investment route; nothing here reaches an outside service.
 *
 *   GET  /api/investments/prices/bulk-sheet          what to price: every symbol / asset of your active portfolios
 *   POST /api/investments/prices/bulk[?dryRun=true]   check (and save) many end-of-day prices; all or nothing
 *   POST /api/investments/benchmarks/closes/bulk[?dryRun=true]   the same for index values
 *   GET  /api/investments/assets/:id/adjusted-prices  raw, split-adjusted and total-return series of a stock
 */
import { bulkIndexClosesSchema, bulkPricesSchema, idParamSchema, today } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import type { MarketData } from '../market-data/provider';
import * as decisions from '../services/investment-decisions.service';
import * as data from '../services/market-data.service';

const dryRunQuery = z.object({ dryRun: z.enum(['true', 'false']).optional().transform((v) => v === 'true') });
/** 5,000 rows of OHLCV as JSON. */
const BULK_BODY_LIMIT = 4 * 1024 * 1024;

export function marketDataRoutes(app: FastifyInstance, db: Database, market: MarketData) {
  app.get('/api/investments/prices/bulk-sheet', async () => ({ data: await data.bulkPriceSheet(db, market, today()) }));

  app.post('/api/investments/prices/bulk', { bodyLimit: BULK_BODY_LIMIT }, async (req) => {
    const { dryRun } = validate(dryRunQuery, req.query);
    const input = validate(bulkPricesSchema, req.body);
    const result = await data.bulkSetPrices(db, market, input, today(), dryRun);
    if (!result.dryRun) {
      // Decision checks (targets, stops, exit rules) once per portfolio, after the save; a failure is logged and never undoes it.
      for (const id of result.portfolioIds) {
        await db.transaction((tx) => decisions.monitorDecisions(tx, market, id, today())).catch((err: unknown) => req.log.error({ err }, 'Decision check failed'));
      }
    }
    return { data: result };
  });

  app.post('/api/investments/benchmarks/closes/bulk', { bodyLimit: BULK_BODY_LIMIT }, async (req) => {
    const { dryRun } = validate(dryRunQuery, req.query);
    return { data: await data.bulkSetIndexCloses(db, validate(bulkIndexClosesSchema, req.body), today(), dryRun) };
  });

  app.get('/api/investments/assets/:id/adjusted-prices', async (req) => ({
    data: await data.assetAdjustedSeries(db, market, validate(idParamSchema, req.params).id, today()),
  }));
}
