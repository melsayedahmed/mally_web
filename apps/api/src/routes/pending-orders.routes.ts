/**
 * Pending orders (in the signed-in user's Row Level Security scope; another account's order, portfolio, stock or
 * transaction is not found). The app records orders only — it does not send them to a broker or execute them.
 *
 *   GET    /api/investments/pending-orders?portfolioId=&assetId=&status=   the orders, with the current price
 *   POST   /api/investments/portfolios/:id/pending-orders                   record one (201)
 *   PUT    /api/investments/pending-orders/:id                              new terms (a pending order)
 *   POST   /api/investments/pending-orders/:id/status                       executed / cancelled / expired / pending
 *   DELETE /api/investments/pending-orders/:id
 *
 * Writes answer with the portfolio's orders.
 */
import { PENDING_ORDER_STATUSES, idParamSchema, pendingOrderSchema, pendingOrderStatusSchema, pendingOrderUpdateSchema, today } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import type { MarketData } from '../market-data/provider';
import * as orders from '../services/pending-orders.service';

const listQuery = z.object({
  portfolioId: z.coerce.number().int().positive().optional(),
  assetId: z.coerce.number().int().positive().optional(),
  status: z.enum(PENDING_ORDER_STATUSES).optional(),
});

export function pendingOrderRoutes(app: FastifyInstance, db: Database, market: MarketData) {
  const ofPortfolio = (portfolioId: number) => orders.listPendingOrders(db, market, today(), { portfolioId });

  app.get('/api/investments/pending-orders', async (req) => {
    const q = validate(listQuery, req.query);
    return {
      data: await orders.listPendingOrders(db, market, today(), {
        ...(q.portfolioId ? { portfolioId: q.portfolioId } : {}),
        ...(q.assetId ? { assetId: q.assetId } : {}),
        ...(q.status ? { status: q.status } : {}),
      }),
    };
  });
  app.post('/api/investments/portfolios/:id/pending-orders', async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    const orderId = await orders.createPendingOrder(db, id, validate(pendingOrderSchema, req.body), today());
    return reply.status(201).send({ data: { orderId, orders: await ofPortfolio(id) } });
  });
  app.put('/api/investments/pending-orders/:id', async (req) => {
    const portfolioId = await orders.updatePendingOrder(db, validate(idParamSchema, req.params).id, validate(pendingOrderUpdateSchema, req.body), today());
    return { data: await ofPortfolio(portfolioId) };
  });
  app.post('/api/investments/pending-orders/:id/status', async (req) => {
    const portfolioId = await orders.setPendingOrderStatus(db, validate(idParamSchema, req.params).id, validate(pendingOrderStatusSchema, req.body), today());
    return { data: await ofPortfolio(portfolioId) };
  });
  app.delete('/api/investments/pending-orders/:id', async (req) => {
    const portfolioId = await orders.deletePendingOrder(db, validate(idParamSchema, req.params).id);
    return { data: await ofPortfolio(portfolioId) };
  });
}
