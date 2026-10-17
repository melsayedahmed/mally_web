import {
  goldCalculatorRowSchema,
  goldCalculatorRowUpdateSchema,
  goldPriceUpsertSchema,
  goldTransactionCreateSchema,
  goldTransactionUpdateSchema,
  goldWeightPriceUpsertSchema,
  idParamSchema,
} from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import * as gold from '../services/gold.service';

export function goldRoutes(app: FastifyInstance, db: Database) {
  /** Purchases with derived figures, portfolio summary and latest market prices. */
  app.get('/api/gold', async () => ({ data: await gold.getOverview(db) }));
  app.post('/api/gold', async (req, reply) =>
    reply.status(201).send({ data: await gold.createPurchase(db, validate(goldTransactionCreateSchema, req.body)) }),
  );
  app.patch('/api/gold/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await gold.updatePurchase(db, id, validate(goldTransactionUpdateSchema, req.body)) };
  });
  app.delete('/api/gold/:id', async (req, reply) => {
    await gold.deletePurchase(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });

  /** Sale-price list for predefined pieces (karat + exact weight). */
  app.get('/api/gold/weight-prices', async () => ({ data: await gold.listWeightPrices(db) }));
  app.put('/api/gold/weight-prices', async (req) => ({
    data: await gold.setWeightPrice(db, validate(goldWeightPriceUpsertSchema, req.body)),
  }));
  app.delete('/api/gold/weight-prices/:id', async (req) => ({
    data: await gold.removeWeightPrice(db, validate(idParamSchema, req.params).id),
  }));

  /** The account's gold calculator (حاسبة الذهب): L2 / L3 and each weight's commission, cash back, buy and sell price. */
  app.get('/api/gold/calculator', async () => ({ data: await gold.getCalculator(db) }));
  app.post('/api/gold/calculator', async (req, reply) =>
    reply.status(201).send({ data: await gold.createCalculatorRow(db, validate(goldCalculatorRowSchema, req.body)) }),
  );
  app.patch('/api/gold/calculator/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await gold.updateCalculatorRow(db, id, validate(goldCalculatorRowUpdateSchema, req.body)) };
  });
  app.delete('/api/gold/calculator/:id', async (req) => ({
    data: await gold.deleteCalculatorRow(db, validate(idParamSchema, req.params).id),
  }));

  /** Market price per gram (per karat, per day); the latest feeds the calculator and summary. */
  app.put('/api/gold/prices', async (req) => ({ data: await gold.setMarketPrice(db, validate(goldPriceUpsertSchema, req.body)) }));
}
