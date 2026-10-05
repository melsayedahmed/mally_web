import { idParamSchema, transferCreateSchema, transferListQuerySchema, transferUpdateSchema } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import * as transfers from '../services/transfer.service';

export function transferRoutes(app: FastifyInstance, db: Database) {
  /** Filters: year/month | from/to, walletId (either side), search, sortBy, sortDir, page, pageSize. */
  app.get('/api/transfers', async (req) => ({
    data: await transfers.listTransfers(db, validate(transferListQuerySchema, req.query)),
  }));
  app.get('/api/transfers/:id', async (req) => ({
    data: await transfers.getTransfer(db, validate(idParamSchema, req.params).id),
  }));
  app.post('/api/transfers', async (req, reply) =>
    reply.status(201).send({ data: await transfers.createTransfer(db, validate(transferCreateSchema, req.body)) }),
  );
  app.patch('/api/transfers/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await transfers.updateTransfer(db, id, validate(transferUpdateSchema, req.body)) };
  });
  app.delete('/api/transfers/:id', async (req, reply) => {
    await transfers.deleteTransfer(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });
}
