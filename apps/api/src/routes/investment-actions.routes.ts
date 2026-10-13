import {
  corporateActionAllocationSchema,
  corporateActionCreateSchema,
  corporateActionQuerySchema,
  corporateActionReasonSchema,
  corporateActionSchema,
  idParamSchema,
  isoDate,
  rightsExerciseSchema,
  today,
} from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import type { MarketData } from '../market-data/provider';
import * as act from '../services/investment-actions.service';
import { recordInteraction } from '../services/stock-rewards.service';

/**
 * Corporate actions (bonus shares, splits, rights, spin-offs) and the unified
 * history with cash dividends. Signed-in only, in the user's Row Level
 * Security scope: another account's portfolio, stock or action id is simply
 * not found (administrators get no special access here). Writes answer with
 * the action's fresh detail.
 */
export function investmentActionRoutes(app: FastifyInstance, db: Database, market: MarketData) {
  const detail = (id: number) => act.actionDetail(db, market, id, today());

  app.get('/api/investments/corporate-actions', async (req) => ({ data: await act.listCorporateActions(db, market, today(), validate(corporateActionQuerySchema, req.query)) }));
  app.get('/api/investments/corporate-actions/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const data = await detail(id);
    await recordInteraction(db, 'corporate_action_review', id);
    return { data };
  });
  app.post('/api/investments/corporate-actions/preview', async (req) => {
    const { exceptId } = validate(z.object({ exceptId: z.coerce.number().int().positive().optional() }), req.query);
    return { data: await act.previewAction(db, market, validate(z.object({ action: corporateActionSchema }), req.body).action, today(), exceptId) };
  });
  app.post('/api/investments/corporate-actions', async (req, reply) => {
    const body = validate(corporateActionCreateSchema, req.body);
    const r = await act.createAction(db, body.action, body.apply, today());
    return reply.status(r.created ? 201 : 200).send({ data: { actionId: r.id, created: r.created, action: await detail(r.id) } });
  });
  app.put('/api/investments/corporate-actions/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await act.updateAction(db, id, validate(z.object({ action: corporateActionSchema }), req.body).action, today());
    return { data: await detail(id) };
  });
  app.post('/api/investments/corporate-actions/:id/apply', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await act.applyAction(db, id, today());
    return { data: await detail(id) };
  });
  app.post('/api/investments/corporate-actions/:id/unapply', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await act.unapplyAction(db, id);
    return { data: await detail(id) };
  });
  app.post('/api/investments/corporate-actions/:id/cancel', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await act.cancelAction(db, id, validate(corporateActionReasonSchema, req.body).reason);
    return { data: await detail(id) };
  });
  app.post('/api/investments/corporate-actions/:id/allocation', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await act.setAllocation(db, id, validate(corporateActionAllocationSchema, req.body).allocationPercent);
    return { data: await detail(id) };
  });
  app.post('/api/investments/corporate-actions/:id/exercise', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await act.exerciseRights(db, id, validate(rightsExerciseSchema, req.body), today());
    return { data: await detail(id) };
  });
  app.post('/api/investments/corporate-actions/:id/undo-exercise', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await act.undoExercise(db, id, validate(corporateActionReasonSchema, req.body).reason);
    return { data: await detail(id) };
  });
  /** Shares held at the end of a date (transactions and applied actions) — to fill in eligible shares. */
  app.get('/api/investments/assets/:id/held', async (req) => {
    const { date } = validate(z.object({ date: isoDate }), req.query);
    return { data: await act.heldOnDate(db, validate(idParamSchema, req.params).id, date) };
  });
}
