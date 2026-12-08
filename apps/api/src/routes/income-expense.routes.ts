import {
  expenseCreateSchema,
  expenseListQuerySchema,
  expenseUpdateSchema,
  idParamSchema,
  incomeCreateSchema,
  incomeListQuerySchema,
  incomeUpdateSchema,
  monthlyIncomePlanBulkSchema,
  monthlyIncomePlanSetSchema,
  currencyViewQuerySchema,
  periodQuerySchema,
  yearMonthParamsSchema,
  yearQuerySchema,
  transactionTagSchema,
  transactionTagsSetSchema,
  suggestedTagsSchema,
  refundCreateSchema,
} from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import * as refunds from '../services/refund.service';
import { validate } from '../lib/validate';
import { resolveView } from '../services/currency.service';
import * as expenses from '../services/expense.service';
import * as tags from '../services/transaction-tags.service';
import * as incomePlans from '../services/income-plan.service';
import * as income from '../services/income.service';
import { enforceLimit } from '../services/billing.service';

/** A month in a currency view: `currency` (its own amounts; default the account's), with `rates` consolidated. */
const periodView = periodQuerySchema.extend(currencyViewQuerySchema.shape);

export function incomeExpenseRoutes(app: FastifyInstance, db: Database) {
  // ---------------------------------------------------------- income planning
  /** 12 months of expected vs actual income, with annual totals. */
  app.get('/api/income-plans', async (req) => ({
    data: await incomePlans.getIncomePlanYear(db, validate(yearQuerySchema, req.query).year),
  }));
  /** Set (or with null remove) one month's expected income. */
  app.put('/api/income-plans/:year/:month', async (req) => {
    const { year, month } = validate(yearMonthParamsSchema, req.params);
    return { data: await incomePlans.setMonthlyPlan(db, year, month, validate(monthlyIncomePlanSetSchema, req.body)) };
  });
  /** Set several months of a year at once. */
  app.put('/api/income-plans/:year', async (req) => {
    const { year } = validate(yearQuerySchema, req.params);
    return { data: await incomePlans.setMonthlyPlans(db, year, validate(monthlyIncomePlanBulkSchema, req.body)) };
  });

  // ---------------------------------------------------------- income
  /** Monthly summary: total, annual total, daily totals, by source (with plan), by wallet. */
  app.get('/api/income/summary', async (req) => {
    const { currency, rates, ...period } = validate(periodView, req.query);
    return { data: await income.getIncomeSummary(db, period, await resolveView(db, { currency, rates })) };
  });
  /** Filters: year/month | from/to, walletId, incomeSourceId, search, sortBy, sortDir, page, pageSize. */
  app.get('/api/income', async (req) => ({ data: await income.listIncome(db, validate(incomeListQuerySchema, req.query)) }));
  app.get('/api/income/:id', async (req) => ({ data: await income.getIncome(db, validate(idParamSchema, req.params).id) }));
  app.post('/api/income', async (req, reply) => {
    const input = validate(incomeCreateSchema, req.body);
    await enforceLimit(db, req.auth!.userId, 'transactionsPerMonth');
    return reply.status(201).send({ data: await income.createIncome(db, input) });
  });
  app.patch('/api/income/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await income.updateIncome(db, id, validate(incomeUpdateSchema, req.body)) };
  });
  app.delete('/api/income/:id', async (req, reply) => {
    await income.deleteIncome(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });

  /** Replace the tags on an income record (organising only: the record itself is not written). */
  app.put('/api/income/:id/tags', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await tags.setTransactionTags(db, 'income', id, validate(transactionTagsSetSchema, req.body).tagIds) };
  });

  // ---------------------------------------------------------- expenses
  /** Monthly summary: total, annual total, daily totals, by category (with budget), by wallet, top 5. */
  app.get('/api/expenses/summary', async (req) => {
    const { currency, rates, ...period } = validate(periodView, req.query);
    return { data: await expenses.getExpenseSummary(db, period, await resolveView(db, { currency, rates })) };
  });
  /** Filters: year/month | from/to, walletId, categoryId, search, sortBy, sortDir, page, pageSize. */
  app.get('/api/expenses', async (req) => ({
    data: await expenses.listExpenses(db, validate(expenseListQuerySchema, req.query)),
  }));
  app.get('/api/expenses/:id', async (req) => ({
    data: await expenses.getExpense(db, validate(idParamSchema, req.params).id),
  }));
  app.post('/api/expenses', async (req, reply) => {
    const input = validate(expenseCreateSchema, req.body);
    await enforceLimit(db, req.auth!.userId, 'transactionsPerMonth');
    return reply.status(201).send({ data: await expenses.createExpense(db, input) });
  });
  app.patch('/api/expenses/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await expenses.updateExpense(db, id, validate(expenseUpdateSchema, req.body)) };
  });
  /** Replace the tags on an expense (organising only: the record itself is not written). */
  app.put('/api/expenses/:id/tags', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await tags.setTransactionTags(db, 'expense', id, validate(transactionTagsSetSchema, req.body).tagIds) };
  });

  // ---------------------------------------------------------- transaction colour tags
  app.get('/api/transaction-tags', async () => ({ data: await tags.listTags(db) }));
  app.post('/api/transaction-tags', async (req, reply) => reply.status(201).send({ data: await tags.createTag(db, validate(transactionTagSchema, req.body)) }));
  /** Adds the suggested tags the account doesn't have yet. */
  app.post('/api/transaction-tags/suggested', async (req, reply) => reply.status(201).send({ data: await tags.addSuggestedTags(db, validate(suggestedTagsSchema, req.body ?? {}).language) }));
  app.put('/api/transaction-tags/:id', async (req) => ({ data: await tags.updateTag(db, validate(idParamSchema, req.params).id, validate(transactionTagSchema, req.body)) }));
  app.delete('/api/transaction-tags/:id', async (req) => ({ data: await tags.deleteTag(db, validate(idParamSchema, req.params).id) }));
  app.delete('/api/expenses/:id', async (req, reply) => {
    await expenses.deleteExpense(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });

  // ---------------------------------------------------------- refunds of an expense (P1·S10): spending given back, never income
  app.get('/api/expenses/:id/refunds', async (req) => ({ data: await refunds.listRefunds(db, validate(idParamSchema, req.params).id) }));
  app.post('/api/expenses/:id/refunds', async (req, reply) => {
    const refund = await refunds.createRefund(db, validate(idParamSchema, req.params).id, validate(refundCreateSchema, req.body));
    return reply.status(201).send({ data: refund });
  });
  app.delete('/api/refunds/:id', async (req, reply) => {
    await refunds.deleteRefund(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });
}
