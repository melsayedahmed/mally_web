import {
  debtCreateSchema,
  debtUpdateSchema,
  idParamSchema,
  loanCreateSchema,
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
    return reply.status(201).send({ data: await svc.addRepayment(db, kind, id, validate(repaymentCreateSchema, req.body)) });
  });
  app.patch(`${base}/:id/repayments/:repaymentId`, async (req) => {
    const { id, repaymentId } = validate(repaymentParams, req.params);
    return { data: await svc.updateRepayment(db, kind, id, repaymentId, validate(repaymentUpdateSchema, req.body)) };
  });
  app.delete(`${base}/:id/repayments/:repaymentId`, async (req) => {
    const { id, repaymentId } = validate(repaymentParams, req.params);
    return { data: await svc.deleteRepayment(db, kind, id, repaymentId) };
  });
}

export function settlementRoutes(app: FastifyInstance, db: Database) {
  register(app, db, 'loan');
  register(app, db, 'debt');
}
