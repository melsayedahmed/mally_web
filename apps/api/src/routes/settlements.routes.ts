import {
  debtCreateSchema,
  debtRepaymentCreateSchema,
  debtRepaymentUpdateSchema,
  priorInstallmentsSchema,
  debtUpdateSchema,
  idParamSchema,
  loanCreateSchema,
  loanInstallmentUpdateSchema,
  loanPreviewSchema,
  loanSettleSchema,
  loanUpdateSchema,
  periodQuerySchema,
  repaymentCreateSchema,
  repaymentUpdateSchema,
  settlementListQuerySchema,
} from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import { scheduleFor } from '../services/debt-loans.service';
import * as svc from '../services/settlement.service';

const repaymentParams = z.object({
  id: z.coerce.number().int().positive(),
  repaymentId: z.coerce.number().int().positive(),
});

/** Same endpoints for /api/loans (سلف) and /api/debts (ديون). */
function register(app: FastifyInstance, db: Database, kind: svc.SettlementKind) {
  const base = kind === 'loan' ? '/api/loans' : '/api/debts';
  const parseCreate = (body: unknown): svc.SettlementInput => {
    if (kind === 'loan') {
      const { borrowerName, ...rest } = validate(loanCreateSchema, body);
      return { ...rest, personName: borrowerName };
    }
    const { lenderName, ...rest } = validate(debtCreateSchema, body);
    return { ...rest, personName: lenderName };
  };
  const parseUpdate = (body: unknown): Partial<svc.SettlementInput> => {
    if (kind === 'loan') {
      const { borrowerName, ...rest } = validate(loanUpdateSchema, body);
      return { ...rest, personName: borrowerName };
    }
    const { lenderName, ...rest } = validate(debtUpdateSchema, body);
    return { ...rest, personName: lenderName };
  };

  /** Outstanding (all open records) + flows of the selected month. */
  app.get(`${base}/summary`, async (req) => ({
    data: await svc.getOverview(db, kind, validate(periodQuerySchema, req.query)),
  }));
  /** Filters: year/month | from/to (by record date), status, walletId, search, sortBy, sortDir, page, pageSize. */
  app.get(base, async (req) => ({ data: await svc.listSettlements(db, kind, validate(settlementListQuerySchema, req.query)) }));
  app.get(`${base}/:id`, async (req) => ({ data: await svc.getSettlement(db, kind, validate(idParamSchema, req.params).id) }));
  app.post(base, async (req, reply) => reply.status(201).send({ data: await svc.createSettlement(db, kind, parseCreate(req.body)) }));
  app.patch(`${base}/:id`, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await svc.updateSettlement(db, kind, id, parseUpdate(req.body)) };
  });
  app.delete(`${base}/:id`, async (req, reply) => {
    await svc.deleteSettlement(db, kind, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });

  // Repayments: loan returned to me / debt paid back by me.
  app.post(`${base}/:id/repayments`, async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    const body = kind === 'debt' ? validate(debtRepaymentCreateSchema, req.body) : validate(repaymentCreateSchema, req.body);
    return reply.status(201).send({ data: await svc.addRepayment(db, kind, id, body) });
  });
  app.patch(`${base}/:id/repayments/:repaymentId`, async (req) => {
    const { id, repaymentId } = validate(repaymentParams, req.params);
    const patch = kind === 'debt' ? validate(debtRepaymentUpdateSchema, req.body) : validate(repaymentUpdateSchema, req.body);
    return { data: await svc.updateRepayment(db, kind, id, repaymentId, patch) };
  });
  app.delete(`${base}/:id/repayments/:repaymentId`, async (req) => {
    const { id, repaymentId } = validate(repaymentParams, req.params);
    return { data: await svc.deleteRepayment(db, kind, id, repaymentId) };
  });
}

const installmentParams = z.object({
  id: z.coerce.number().int().positive(),
  installmentId: z.coerce.number().int().positive(),
});

/** Installment loans (قرض بالتقسيط) — inside /api/debts. */
function registerLoanRoutes(app: FastifyInstance, db: Database) {
  /** The schedule the terms give (nothing is recorded); a missing or unreliable term is a 422 naming the field. */
  app.post('/api/debts/schedule-preview', async (req) => {
    const { principal, date, loan } = validate(loanPreviewSchema, req.body);
    return { data: scheduleFor(principal, date, loan) };
  });
  app.post('/api/debts/:id/settle', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const body = validate(loanSettleSchema, req.body);
    return { data: await svc.settleLoan(db, id, { ...body, notes: body.notes ?? null }) };
  });
  /** Installments paid before the loan was entered: recorded paid without wallet impact. */
  app.post('/api/debts/:id/prior-installments', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await svc.recordPriorInstallments(db, id, validate(priorInstallmentsSchema, req.body)) };
  });
  app.patch('/api/debts/:id/installments/:installmentId', async (req) => {
    const { id, installmentId } = validate(installmentParams, req.params);
    return { data: await svc.editLoanInstallment(db, id, installmentId, validate(loanInstallmentUpdateSchema, req.body)) };
  });
}

export function settlementRoutes(app: FastifyInstance, db: Database) {
  registerLoanRoutes(app, db);
  register(app, db, 'loan');
  register(app, db, 'debt');
}
