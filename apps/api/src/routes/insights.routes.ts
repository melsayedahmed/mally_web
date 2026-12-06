/**
 * Financial intelligence (P5): read-only analyses of the signed-in account's own records, its alert settings and
 * what it dismissed. Every route runs in the user's row-level security scope; none creates, changes or deletes a
 * financial record (a suggested recurring transaction is created only through POST /api/recurring-transactions).
 */
import { alertSettingsUpdateSchema, insightDismissalSchema, insightSpendingQuerySchema, insightSummaryQuerySchema, periodOf, today } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import type { MarketData } from '../market-data/provider';
import * as insights from '../services/insights.service';

export function insightsRoutes(app: FastifyInstance, db: Database, market: MarketData) {
  /** The week or the month so far against the one before, what moved and the highlights. */
  app.get('/api/insights/summary', async (req) => ({ data: await insights.summary(db, validate(insightSummaryQuerySchema, req.query).period, today()) }));

  /** A month's spending by category against the month before, last year and the average; trends, habits and repeats. */
  app.get('/api/insights/spending', async (req) => {
    const { year, month } = validate(insightSpendingQuerySchema, req.query);
    const d = today();
    return { data: await insights.spending(db, year && month ? { year, month } : periodOf(d), d) };
  });

  /** The wallets' money over the next 7, 30 and 90 days, with its assumptions and confidence. */
  app.get('/api/insights/forecast', async () => ({ data: await insights.forecast(db, today()) }));

  /** The health score, its six factors and how each is worked out. */
  app.get('/api/insights/health', async () => ({ data: await insights.health(db, market, today()) }));

  app.get('/api/insights/anomalies', async () => ({ data: await insights.anomalies(db, today()) }));

  app.get('/api/insights/recommendations', async () => ({ data: await insights.recommendations(db, market, today()) }));

  /** Repeating transactions that no recurring rule covers yet (suggestions only). */
  app.get('/api/insights/recurring', async () => ({ data: await insights.recurringCandidates(db, today()) }));

  /** Today's net worth, its parts and its history (today's snapshot is saved on the way). */
  app.get('/api/insights/net-worth', async () => ({ data: await insights.netWorth(db, market, today()) }));

  app.get('/api/insights/alerts', async () => ({ data: await insights.smartAlerts(db, today()) }));
  app.get('/api/insights/alert-settings', async () => ({ data: await insights.getAlertSettings(db) }));
  app.put('/api/insights/alert-settings', async (req) => ({ data: await insights.saveAlertSettings(db, validate(alertSettingsUpdateSchema, req.body)) }));

  /** Hide an alert, anomaly or suggestion by its key (it comes back only when it happens again under a new key). */
  app.post('/api/insights/dismissals', async (req, reply) => {
    await insights.dismiss(db, validate(insightDismissalSchema, req.body).key);
    return reply.status(204).send();
  });
  app.delete('/api/insights/dismissals', async (req, reply) => {
    await insights.undismiss(db, validate(insightDismissalSchema, req.query).key);
    return reply.status(204).send();
  });
}
