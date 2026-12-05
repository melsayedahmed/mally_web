import {
  FinancialRuleError,
  calendarQuerySchema,
  idParamSchema,
  lifeEntrySchema,
  lifeEntryUpdateSchema,
  lifeItemOrderSchema,
  lifeEventActionSchema,
  lifeEventCreateSchema,
  lifeEventUpdateSchema,
  lifeItemSchema,
  lifePlanSchema,
  TASK_LINK_TYPES,
  currentTime,
  taskCreateSchema,
  taskListQuerySchema,
  taskUpdateSchema,
  today,
} from '@pfm/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import { type MarketData, NO_MARKET_DATA } from '../market-data/provider';
import { planState } from '../services/billing.service';
import { getCalendar } from '../services/calendar.service';
import * as life from '../services/life-events.service';
import * as tasks from '../services/tasks.service';

const positiveId = z.coerce.number().int().positive();
const itemParams = z.object({ id: positiveId, itemId: positiveId });
const planParams = z.object({ id: positiveId, planId: positiveId });
const entryParams = z.object({ id: positiveId, entryId: positiveId });

export const LIFE_EVENTS_PRO_REQUIRED = 'مخطط المناسبات الكبرى متاح لمشتركي Pro فقط. اشترك في Pro من صفحة «الاشتراك» — ما خططته يبقى محفوظاً كما هو.';

/**
 * The financial calendar and the Life Events Planner (Financial Lab): the
 * signed-in user's own (each request runs as that user). The planner is Pro:
 * every one of its routes checks the plan on the server, reads included — an
 * account whose Pro ended keeps its plans untouched until it renews.
 *
 * The retired savings goals (/api/goals) have no routes: their rows stay in
 * the database as they are, unreachable from the app.
 */
