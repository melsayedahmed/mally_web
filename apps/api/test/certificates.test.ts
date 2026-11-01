import { addMonths, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, count, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let wallet: number;

beforeEach(async () => {
  ctx = await createTestContext();
  wallet = await createWallet(ctx, 'البنك', '500000.00', '2020-01-01');
});
afterEach(() => ctx.close());

const create = (extra: Record<string, unknown> = {}) =>
  ctx.post('/api/certificates', {
    certificateNumber: 'C-100',
    principal: '100000',
    annualRatePercent: '27',
    maturityDate: '2029-01-15',
    durationYears: 3,
    ...extra,
  });

describe('certificate figures', () => {
  it('derives quarterly return, total return, maturity principal, total received and issue date', async () => {
    const res = await create({ bankName: 'البنك الأهلي' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      certificateNumber: 'C-100',
      principal: '100000.00',
      issueDate: '2026-01-15',
      startDate: '2026-01-15',
      payoutFrequency: 'quarterly',
      periodicReturn: '6750.00',
      totalReturn: '81000.00',
      maturityPrincipal: '100000.00',
      totalReceived: '181000.00',
      returnMonths: [1, 4, 7, 10],
      returnsCount: 12,
      receivedCount: 0,
    });
    expect(res.body.data.returns.map((r: { dueDate: string }) => r.dueDate).slice(0, 5)).toEqual([
      '2026-04-15',
      '2026-07-15',
      '2026-10-15',
      '2027-01-15',
      '2027-04-15',
    ]);
  });

  it('computes days remaining and status from the actual current date', async () => {
    const t = today();
    const far = await create({ certificateNumber: 'A', maturityDate: addMonths(t, 24), durationYears: 3 });
    const near = await create({ certificateNumber: 'B', maturityDate: addMonths(t, 1), durationYears: 1 });
    const due = await create({ certificateNumber: 'C', maturityDate: t, durationYears: 1 });
    const past = await create({ certificateNumber: 'D', maturityDate: addMonths(t, -2), durationYears: 1 });
    expect(far.body.data.status).toBe('active');
    expect(near.body.data).toMatchObject({ status: 'near_maturity' });
    expect(near.body.data.daysRemaining).toBeGreaterThan(0);
    expect(near.body.data.daysRemaining).toBeLessThanOrEqual(31);
    expect(due.body.data).toMatchObject({ daysRemaining: 0, status: 'matured' });
    expect(past.body.data.daysRemaining).toBeLessThan(0);

    const { summary } = (await ctx.get('/api/certificates')).body.data;
    expect(summary).toMatchObject({ count: 4, activeCount: 1, nearMaturityCount: 1, maturedCount: 2 });
  });

  it('validates input and rejects duplicate numbers', async () => {
    const missing = await ctx.post('/api/certificates', {});
    expect(Object.keys(missing.body.error.fields).sort()).toEqual(['annualRatePercent', 'certificateNumber', 'durationYears', 'maturityDate', 'principal']);
    expect((await create({ principal: '0' })).status).toBe(400);
    expect((await create({ durationYears: 0 })).status).toBe(400);
    expect((await create({ durationYears: 1.5 })).status).toBe(400);
    await create();
    expect((await create({ certificateNumber: ' c-100 ' })).status).toBe(409);
  });
});

describe('actual returns and income integration', () => {
  it('receiving a return records income under عائد شهادات and the difference', async () => {
    const { body } = await create();
    const first = body.data.returns[0];
    const res = await ctx.post(`/api/certificates/${body.data.id}/returns/${first.id}/receive`, {
      receivedDate: '2026-04-16',
      walletId: wallet,
      actualAmount: '6700.50',
    });
    expect(res.status).toBe(200);
    expect(res.body.data.returns[0]).toMatchObject({
      status: 'received',
      amount: '6750.00',
      actualAmount: '6700.50',
      difference: '-49.50',
      receivedDate: '2026-04-16',
      walletName: 'البنك',
    });
    expect(res.body.data).toMatchObject({ receivedCount: 1, receivedTotal: '6700.50' });

    const income = (await ctx.get(`/api/income/${res.body.data.returns[0].incomeTransactionId}`)).body.data;
    expect(income).toMatchObject({ amount: '6700.50', incomeSourceName: 'عائد شهادات', linkedTo: 'certificate', walletId: wallet });
    expect(await balanceOf(ctx, wallet)).toBe('506700.50');
    expect((await ctx.get('/api/dashboard?year=2026&month=4')).body.data.cashflow.totalIncome).toBe('6700.50');
  });

  it('defaults the actual amount to the expected return; undo removes the income', async () => {
    const { body } = await create();
    const url = `/api/certificates/${body.data.id}/returns/${body.data.returns[0].id}/receive`;
    const res = await ctx.post(url, { receivedDate: '2026-04-15', walletId: wallet });
    expect(res.body.data.returns[0]).toMatchObject({ actualAmount: '6750.00', difference: '0.00' });
    expect((await ctx.post(url, { receivedDate: '2026-04-15', walletId: wallet })).body.error.rule).toBe('INVALID_STATE');

    const undone = await ctx.del(url);
    expect(undone.body.data.returns[0]).toMatchObject({ status: 'expected', actualAmount: null, difference: null, incomeTransactionId: null });
    expect(await count(ctx, 'income_transactions')).toBe(0);
    expect(await balanceOf(ctx, wallet)).toBe('500000.00');
  });

  it('locks the terms once returns are received, but allows other edits', async () => {
    const { body } = await create();
    await ctx.post(`/api/certificates/${body.data.id}/returns/${body.data.returns[0].id}/receive`, { receivedDate: '2026-04-15', walletId: wallet });
    expect((await ctx.patch(`/api/certificates/${body.data.id}`, { annualRatePercent: '25' })).body.error.rule).toBe('INVALID_STATE');
    expect((await ctx.patch(`/api/certificates/${body.data.id}`, { bankName: 'بنك مصر' })).body.data.bankName).toBe('بنك مصر');
  });

  it('editing terms before any return regenerates the schedule', async () => {
    const { body } = await create();
    const res = await ctx.patch(`/api/certificates/${body.data.id}`, { durationYears: 1, maturityDate: '2027-01-15', principal: '50000' });
    expect(res.body.data).toMatchObject({ issueDate: '2026-01-15', payoutFrequency: 'quarterly', periodicReturn: '3375.00', totalReturn: '13500.00', returnsCount: 4 });
  });

  it('deleting a certificate removes its returns and their income', async () => {
    const { body } = await create();
    await ctx.post(`/api/certificates/${body.data.id}/returns/${body.data.returns[0].id}/receive`, { receivedDate: '2026-04-15', walletId: wallet });
    expect((await ctx.del(`/api/certificates/${body.data.id}`)).status).toBe(204);
    expect(await count(ctx, 'certificate_returns')).toBe(0);
    expect(await count(ctx, 'income_transactions')).toBe(0);
  });
});

describe('principal as an asset', () => {
  it('funding from a wallet and redemption move the principal, never as income or expense', async () => {
    const { body } = await create({ walletId: wallet });
    expect(await balanceOf(ctx, wallet)).toBe('400000.00');
    const redeemed = await ctx.post(`/api/certificates/${body.data.id}/redeem`, { date: '2029-01-15', walletId: wallet });
    expect(redeemed.body.data).toMatchObject({ redeemedDate: '2029-01-15', redemptionWalletName: 'البنك' });
    expect(await balanceOf(ctx, wallet)).toBe('500000.00');
    const d = (await ctx.get('/api/dashboard?year=2026&month=1')).body.data;
    expect(d.cashflow).toMatchObject({ totalIncome: '0.00', totalExpenses: '0.00' });
    await ctx.del(`/api/certificates/${body.data.id}/redeem`);
    expect(await balanceOf(ctx, wallet)).toBe('400000.00');
  });
});

describe('summary', () => {
  it('totals principal, expected returns, maturity values and lists upcoming returns', async () => {
    const t = today();
    // Issued a month ago, so each next quarterly return is ~2 months away (inside the 90-day window).
    await create({ certificateNumber: 'X', principal: '100000', maturityDate: addMonths(t, 35), durationYears: 3 });
    await create({ certificateNumber: 'Y', principal: '20000', annualRatePercent: '20', maturityDate: addMonths(t, 11), durationYears: 1 });
    const o = (await ctx.get('/api/certificates')).body.data;
    expect(o.summary).toMatchObject({
      totalPrincipal: '120000.00',
      totalExpectedReturns: '85000.00', // 81000 + 4000
      totalMaturityValue: '205000.00',
    });
    expect(o.upcomingReturns.length).toBeGreaterThan(0);
    expect(o.upcomingReturns.every((r: { overdue: boolean }) => !r.overdue)).toBe(true);
    const dates = o.upcomingReturns.map((r: { dueDate: string }) => r.dueDate);
    expect([...dates].sort()).toEqual(dates);
    expect(o.upcomingTotal).toBe('7750.00'); // both next quarterly returns are within 90 days: 6750 + 1000
  });

  it('lists overdue returns first (oldest first), then the upcoming ones nearest first — across certificates, dates untouched', async () => {
    const t = today();
    // Issued 7 and 8 months ago: each has quarterly returns already due and not received, interleaved by date.
    await create({ certificateNumber: 'P', maturityDate: addMonths(t, 29), durationYears: 3 });
    await create({ certificateNumber: 'Q', maturityDate: addMonths(t, 28), durationYears: 3 });
    const o = (await ctx.get('/api/certificates')).body.data;
    const list = o.upcomingReturns as { dueDate: string; overdue: boolean; certificateNumber: string }[];
    const overdue = list.filter((r) => r.overdue);
    const upcoming = list.filter((r) => !r.overdue);
    expect(overdue.length).toBeGreaterThanOrEqual(4);
    expect(new Set(overdue.map((r) => r.certificateNumber))).toEqual(new Set(['P', 'Q']));
    expect(upcoming.length).toBeGreaterThan(0);
    // Overdue first, then upcoming; each group by date ascending.
    expect(list).toEqual([...overdue, ...upcoming]);
    for (const group of [overdue, upcoming]) {
      const dates = group.map((r) => r.dueDate);
      expect([...dates].sort()).toEqual(dates);
    }
    expect(overdue.every((r) => r.dueDate < t)).toBe(true);
    expect(upcoming.every((r) => r.dueDate >= t)).toBe(true);
    // The stored schedule, as listed for the certificates: the same dates, full ISO dates with their year.
    const stored = new Set<string>();
    for (const c of o.certificates as { id: number }[]) {
      const d = (await ctx.get(`/api/certificates/${c.id}`)).body.data;
      for (const r of d.returns as { dueDate: string; status: string }[]) if (r.status === 'expected') stored.add(r.dueDate);
    }
    expect(list.every((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.dueDate) && stored.has(r.dueDate))).toBe(true);
  });
});
