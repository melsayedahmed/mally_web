/**
 * SEC-05: a retried submission (same requestId) of a loan, a debt, an association installment
 * payment or a bank certificate is recorded once; the retry answers with the saved record and the
 * wallet balance moves once. Another requestId is a new record; another account's requestId is
 * not visible (Row Level Security), so it never returns someone else's record.
 */
import { randomUUID } from 'node:crypto';
import { today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, count, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let cash: number;
beforeEach(async () => {
  ctx = await createTestContext();
  cash = await createWallet(ctx, 'Cash', '50000.00', '2026-01-01');
});
afterEach(() => ctx.close());

async function twice(url: string, body: Record<string, unknown>) {
  const requestId = randomUUID();
  const first = await ctx.post(url, { ...body, requestId });
  const second = await ctx.post(url, { ...body, requestId });
  expect(first.status, JSON.stringify(first.body)).toBe(201);
  expect(second.status, JSON.stringify(second.body)).toBe(201);
  return { first: first.body.data, second: second.body.data, requestId };
}

describe('retried submissions are recorded once', () => {
  it('loan', async () => {
    const { first, second } = await twice('/api/loans', { date: '2026-02-01', borrowerName: 'أحمد', walletId: cash, principal: '1500' });
    expect(second.id).toBe(first.id);
    expect(await count(ctx, 'loans')).toBe(1);
    expect(await balanceOf(ctx, cash)).toBe('48500.00');
    // A new submission is a new loan.
    expect((await ctx.post('/api/loans', { date: '2026-02-01', borrowerName: 'أحمد', walletId: cash, principal: '1500', requestId: randomUUID() })).status).toBe(201);
    expect(await count(ctx, 'loans')).toBe(2);
  });

  it('debt', async () => {
    const { first, second } = await twice('/api/debts', { date: '2026-02-01', lenderName: 'خالد', walletId: cash, principal: '3000' });
    expect(second.id).toBe(first.id);
    expect(await count(ctx, 'debts')).toBe(1);
    expect(await balanceOf(ctx, cash)).toBe('53000.00');
  });

  it('association installment payment', async () => {
    const a = (await ctx.post('/api/associations', { name: 'جمعية', startDate: '2026-02-01', installmentsCount: 10, shareAmount: '1000' })).body.data;
    const { second } = await twice(`/api/associations/${a.id}/payments`, { date: '2026-02-01', walletId: cash });
    expect(await count(ctx, 'association_payments')).toBe(1);
    expect(second.paidInstallments ?? second.payments?.length ?? 1).toBe(1);
    expect(await balanceOf(ctx, cash)).toBe('49000.00');
  });

  it('bank certificate', async () => {
    const { first, second } = await twice('/api/certificates', {
      certificateNumber: 'R-1', principal: '20000', annualRatePercent: '20', maturityDate: '2027-06-01', durationYears: 1, walletId: cash,
    });
    expect(second.id).toBe(first.id);
    expect(await count(ctx, 'bank_certificates')).toBe(1);
  });

  it("another account's requestId never returns its record", async () => {
    const requestId = randomUUID();
    const mine = await ctx.post('/api/debts', { date: today(), lenderName: 'أحمد', walletId: cash, principal: '100', requestId });
    expect(mine.status).toBe(201);
    const other = await ctx.registerUser('other.user@example.com', '01099990001');
    const wallets = (await ctx.request('GET', '/api/wallets', undefined, other.cookie)).body.data as { id: number }[];
    const res = await ctx.request('POST', '/api/debts', { date: today(), lenderName: 'ب', walletId: wallets[0]!.id, principal: '100', requestId }, other.cookie);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.id).not.toBe(mine.body.data.id);
    expect(await count(ctx, 'debts')).toBe(1); // each account sees only its own
    expect(Number((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM debts')).rows[0]!.n)).toBe(2);
  });

  it('requestId must be a UUID', async () => {
    expect((await ctx.post('/api/loans', { date: '2026-02-01', borrowerName: 'أحمد', walletId: cash, principal: '1', requestId: 'x' })).status).toBe(400);
  });
});