export function planningRoutes(app: FastifyInstance, db: Database, market: MarketData = NO_MARKET_DATA) {
  const isPro = async (req: FastifyRequest) => (await planState(db, req.auth!.userId)).pro;
  const requirePro = async (req: FastifyRequest) => {
    if (!(await isPro(req))) throw new FinancialRuleError('PLAN_LIMIT', LIFE_EVENTS_PRO_REQUIRED, { feature: 'life_events' });
  };

  /** Every dated money event between two dates, with filters and per-currency totals (read only). */
  app.get('/api/calendar', async (req) => ({ data: await getCalendar(db, validate(calendarQuerySchema, req.query), today(), { lifeEvents: await isPro(req) }) }));

  /**
   * Calendar tasks (calls, meetings, follow-ups, personal tasks…): the account's own, for every plan. Dates and
   * times are the application timezone's ("today" and "now" are read here, never from the client).
   */
  app.get('/api/tasks', async (req) => ({ data: await tasks.listTasks(db, validate(taskListQuerySchema, req.query).view, today(), currentTime()) }));
  app.get('/api/tasks/link-options', async (req) => ({ data: await tasks.linkOptions(db, validate(z.object({ type: z.enum(TASK_LINK_TYPES) }), req.query).type) }));
  app.get('/api/tasks/:id', async (req) => ({ data: await tasks.getTask(db, validate(idParamSchema, req.params).id, today(), currentTime()) }));
  app.post('/api/tasks', async (req, reply) => reply.status(201).send({ data: await tasks.createTask(db, validate(taskCreateSchema, req.body), today(), currentTime()) }));
  app.patch('/api/tasks/:id', async (req) => ({ data: await tasks.updateTask(db, validate(idParamSchema, req.params).id, validate(taskUpdateSchema, req.body), today(), currentTime()) }));
  app.post('/api/tasks/:id/complete', async (req) => ({ data: await tasks.closeTask(db, validate(idParamSchema, req.params).id, 'completed', today(), currentTime()) }));
  app.post('/api/tasks/:id/cancel', async (req) => ({ data: await tasks.closeTask(db, validate(idParamSchema, req.params).id, 'cancelled', today(), currentTime()) }));
  app.post('/api/tasks/:id/reopen', async (req) => ({ data: await tasks.reopenTask(db, validate(idParamSchema, req.params).id, today(), currentTime()) }));
  app.delete('/api/tasks/:id', async (req, reply) => {
    await tasks.deleteTask(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });

  app.get('/api/life-events', async (req) => {
    await requirePro(req);
    return { data: await life.overview(db, today(), market) };
  });
  app.get('/api/life-events/:id', async (req) => {
    await requirePro(req);
    return { data: await life.getEvent(db, validate(idParamSchema, req.params).id, today()) };
  });
  app.post('/api/life-events', async (req, reply) => {
    await requirePro(req);
    return reply.status(201).send({ data: await life.createEvent(db, validate(lifeEventCreateSchema, req.body), today()) });
  });
  app.put('/api/life-events/:id', async (req) => {
    await requirePro(req);
    return { data: await life.updateEvent(db, validate(idParamSchema, req.params).id, validate(lifeEventUpdateSchema, req.body), today()) };
  });
  /** Pause, resume, complete, cancel or reopen. */
  app.post('/api/life-events/:id/status', async (req) => {
    await requirePro(req);
    return { data: await life.setEventStatus(db, validate(idParamSchema, req.params).id, validate(lifeEventActionSchema, req.body).action, today()) };
  });
  /** Only an event with no recorded entries. */
  app.delete('/api/life-events/:id', async (req, reply) => {
    await requirePro(req);
    await life.deleteEvent(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });

  /** The user's own order of the items (positions only). */
  app.put('/api/life-events/:id/items/order', async (req) => {
    await requirePro(req);
    return { data: await life.reorderItems(db, validate(idParamSchema, req.params).id, validate(lifeItemOrderSchema, req.body), today()) };
  });
  app.post('/api/life-events/:id/items', async (req, reply) => {
    await requirePro(req);
    return reply.status(201).send({ data: await life.addItem(db, validate(idParamSchema, req.params).id, validate(lifeItemSchema, req.body), today()) });
  });
  app.put('/api/life-events/:id/items/:itemId', async (req) => {
    await requirePro(req);
    const { id, itemId } = validate(itemParams, req.params);
    return { data: await life.updateItem(db, id, itemId, validate(lifeItemSchema, req.body), today()) };
  });
  app.delete('/api/life-events/:id/items/:itemId', async (req) => {
    await requirePro(req);
    const { id, itemId } = validate(itemParams, req.params);
    return { data: await life.deleteItem(db, id, itemId, today()) };
  });

  /** Funding plans: assumptions to compare — nothing in them moves money. */
  app.post('/api/life-events/:id/plans', async (req, reply) => {
    await requirePro(req);
    return reply.status(201).send({ data: await life.createPlan(db, validate(idParamSchema, req.params).id, validate(lifePlanSchema, req.body), today()) });
  });
  app.put('/api/life-events/:id/plans/:planId', async (req) => {
    await requirePro(req);
    const { id, planId } = validate(planParams, req.params);
    return { data: await life.updatePlan(db, id, planId, validate(lifePlanSchema, req.body), today()) };
  });
  app.post('/api/life-events/:id/plans/:planId/activate', async (req) => {
    await requirePro(req);
    const { id, planId } = validate(planParams, req.params);
    return { data: await life.activatePlan(db, id, planId, today()) };
  });
  app.delete('/api/life-events/:id/plans/:planId', async (req) => {
    await requirePro(req);
    const { id, planId } = validate(planParams, req.params);
    return { data: await life.deletePlan(db, id, planId, today()) };
  });

  /** What actually happened: a contribution, withdrawal or payment — with its real transaction only when confirmed. */
  app.post('/api/life-events/:id/entries', async (req, reply) => {
    await requirePro(req);
    return reply.status(201).send({ data: await life.addEntry(db, validate(idParamSchema, req.params).id, validate(lifeEntrySchema, req.body), today()) });
  });
  /** Correct an entry in place (same record; no new transaction, no XP). */
  app.put('/api/life-events/:id/entries/:entryId', async (req) => {
    await requirePro(req);
    const { id, entryId } = validate(entryParams, req.params);
    return { data: await life.updateEntry(db, id, entryId, validate(lifeEntryUpdateSchema, req.body), today()) };
  });
  /** Correct a mistake: the entry goes, with the transfer or expense it created. */
  app.delete('/api/life-events/:id/entries/:entryId', async (req) => {
    await requirePro(req);
    const { id, entryId } = validate(entryParams, req.params);
    return { data: await life.deleteEntry(db, id, entryId, today()) };
  });
}
