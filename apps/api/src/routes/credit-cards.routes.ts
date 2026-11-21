import { requestToday } from '../lib/clock';
import {
  creditCardCreateSchema,
  creditCardPurchaseSchema,
  creditCardQuerySchema,
  creditCardRepaymentReverseSchema,
  creditCardRepaymentSchema,
  creditCardStatusSchema,
  creditCardUpdateSchema,
  idParamSchema,
  installmentCancelSchema,
  installmentDeleteSchema,
  installmentLineDueDateSchema,
  installmentLineNumberSchema,
  installmentLinePaySchema,
  installmentLineUnpaySchema,
  installmentPaySchema,
  installmentPaymentAssignSchema,
  installmentPaymentCorrectSchema,
  installmentPlanCreateSchema,
  installmentPlanUpdateSchema,
  installmentPlansQuerySchema,
  installmentRescheduleSchema,
  installmentSettleSchema,
  installmentUndoDownPaymentSchema,
} from '@pfm/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import * as plans from '../services/credit-card-installments.service';
import * as cards from '../services/credit-card.service';
import { enforceLimit } from '../services/billing.service';

const childParams = (name: string) => z.object({ id: idParamSchema.shape.id, [name]: idParamSchema.shape.id });

/**
 * Credit cards (all in the signed-in user's scope; every card, purchase,
 * statement and repayment is looked up through Row Level Security, so
 * another account's ids are simply not found). `?date=` sets "today" for
 * due-date statuses outside production only (lib/clock.ts).
 */
