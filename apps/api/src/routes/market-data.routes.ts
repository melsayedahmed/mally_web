/**
 * Market data entered in bulk (EGX upgrade, phase 1). In the signed-in user's Row Level Security scope like every
 * investment route; nothing here reaches an outside service.
 *
 *   GET  /api/investments/prices/bulk-sheet          what to price: every symbol / asset of your active portfolios
 *   POST /api/investments/prices/bulk[?dryRun=true]   check (and save) many end-of-day prices; all or nothing
 *   POST /api/investments/benchmarks/closes/bulk[?dryRun=true]   the same for index values (a row with a time is a reading during that session)
 *   GET  /api/investments/indices/:id/intraday?days=   an index's readings and day values by session
 *   DELETE /api/investments/indices/:id/readings/:date   remove an index's readings of one day
 *   GET  /api/investments/assets/:id/adjusted-prices  raw, split-adjusted and total-return series of a stock
 *   GET  /api/investments/portfolios/:id/performance-report?period=|from=&to=   returns, benchmarks, contributions, costs
 *   GET  /api/investments/reference-rates             treasury bills, certificates, inflation, CPI (yours) and USD rates
 *   POST /api/investments/reference-rates             save values (all or nothing)
 *   DELETE /api/investments/reference-rates/:series/:date
 */
import * as reports from '../services/investment-reports.service';
import { planState } from '../services/billing.service';
import { watchlist } from '../services/watchlist.service';
import { INTRADAY_MAX_DAYS, type MonthlyReportResponse, marketIndexDayParamSchema, marketIndexParamSchema, tradeReviewSchema, addDays, bulkIndexClosesSchema, bulkPricesSchema, calendarEventSchema, fundamentalsSchema, idParamSchema, isoDate, referenceRatesSchema, referenceSeriesIdSchema, today } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { commitNow } from '../lib/early-commit';
import { validate } from '../lib/validate';
import { checkAndDetail } from '../services/price-write-followup.service';
import type { MarketData } from '../market-data/provider';
import * as data from '../services/market-data.service';
import { autoIndices } from '../repositories/stock-auto-prices.repo';
import { marketToday } from '../services/market-today.service';
import * as perf from '../services/performance-report.service';
import * as intelligence from '../services/investment-intelligence.service';
import * as fundamentals from '../services/fundamentals.service';
import * as journal from '../services/trading-journal.service';

const dryRunQuery = z.object({ dryRun: z.enum(['true', 'false']).optional().transform((v) => v === 'true') });
const reportQuery = z
  .object({ period: z.enum(perf.REPORT_PERIODS).optional(), from: isoDate.optional(), to: isoDate.optional() })
  .refine((v) => !v.from || !v.to || v.from < v.to, { error: 'بداية الفترة قبل نهايتها', path: ['from'] });
const referenceDayParams = z.object({ series: referenceSeriesIdSchema, date: isoDate });
const calendarQuery = z.object({ from: isoDate.optional(), to: isoDate.optional() });
const yearQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() });
const monthQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, { error: 'الشهر بصيغة YYYY-MM' }).optional() });
/** 5,000 rows of OHLCV as JSON. */
const BULK_BODY_LIMIT = 6 * 1024 * 1024;
const intradayQuery = z.object({ days: z.coerce.number().int().min(1).max(INTRADAY_MAX_DAYS).default(INTRADAY_MAX_DAYS) });

