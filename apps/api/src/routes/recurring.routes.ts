import { idParamSchema, recurringCreateSchema, recurringListQuerySchema, recurringUpdateSchema, today } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import * as recurring from '../services/recurring.service';

const statusAction = z.object({ id: idParamSchema.shape.id, action: z.enum(['pause', 'resume', 'end']) });

/**
 * Recurring transactions (all in the signed-in user's scope). Due occurrences
 * are brought up to date whenever the user looks at or changes their
 * schedules, besides the daily job and sign-in.
 */
export function recurringRoutes(app: FastifyInstance, db: Database) {
  const catchUp = () => recurring.processDue(db, today());

  app.get('/api/recurring-transactions', async (req) => {
    const query = validate(recurringListQuerySchema, req.query);
    await catchUp();
    return { data: await recurring.listRecurring(db, query) };
  });
  app.get('/api/recurring-transactions/:id', async (req) => ({
    data: await recurring.getRecurring(db, validate(idParamSchema, req.params).id),
  }));
  app.post('/api/recurring-transactions', async (req, reply) => {
    const created = await recurring.createRecurring(db, validate(recurringCreateSchema, req.body), today());
    // A schedule starting today runs right away.
    await catchUp();
    return reply.status(201).send({ data: await recurring.getRecurring(db, created.id) });
  });
  app.patch('/api/recurring-transactions/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await recurring.updateRecurring(db, id, validate(recurringUpdateSchema, req.body), today());
    await catchUp();
    return { data: await recurring.getRecurring(db, id) };
  });
  app.post('/api/recurring-transactions/:id/:action', async (req) => {
    const { id, action } = validate(statusAction, req.params);
    await recurring.setRecurringStatus(db, id, action, today());
    await catchUp();
    return { data: await recurring.getRecurring(db, id) };
  });
  app.post('/api/recurring-transactions/:id/skip-next', async (req) => ({
    data: await recurring.skipNext(db, validate(idParamSchema, req.params).id),
  }));
  app.delete('/api/recurring-transactions/:id', async (req, reply) => {
    await recurring.deleteRecurring(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });
  /** A due occurrence of a "confirm first" schedule (or a failed one): record it, or skip it. */
  app.post('/api/recurring-transactions/occurrences/:id/confirm', async (req) => ({
    data: await recurring.confirmOccurrence(db, validate(idParamSchema, req.params).id),
  }));
  app.post('/api/recurring-transactions/occurrences/:id/skip', async (req) => ({
    data: await recurring.skipOccurrence(db, validate(idParamSchema, req.params).id),
  }));
}
