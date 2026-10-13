import {
  idParamSchema,
  investmentConcentrationSettingsSchema,
  investmentGoalActionSchema,
  investmentGoalSchema,
  investmentRealizedQuerySchema,
  today,
} from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import type { MarketData } from '../market-data/provider';
import * as plan from '../services/investment-planning.service';
import { recordInteraction } from '../services/stock-rewards.service';

/**
 * Investment goals, the realized profit / loss report (with CSV export) and
 * concentration alerts. Signed-in only, in the user's Row Level Security
 * scope — another account's goal, portfolio or alert id is simply not found.
 * None of these routes records a transaction or touches a wallet.
 */
export function investmentPlanningRoutes(app: FastifyInstance, db: Database, market: MarketData) {
  const goals = () => plan.listGoals(db, market, today());

  // Goals
  app.get('/api/investments/goals', async () => ({ data: await goals() }));
  app.post('/api/investments/goals', async (req, reply) => {
    const goalId = await plan.createGoal(db, validate(investmentGoalSchema, req.body));
    return reply.status(201).send({ data: { goalId, goals: await goals() } });
  });
  app.put('/api/investments/goals/:id', async (req) => {
    await plan.updateGoal(db, validate(idParamSchema, req.params).id, validate(investmentGoalSchema, req.body));
    return { data: await goals() };
  });
  app.post('/api/investments/goals/:id/action', async (req) => {
    await plan.goalAction(db, market, validate(idParamSchema, req.params).id, validate(investmentGoalActionSchema, req.body).action, today());
    return { data: await goals() };
  });
  app.delete('/api/investments/goals/:id', async (req, reply) => {
    await plan.deleteGoal(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });

  // Realized profit / loss
  app.get('/api/investments/realized', async (req) => {
    const data = await plan.realizedReport(db, market, today(), validate(investmentRealizedQuerySchema, req.query));
    if (data.rows.length || data.dividends.count) await recordInteraction(db, 'pl_review');
    return { data };
  });
  /** CSV (Excel-compatible, UTF-8 BOM) of exactly the rows and totals the report shows for the same filters. */
  app.get('/api/investments/realized/export.csv', { config: { rateLimit: 'exports' } }, async (req, reply) => {
    const f = validate(investmentRealizedQuerySchema, req.query);
    const csv = await plan.realizedCsv(db, market, today(), f);
    const range = f.from || f.to ? `${f.from ?? 'start'}_${f.to ?? today()}` : `all-${today()}`;
    return reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="realized-profit-loss-${range}.csv"`).send(csv);
  });

  // Concentration
  const concentration = (id: number) => plan.concentrationView(db, market, id, today());
  app.get('/api/investments/portfolios/:id/concentration', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const data = await concentration(id);
    if (data.report.items.length) await recordInteraction(db, 'allocation_review', id);
    return { data };
  });
  app.put('/api/investments/portfolios/:id/concentration-settings', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await plan.setConcentrationSettings(db, id, validate(investmentConcentrationSettingsSchema, req.body));
    return { data: await concentration(id) };
  });
  app.post('/api/investments/concentration-alerts/:id/acknowledge', async (req) => ({
    data: await concentration(await plan.acknowledgeConcentration(db, validate(idParamSchema, req.params).id)),
  }));
}