export function marketDataRoutes(app: FastifyInstance, db: Database, market: MarketData) {
  app.get('/api/investments/watchlist', async () => ({ data: await watchlist(db, market, today()) }));
  app.get('/api/investments/annual-report', async (req) => ({ data: await reports.annualReport(db, market, validate(yearQuery, req.query).year ?? Number(today().slice(0, 4)), today()) }));
  // The monthly report is a Pro feature: a free account sees the month's headline return only.
  app.get('/api/investments/portfolios/:id/monthly-report', async (req): Promise<{ data: MonthlyReportResponse }> => {
    const { id } = validate(idParamSchema, req.params);
    const month = validate(monthQuery, req.query).month ?? reports.lastCompleteMonth(today());
    const r = await reports.monthlyReport(db, market, id, month, today());
    if ((await planState(db, req.auth!.userId)).pro) return { data: { ...r, locked: false } };
    return { data: { locked: true, portfolioId: r.portfolioId, portfolioName: r.portfolioName, month: r.month, twr: r.twr } };
  });
  app.get('/api/investments/prices/bulk-sheet', async () => ({ data: await data.bulkPriceSheet(db, market, today()) }));

  app.post('/api/investments/prices/bulk', { bodyLimit: BULK_BODY_LIMIT }, async (req) => {
    const { dryRun } = validate(dryRunQuery, req.query);
    const input = validate(bulkPricesSchema, req.body);
    const result = await data.bulkSetPrices(db, market, input, today(), dryRun);
    if (!result.dryRun) {
      // The save is committed on its own (its portfolios are locked for the write only). Then the decision
      // checks (targets, stops, exit rules), once per portfolio, each in a transaction of its own under that
      // portfolio's lock. A failure never undoes the save: the answer names those portfolios (followUp),
      // whose follow-up can be run again alone.
      await commitNow(req);
      const failed: number[] = [];
      for (const id of result.portfolioIds) {
        // Shared with the single updates of the same portfolio waiting for theirs (the figures go unused here).
        const outcome = await checkAndDetail(req, db, market, id).catch((err: unknown) => (req.log.error({ err }, 'Price follow-up failed'), null));
        if (!outcome || outcome.decisionCheck === 'failed') failed.push(id);
      }
      return { data: { ...result, followUp: { status: failed.length ? 'failed' : 'done', failedPortfolios: failed, retry: failed.length ? '/api/investments/portfolios/:id/follow-up' : null } } };
    }
    return { data: result };
  });

  app.post('/api/investments/benchmarks/closes/bulk', { bodyLimit: BULK_BODY_LIMIT }, async (req) => {
    const { dryRun } = validate(dryRunQuery, req.query);
    return { data: await data.bulkSetIndexCloses(db, validate(bulkIndexClosesSchema, req.body), today(), dryRun) };
  });

  app.get('/api/investments/assets/:id/technical', async (req) => ({ data: await intelligence.technicalChart(db, market, validate(idParamSchema, req.params).id, today()) }));

  /** Hourly readings and closes by session, the last ?days= calendar days (default and at most 92, Cairo times). */
  /** An index's readings during sessions and its day values, by session (the day replay of the index chart). */
  /** Every listed stock and the automatic indices: the latest price, the close before it and the change (the market page). */
  app.get('/api/investments/market-today', async () => ({ data: await marketToday(db) }));
  /** The indices whose values arrive automatically now: their values are shown, not typed (from `since` on). */
  app.get('/api/investments/indices/auto', async () => ({ data: [...(await autoIndices(db))].map(([id, info]) => ({ id, ...info })) }));
  app.get('/api/investments/indices/:id/intraday', async (req) => ({
    data: await data.indexIntraday(db, market, validate(marketIndexParamSchema, req.params).id, today(), validate(intradayQuery, req.query).days),
  }));
  /** Remove an index's readings of one day; its day value stays. */
  app.delete('/api/investments/indices/:id/readings/:date', async (req) => {
    const { id, date } = validate(marketIndexDayParamSchema, req.params);
    return { data: await data.removeIndexDayReadings(db, id, date) };
  });
  app.get('/api/investments/assets/:id/intraday', async (req) => ({
    data: await data.assetIntraday(db, validate(idParamSchema, req.params).id, today(), validate(intradayQuery, req.query).days),
  }));

  app.get('/api/investments/assets/:id/adjusted-prices', async (req) => ({
    data: await data.assetAdjustedSeries(db, market, validate(idParamSchema, req.params).id, today()),
  }));

  app.get('/api/investments/portfolios/:id/performance-report', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const q = validate(reportQuery, req.query);
    return { data: await perf.performanceReport(db, market, id, today(), q) };
  });

  // Phase 6: trading-journal statistics and your classification of a trade.
  app.get('/api/investments/portfolios/:id/trading-journal', async (req) => ({ data: await journal.tradingJournal(db, market, validate(idParamSchema, req.params).id, today()) }));
  app.put('/api/investments/transactions/:id/review', async (req) => {
    await journal.saveTradeReview(db, validate(idParamSchema, req.params).id, validate(tradeReviewSchema, req.body));
    return { data: { saved: true } };
  });

  // Phase 5: fundamentals and the calendar.
  app.get('/api/investments/assets/:id/fundamentals', async (req) => ({ data: await fundamentals.assetFundamentals(db, market, validate(idParamSchema, req.params).id, today()) }));
  app.post('/api/investments/fundamentals', async (req) => ({ data: await fundamentals.saveFundamentals(db, validate(fundamentalsSchema, req.body), today()) }));
  app.delete('/api/investments/fundamentals/:id', async (req) => {
    await fundamentals.deleteFundamentals(db, validate(idParamSchema, req.params).id);
    return { data: { removed: true } };
  });
  app.get('/api/investments/calendar', async (req) => {
    const q = validate(calendarQuery, req.query);
    const from = q.from ?? addDays(today(), -30);
    return { data: await fundamentals.calendar(db, from, q.to ?? addDays(from, 150)) };
  });
  app.post('/api/investments/calendar/events', async (req, reply) => reply.status(201).send({ data: { id: await fundamentals.saveCalendarEvent(db, validate(calendarEventSchema, req.body)) } }));
  app.put('/api/investments/calendar/events/:id', async (req) => ({ data: { id: await fundamentals.saveCalendarEvent(db, validate(calendarEventSchema, req.body), validate(idParamSchema, req.params).id) } }));
  app.delete('/api/investments/calendar/events/:id', async (req) => {
    await fundamentals.deleteCalendarEvent(db, validate(idParamSchema, req.params).id);
    return { data: { removed: true } };
  });

  app.get('/api/investments/reference-rates', async () => ({ data: await perf.referenceSeries(db) }));
  app.post('/api/investments/reference-rates', { bodyLimit: BULK_BODY_LIMIT }, async (req) => ({
    data: await perf.saveReferenceRates(db, validate(referenceRatesSchema, req.body), today()),
  }));
  app.delete('/api/investments/reference-rates/:series/:date', async (req) => {
    const { series, date } = validate(referenceDayParams, req.params);
    await perf.removeReferenceRate(db, series, date);
    return { data: { removed: true } };
  });
}
