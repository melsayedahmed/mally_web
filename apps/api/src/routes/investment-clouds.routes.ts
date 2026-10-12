import { cloudCreateSchema, cloudQuerySchema, cloudRateSchema, cloudReverseSchema, cloudStatusSchema, cloudTransactionSchema, cloudUpdateSchema, idParamSchema, today } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import * as clouds from '../services/investment-clouds.service';

/**
 * Savings clouds. Everything runs in the signed-in user's Row Level Security
 * scope (the user comes from the session only): another account's cloud,
 * portfolio or wallet id is simply not found. Writes answer with the
 * cloud's fresh detail.
 */
export function investmentCloudRoutes(app: FastifyInstance, db: Database) {
  const detail = (id: number) => clouds.getCloud(db, id, today());

  app.get('/api/investments/clouds', async (req) => ({ data: await clouds.getClouds(db, today(), validate(cloudQuerySchema, req.query).portfolioId) }));
  app.get('/api/investments/clouds/:id', async (req) => ({ data: await detail(validate(idParamSchema, req.params).id) }));
  app.post('/api/investments/clouds', async (req, reply) => {
    const r = await clouds.createCloud(db, validate(cloudCreateSchema, req.body), today());
    return reply.status(r.created ? 201 : 200).send({ data: { cloudId: r.id, created: r.created, cloud: await detail(r.id) } });
  });
  app.put('/api/investments/clouds/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await clouds.updateCloud(db, id, validate(cloudUpdateSchema, req.body), today());
    return { data: await detail(id) };
  });
  app.post('/api/investments/clouds/:id/rate', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await clouds.setRate(db, id, validate(cloudRateSchema, req.body), today());
    return { data: await detail(id) };
  });
  app.post('/api/investments/clouds/:id/transactions', async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    const r = await clouds.addTransaction(db, id, validate(cloudTransactionSchema, req.body), today());
    return reply.status(r.created ? 201 : 200).send({ data: { transactionId: r.transactionId, created: r.created, cloud: await detail(id) } });
  });
  app.post('/api/investments/cloud-transactions/:id/reverse', async (req) => ({
    data: await detail(await clouds.reverseTransaction(db, validate(idParamSchema, req.params).id, validate(cloudReverseSchema, req.body).reason, today())),
  }));
  app.post('/api/investments/clouds/:id/status', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await clouds.setStatus(db, id, validate(cloudStatusSchema, req.body).status, today());
    return { data: await detail(id) };
  });
  app.delete('/api/investments/clouds/:id', async (req, reply) => {
    await clouds.deleteCloud(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });
}
