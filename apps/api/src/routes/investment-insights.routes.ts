import {
  idParamSchema,
  investmentAnalysisQuerySchema,
  investmentDividendCorrectSchema,
  investmentDividendReceiveSchema,
  investmentDividendSchema,
  investmentDividendUndoSchema,
  investmentDividendUpdateSchema,
  investmentJournalSchema,
  investmentRebalancePlanSchema,
  investmentReinvestmentQuerySchema,
  investmentScenarioSchema,
  marketNewsQuerySchema,
  today,
} from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import type { MarketData } from '../market-data/provider';
import * as ins from '../services/investment-insights.service';

/**
 * Dividends, the decision journal, what-if scenarios, rebalancing targets,
 * performance / risk analysis, reinvestment analysis, headlines and the
 * dashboard widget. Like every financial route: signed-in only, in the
 * user's Row Level Security scope (another account's ids are not found).
 * Nothing here except a confirmed dividend receipt records money.
 */
export function investmentInsightsRoutes(app: FastifyInstance, db: Database, market: MarketData) {
  const dividends = (portfolioId: number) => ins.getDividends(db, portfolioId);
  const journal = (portfolioId: number) => ins.listJournal(db, portfolioId);
  const scenarios = (portfolioId: number) => ins.listScenarios(db, portfolioId);

  app.get('/api/investments/dashboard', async () => ({ data: await ins.dashboard(db, market, today()) }));
  app.get('/api/investments/news', async (req) => ({ data: await ins.getNews(db, market, validate(marketNewsQuerySchema, req.query)) }));
  app.get('/api/investments/benchmarks', async () => ({ data: await ins.benchmarkStatuses(db, market) }));

  // Dividends
  app.get('/api/investments/portfolios/:id/dividends', async (req) => ({ data: await dividends(validate(idParamSchema, req.params).id) }));
  app.post('/api/investments/dividends', async (req, reply) => {
    const r = await ins.createDividend(db, validate(investmentDividendSchema, req.body), today());
    return reply.status(r.created ? 201 : 200).send({ data: { dividendId: r.id, created: r.created, dividends: await dividends(r.portfolioId) } });
  });
  app.put('/api/investments/dividends/:id', async (req) => ({
    data: await dividends(await ins.updateDividend(db, validate(idParamSchema, req.params).id, validate(investmentDividendUpdateSchema, req.body), today())),
  }));
  app.post('/api/investments/dividends/:id/correct', async (req) => ({
    data: await dividends(await ins.correctReceivedDividend(db, validate(idParamSchema, req.params).id, validate(investmentDividendCorrectSchema, req.body), today())),
  }));
  app.post('/api/investments/dividends/:id/receive', async (req) => ({
    data: await dividends(await ins.receiveDividend(db, validate(idParamSchema, req.params).id, validate(investmentDividendReceiveSchema, req.body), today())),
  }));
  app.post('/api/investments/dividends/:id/undo-receipt', async (req) => ({
    data: await dividends(await ins.undoDividendReceipt(db, validate(idParamSchema, req.params).id, validate(investmentDividendUndoSchema, req.body).reason)),
  }));
  app.post('/api/investments/dividends/:id/cancel', async (req) => ({
    data: await dividends(await ins.cancelDividend(db, validate(idParamSchema, req.params).id, validate(investmentDividendUndoSchema, req.body).reason)),
  }));
  app.delete('/api/investments/dividends/:id', async (req) => ({ data: await dividends(await ins.deleteDividend(db, validate(idParamSchema, req.params).id)) }));

  // Journal
  app.get('/api/investments/portfolios/:id/journal', async (req) => ({ data: await journal(validate(idParamSchema, req.params).id) }));
  app.post('/api/investments/portfolios/:id/journal', async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    const entryId = await ins.createJournal(db, id, validate(investmentJournalSchema, req.body));
    return reply.status(201).send({ data: { entryId, journal: await journal(id) } });
  });
  app.put('/api/investments/journal/:id', async (req) => ({
    data: await journal(await ins.updateJournal(db, validate(idParamSchema, req.params).id, validate(investmentJournalSchema, req.body))),
  }));
  app.delete('/api/investments/journal/:id', async (req) => ({ data: await journal(await ins.deleteJournal(db, validate(idParamSchema, req.params).id)) }));

  // What-if scenarios (hypothetical: saved price changes only)
  app.get('/api/investments/portfolios/:id/scenarios', async (req) => ({ data: await scenarios(validate(idParamSchema, req.params).id) }));
  app.post('/api/investments/portfolios/:id/scenarios', async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    const scenarioId = await ins.createScenario(db, id, validate(investmentScenarioSchema, req.body));
    return reply.status(201).send({ data: { scenarioId, scenarios: await scenarios(id) } });
  });
  app.put('/api/investments/scenarios/:id', async (req) => ({
    data: await scenarios(await ins.updateScenario(db, validate(idParamSchema, req.params).id, validate(investmentScenarioSchema, req.body))),
  }));
  app.delete('/api/investments/scenarios/:id', async (req) => ({ data: await scenarios(await ins.deleteScenario(db, validate(idParamSchema, req.params).id)) }));

  // Rebalancing targets (estimates only; nothing is traded)
  app.get('/api/investments/portfolios/:id/rebalance', async (req) => ({ data: await ins.getRebalance(db, market, validate(idParamSchema, req.params).id, today()) }));
  app.put('/api/investments/portfolios/:id/rebalance', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await ins.savePlan(db, id, validate(investmentRebalancePlanSchema, req.body));
    return { data: await ins.getRebalance(db, market, id, today()) };
  });
  app.delete('/api/investments/portfolios/:id/rebalance', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await ins.deletePlan(db, id);
    return { data: await ins.getRebalance(db, market, id, today()) };
  });

  // Analysis
  app.get('/api/investments/portfolios/:id/analysis', async (req) => ({
    data: await ins.performanceAnalysis(db, market, validate(idParamSchema, req.params).id, today(), validate(investmentAnalysisQuerySchema, req.query)),
  }));
  app.get('/api/investments/portfolios/:id/reinvestment', async (req) => ({
    data: await ins.reinvestmentAnalysis(db, market, validate(idParamSchema, req.params).id, today(), validate(investmentReinvestmentQuerySchema, req.query)),
  }));
}
