/**
 * Certificate payout destinations through the API: interest is received in
 * the certificate's chosen wallet (each pending return keeps its planned
 * destination), the principal comes back to the maturity wallet as an asset
 * (never income), a destination change applies from its effective date
 * without touching history, nothing is credited until receipt is confirmed,
 * nothing is received twice, and only the user's own wallets can be used.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let funding: number;
let instapay: number;
let bank: number;

beforeEach(async () => {
  ctx = await createTestContext();
  funding = await createWallet(ctx, 'حساب التوفير', '200000.00', '2020-01-01');
  instapay = await createWallet(ctx, 'إنستاباي - عوائد', '0.00', '2020-01-01');
  bank = await createWallet(ctx, 'البنك الرئيسي', '0.00', '2020-01-01');
});
afterEach(() => ctx.close());

// 100,000 at 24% for 2 years, issued 2026-01-15, maturing 2028-01-15.
const create = (extra: Record<string, unknown> = {}) =>
  ctx.post('/api/certificates', {
    certificateNumber: 'D-1',
    principal: '100000',
    annualRatePercent: '24',
    maturityDate: '2028-01-15',
    durationYears: 2,
    payoutFrequency: 'monthly',
    walletId: funding,
    returnWalletId: instapay,
    maturityWalletId: bank,
    ...extra,
  });
const receive = (id: number, returnId: number, body: Record<string, unknown> = {}) =>
  ctx.post(`/api/certificates/${id}/returns/${returnId}/receive`, { receivedDate: '2026-02-15', ...body });
const incomes = async () =>
  (await ctx.rawDb.query<{ amount: string; wallet_id: number }>('SELECT amount, wallet_id FROM income_transactions ORDER BY id')).rows;

describe('choosing destinations', () => {
  it('a certificate stores its interest and maturity wallets; every return is planned for the interest wallet', async () => {
    const res = await create();
    expect(res.status).toBe(201);
    const d = res.body.data;
    expect(d).toMatchObject({ returnWalletId: instapay, returnWalletName: 'إنستاباي - عوائد', maturityWalletId: bank, maturityWalletName: 'البنك الرئيسي' });
    expect(d.returns.every((r: { destinationWalletId: number }) => r.destinationWalletId === instapay)).toBe(true);
    // Projections only: nothing is credited until a receipt is confirmed.
    expect(await balanceOf(ctx, instapay)).toBe('0.00');
    expect(await incomes()).toEqual([]);
  });

  it('destinations are optional (chosen at receipt, as before)', async () => {
    const res = await create({ returnWalletId: undefined, maturityWalletId: undefined });
    expect(res.body.data).toMatchObject({ returnWalletId: null, maturityWalletId: null });
    const r = await receive(res.body.data.id, res.body.data.returns[0].id);
    expect(r.status).toBe(422);
    expect(r.body.error.fields).toHaveProperty('walletId');
    expect((await receive(res.body.data.id, res.body.data.returns[0].id, { walletId: bank })).status).toBe(200);
  });

  it('another user’s wallet is refused', async () => {
    const b = await ctx.registerUser('b.dest@example.com', testPhone());
    const bWallet = (await ctx.request('GET', '/api/wallets', undefined, b.cookie)).body.data[0].id;
    expect((await create({ returnWalletId: bWallet })).status).toBe(422);
    const { body } = await create({ certificateNumber: 'D-2' });
    expect((await ctx.patch(`/api/certificates/${body.data.id}`, { maturityWalletId: bWallet })).status).toBe(422);
    expect((await receive(body.data.id, body.data.returns[0].id, { walletId: bWallet })).status).toBe(422);
    // And the other user cannot receive into anything of this user's.
    expect((await ctx.request('POST', `/api/certificates/${body.data.id}/returns/${body.data.returns[0].id}/receive`, { receivedDate: '2026-02-15' }, b.cookie)).status).toBe(404);
    expect(await incomes()).toEqual([]);
  });
});

describe('receiving interest', () => {
  it('monthly: the confirmed return is income in the interest wallet, linked and marked received', async () => {
    const { body } = await create();
    const res = await receive(body.data.id, body.data.returns[0].id);
    expect(res.status).toBe(200);
    expect(res.body.data.returns[0]).toMatchObject({ status: 'received', actualAmount: '2000.00', receivedDate: '2026-02-15', walletName: 'إنستاباي - عوائد' });
    expect(res.body.data.returns[0].incomeTransactionId).toEqual(expect.any(Number));
    expect(await balanceOf(ctx, instapay)).toBe('2000.00');
    expect(await incomes()).toEqual([{ amount: '2000.00', wallet_id: instapay }]);
  });

  it('quarterly, with an actual amount different from the expected one', async () => {
    const { body } = await create({ payoutFrequency: 'quarterly' });
    const res = await receive(body.data.id, body.data.returns[0].id, { receivedDate: '2026-04-16', actualAmount: '5990.50' });
    expect(res.body.data.returns[0]).toMatchObject({ amount: '6000.00', actualAmount: '5990.50', difference: '-9.50' });
    expect(await balanceOf(ctx, instapay)).toBe('5990.50');
  });

  it('a variable-rate return re-priced by a rate change is received at its new amount', async () => {
    const { body } = await create({ rateType: 'variable', payoutFrequency: 'quarterly' });
    const changed = await ctx.post(`/api/certificates/${body.data.id}/rate-changes`, { effectiveDate: '2026-04-15', ratePercent: '18' });
    const second = changed.body.data.returns[1];
    expect(second).toMatchObject({ amount: '4500.00', destinationWalletId: instapay });
    await receive(body.data.id, second.id, { receivedDate: '2026-07-15' });
    expect(await incomes()).toEqual([{ amount: '4500.00', wallet_id: instapay }]);
  });

  it('a return is never received twice, even by two requests at once', async () => {
    const { body } = await create();
    const [a, b] = await Promise.all([receive(body.data.id, body.data.returns[0].id), receive(body.data.id, body.data.returns[0].id)]);
    expect([a.status, b.status].sort()).toEqual([200, 422]);
    expect((await receive(body.data.id, body.data.returns[0].id)).status).toBe(422);
    expect(await incomes()).toHaveLength(1);
    expect(await balanceOf(ctx, instapay)).toBe('2000.00');
  });
});

describe('changing the interest destination', () => {
  it('moves returns due from the effective date; received ones and earlier pending ones keep theirs', async () => {
    const { body } = await create();
    const id = body.data.id;
    await receive(id, body.data.returns[0].id); // 2026-02-15 into InstaPay
    const res = await ctx.patch(`/api/certificates/${id}`, { returnWalletId: bank, destinationEffectiveDate: '2026-04-01' });
    expect(res.status).toBe(200);
    const returns = res.body.data.returns as { id: number; sequence: number; status: string; dueDate: string; destinationWalletId: number; walletName: string | null }[];
    expect(res.body.data.returnWalletId).toBe(bank);
    // #1 received (history untouched), #2 due 03-15 (before the date) keeps InstaPay, #3 on 04-15 onwards move.
    expect(returns[0]).toMatchObject({ status: 'received', destinationWalletId: instapay, walletName: 'إنستاباي - عوائد' });
    expect(returns[1]).toMatchObject({ dueDate: '2026-03-15', destinationWalletId: instapay });
    expect(returns.slice(2).every((r) => r.destinationWalletId === bank)).toBe(true);
    // Money already received stays where it is.
    expect(await balanceOf(ctx, instapay)).toBe('2000.00');
    await receive(id, returns[2]!.id, { receivedDate: '2026-04-15' });
    expect(await balanceOf(ctx, bank)).toBe('2000.00');
  });

  it('without an effective date it applies from today', async () => {
    const { body } = await create({ maturityDate: '2027-01-15', durationYears: 1 }); // monthly 2026-02-15 … 2027-01-15
    const res = await ctx.patch(`/api/certificates/${body.data.id}`, { returnWalletId: bank });
    const today = new Date().toISOString().slice(0, 10);
    for (const r of res.body.data.returns as { dueDate: string; destinationWalletId: number }[]) {
      expect(r.destinationWalletId).toBe(r.dueDate >= today ? bank : instapay);
    }
  });
});

describe('maturity payout', () => {
  it('the principal comes back to the maturity wallet as an asset, not income', async () => {
    const { body } = await create({ payoutFrequency: 'at_maturity', maturityDate: '2027-01-15', durationYears: 1 });
    const res = await ctx.post(`/api/certificates/${body.data.id}/redeem`, { date: '2027-01-15' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ redeemedDate: '2027-01-15', redemptionWalletId: bank, redemptionWalletName: 'البنك الرئيسي' });
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
    expect(await incomes()).toEqual([]);
    expect((await ctx.post(`/api/certificates/${body.data.id}/redeem`, { date: '2027-01-15' })).status).toBe(422);
  });

  it('with the final return and other proceeds in one step; the final return is never counted twice', async () => {
    const { body } = await create({ payoutFrequency: 'at_maturity', maturityDate: '2027-01-15', durationYears: 1 });
    const id = body.data.id;
    const res = await ctx.post(`/api/certificates/${id}/redeem`, { date: '2027-01-15', finalReturn: {}, otherProceeds: '150' });
    expect(res.status).toBe(200);
    expect(res.body.data.returns[0]).toMatchObject({ status: 'received', actualAmount: '24000.00' });
    expect(res.body.data).toMatchObject({ maturityIncomeAmount: '150.00' });
    expect(await balanceOf(ctx, instapay)).toBe('24000.00'); // interest → its destination
    expect(await balanceOf(ctx, bank)).toBe('100150.00'); // principal + proceeds → maturity wallet
    expect((await incomes()).map((i) => i.amount)).toEqual(['24000.00', '150.00']);
    // The proceeds income is managed from the certificate.
    const proceedsId = res.body.data.maturityIncomeTransactionId;
    expect((await ctx.del(`/api/income/${proceedsId}`)).status).toBe(422);

    // Undo the redemption: the principal and proceeds go; the received return stays.
    const undone = await ctx.del(`/api/certificates/${id}/redeem`);
    expect(undone.body.data).toMatchObject({ redeemedDate: null, maturityIncomeTransactionId: null });
    expect(await balanceOf(ctx, bank)).toBe('0.00');
    expect((await incomes()).map((i) => i.amount)).toEqual(['24000.00']);
    // Redeeming again cannot receive the final return a second time.
    const twice = await ctx.post(`/api/certificates/${id}/redeem`, { date: '2027-01-15', finalReturn: {} });
    expect(twice.status).toBe(422);
    expect(twice.body.error.fields).toHaveProperty('finalReturn');
    expect(await balanceOf(ctx, bank)).toBe('0.00');
  });

  it('a chosen wallet overrides the maturity destination', async () => {
    const { body } = await create();
    await ctx.post(`/api/certificates/${body.data.id}/redeem`, { date: '2028-01-15', walletId: funding });
    expect(await balanceOf(ctx, funding)).toBe('200000.00');
  });
});

describe('reports', () => {
  it('received interest is income of its month; principal funding and redemption are not', async () => {
    const { body } = await create({ payoutFrequency: 'quarterly' });
    await receive(body.data.id, body.data.returns[0].id, { receivedDate: '2026-04-15' });
    await ctx.post(`/api/certificates/${body.data.id}/redeem`, { date: '2026-04-20' });
    const r = (await ctx.get('/api/reports/monthly?year=2026&month=4')).body.data;
    expect(r.summary).toMatchObject({ totalIncome: '6000.00', totalExpenses: '0.00' });
    const o = (await ctx.get('/api/dashboard/overview?year=2026&month=4')).body.data;
    expect(o.kpis.monthlyIncome).toBe('6000.00');
    // Expected returns stay projections.
    expect((await ctx.get('/api/reports/monthly?year=2026&month=7')).body.data.summary.totalIncome).toBe('0.00');
  });
});
