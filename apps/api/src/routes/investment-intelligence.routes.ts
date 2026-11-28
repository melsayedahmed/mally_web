import { ITEM_KEY, exitRulesSchema, idParamSchema, investmentProposalQuerySchema, marketIntelQuerySchema, today } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { validate } from '../lib/validate';
import type { MarketData } from '../market-data/provider';
import * as decisions from '../services/investment-decisions.service';
import * as intelligence from '../services/investment-intelligence.service';
import { withComputedMemo } from '../services/investments.service';

/**
 * Investment Intelligence: signed-in only, in the user's Row Level Security
 * scope. Every route only reads. They record no stock interaction on purpose:
 * opening an analysis earns no XP until a reward rule is defined for it.
 */
export function investmentIntelligenceRoutes(app: FastifyInstance, db: Database, market: MarketData) {
  app.get('/api/investments/intelligence', async () => ({ data: await intelligence.commandCenter(db, market, today()) }));
  app.get('/api/investments/portfolios/:id/intelligence', async (req) => ({
    // Read-only: its parts share one computation of the portfolio.
    data: await withComputedMemo(() => intelligence.portfolioIntelligence(db, market, validate(idParamSchema, req.params).id, today())),
  }));
  // Market scanner: computed on request from recorded prices; it records nothing and earns nothing.
  app.get('/api/investments/intelligence/scanner', async () => ({ data: await intelligence.scanner(db, market, today()) }));
  app.get('/api/investments/assets/:id/intelligence/signals', async (req) => ({
    data: await intelligence.signalDetail(db, market, validate(idParamSchema, req.params).id, today()),
  }));
  // Market Intelligence & News: read-only; no stock interaction, notification or XP.
  app.get('/api/investments/intelligence/news', async (req) => {
    const { q } = validate(marketIntelQuerySchema, req.query);
    return { data: await intelligence.marketIntel(db, market, today(), new Date(), { search: q }) };
  });
  app.get('/api/investments/intelligence/news/:key', async (req) => {
    const key = String((req.params as { key?: unknown }).key ?? '');
    if (!ITEM_KEY.test(key)) throw new NotFoundError('الخبر غير موجود');
    return { data: await intelligence.marketIntelDetail(db, market, key, today()) };
  });
  // Risk & Exit Manager: read-only; planning happens in the page and is never stored. No XP.
  app.get('/api/investments/portfolios/:id/intelligence/risk', async (req) => ({
    data: await withComputedMemo(() => intelligence.riskReport(db, market, validate(idParamSchema, req.params).id, today())),
  }));
  // Decision Intelligence: read-only report; saving your exit rules changes only those rules (never a trade). No XP.
  app.get('/api/investments/portfolios/:id/intelligence/decisions', async (req) => ({
    data: await withComputedMemo(() => decisions.decisionReport(db, market, validate(idParamSchema, req.params).id, today())),
  }));
  app.put('/api/investments/portfolios/:id/exit-rules', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await decisions.setExitRules(db, id, validate(exitRulesSchema, req.body));
    return { data: await decisions.decisionReport(db, market, id, today()) };
  });
  app.get('/api/investments/assets/:id/intelligence', async (req) => ({
    data: await intelligence.stockAnalysis(db, market, validate(idParamSchema, req.params).id, today()),
  }));
  // A GET: asking "what if" changes nothing, so it needs no request id and cannot be retried into a record.
  app.get('/api/investments/portfolios/:id/intelligence/proposal', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const { assetId, name, quantity, price, fees } = validate(investmentProposalQuerySchema, req.query);
    return { data: await intelligence.proposal(db, market, id, { assetId: assetId ?? null, name: name ?? null, quantity, price, fees }, today()) };
  });
}
