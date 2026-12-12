import {
  goldCalculatorQuerySchema,
  goldCalculatorRowSchema,
  goldCalculatorRowUpdateSchema,
  goldOverviewQuerySchema,
  goldPriceHistoryQuerySchema,
  goldPriceUpsertSchema,
  goldReportQuerySchema,
  goldSaleCreateSchema,
  goldSaleUpdateSchema,
  goldTransactionCreateSchema,
  goldTransactionUpdateSchema,
  goldWeightPriceUpsertSchema,
  idParamSchema,
} from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import * as gold from '../services/gold.service';
import { enforceLimit } from '../services/billing.service';

export function goldRoutes(app: FastifyInstance, db: Database) {
  /** One metal's purchases (pieces) and sales with derived figures, what is held, realized profit and latest market prices (?metal=silver; gold by default). */
  app.get('/api/gold', async (req) => ({ data: await gold.getOverview(db, validate(goldOverviewQuerySchema, req.query).metal) }));
  app.post('/api/gold', async (req, reply) => {
    const input = validate(goldTransactionCreateSchema, req.body);
    await enforceLimit(db, req.auth!.userId, 'metalRecords');
    return reply.status(201).send({ data: await gold.createPurchase(db, input) });
  });
  app.patch('/api/gold/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await gold.updatePurchase(db, id, validate(goldTransactionUpdateSchema, req.body)) };
  });
  app.delete('/api/gold/:id', async (req, reply) => {
    await gold.deletePurchase(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });

  /** Sales: each from one piece (purchase); net proceeds into a wallet or none. */
  app.post('/api/gold/sales', async (req, reply) => reply.status(201).send({ data: await gold.createSale(db, validate(goldSaleCreateSchema, req.body)) }));
  app.patch('/api/gold/sales/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await gold.updateSale(db, id, validate(goldSaleUpdateSchema, req.body)) };
  });
  app.delete('/api/gold/sales/:id', async (req, reply) => {
    await gold.deleteSale(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });

  /** Profit and loss report: purchases and sales by date, type, karat and wallet, with period totals, holdings and realized profit. */
  app.get('/api/gold/report', async (req) => ({ data: await gold.getReport(db, validate(goldReportQuerySchema, req.query)) }));

  /** Sale-price list for predefined pieces (karat + exact weight). */
  app.get('/api/gold/weight-prices', async () => ({ data: await gold.listWeightPrices(db) }));
  app.put('/api/gold/weight-prices', async (req) => ({
    data: await gold.setWeightPrice(db, validate(goldWeightPriceUpsertSchema, req.body)),
  }));
  app.delete('/api/gold/weight-prices/:id', async (req) => ({
    data: await gold.removeWeightPrice(db, validate(idParamSchema, req.params).id),
  }));

  /** The account's gold calculator (حاسبة الذهب): L2 / L3 and each weight's commission, cash back, buy and sell price. */
  app.get('/api/gold/calculator', async (req) => ({ data: await gold.getCalculator(db, validate(goldCalculatorQuerySchema, req.query).karat) }));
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

  /** One karat's (or silver fineness's) price history per gram, oldest first: the chart on the gold & silver page. */
  app.get('/api/gold/prices/history', async (req) => {
    const { metal, karat } = validate(goldPriceHistoryQuerySchema, req.query);
    return { data: await gold.getPriceHistory(db, metal, karat) };
  });
}
