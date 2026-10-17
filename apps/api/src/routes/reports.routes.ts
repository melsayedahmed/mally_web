import { isoDate, periodQuerySchema, today, yearQuerySchema } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import { type MarketData, NO_MARKET_DATA } from '../market-data/provider';
import * as dashboard from '../services/dashboard.service';
import * as report from '../services/report.service';
import * as reporting from '../services/reporting.service';
import * as salary from '../services/salary.service';

const ledgerQuery = periodQuerySchema.extend({ walletId: z.coerce.number().int().positive().optional() });

const paydayQuery = z.object({ date: isoDate.optional() });

export function reportRoutes(app: FastifyInstance, db: Database, market: MarketData = NO_MARKET_DATA) {
  /** The next salary payment and its plan (deductions, obligations, remaining) — the dashboard summary. */
  app.get('/api/payday', async (req) => ({
    data: await salary.getPaydaySummary(db, validate(paydayQuery, req.query).date ?? today()),
  }));

  /** Full financial dashboard for the selected month/year (KPIs, comparison, calendar, alerts, investments). */
  app.get('/api/dashboard/overview', async (req) => ({
    data: await dashboard.getDashboardOverview(db, validate(periodQuerySchema, req.query), today(), market),
  }));

  /** Monthly summary for the selected month/year (also used by reports). */
  app.get('/api/dashboard', async (req) => ({
    data: await reporting.getMonthlySummary(db, validate(periodQuerySchema, req.query)),
  }));

  /** Monthly financial report — derived from the same overview as the dashboard. */
  app.get('/api/reports/monthly', async (req) => ({
    data: await report.getMonthlyReport(db, validate(periodQuerySchema, req.query), market),
  }));
  /** CSV export (Excel-compatible, UTF-8 BOM) of the same report. */
  app.get('/api/reports/monthly/export.csv', async (req, reply) => {
    const period = validate(periodQuerySchema, req.query);
    const csv = await report.getMonthlyReportCsv(db, period, market);
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="monthly-report-${period.year}-${String(period.month).padStart(2, '0')}.csv"`)
      .send(csv);
  });

  app.get('/api/reports/annual', async (req) => ({
    data: await reporting.getAnnualReport(db, validate(yearQuerySchema, req.query).year),
  }));

  /** Every wallet movement in the selected month (current-month transactions). */
  app.get('/api/ledger', async (req) => {
    const { walletId, ...period } = validate(ledgerQuery, req.query);
    return { data: await reporting.getPeriodLedger(db, period, walletId) };
  });
}
