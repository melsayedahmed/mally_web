import {
  idParamSchema,
  zakatCalculationCreateSchema,
  zakatPaymentCreateSchema,
  zakatPaymentUpdateSchema,
  zakatPreviewQuerySchema,
  zakatSettingsUpdateSchema,
} from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import type { MarketData } from '../market-data/provider';
import { validate } from '../lib/validate';
import * as zakat from '../services/zakat.service';

/** Zakat (investment gold, bank certificates, and everything else the user chooses). Every route runs as the signed-in user under row-level security. */
export function zakatRoutes(app: FastifyInstance, db: Database, market: MarketData) {
  /** Settings, cited references, saved calculations (without snapshots), payments and totals. */
  app.get('/api/zakat', async () => ({ data: await zakat.getOverview(db) }));
  app.put('/api/zakat/settings', async (req) => ({ data: await zakat.updateSettings(db, validate(zakatSettingsUpdateSchema, req.body)) }));

  /** Calculate for a date (today by default) without saving anything. */
  app.get('/api/zakat/preview', async (req) => ({ data: await zakat.preview(db, market, validate(zakatPreviewQuerySchema, req.query)) }));

  /** Saved calculations: immutable snapshots. */
  app.post('/api/zakat/calculations', async (req, reply) => reply.status(201).send({ data: await zakat.saveCalculation(db, market, validate(zakatCalculationCreateSchema, req.body)) }));
  app.get('/api/zakat/calculations/:id', async (req) => ({ data: await zakat.getCalculation(db, validate(idParamSchema, req.params).id) }));
  app.delete('/api/zakat/calculations/:id', async (req, reply) => {
    await zakat.deleteCalculation(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });

  /** Payments recorded by hand: tracking only (no wallet or expense change). */
  app.post('/api/zakat/payments', async (req, reply) => reply.status(201).send({ data: await zakat.createPayment(db, validate(zakatPaymentCreateSchema, req.body)) }));
  app.patch('/api/zakat/payments/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await zakat.updatePayment(db, id, validate(zakatPaymentUpdateSchema, req.body)) };
  });
  app.delete('/api/zakat/payments/:id', async (req, reply) => {
    await zakat.deletePayment(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });
}
