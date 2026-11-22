import { requestToday } from '../lib/clock';
import {
  idParamSchema,
  isoDate,
  salaryDeductionAmountSchema,
  salaryDeductionPaySchema,
  salaryDeductionSchema,
  salaryDeductionStatusSchema,
  salaryPaymentAdjustSchema,
  salaryPlanQuerySchema,
  salaryPostponeSchema,
  salaryReceiveSchema,
  salaryRecurringInclusionSchema,
  salaryScheduleSchema,
  scheduledDateParamSchema,
} from '@pfm/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import * as salary from '../services/salary.service';

const dateQuery = z.object({ date: isoDate.optional() });
const deductionDate = z.object({ id: idParamSchema.shape.id, date: isoDate });
const receiptParams = z.object({ date: isoDate, incomeId: idParamSchema.shape.id });

/**
 * Salary planner (all in the signed-in user's scope). `?date=` sets "today"
 * for the plan's statuses (the app timezone's date by default); it never
 * changes what is recorded.
 */
export function salaryRoutes(app: FastifyInstance, db: Database) {
  const todayOf = (req: FastifyRequest) => requestToday(req, validate(dateQuery, req.query).date);

  app.get('/api/salary/plan', async (req) => {
    const query = validate(salaryPlanQuerySchema, req.query);
    return { data: await salary.getPlan(db, query, requestToday(req, query.date)) };
  });

  app.put('/api/salary/schedule', async (req) => ({ data: await salary.saveSchedule(db, validate(salaryScheduleSchema, req.body)) }));

  // ---- deductions
  app.get('/api/salary/deductions', async () => ({ data: await salary.listDeductions(db) }));
  app.post('/api/salary/deductions', async (req, reply) =>
    reply.status(201).send({ data: await salary.createDeduction(db, validate(salaryDeductionSchema, req.body)) }),
  );
  app.put('/api/salary/deductions/:id', async (req) => ({
    data: await salary.updateDeduction(db, validate(idParamSchema, req.params).id, validate(salaryDeductionSchema, req.body)),
  }));
  app.post('/api/salary/deductions/:id/status', async (req) => ({
    data: await salary.setDeductionActive(db, validate(idParamSchema, req.params).id, validate(salaryDeductionStatusSchema, req.body).active),
  }));
  app.delete('/api/salary/deductions/:id', async (req, reply) => {
    await salary.deleteDeduction(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });
  /** The amount of a variable deduction for one due date. */
  app.put('/api/salary/deductions/:id/amounts/:date', async (req) => {
    const { id, date } = validate(deductionDate, req.params);
    return { data: await salary.setDeductionAmount(db, id, date, validate(salaryDeductionAmountSchema, req.body).amount) };
  });
  /** Record a planned deduction as paid (expense / transfer / debt repayment, or set aside). */
  app.post('/api/salary/deductions/:id/pay', async (req) => ({
    data: await salary.payDeduction(db, validate(idParamSchema, req.params).id, validate(salaryDeductionPaySchema, req.body), todayOf(req)),
  }));
  /** Undo it: the transaction recorded for it is deleted. */
  app.delete('/api/salary/deductions/:id/payments/:date', async (req, reply) => {
    const { id, date } = validate(deductionDate, req.params);
    await salary.undoDeductionPayment(db, id, date);
    return reply.status(204).send();
  });

  // ---- payments (identified by their scheduled date)
  app.put('/api/salary/payments/:date', async (req) => ({
    data: await salary.adjustPayment(db, validate(scheduledDateParamSchema, req.params).date, validate(salaryPaymentAdjustSchema, req.body), todayOf(req)),
  }));
  app.post('/api/salary/payments/:date/receive', async (req) => ({
    data: await salary.receiveSalary(db, validate(scheduledDateParamSchema, req.params).date, validate(salaryReceiveSchema, req.body), todayOf(req)),
  }));
  app.delete('/api/salary/payments/:date/receipts/:incomeId', async (req) => {
    const { date, incomeId } = validate(receiptParams, req.params);
    return { data: await salary.unlinkReceipt(db, date, incomeId, todayOf(req)) };
  });

  /** Move an association installment / debt / card payment of this payment to the next payday; and undo it. */
  app.post('/api/salary/payments/:date/postpone', async (req) => ({
    data: await salary.postponeLine(db, validate(scheduledDateParamSchema, req.params).date, validate(salaryPostponeSchema, req.body).key, todayOf(req)),
  }));
  app.delete('/api/salary/postponements', async (req, reply) => {
    await salary.undoPostpone(db, validate(salaryPostponeSchema, req.query).key);
    return reply.status(204).send();
  });

  // ---- recurring transactions in the plan
  app.put('/api/salary/recurring/:id', async (req, reply) => {
    await salary.setRecurringIncluded(db, validate(idParamSchema, req.params).id, validate(salaryRecurringInclusionSchema, req.body).included);
    return reply.status(204).send();
  });
}
