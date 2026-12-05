import {
  idParamSchema,
  investmentAlertEnabledSchema,
  investmentAlertSchema,
  investmentAlertUpdateSchema,
  investmentAssetSchema,
  investmentConcentrationSchema,
  investmentCorrectSchema,
  investmentFeeCategorySchema,
  investmentPerformanceSettingsSchema,
  investmentFundingModeSchema,
  investmentPortfolioCreateSchema,
  investmentPortfolioStatusSchema,
  investmentPortfolioUpdateSchema,
  investmentPriceSchema,
  investmentReverseSchema,
  investmentTransactionNotesSchema,
  dividendStockSchema,
  investmentSettlementDaysSchema,
  investmentTransactionSchema,
  investmentValuationModeSchema,
  investmentValuationSchema,
  marketSecuritySearchSchema,
  today,
  pageQuerySchema,
} from '@pfm/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { commitNow } from '../lib/early-commit';
import { validate } from '../lib/validate';
import type { MarketData } from '../market-data/provider';
import * as inv from '../services/investments.service';
import { answerSavedPrice } from '../services/price-write-followup.service';
import { recordInteraction } from '../services/stock-rewards.service';
import { pendingOrderRoutes } from './pending-orders.routes';

/**
 * EGX stock portfolios. Everything runs in the signed-in user's Row Level
 * Security scope: the user comes from the session only, and another
 * account's portfolio, holding, price, valuation or wallet id is simply not
 * found. Writes answer with the portfolio's fresh detail.
 */
const portfolioPricesQuery = pageQuerySchema.extend({ assetId: z.coerce.number().int().positive().optional() });

