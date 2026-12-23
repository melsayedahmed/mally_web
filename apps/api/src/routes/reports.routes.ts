import { cachedRead } from '../lib/cached-read';
import { requestToday } from '../lib/clock';
import { currencyViewQuerySchema, isoDate, periodQuerySchema, today, yearQuerySchema } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import { movementsFor } from '../lib/app-compat';
import { type MarketData, NO_MARKET_DATA } from '../market-data/provider';
import { resolveView } from '../services/currency.service';
import * as dashboard from '../services/dashboard.service';
import * as financial from '../services/financial-reports.service';
import * as report from '../services/report.service';
import * as reporting from '../services/reporting.service';
import * as salary from '../services/salary.service';

const ledgerQuery = periodQuerySchema.extend({ walletId: z.coerce.number().int().positive().optional() });

/**
 * Every report takes a currency view: `currency` (one currency's own amounts;
 * default the account's) or `currency` + `rates` (consolidated into it at the
 * rates the user chose: "USD/EGP:48.75").
 */
const periodView = periodQuerySchema.extend(currencyViewQuerySchema.shape);
const yearView = yearQuerySchema.extend(currencyViewQuerySchema.shape);
const financialQuery = periodView.extend({ scope: z.enum(['month', 'year']).default('month') });

const paydayQuery = z.object({ date: isoDate.optional() });

/**
 * How long the dashboard, the monthly report and the salary plan are reused while the account changes nothing
 * (lib/user-cache.ts): any change of its own retires them at once; prices from the market provider show within this.
 */
const ANSWER_TTL_MS = 60_000;

export function reportRoutes(app: FastifyInstance, db: Database, market: MarketData = NO_MARKET_DATA) {
  /** The next salary payment and its plan (deductions, obligations, remaining) — the dashboard summary. */
  app.get('/api/payday', async (req) => {
    const day = requestToday(req, validate(paydayQuery, req.query).date);
    return { data: await cachedRead(req, ANSWER_TTL_MS, () => salary.getPaydaySummary(db, day)) };
  });

  /** Full financial dashboard for the selected month/year (KPIs, comparison, calendar, alerts, investments). */
  app.get('/api/dashboard/overview', async (req) => {
    const { currency, rates, ...period } = validate(periodView, req.query);
    return { data: await cachedRead(req, ANSWER_TTL_MS, async () => dashboard.getDashboardOverview(db, period, today(), market, await resolveView(db, { currency, rates }))) };
  });

  /** Monthly summary for the selected month/year (also used by reports). */
  app.get('/api/dashboard', async (req) => {
    const { currency, rates, ...period } = validate(periodView, req.query);
    return { data: await reporting.getMonthlySummary(db, period, await resolveView(db, { currency, rates })) };
  });

  /** Monthly financial report — derived from the same overview as the dashboard. */
  app.get('/api/reports/monthly', async (req) => {
    const { currency, rates, ...period } = validate(periodView, req.query);
    return { data: await cachedRead(req, ANSWER_TTL_MS, async () => report.getMonthlyReport(db, period, market, await resolveView(db, { currency, rates }))) };
  });
  /** CSV export (Excel-compatible, UTF-8 BOM) of the same report. */
  app.get('/api/reports/monthly/export.csv', async (req, reply) => {
    const { currency, rates, ...period } = validate(periodView, req.query);
    const csv = await report.getMonthlyReportCsv(db, period, market, await resolveView(db, { currency, rates }));
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="monthly-report-${period.year}-${String(period.month).padStart(2, '0')}.csv"`)
      .send(csv);
  });

  app.get('/api/reports/annual', async (req) => {
    const { currency, rates, year } = validate(yearView, req.query);
    return { data: await reporting.getAnnualReport(db, year, await resolveView(db, { currency, rates })) };
  });

  /** Consumption, accrual expenses, cash flow, savings rate and financing costs for the month or the year (read only). */
  app.get('/api/reports/financial', async (req) => {
    const { scope, currency, rates, ...period } = validate(financialQuery, req.query);
    return { data: await financial.getFinancialReportsFor(db, period, scope, await resolveView(db, { currency, rates })) };
  });

  /** Every wallet movement in the selected month (current-month transactions), each in its wallet's own currency. */
  app.get('/api/ledger', async (req) => {
    const { walletId, ...period } = validate(ledgerQuery, req.query);
    return { data: movementsFor(req, await reporting.getPeriodLedger(db, period, walletId)) };
  });
}
