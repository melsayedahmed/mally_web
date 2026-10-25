import {
  associationCreateSchema,
  associationPaymentCreateSchema,
  associationPaymentReverseSchema,
  associationPaymentUpdateSchema,
  associationPayoutCreateSchema,
  associationTurnCollectSchema,
  associationUpdateSchema,
  budgetSetSchema,
  idParamSchema,
  periodQuerySchema,
} from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import * as associations from '../services/associations.service';
import * as budget from '../services/budget.service';
import { enforceBudgetLimit, enforceLimit } from '../services/billing.service';

const statusQuery = z.object({ status: z.enum(['active', 'completed']).optional() });
const paymentParams = z.object({ id: z.coerce.number().int().positive(), paymentId: z.coerce.number().int().positive() });
const payoutParams = z.object({ id: z.coerce.number().int().positive(), payoutId: z.coerce.number().int().positive() });
const turnParams = z.object({ id: z.coerce.number().int().positive(), turnId: z.coerce.number().int().positive() });

/** Associations (جمعيات) and monthly budgets. */
export function transactionRoutes(app: FastifyInstance, db: Database) {
  // ---------------------------------------------------------- associations
  app.get('/api/associations', async (req) => ({
    data: await associations.listAssociations(db, validate(statusQuery, req.query).status),
  }));
  /** Every installment the associations owe in the selected month (several for weekly / biweekly ones). */
  app.get('/api/associations/obligations', async (req) => ({
    data: await associations.getMonthlyObligations(db, validate(periodQuerySchema, req.query)),
  }));
  app.get('/api/associations/:id', async (req) => ({
    data: await associations.getAssociation(db, validate(idParamSchema, req.params).id),
  }));
  app.post('/api/associations', async (req, reply) => {
    const input = validate(associationCreateSchema, req.body);
    await enforceLimit(db, req.auth!.userId, 'associations');
    return reply.status(201).send({ data: await associations.createAssociation(db, input) });
  });
  app.patch('/api/associations/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await associations.updateAssociation(db, id, validate(associationUpdateSchema, req.body)) };
  });
  app.delete('/api/associations/:id', async (req, reply) => {
    await associations.deleteAssociation(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });
  /** Pay the next installment (also records an expense under "جمعيات"). */
  app.post('/api/associations/:id/payments', async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    return reply.status(201).send({ data: await associations.payNextInstallment(db, id, validate(associationPaymentCreateSchema, req.body)) });
  });
  app.patch('/api/associations/:id/payments/:paymentId', async (req) => {
    const { id, paymentId } = validate(paymentParams, req.params);
    return { data: await associations.updatePayment(db, id, paymentId, validate(associationPaymentUpdateSchema, req.body)) };
  });
  /** التراجع عن دفعة: the payment stays in the history, marked; its expense leaves the ledger. */
  app.post('/api/associations/:id/payments/:paymentId/reverse', async (req) => {
    const { id, paymentId } = validate(paymentParams, req.params);
    return { data: await associations.reversePayment(db, id, paymentId, validate(associationPaymentReverseSchema, req.body ?? {})) };
  });
  app.delete('/api/associations/:id/payments/:paymentId', async (req) => {
    const { id, paymentId } = validate(paymentParams, req.params);
    return { data: await associations.deletePayment(db, id, paymentId) };
  });
  /** استلام الجمعية — collect the pot into a wallet (not income). */
  app.post('/api/associations/:id/payouts', async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    return reply.status(201).send({ data: await associations.receivePayout(db, id, validate(associationPayoutCreateSchema, req.body)) });
  });
  /** Collect one turn (its amount is fixed: one share's pot, or half for a half share). */
  app.post('/api/associations/:id/turns/:turnId/collect', async (req, reply) => {
    const { id, turnId } = validate(turnParams, req.params);
    return reply.status(201).send({ data: await associations.collectTurn(db, id, turnId, validate(associationTurnCollectSchema, req.body)) });
  });
  app.delete('/api/associations/:id/payouts/:payoutId', async (req) => {
    const { id, payoutId } = validate(payoutParams, req.params);
    return { data: await associations.deletePayout(db, id, payoutId) };
  });

  // ---------------------------------------------------------- budgets
  app.get('/api/budgets', async (req) => ({ data: await budget.getMonthlyBudget(db, validate(periodQuerySchema, req.query)) }));
  /** Set a category's default monthly budget, or a budget for the selected month only. */
  app.put('/api/budgets/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const input = validate(budgetSetSchema, req.body);
    if (input.amount !== null) await enforceBudgetLimit(db, req.auth!.userId, id, input.year, input.month);
    return { data: await budget.setCategoryBudget(db, id, input) };
  });
}