export function creditCardRoutes(app: FastifyInstance, db: Database, ownerDb?: Database) {
  const todayOf = (req: FastifyRequest) => requestToday(req, validate(creditCardQuerySchema, req.query).date);
  /**
   * After a payment is committed: deliver this user's card notices now (an
   * installment paid in full, due reminders), deduplicated as in the daily job.
   */
  const notifyAfter = {
    onResponse: async (req: FastifyRequest, reply: { statusCode: number }) => {
      if (!ownerDb || !req.auth || reply.statusCode >= 400) return;
      // The request's own "today" (the server's date in production; a client-chosen date only where the app allows it),
      // so the notices never bill statements for a different day than the payment itself did.
      // Inside the chain: an invalid ?date= can't throw here, after the payment itself was recorded.
      const userId = req.auth.userId;
      await Promise.resolve()
        .then(() => cards.creditCardReminders(ownerDb, todayOf(req), userId))
        .catch((err: unknown) => req.log.warn({ err }, 'Card notices not delivered'));
    },
  };

  app.get('/api/credit-cards', async (req) => ({ data: await cards.getOverview(db, todayOf(req)) }));
  app.post('/api/credit-cards', async (req, reply) => {
    const input = validate(creditCardCreateSchema, req.body);
    await enforceLimit(db, req.auth!.userId, 'creditCards');
    return reply.status(201).send({ data: await cards.createCard(db, input, todayOf(req)) });
  });
  app.get('/api/credit-cards/:id', async (req) => ({ data: await cards.getCard(db, validate(idParamSchema, req.params).id, todayOf(req)) }));
  app.put('/api/credit-cards/:id', async (req) => ({
    data: await cards.updateCard(db, validate(idParamSchema, req.params).id, validate(creditCardUpdateSchema, req.body), todayOf(req)),
  }));
  app.post('/api/credit-cards/:id/status', async (req) => ({
    data: await cards.setCardStatus(db, validate(idParamSchema, req.params).id, validate(creditCardStatusSchema, req.body).status, todayOf(req)),
  }));
  // Deleting: a card with no records is removed; one with history leaves the list with every record kept.
  app.get('/api/credit-cards/:id/delete-preview', async (req) => ({ data: await cards.previewDeleteCard(db, validate(idParamSchema, req.params).id, todayOf(req)) }));
  app.delete('/api/credit-cards/:id', async (req) => ({ data: await cards.deleteCard(db, validate(idParamSchema, req.params).id, todayOf(req)) }));
  app.post('/api/credit-cards/:id/restore', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    // Bringing a deleted card back counts like a new one.
    await enforceLimit(db, req.auth!.userId, 'creditCards');
    return { data: await cards.restoreCard(db, id, todayOf(req)) };
  });

  app.post('/api/credit-cards/:id/purchases', async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    const input = validate(creditCardPurchaseSchema, req.body);
    await enforceLimit(db, req.auth!.userId, 'transactionsPerMonth');
    return reply.status(201).send({ data: await cards.addPurchase(db, id, input, todayOf(req)) });
  });
  app.delete('/api/credit-cards/:id/purchases/:expenseId', async (req) => {
    const p = validate(childParams('expenseId'), req.params) as { id: number; expenseId: number };
    return { data: await cards.deletePurchase(db, p.id, p.expenseId, todayOf(req)) };
  });

  app.post('/api/credit-cards/:id/repayments', notifyAfter, async (req, reply) => {
    const id = validate(idParamSchema, req.params).id;
    const result = await cards.addRepayment(db, id, validate(creditCardRepaymentSchema, req.body), todayOf(req));
    await plans.recordPaidLines(db, id, todayOf(req));
    return reply.status(201).send({ data: result });
  });
  /** التراجع عن سداد: the payment leaves the ledger (kept as a reversal record); the card owes it again. */
  app.post('/api/credit-cards/:id/repayments/:transferId/reverse', async (req) => {
    const p = validate(childParams('transferId'), req.params) as { id: number; transferId: number };
    return { data: await cards.reverseRepayment(db, p.id, p.transferId, validate(creditCardRepaymentReverseSchema, req.body ?? {}), todayOf(req)) };
  });
  app.delete('/api/credit-cards/:id/repayments/:transferId', async (req) => {
    const p = validate(childParams('transferId'), req.params) as { id: number; transferId: number };
    return { data: await cards.deleteRepayment(db, p.id, p.transferId, todayOf(req)) };
  });

  app.get('/api/credit-cards/:id/statements/:statementId', async (req) => {
    const p = validate(childParams('statementId'), req.params) as { id: number; statementId: number };
    return { data: await cards.getStatement(db, p.id, p.statementId, todayOf(req)) };
  });

  // ---------------------------------------------------------------- installment plans
  const planToday = (req: FastifyRequest) => requestToday(req, validate(installmentPlansQuerySchema, req.query).date);
  const planId = (req: FastifyRequest) => validate(idParamSchema, req.params).id;

  app.get('/api/credit-cards/installments', async (req) => {
    const f = validate(installmentPlansQuerySchema, req.query);
    return { data: await plans.listPlans(db, f, requestToday(req, f.date)) };
  });
  app.post('/api/credit-cards/:id/installments/preview', async (req) => ({
    data: await plans.previewPlan(db, validate(idParamSchema, req.params).id, validate(installmentPlanCreateSchema, req.body), todayOf(req)),
  }));
  app.post('/api/credit-cards/:id/installments', async (req, reply) =>
    reply.status(201).send({ data: await plans.createPlan(db, validate(idParamSchema, req.params).id, validate(installmentPlanCreateSchema, req.body), todayOf(req)) }),
  );
  app.get('/api/credit-cards/installments/:id', async (req) => ({ data: await plans.getPlan(db, planId(req), planToday(req)) }));
  app.put('/api/credit-cards/installments/:id', async (req) => ({
    data: await plans.updatePlan(db, planId(req), validate(installmentPlanUpdateSchema, req.body), planToday(req)),
  }));
  app.post('/api/credit-cards/installments/:id/reschedule', async (req) => ({
    data: await plans.reschedulePlan(db, planId(req), validate(installmentRescheduleSchema, req.body), planToday(req)),
  }));
  app.post('/api/credit-cards/installments/:id/settle/preview', async (req) => ({
    data: await plans.previewSettlement(db, planId(req), validate(installmentSettleSchema, req.body), planToday(req)),
  }));
  app.post('/api/credit-cards/installments/:id/settle', notifyAfter, async (req) => ({
    data: await plans.settlePlan(db, planId(req), validate(installmentSettleSchema, req.body), planToday(req)),
  }));
  app.post('/api/credit-cards/installments/:id/cancel', async (req) => ({
    data: await plans.cancelPlan(db, planId(req), validate(installmentCancelSchema, req.body).reason, planToday(req)),
  }));
  /** «حذف عملية الشراء نهائياً»: what it would reverse and credit (or why it can't), then the permanent deletion. */
  app.get('/api/credit-cards/installments/:id/delete-preview', async (req) => ({ data: await plans.previewDeletePurchase(db, planId(req), planToday(req)) }));
  app.post('/api/credit-cards/installments/:id/delete', async (req) => ({
    data: await plans.deletePurchase(db, planId(req), validate(installmentDeleteSchema, req.body).reason, planToday(req)),
  }));
  /** «التراجع عن تسجيل المقدم»: what it would do (or why it can't), then the undo. */
  app.get('/api/credit-cards/installments/:id/down-payment-undo', async (req) => ({ data: await plans.previewUndoDownPayment(db, planId(req), planToday(req)) }));
  app.post('/api/credit-cards/installments/:id/down-payment-undo', async (req) => ({
    data: await plans.undoDownPayment(db, planId(req), validate(installmentUndoDownPaymentSchema, req.body).reason, planToday(req)),
  }));
  app.post('/api/credit-cards/installments/:id/pay', notifyAfter, async (req, reply) =>
    reply.status(201).send({ data: await plans.payInstallments(db, planId(req), validate(installmentPaySchema, req.body), planToday(req)) }),
  );

  // One installment: pay it, mark it unpaid, correct or assign a payment, change its number.
  const lineId = (req: FastifyRequest) => validate(idParamSchema, req.params).id;
  app.post('/api/credit-cards/installment-lines/:id/pay', notifyAfter, async (req, reply) =>
    reply.status(201).send({ data: await plans.payLine(db, lineId(req), validate(installmentLinePaySchema, req.body), todayOf(req)) }),
  );
  app.post('/api/credit-cards/installment-lines/:id/unpay', async (req) => ({
    data: await plans.unpayLine(db, lineId(req), validate(installmentLineUnpaySchema, req.body), todayOf(req)),
  }));
  app.post('/api/credit-cards/installment-lines/:id/payments/:paymentId/correct', notifyAfter, async (req) => {
    const { id, paymentId } = validate(childParams('paymentId'), req.params) as { id: number; paymentId: number };
    return { data: await plans.correctLinePayment(db, id, paymentId, validate(installmentPaymentCorrectSchema, req.body), todayOf(req)) };
  });
  app.post('/api/credit-cards/installment-lines/:id/assign', notifyAfter, async (req) => ({
    data: await plans.assignLinePayment(db, lineId(req), validate(installmentPaymentAssignSchema, req.body).transferId, todayOf(req)),
  }));
  app.put('/api/credit-cards/installment-lines/:id/due-date', async (req) => ({
    data: await plans.moveLineDueDate(db, lineId(req), validate(installmentLineDueDateSchema, req.body), todayOf(req)),
  }));
  app.put('/api/credit-cards/installment-lines/:id/number', async (req) => ({
    data: await plans.renumberLine(db, lineId(req), validate(installmentLineNumberSchema, req.body).number, todayOf(req)),
  }));
}