export function investmentRoutes(app: FastifyInstance, db: Database, market: MarketData) {
  const detail = (id: number) => inv.getPortfolioDetail(db, market, id, today());
  // Pending orders (records only; checked for 'near your target' with the price alerts).
  pendingOrderRoutes(app, db, market);

  app.get('/api/investments', async () => ({ data: await inv.getOverview(db, market, today()) }));
  app.get('/api/investments/market', async () => ({ data: await inv.marketStatus(db, market) }));
  app.get('/api/investments/securities', async (req) => ({ data: await inv.searchSecurities(db, market, validate(marketSecuritySearchSchema, req.query).q) }));

  app.post('/api/investments/portfolios', async (req, reply) => {
    const { id, created } = await inv.createPortfolio(db, validate(investmentPortfolioCreateSchema, req.body), today());
    return reply.status(created ? 201 : 200).send({ data: await detail(id) });
  });
  app.get('/api/investments/portfolios/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const data = await detail(id);
    if (data.holdings.some((h) => h.open)) await recordInteraction(db, 'holdings_review', id);
    return { data };
  });
  app.put('/api/investments/portfolios/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await inv.updatePortfolio(db, id, validate(investmentPortfolioUpdateSchema, req.body));
    return { data: await detail(id) };
  });
  app.post('/api/investments/portfolios/:id/funding-mode', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await inv.setFundingMode(db, id, validate(investmentFundingModeSchema, req.body).fundingMode);
    return { data: await detail(id) };
  });
  app.post('/api/investments/portfolios/:id/valuation-mode', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await inv.setValuationMode(db, id, validate(investmentValuationModeSchema, req.body).valuationMode);
    return { data: await detail(id) };
  });
  app.post('/api/investments/portfolios/:id/settlement-days', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await inv.setSettlementDays(db, id, validate(investmentSettlementDaysSchema, req.body).settlementDays);
    return { data: await detail(id) };
  });
  app.post('/api/investments/portfolios/:id/performance-settings', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await inv.setPerformanceMinStart(db, id, validate(investmentPerformanceSettingsSchema, req.body).minStart);
    return { data: await detail(id) };
  });
  app.post('/api/investments/portfolios/:id/status', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await inv.setStatus(db, id, validate(investmentPortfolioStatusSchema, req.body).status);
    return { data: await detail(id) };
  });
  app.delete('/api/investments/portfolios/:id', async (req, reply) => {
    await inv.deletePortfolio(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });

  app.post('/api/investments/portfolios/:id/assets', async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    const assetId = await inv.addAsset(db, market, id, validate(investmentAssetSchema, req.body));
    return reply.status(201).send({ data: { assetId, portfolio: await detail(id) } });
  });
  app.put('/api/investments/assets/:id', async (req) => {
    const portfolioId = await inv.updateAsset(db, market, validate(idParamSchema, req.params).id, validate(investmentAssetSchema, req.body));
    return { data: await detail(portfolioId) };
  });
  app.delete('/api/investments/assets/:id', async (req) => ({ data: await detail(await inv.deleteAsset(db, validate(idParamSchema, req.params).id)) }));

  app.post('/api/investments/portfolios/:id/transactions', async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    const result = await inv.recordTransaction(db, id, validate(investmentTransactionSchema, req.body), today());
    return reply.status(result.created ? 201 : 200).send({ data: { transactionId: result.id, created: result.created, portfolio: await detail(id) } });
  });
  app.post('/api/investments/transactions/:id/reverse', async (req) => {
    const portfolioId = await inv.reverseTransaction(db, validate(idParamSchema, req.params).id, validate(investmentReverseSchema, req.body).reason);
    return { data: await detail(portfolioId) };
  });
  app.post('/api/investments/transactions/:id/correct', async (req, reply) => {
    const body = validate(investmentCorrectSchema, req.body);
    const result = await inv.correctTransaction(db, validate(idParamSchema, req.params).id, body.reason, body.transaction, today());
    return reply.status(result.created ? 201 : 200).send({ data: { transactionId: result.id, portfolio: await detail(result.portfolioId) } });
  });
  app.put('/api/investments/transactions/:id/stock', async (req) => ({
    data: await detail(await inv.assignDividendStock(db, validate(idParamSchema, req.params).id, validate(dividendStockSchema, req.body).assetId)),
  }));
  app.put('/api/investments/transactions/:id/notes', async (req) => ({
    data: await detail(await inv.updateTransactionNotes(db, validate(idParamSchema, req.params).id, validate(investmentTransactionNotesSchema, req.body).notes)),
  }));
  /** What a stand-alone fee was for (platform subscription, settlement, bank, custody, other; null = not classified). */
  app.put('/api/investments/transactions/:id/fee-category', async (req) => ({
    data: await detail(await inv.updateFeeCategory(db, validate(idParamSchema, req.params).id, validate(investmentFeeCategorySchema, req.body).feeCategory)),
  }));
  app.get('/api/investments/transactions/:id/history', async (req) => ({ data: await inv.history(db, 'investment_transactions', validate(idParamSchema, req.params).id) }));

  // A price write is committed on its own (the portfolio is locked only for the write). Then, in a
  // transaction of its own, the portfolio's decisions are re-evaluated (notifying only real changes) and its
  // figures are returned, computed once for both — one follow-up per portfolio at a time, shared by the writes
  // waiting for it. The answer always says the price is saved; a failed follow-up says so (followUp) and can
  // be run again alone (POST …/follow-up) without saving the price twice.
  const afterPriceWrite = async (req: FastifyRequest, portfolioId: number, check: boolean) => {
    await commitNow(req);
    return answerSavedPrice(req, db, market, portfolioId, check);
  };
  app.put('/api/investments/assets/:id/price', async (req) =>
    afterPriceWrite(req, await inv.setPrice(db, market, validate(idParamSchema, req.params).id, validate(investmentPriceSchema, req.body), today()), true),
  );
  app.put('/api/investments/prices/:id', async (req) =>
    afterPriceWrite(req, await inv.updatePrice(db, market, validate(idParamSchema, req.params).id, validate(investmentPriceSchema, req.body), today()), true),
  );
  app.delete('/api/investments/prices/:id', async (req) => afterPriceWrite(req, await inv.deletePrice(db, validate(idParamSchema, req.params).id), false));
  // The follow-up alone (after a saved price whose follow-up failed): the decision check and the figures. No price is written.
  app.post('/api/investments/portfolios/:id/follow-up', async (req) => {
    const id = (await inv.requirePortfolio(db, validate(idParamSchema, req.params).id)).id;
    return afterPriceWrite(req, id, true);
  });
  // The recorded prices, page by page (the detail carries only each stock's latest).
  app.get('/api/investments/portfolios/:id/prices', async (req) => ({
    data: await inv.portfolioPrices(db, validate(idParamSchema, req.params).id, validate(portfolioPricesQuery, req.query)),
  }));
  app.get('/api/investments/prices/:id/history', async (req) => ({ data: await inv.history(db, 'investment_prices', validate(idParamSchema, req.params).id) }));

  app.put('/api/investments/portfolios/:id/valuations', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await inv.setValuation(db, id, validate(investmentValuationSchema, req.body), today());
    return { data: await detail(id) };
  });
  app.put('/api/investments/valuations/:id', async (req) => ({
    data: await detail(await inv.updateValuation(db, validate(idParamSchema, req.params).id, validate(investmentValuationSchema, req.body), today())),
  }));
  app.delete('/api/investments/valuations/:id', async (req) => ({ data: await detail(await inv.deleteValuation(db, validate(idParamSchema, req.params).id)) }));
  app.get('/api/investments/valuations/:id/history', async (req) => ({ data: await inv.history(db, 'investment_valuations', validate(idParamSchema, req.params).id) }));

  // Charts and concentration
  app.get('/api/investments/assets/:id/price-history', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const data = await inv.priceHistory(db, market, id, today());
    if (data.points.length) await recordInteraction(db, 'price_chart', id);
    return { data };
  });
  app.post('/api/investments/portfolios/:id/concentration-limit', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await inv.setConcentrationLimit(db, id, validate(investmentConcentrationSchema, req.body).limit);
    return { data: await detail(id) };
  });

  // Price alerts (in-app; checked when a new price is recorded — not real time)
  const alertQuery = z.object({ portfolioId: z.coerce.number().int().positive().optional() });
  const alerts = async (portfolioId: number | null | undefined) => inv.listAlerts(db, market, today(), portfolioId ? { portfolioId } : {});
  app.get('/api/investments/alerts', async (req) => ({ data: await alerts(validate(alertQuery, req.query).portfolioId) }));
  app.post('/api/investments/alerts', async (req, reply) => {
    const id = await inv.createAlert(db, validate(investmentAlertSchema, req.body));
    return reply.status(201).send({ data: { alertId: id, alerts: await alerts(null) } });
  });
  app.put('/api/investments/alerts/:id', async (req) => {
    await inv.updateAlert(db, validate(idParamSchema, req.params).id, validate(investmentAlertUpdateSchema, req.body));
    return { data: await alerts(null) };
  });
  app.post('/api/investments/alerts/:id/enabled', async (req) => {
    await inv.setAlertEnabled(db, validate(idParamSchema, req.params).id, validate(investmentAlertEnabledSchema, req.body).enabled);
    return { data: await alerts(null) };
  });
  app.delete('/api/investments/alerts/:id', async (req, reply) => {
    await inv.deleteAlert(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });
}
