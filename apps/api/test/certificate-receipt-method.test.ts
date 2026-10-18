/**
 * Receiving a certificate return, choosing for each return how: into a wallet
 * («استلام العائد وإضافته إلى محفظة» — income under "عائد شهادات", the wallet
 * credited once) or without affecting any wallet («تسجيل الاستلام بدون التأثير
 * على المحفظة» — received, no income, no wallet movement). Both on one
 * certificate; received once; undone safely; principal and history kept;
 * reports count each return once; accounts kept apart. Illustrative amounts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let bank: number;
let cash: number;

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '500000.00', '2020-01-01');
  cash = await createWallet(ctx, 'الكاش', '1000.00', '2020-01-01');
});
afterEach(() => ctx.close());

/** Quarterly: 100,000 at 24% → 6,000 per return, first due 2026-04-15. No funding wallet (the principal moves no wallet). */
async function setup(extra: Record<string, unknown> = {}) {
  const res = await ctx.post('/api/certificates', { certificateNumber: 'R-1', principal: '100000', annualRatePercent: '24', maturityDate: '2029-01-15', durationYears: 3, payoutFrequency: 'quarterly', ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.data.id as number, returns: res.body.data.returns as { id: number }[] };
}
const receive = (id: number, returnId: number, body: Record<string, unknown>) => ctx.post(`/api/certificates/${id}/returns/${returnId}/receive`, body);
const detail = async (id: number) => (await ctx.get(`/api/certificates/${id}`)).body.data;
const raw = async (sql: string) => (await ctx.rawDb.query<{ n: number }>(sql)).rows[0]!.n;
const state = async (id: number) => {
  const d = await detail(id);
  return {
    bank: await balanceOf(ctx, bank),
    cash: await balanceOf(ctx, cash),
    incomes: await raw('SELECT count(*)::int AS n FROM income_transactions'),
    principal: d.principal,
    returns: d.returns.map((r: Record<string, unknown>) => [r.sequence, r.status, r.actualAmount, r.receivedDate, r.receiptMethod, r.incomeTransactionId === null]),
  };
};

describe('two receipt methods, chosen per return', () => {
  it('no wallet: received with its date and amount — no wallet, no income, principal unchanged', async () => {
    const { id, returns } = await setup();
    const before = await state(id);
    const res = await receive(id, returns[0]!.id, { receiptMethod: 'no_wallet', receivedDate: '2026-04-16', actualAmount: '5990.50', notes: 'استلمته نقداً من البنك' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const r = res.body.data.returns[0];
    expect(r).toMatchObject({ status: 'received', receiptMethod: 'no_wallet', receivedDate: '2026-04-16', actualAmount: '5990.50', incomeTransactionId: null, walletName: null, notes: 'استلمته نقداً من البنك' });
    const after = await state(id);
    expect([after.bank, after.cash, after.incomes, after.principal]).toEqual([before.bank, before.cash, before.incomes, before.principal]);
    expect(res.body.data).toMatchObject({ receivedCount: 1, receivedTotal: '5990.50', principal: '100000.00' });
    expect(await raw(`SELECT count(*)::int AS n FROM wallet_movements`)).toBe(await raw(`SELECT count(*)::int AS n FROM wallet_movements WHERE kind <> 'income'`));
  });

  it('into a wallet: credits the chosen wallet exactly once and links one income', async () => {
    const { id, returns } = await setup();
    const res = await receive(id, returns[0]!.id, { receiptMethod: 'wallet', walletId: cash, receivedDate: '2026-04-15' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.returns[0]).toMatchObject({ status: 'received', receiptMethod: 'wallet', walletName: 'الكاش', actualAmount: '6000.00', incomeTransactionId: expect.any(Number) });
    expect(await balanceOf(ctx, cash)).toBe('7000.00');
    expect(await balanceOf(ctx, bank)).toBe('500000.00');
    expect(await raw('SELECT count(*)::int AS n FROM income_transactions')).toBe(1);
    // An older client (no method) still receives into a wallet, as before.
    const old = await receive(id, returns[1]!.id, { walletId: cash, receivedDate: '2026-07-15' });
    expect(old.body.data.returns[1]).toMatchObject({ receiptMethod: 'wallet' });
    expect(await balanceOf(ctx, cash)).toBe('13000.00');
  });

  it('one certificate, both methods: each return keeps its own; nothing is stored on the certificate', async () => {
    const { id, returns } = await setup({ returnWalletId: bank });
    await receive(id, returns[0]!.id, { receiptMethod: 'no_wallet', receivedDate: '2026-04-15' });
    await receive(id, returns[1]!.id, { receiptMethod: 'wallet', walletId: bank, receivedDate: '2026-07-15' });
    await receive(id, returns[2]!.id, { receiptMethod: 'no_wallet', receivedDate: '2026-10-15' });
    const d = await detail(id);
    expect(d.returns.slice(0, 4).map((r: { receiptMethod: string | null }) => r.receiptMethod)).toEqual(['no_wallet', 'wallet', 'no_wallet', null]);
    expect(await balanceOf(ctx, bank)).toBe('506000.00');
    expect(d).toMatchObject({ receivedCount: 3, receivedTotal: '18000.00', returnWalletId: bank });
    expect(d).not.toHaveProperty('receiptMethod');
  });
});

describe('integrity', () => {
  it('a return is received once — by either method; refused attempts change nothing', async () => {
    const { id, returns } = await setup();
    expect((await receive(id, returns[0]!.id, { receiptMethod: 'wallet', walletId: cash, receivedDate: '2026-04-15' })).status).toBe(200);
    const once = await state(id);
    for (const body of [
      { receiptMethod: 'wallet', walletId: cash, receivedDate: '2026-04-15' },
      { receiptMethod: 'no_wallet', receivedDate: '2026-04-15' },
    ]) {
      const again = await receive(id, returns[0]!.id, body);
      expect(again.status).toBe(422);
      expect(again.body.error.rule).toBe('INVALID_STATE');
    }
    expect(await state(id)).toEqual(once);
    // Two at once: one is recorded.
    const [a, b] = await Promise.all([
      receive(id, returns[1]!.id, { receiptMethod: 'wallet', walletId: cash, receivedDate: '2026-07-15' }),
      receive(id, returns[1]!.id, { receiptMethod: 'wallet', walletId: cash, receivedDate: '2026-07-15' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 422]);
    expect(await balanceOf(ctx, cash)).toBe('13000.00');
    expect(await raw('SELECT count(*)::int AS n FROM income_transactions')).toBe(2);
  });

  it('the method is validated on the server; failures leave the return expected and wallets as they were', async () => {
    const { id, returns } = await setup();
    const before = await state(id);
    const bad = [
      { receiptMethod: 'no_wallet', walletId: cash, receivedDate: '2026-04-15' },
      { receiptMethod: 'bank', receivedDate: '2026-04-15' },
    ];
    for (const body of bad) expect((await receive(id, returns[0]!.id, body)).status).toBe(400);
    // Wallet receipt into a wallet that does not exist, or before the issue date: refused, rolled back.
    expect((await receive(id, returns[0]!.id, { receiptMethod: 'wallet', walletId: 999999, receivedDate: '2026-04-15' })).status).toBe(422);
    expect((await receive(id, returns[0]!.id, { receiptMethod: 'no_wallet', receivedDate: '2025-12-31' })).status).toBe(422);
    // Without a destination anywhere: a wallet receipt needs one.
    expect((await receive(id, returns[0]!.id, { receiptMethod: 'wallet', receivedDate: '2026-04-15' })).status).toBe(422);
    expect(await state(id)).toEqual(before);
    // The database keeps the shape too: a no-wallet receipt never carries an income.
    await receive(id, returns[0]!.id, { receiptMethod: 'no_wallet', receivedDate: '2026-04-15' });
    const income = (await ctx.rawDb.query<{ id: number }>(`INSERT INTO income_transactions (user_id, date, amount, wallet_id, income_source_id, description) SELECT user_id, '2026-04-15', 1, $1, (SELECT id FROM income_sources WHERE is_system LIMIT 1), 'x' FROM wallets WHERE id = $1 RETURNING id`, [cash])).rows[0]!.id;
    await expect(ctx.rawDb.query('UPDATE certificate_returns SET income_transaction_id = $1 WHERE id = $2', [income, returns[0]!.id])).rejects.toThrow();
  });

  it('unreceive: back to expected — a no-wallet one touches no wallet, a wallet one returns the money once; then received again either way', async () => {
    const { id, returns } = await setup();
    const before = await state(id);
    await receive(id, returns[0]!.id, { receiptMethod: 'no_wallet', receivedDate: '2026-04-15' });
    expect((await ctx.del(`/api/certificates/${id}/returns/${returns[0]!.id}/receive`)).status).toBe(200);
    expect(await state(id)).toEqual(before);
    await receive(id, returns[0]!.id, { receiptMethod: 'wallet', walletId: cash, receivedDate: '2026-04-15' });
    expect(await balanceOf(ctx, cash)).toBe('7000.00');
    expect((await ctx.del(`/api/certificates/${id}/returns/${returns[0]!.id}/receive`)).status).toBe(200);
    expect(await state(id)).toEqual(before);
    expect((await receive(id, returns[0]!.id, { receiptMethod: 'no_wallet', receivedDate: '2026-04-20' })).body.data.returns[0]).toMatchObject({ receiptMethod: 'no_wallet', receivedDate: '2026-04-20' });
  });

  it('reports count each return once: wallet receipts are income, no-wallet receipts are not income nor wallet money', async () => {
    const { id, returns } = await setup();
    await receive(id, returns[0]!.id, { receiptMethod: 'wallet', walletId: cash, receivedDate: '2026-04-15' });
    await receive(id, returns[1]!.id, { receiptMethod: 'no_wallet', receivedDate: '2026-04-20' });
    const report = (await ctx.get('/api/reports/monthly?year=2026&month=4')).body.data;
    expect(report.summary.totalIncome).toBe('6000.00');
    const overview = (await ctx.get('/api/dashboard/overview?year=2026&month=4')).body.data;
    expect(overview.kpis).toMatchObject({ monthlyIncome: '6000.00', totalWalletBalance: '507000.00' });
    const certs = (await ctx.get('/api/certificates')).body.data;
    expect(certs.summary).toMatchObject({ totalReceivedReturns: '12000.00', totalPrincipal: '100000.00' });
    expect(certs.upcomingReturns.map((r: { returnId: number }) => r.returnId)).not.toContain(returns[1]!.id);
  });
});

describe('isolation and compatibility', () => {
  it('another account cannot receive or unreceive these returns, nor into its wallet', async () => {
    const { id, returns } = await setup();
    const other = await ctx.registerUser('cert.b@example.com', '01055500008');
    const theirs = (await ctx.request('POST', '/api/wallets', { name: 'محفظتهم', type: 'cash', openingBalance: '10', openingDate: '2020-01-01' }, other.cookie)).body.data.id;
    for (const body of [{ receiptMethod: 'no_wallet', receivedDate: '2026-04-15' }, { receiptMethod: 'wallet', walletId: theirs, receivedDate: '2026-04-15' }]) {
      expect((await ctx.request('POST', `/api/certificates/${id}/returns/${returns[0]!.id}/receive`, body, other.cookie)).status).toBe(404);
    }
    // Their wallet from this account: not found.
    expect((await receive(id, returns[0]!.id, { receiptMethod: 'wallet', walletId: theirs, receivedDate: '2026-04-15' })).status).toBe(422);
    await receive(id, returns[0]!.id, { receiptMethod: 'no_wallet', receivedDate: '2026-04-15' });
    expect((await ctx.request('DELETE', `/api/certificates/${id}/returns/${returns[0]!.id}/receive`, undefined, other.cookie)).status).toBe(404);
    expect((await detail(id)).returns[0]).toMatchObject({ status: 'received', receiptMethod: 'no_wallet' });
  });

  it('a return received before the method existed reads as a wallet receipt and undoes as before', async () => {
    const { id, returns } = await setup();
    await receive(id, returns[0]!.id, { receiptMethod: 'wallet', walletId: cash, receivedDate: '2026-04-15' });
    // As the row looks for a return received before 0064: no method recorded.
    await ctx.rawDb.query('UPDATE certificate_returns SET receipt_method = NULL WHERE id = $1', [returns[0]!.id]);
    expect((await detail(id)).returns[0]).toMatchObject({ status: 'received', receiptMethod: 'wallet', walletName: 'الكاش' });
    expect((await ctx.del(`/api/certificates/${id}/returns/${returns[0]!.id}/receive`)).status).toBe(200);
    expect(await balanceOf(ctx, cash)).toBe('1000.00');
  });
});
