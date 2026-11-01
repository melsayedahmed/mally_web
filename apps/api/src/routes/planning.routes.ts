import { calendarQuerySchema, goalActionSchema, goalCreateSchema, goalEntrySchema, goalUpdateSchema, idParamSchema, today } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import { getCalendar } from '../services/calendar.service';
import * as goals from '../services/goals.service';

const entryParamsSchema = z.object({ id: z.coerce.number().int().positive(), entryId: z.coerce.number().int().positive() });

/** The financial calendar and savings goals: the signed-in user's own (each request runs as that user). */
export function planningRoutes(app: FastifyInstance, db: Database) {
  /** Every dated money event between two dates, with filters and per-currency totals (read only). */
  app.get('/api/calendar', async (req) => ({ data: await getCalendar(db, validate(calendarQuerySchema, req.query), today()) }));

  app.get('/api/goals', async () => ({ data: await goals.overview(db, today()) }));
  app.get('/api/goals/:id', async (req) => ({ data: await goals.getGoal(db, validate(idParamSchema, req.params).id, today()) }));
  app.post('/api/goals', async (req, reply) => reply.status(201).send({ data: await goals.createGoal(db, validate(goalCreateSchema, req.body), today()) }));
  app.put('/api/goals/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await goals.updateGoal(db, id, validate(goalUpdateSchema, req.body), today()) };
  });
  /** Pause, resume, complete, cancel or reopen. */
  app.post('/api/goals/:id/status', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await goals.setGoalStatus(db, id, validate(goalActionSchema, req.body).action, today()) };
  });
  /** Only a goal with no contributions or withdrawals. */
  app.delete('/api/goals/:id', async (req, reply) => {
    await goals.deleteGoal(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });
  /** A contribution or withdrawal (with a wallet: a transfer to or from the goal's wallet). */
  app.post('/api/goals/:id/entries', async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    return reply.status(201).send({ data: await goals.addEntry(db, id, validate(goalEntrySchema, req.body), today()) });
  });
  /** Correct a mistake: the entry goes, with the transfer it recorded. */
  app.delete('/api/goals/:id/entries/:entryId', async (req) => {
    const { id, entryId } = validate(entryParamsSchema, req.params);
    return { data: await goals.deleteEntry(db, id, entryId, today()) };
  });
}
