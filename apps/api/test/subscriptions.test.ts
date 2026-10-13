/**
 * IPOs, subscriptions and rights issues end to end — illustrative data only
 * (TST* symbols, round numbers, example.com links), not real offerings:
 * offering terms and limits, applications (no money until confirmed),
 * payments (portfolio cash, wallet, idempotency, duplicate references),
 * partial / zero allocation, refunds and kept charges, delivered shares
 * (cost basis, idempotency, duplicate detection, linking history), rights
 * eligibility from the holding at the entitlement date, rights exercise /
 * sale / expiry / adjustment (no double use, also concurrently), points only
 * for verified steps, isolation, and the admin offering calendar.
 */
import { addDays, today } from '@pfm/shared';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let open: TestContext | null = null;
afterEach(async () => {
  const c = open;
  open = null;
  await c?.close();
});

const d = (days: number) => addDays(today(), -days);
const ahead = (days: number) => addDays(today(), days);

async function setup(capital = '50000') {
  ctx = await createTestContext();
  open = ctx;
  const bank = await createWallet(ctx, 'البنك', '50000.00', '2025-01-01');
  const res = await ctx.post('/api/investments/portfolios', { name: 'محفظة الاكتتابات', initialDate: d(200), initialCapital: capital });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { bank, p: res.body.data.portfolio.id as number };
}
const ok = (res: { status: number; body: any }, status = 200) => {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data;
};
const asset = async (p: number, name: string, symbol?: string) => ok(await ctx.post(`/api/investments/portfolios/${p}/assets`, { name, symbol }), 201).assetId as number;
const buy = async (p: number, body: Record<string, unknown>) => ok(await ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', ...body }), 201).transactionId as number;
const detail = async (p: number) => ok(await ctx.get(`/api/investments/portfolios/${p}`));
const holding = async (p: number, symbol: string) => (await detail(p)).holdings.find((h: any) => h.asset.symbol === symbol);
const counts = async () =>
  (await ctx.rawDb.query<{ t: number; m: number }>('SELECT (SELECT count(*)::int FROM investment_transactions) AS t, (SELECT count(*)::int FROM wallet_movements) AS m')).rows[0]!;

const IPO = {
  offeringType: 'ipo',
  companyName: 'شركة تجريبية للطرح',
  symbol: 'TSTI',
  subscriptionStart: d(10),
  subscriptionEnd: ahead(10),
  offerPrice: '10',
  minQuantity: '100',
  maxQuantity: '5000',
  quantityStep: '100',
  prospectusUrl: 'https://example.com/prospectus-tsti',
};
const offering = async (body: Record<string, unknown> = IPO) => ok(await ctx.post('/api/investments/offerings', body), 201).offeringId as number;
const application = async (body: Record<string, unknown>) => ok(await ctx.post('/api/investments/subscriptions/applications', body), 201).applicationId as number;
const appUrl = (id: number) => `/api/investments/subscriptions/applications/${id}`;
const app = async (id: number) => ok(await ctx.get(appUrl(id)));
const submit = async (id: number) => ok(await ctx.post(`${appUrl(id)}/submit`, {}));

describe('IPO: offering, application, payment, partial allocation, delivery, refund, completion', () => {
  it('moves money only when confirmed, keeps held money out of market value, adds exactly the delivered shares once, and reconciles', async () => {
    const { p } = await setup();
    const o = await offering();
    const od = ok(await ctx.get(`/api/investments/offerings/${o}`));
    expect(od.offering.verification).toBe('unverified');
    expect(od.state).toBe('open');
    // The same company, type and date again: refused.
    expect((await ctx.post('/api/investments/offerings', IPO)).status).toBe(409);

    const before = await detail(p);
    const c0 = await counts();
    // The offering's own limits: minimum, multiple.
    for (const q of ['50', '150', '6000']) expect((await ctx.post('/api/investments/subscriptions/applications', { offeringId: o, portfolioId: p, applicationDate: d(8), requestedQuantity: q })).status).toBe(422);
    const a = await application({ offeringId: o, portfolioId: p, applicationDate: d(8), requestedQuantity: '1000', expectedFees: '5' });
    let v = await app(a);
    expect(v.state).toBe('draft');
    expect(v.financials).toMatchObject({ requiredFunding: '10005.00', paid: '0.00', held: '0.00', paymentStatus: 'unpaid', allocationStatus: 'not_announced' });
    // An application moves nothing.
    expect(await counts()).toEqual(c0);
    expect((await detail(p)).figures).toEqual(before.figures);
    expect((await ctx.post(`${appUrl(a)}/payments`, { date: d(7), amount: '100' })).status).toBe(422);

    v = await submit(a);
    expect(v.state).toBe('awaiting_payment');
    const rid = randomUUID();
    v = ok(await ctx.post(`${appUrl(a)}/payments`, { date: d(7), amount: '10005', reference: 'BANK-1', requestId: rid }));
    expect(v.state).toBe('paid');
    expect(v.financials).toMatchObject({ paid: '10005.00', held: '10005.00', paymentStatus: 'paid', outstanding: '0.00' });
    // A retried request records nothing new; the same bank reference again is refused; more than required is refused.
    ok(await ctx.post(`${appUrl(a)}/payments`, { date: d(7), amount: '10005', reference: 'BANK-1', requestId: rid }));
    expect((await counts()).t).toBe(c0.t + 1);
    expect((await ctx.post(`${appUrl(a)}/payments`, { date: d(7), amount: '1', reference: 'bank-1' })).status).toBe(409);
    expect((await ctx.post(`${appUrl(a)}/payments`, { date: d(7), amount: '1' })).status).toBe(422);

    // Paid, not invested: cash → held; the value doesn't move; no holding, nothing in market value.
    let f = (await detail(p)).figures;
    expect(Number(before.figures.cash) - Number(f.cash)).toBe(10005);
    expect(f).toMatchObject({ subscriptionFunds: '10005.00', value: before.figures.value, holdingsValue: before.figures.holdingsValue, totalReturn: before.figures.totalReturn, contributions: before.figures.contributions });
    expect(await holding(p, 'TSTI')).toBeUndefined();
    expect((await ctx.get('/api/investments')).body.data.totals.subscriptionFunds).toBe('10005.00');

    // No refund before the result is final.
    expect((await ctx.post(`${appUrl(a)}/refunds`, { date: d(3), amount: '1' })).status).toBe(422);
    v = ok(await ctx.post(`${appUrl(a)}/allocations`, { resultDate: d(3), quantity: '300', fees: '3', reference: 'نتيجة تخصيص تجريبية' }));
    expect(v.state).toBe('partially_allocated');
    expect(v.financials).toMatchObject({ allocationStatus: 'in_progress', allocatedQuantity: '300', expectedRefund: null, unallocatedQuantity: null });
    expect((await ctx.post(`${appUrl(a)}/allocations`, { resultDate: d(3), quantity: '800' })).status).toBe(422);
    expect((await ctx.post(`${appUrl(a)}/complete`, {})).status).toBe(422);
    v = ok(await ctx.post(`${appUrl(a)}/allocation-final`, { date: d(2), reference: 'https://example.com/results' }));
    // The refund due: paid − (300 × 10 + 3 fees) — not unallocated × price.
    expect(v.financials).toMatchObject({ allocationStatus: 'partial', unallocatedQuantity: '700', expectedRefund: '7002.00', refundStatus: 'pending', undeliveredQuantity: '300' });
    expect((await ctx.post(`${appUrl(a)}/complete`, {})).status).toBe(422);

    // Delivery: a purchase at the charged price + fees, from the held money — once.
    const alloc = v.allocations[0].id as number;
    const rid2 = randomUUID();
    v = ok(await ctx.post(`/api/investments/subscriptions/allocations/${alloc}/deliver`, { deliveredOn: d(1), newAssetName: 'سهم الطرح التجريبي', newAssetSymbol: 'TSTI', requestId: rid2 }));
    expect(v.financials).toMatchObject({ deliveredQuantity: '300', deliveredCost: '3003.00', held: '7002.00', undeliveredQuantity: '0' });
    const c1 = await counts();
    ok(await ctx.post(`/api/investments/subscriptions/allocations/${alloc}/deliver`, { deliveredOn: d(1), newAssetName: 'سهم الطرح التجريبي', newAssetSymbol: 'TSTI', requestId: rid2 }));
    expect((await ctx.post(`/api/investments/subscriptions/allocations/${alloc}/deliver`, { deliveredOn: d(1), newAssetName: 'سهم الطرح التجريبي', newAssetSymbol: 'TSTI' })).status).toBe(422);
    expect(await counts()).toEqual(c1);
    expect(await holding(p, 'TSTI')).toMatchObject({ quantity: '300', costBasis: '3003.00', averageCost: '10.0100' });
    // The purchase belongs to the application: not corrected from the transaction list.
    const deliveryTx = v.allocations[0].transactionId as number;
    expect((await ctx.post(`/api/investments/transactions/${deliveryTx}/correct`, { reason: 'x', transaction: { type: 'buy', tradeDate: d(1), assetId: v.application.assetId, quantity: '301', unitPrice: '10' } })).status).toBe(422);

    expect((await ctx.post(`${appUrl(a)}/refunds`, { date: d(1), amount: '7003' })).status).toBe(422);
    v = ok(await ctx.post(`${appUrl(a)}/refunds`, { date: d(1), amount: '7002', reference: 'BANK-R1' }));
    expect(v.financials).toMatchObject({ refunded: '7002.00', held: '0.00', refundStatus: 'received', expectedRefund: '0.00' });
    f = (await detail(p)).figures;
    expect(Number(before.figures.cash) - Number(f.cash)).toBe(3003);
    expect(f).toMatchObject({ subscriptionFunds: '0.00', value: before.figures.value, realized: '0.00' });

    v = ok(await ctx.post(`${appUrl(a)}/complete`, {}));
    expect(v.state).toBe('completed');
    expect((await ctx.post(`${appUrl(a)}/review`, { review: 'قصير' })).status).toBe(400);
    ok(await ctx.post(`${appUrl(a)}/review`, { review: 'خُصص 30% فقط؛ في المرة القادمة أراجع نسبة التغطية المتوقعة قبل تجميد المبلغ كله.' }));

    const ov = ok(await ctx.get('/api/investments/subscriptions/overview'));
    expect(ov.actual).toMatchObject({ applications: 1, requestedAmount: '10000.00', paid: '10005.00', refundsReceived: '7002.00', allocatedShares: '300', deliveredShares: '300', acquisitionCost: '3003.00', unallocatedShares: '700' });
    expect(ov.pending).toMatchObject({ held: '0.00', refundsPending: '0.00' });
    expect(ov.byGroup.completed).toBe(1);
    const ledger = ok(await ctx.get('/api/investments/subscriptions/cash'));
    expect(ledger.map((r: any) => r.role).sort()).toEqual(['delivery', 'payment', 'refund']);
  });
});

describe('zero allocation, kept charges, rejection, cancellation', () => {
  it('refunds what is actually due, expenses kept charges, and closes applications without inventing money', async () => {
    const { p } = await setup();
    const o = await offering({ ...IPO, minQuantity: null, quantityStep: null, maxQuantity: null });
    const before = await detail(p);

    // Zero allocation: 10 kept by the bank, 4990 refunded → "refunded".
    const a = await application({ offeringId: o, portfolioId: p, applicationDate: d(8), requestedQuantity: '500' });
    await submit(a);
    ok(await ctx.post(`${appUrl(a)}/payments`, { date: d(7), amount: '5000' }));
    let v = ok(await ctx.post(`${appUrl(a)}/allocation-final`, { date: d(2) }));
    expect(v.state).toBe('zero_allocated');
    expect(v.financials).toMatchObject({ allocationStatus: 'none', unallocatedQuantity: '500', expectedRefund: '5000.00' });
    expect((await ctx.post(`${appUrl(a)}/charges`, { date: d(2), amount: '5001', reason: 'x' })).status).toBe(422);
    ok(await ctx.post(`${appUrl(a)}/charges`, { date: d(2), amount: '10', reason: 'مصاريف بنكية غير مستردة (تجريبي)' }));
    v = ok(await ctx.post(`${appUrl(a)}/refunds`, { date: d(1), amount: '4990' }));
    expect((await ctx.post(`${appUrl(a)}/allocation-final/undo`, {})).status).toBe(422);
    v = ok(await ctx.post(`${appUrl(a)}/complete`, {}));
    expect(v.state).toBe('refunded');
    const f = (await detail(p)).figures;
    expect(Number(before.figures.value) - Number(f.value)).toBe(10);
    expect(f).toMatchObject({ standaloneCosts: '10.00', subscriptionFunds: '0.00' });

    // Rejected after payment: the refund stays pending until it is received.
    const b = await application({ offeringId: o, portfolioId: p, applicationDate: d(8), requestedQuantity: '100' });
    expect((await ctx.post(`${appUrl(b)}/reject`, { reason: 'x' })).status).toBe(422); // a draft is cancelled, not rejected
    await submit(b);
    ok(await ctx.post(`${appUrl(b)}/payments`, { date: d(7), amount: '1000' }));
    v = ok(await ctx.post(`${appUrl(b)}/reject`, { reason: 'رفض تجريبي: بيانات الحساب غير مطابقة' }));
    expect(v.state).toBe('rejected');
    expect(v.financials).toMatchObject({ refundStatus: 'pending', expectedRefund: '1000.00', held: '1000.00' });
    v = ok(await ctx.post(`${appUrl(b)}/refunds`, { date: d(1), amount: '1000' }));
    expect(v.financials).toMatchObject({ refundStatus: 'received', held: '0.00' });

    // A submitted application with a result can't be cancelled; a draft can, and can be deleted.
    const c = await application({ offeringId: o, portfolioId: p, applicationDate: d(8), requestedQuantity: '100' });
    await submit(c);
    ok(await ctx.post(`${appUrl(c)}/allocations`, { resultDate: d(2), quantity: '100' }));
    expect((await ctx.post(`${appUrl(c)}/cancel`, { reason: 'x' })).status).toBe(422);
    const dr = await application({ offeringId: o, portfolioId: p, applicationDate: d(8), requestedQuantity: '100' });
    expect((await ctx.post(`${appUrl(dr)}/cancel`, { reason: 'غيرت رأيي' })).body.data.state).toBe('cancelled');
    const dr2 = await application({ offeringId: o, portfolioId: p, applicationDate: d(8), requestedQuantity: '100' });
    expect((await ctx.del(appUrl(dr2))).status).toBe(204);
    expect((await ctx.del(appUrl(c))).status).toBe(422);
    // Delivery needs the money: nothing paid for c.
    const cv = await app(c);
    expect((await ctx.post(`/api/investments/subscriptions/allocations/${cv.allocations[0].id}/deliver`, { deliveredOn: d(1), newAssetName: 'سهم', newAssetSymbol: 'TSTI', confirmNotDuplicate: true })).status).toBe(422);
  });
});

describe('wallet funding and undo', () => {
  it('a payment from a wallet is a linked deposit; a refund to a wallet a linked withdrawal; undo restores both', async () => {
    const { bank, p } = await setup('1000');
    const o = await offering({ ...IPO, minQuantity: null, quantityStep: null, maxQuantity: null });
    const a = await application({ offeringId: o, portfolioId: p, applicationDate: d(8), requestedQuantity: '200' });
    await submit(a);
    // A stand-alone portfolio never touches a wallet.
    expect((await ctx.post(`${appUrl(a)}/payments`, { date: d(7), amount: '2000', source: 'wallet', walletId: bank })).status).toBe(422);
    ok(await ctx.post(`/api/investments/portfolios/${p}/funding-mode`, { fundingMode: 'linked', confirm: true }));
    const before = await detail(p);
    let v = ok(await ctx.post(`${appUrl(a)}/payments`, { date: d(7), amount: '2000', source: 'wallet', walletId: bank }));
    expect(await balanceOf(ctx, bank)).toBe('48000.00');
    expect(v.cash.map((c: any) => c.role).sort()).toEqual(['funding', 'payment']);
    let f = (await detail(p)).figures;
    expect(f.cash).toBe(before.figures.cash);
    expect(f.subscriptionFunds).toBe('2000.00');
    expect(Number(f.contributions) - Number(before.figures.contributions)).toBe(2000);

    ok(await ctx.post(`${appUrl(a)}/allocation-final`, { date: d(2) }));
    v = ok(await ctx.post(`${appUrl(a)}/refunds`, { date: d(1), amount: '2000', destination: 'wallet', walletId: bank }));
    expect(await balanceOf(ctx, bank)).toBe('50000.00');
    // Undo the refund (its withdrawal first), then the payment (then its deposit).
    const refund = v.cash.find((c: any) => c.role === 'refund').transactionId;
    v = ok(await ctx.post(`${appUrl(a)}/cash/${refund}/undo`, { reason: 'سُجل بالخطأ' }));
    expect(await balanceOf(ctx, bank)).toBe('48000.00');
    expect(v.financials.held).toBe('2000.00');
    const payment = v.cash.find((c: any) => c.role === 'payment' && !c.reversedAt).transactionId;
    v = ok(await ctx.post(`${appUrl(a)}/cash/${payment}/undo`, { reason: 'سُجل بالخطأ' }));
    expect(await balanceOf(ctx, bank)).toBe('50000.00');
    f = (await detail(p)).figures;
    expect(f).toMatchObject({ cash: before.figures.cash, subscriptionFunds: '0.00', contributions: before.figures.contributions });
    expect(v.cash.every((c: any) => c.reversedAt)).toBe(true);
  });
});

describe('rights issues', () => {
  it('eligibility from the holding at the entitlement date, exercise through an application, sale, no double use (also concurrently)', async () => {
    const { p } = await setup();
    const s = await asset(p, 'سهم حقوق تجريبي', 'TSTR');
    await buy(p, { assetId: s, quantity: '100', unitPrice: '20', tradeDate: d(60) });
    await buy(p, { assetId: s, quantity: '60', unitPrice: '22', tradeDate: d(5) }); // after the ex-date: not eligible
    const terms = {
      offeringType: 'rights',
      companyName: 'شركة الحقوق التجريبية',
      symbol: 'TSTR',
      exDate: d(20),
      recordDate: d(19),
      subscriptionStart: d(10),
      subscriptionEnd: ahead(10),
      offerPrice: '5',
      ratioNew: '1',
      ratioBase: '4',
      entitlementRounding: 'round_down',
      excessAllowed: true,
      rightsTradable: true,
      rightsTradingStart: d(10),
      rightsTradingEnd: ahead(5),
      sourceName: 'إفصاح تجريبي',
    };
    const o = await offering(terms);
    const od = ok(await ctx.get(`/api/investments/offerings/${o}`));
    expect(od.eligibility).toHaveLength(1);
    expect(od.eligibility[0]).toMatchObject({ status: 'theoretical', entitlementDate: d(21), result: { held: '100', entitled: '25', maxAmount: '125.00' } });

    // Today's 160 shares are not the eligible holding.
    expect((await ctx.post(`/api/investments/offerings/${o}/entitlement`, { assetId: s, eligibleQuantity: '160', eligibility: 'theoretical' })).status).toBe(422);
    const ent = ok(await ctx.post(`/api/investments/offerings/${o}/entitlement`, { assetId: s, eligibleQuantity: '100', eligibility: 'theoretical' }), 201);
    const r = ent.actionId as number;
    expect(ent.rights.position).toMatchObject({ entitled: '25', remaining: '25', estimatedCost: '125.00' });
    expect(ent.rights.action).toMatchObject({ offeringId: o, eligibilityStatus: 'theoretical', rightsTradable: true });
    expect((await ctx.post(`/api/investments/offerings/${o}/entitlement`, { assetId: s, eligibleQuantity: '100', eligibility: 'confirmed' })).status).toBe(409);
    expect((await ctx.post(`/api/investments/rights/${r}/eligibility`, { eligibleQuantity: '120' })).status).toBe(422);

    // A future entitlement date is never filled with today's holding.
    const later = await offering({ ...terms, exDate: ahead(20), recordDate: ahead(21), subscriptionStart: ahead(25), subscriptionEnd: ahead(35), rightsTradingStart: null, rightsTradingEnd: null, companyName: 'طرح حقوق لاحق' });
    const ld = ok(await ctx.get(`/api/investments/offerings/${later}`));
    expect(ld.eligibility[0]).toMatchObject({ status: 'unverified', result: null });
    expect((await ctx.post(`/api/investments/offerings/${later}/entitlement`, { assetId: s, eligibleQuantity: '160', eligibility: 'theoretical' })).status).toBe(422);

    // Rights applications need the entitlement; 20 by rights + 10 excess.
    expect((await ctx.post('/api/investments/subscriptions/applications', { offeringId: o, portfolioId: p, applicationDate: d(3), requestedQuantity: '20' })).status).toBe(422);
    const a = await application({ offeringId: o, portfolioId: p, applicationDate: d(3), requestedQuantity: '30', rightsActionId: r, rightsQuantity: '20' });
    let pos = ok(await ctx.get(`/api/investments/rights/${r}`)).position;
    expect(pos.exercised).toBe('0'); // a draft uses nothing
    await submit(a);
    pos = ok(await ctx.get(`/api/investments/rights/${r}`)).position;
    expect(pos).toMatchObject({ exercised: '20', remaining: '5', pendingExercise: '20' });
    const b = await application({ offeringId: o, portfolioId: p, applicationDate: d(3), requestedQuantity: '6', rightsActionId: r, rightsQuantity: '6' });
    expect((await ctx.post(`${appUrl(b)}/submit`, {})).status).toBe(422);

    // Sell 3 rights: cash in, realized in full (no cost), listed in the realized report.
    const before = await detail(p);
    let rv = ok(await ctx.post(`/api/investments/rights/${r}/sell`, { date: d(2), quantity: '3', unitPrice: '1.5', fees: '0.5' }));
    expect(rv.position).toMatchObject({ sold: '3', remaining: '2', saleProceeds: '4.00' });
    const f = (await detail(p)).figures;
    expect(Number(f.cash) - Number(before.figures.cash)).toBe(4);
    expect(Number(f.realized) - Number(before.figures.realized)).toBe(4);
    const rep = ok(await ctx.get('/api/investments/realized'));
    expect(rep.rows.find((x: any) => x.kind === 'rights_sale')).toMatchObject({ quantity: '3', proceeds: '4.00', costOfSold: '0.00', realized: '4.00' });
    expect((await ctx.post(`/api/investments/rights/${r}/sell`, { date: d(2), quantity: '3', unitPrice: '1' })).status).toBe(422);
    // Two sales of the last 2 at the same time: only one goes through.
    const both = await Promise.all([ctx.post(`/api/investments/rights/${r}/sell`, { date: d(1), quantity: '2', unitPrice: '1' }), ctx.post(`/api/investments/rights/${r}/sell`, { date: d(1), quantity: '2', unitPrice: '1' })]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 422]);
    pos = ok(await ctx.get(`/api/investments/rights/${r}`)).position;
    expect(pos).toMatchObject({ remaining: '0', sold: '5' });
    // Used rights: the entitlement can't be cancelled; the corporate-actions history shows the position.
    expect((await ctx.post(`/api/investments/corporate-actions/${r}/cancel`, { reason: 'x' })).status).toBe(422);
    const hist = ok(await ctx.get('/api/investments/corporate-actions')).rows.find((x: any) => x.key === `a${r}`);
    expect(hist.state).toBe('partially_subscribed');

    // Cancelling the application gives its rights back; undoing a sale reverses it (kept with the reason).
    ok(await ctx.post(`${appUrl(a)}/cancel`, { reason: 'تراجعت عن الاكتتاب' }));
    rv = ok(await ctx.get(`/api/investments/rights/${r}`));
    expect(rv.position).toMatchObject({ exercised: '0', remaining: '20' });
    const sale = rv.movements.find((m: any) => m.kind === 'sale' && !m.voidedAt);
    rv = ok(await ctx.post(`/api/investments/rights/movements/${sale.id}/void`, { reason: 'تصحيح' }));
    expect(sale.quantity).toBe('3.0000');
    expect(rv.position).toMatchObject({ sold: '2', remaining: '23' });
    const reversed = (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_transactions WHERE id = $1 AND reversed_at IS NOT NULL', [sale.transactionId])).rows[0]!.n;
    expect(reversed).toBe(1);
  });

  it('expiry after the period (once), official adjustments, never below what is used', async () => {
    const { p } = await setup();
    const s = await asset(p, 'سهم منتهي الحقوق', 'TSTE');
    await buy(p, { assetId: s, quantity: '100', unitPrice: '10', tradeDate: d(90) });
    const c = ok(await ctx.post('/api/investments/corporate-actions', { action: { actionType: 'rights', assetId: s, exDate: d(60), ratioNew: '1', ratioBase: '10', eligibleQuantity: '100', subscriptionPrice: '8', subscriptionEnd: d(30) } }), 201);
    const r = c.actionId as number;
    expect((await ctx.post(`/api/investments/rights/${r}/expire`, { date: d(31) })).status).toBe(422); // inside the period
    let rv = ok(await ctx.post(`/api/investments/rights/${r}/expire`, { date: d(29) }));
    expect(rv.position).toMatchObject({ expired: '10', remaining: '0' });
    expect((await ctx.post(`/api/investments/rights/${r}/expire`, { date: d(28) })).status).not.toBe(200);
    expect((await ctx.post(`/api/investments/rights/${r}/adjust`, { date: d(28), quantity: '-1', reason: 'تصحيح' })).status).toBe(422);
    rv = ok(await ctx.post(`/api/investments/rights/${r}/adjust`, { date: d(28), quantity: '2', reason: 'تصحيح رسمي تجريبي' }));
    expect(rv.position).toMatchObject({ adjustments: '2', remaining: '2' });
    expect(ok(await ctx.get(`/api/investments/corporate-actions/${r}`)).state).toBe('expired');
  });
});

describe('history: shares already recorded', () => {
  it('flags the likely duplicate, links the existing purchase (no new shares or cash) and reconciles', async () => {
    const { p } = await setup();
    const s = await asset(p, 'سهم اكتتاب قديم', 'TSTH');
    const existing = await buy(p, { assetId: s, quantity: '200', unitPrice: '8', tradeDate: d(100) });
    const o = await offering({ ...IPO, symbol: 'TSTH', companyName: 'طرح قديم تجريبي', subscriptionStart: d(130), subscriptionEnd: d(120), offerPrice: '8', minQuantity: null, quantityStep: null, maxQuantity: null });
    // Not historical: outside the window.
    const late = await application({ offeringId: o, portfolioId: p, applicationDate: d(110), requestedQuantity: '500' });
    expect((await ctx.post(`${appUrl(late)}/submit`, {})).status).toBe(422);
    const a = await application({ offeringId: o, portfolioId: p, applicationDate: d(125), requestedQuantity: '500', historical: true });
    await submit(a);
    let v = ok(await ctx.post(`${appUrl(a)}/allocations`, { resultDate: d(110), quantity: '200' }));
    expect(v.candidates.map((c: any) => c.transactionId)).toContain(existing);
    const alloc = v.allocations[0].id;
    const before = await detail(p);
    const c0 = await counts();
    const dup = await ctx.post(`/api/investments/subscriptions/allocations/${alloc}/deliver`, { deliveredOn: d(100), assetId: s });
    expect(dup.status).toBe(409);
    v = ok(await ctx.post(`/api/investments/subscriptions/allocations/${alloc}/link`, { transactionId: existing }));
    expect(v.allocations[0]).toMatchObject({ linkedExisting: true, transactionId: existing });
    expect(v.financials).toMatchObject({ paymentStatus: 'covered', linkedQuantity: '200', linkedCost: '1600.00' });
    expect(await counts()).toEqual(c0);
    expect((await detail(p)).figures).toEqual(before.figures);
    // The purchase already was the payment: no second payment; the same purchase can't be linked twice.
    expect((await ctx.post(`${appUrl(a)}/payments`, { date: d(100), amount: '100' })).status).toBe(422);
    ok(await ctx.post(`${appUrl(a)}/allocation-final`, { date: d(100) }));
    v = ok(await ctx.post(`${appUrl(a)}/complete`, {}));
    expect(v.state).toBe('completed');
    const ov = ok(await ctx.get('/api/investments/subscriptions/overview'));
    expect(ov.actual).toMatchObject({ deliveredShares: '200', acquisitionCost: '1600.00', paid: '0.00' });
  });
});

describe('points', () => {
  it('awards subscription steps only when the server can verify them — once, never for amounts, drafts or unconfirmed results', async () => {
    const { p } = await setup();
    const task = (v: any, id: string) => v.tasks.find((t: any) => t.id === id).status;
    const o = await offering();
    const d0 = await application({ offeringId: o, portfolioId: p, applicationDate: d(8), requestedQuantity: '100' });
    let v = ok(await ctx.get('/api/investments/rewards'));
    expect(task(v, 't_record_offering')).toBe('completed');
    expect(task(v, 't_track_application')).toBe('not_started'); // a draft is not a submitted application
    ok(await ctx.post(`${appUrl(d0)}/cancel`, { reason: 'x' }));

    const a = await application({ offeringId: o, portfolioId: p, applicationDate: d(8), requestedQuantity: '100' });
    await submit(a);
    ok(await ctx.post(`${appUrl(a)}/payments`, { date: d(7), amount: '1000' }));
    ok(await ctx.post(`${appUrl(a)}/allocations`, { resultDate: d(3), quantity: '100' }));
    v = ok(await ctx.get('/api/investments/rewards'));
    expect(task(v, 't_track_application')).toBe('completed');
    expect(task(v, 't_record_allocation')).toBe('not_started'); // not final yet
    ok(await ctx.post(`${appUrl(a)}/allocation-final`, { date: d(2) }));
    const alloc = (await app(a)).allocations[0].id;
    ok(await ctx.post(`/api/investments/subscriptions/allocations/${alloc}/deliver`, { deliveredOn: d(1), newAssetName: 'سهم الطرح', newAssetSymbol: 'TSTI' }));
    ok(await ctx.post(`${appUrl(a)}/complete`, {}));
    ok(await ctx.post(`${appUrl(a)}/review`, { review: 'خُصص الطلب كاملاً؛ سأتابع موعد القيد قبل الاكتتاب التالي.' }));
    ok(await ctx.get(`/api/investments/offerings/${o}`)); // an official link: the announcement review
    v = ok(await ctx.get('/api/investments/rewards'));
    for (const id of ['t_offering_review', 't_record_allocation', 't_reconcile_subscription', 't_subscription_review']) expect(task(v, id), id).toBe('completed');
    expect(v.achievements.find((x: any) => x.id === 'a_subscription_cycle').earned).toBe(true);
    const total = v.summary.totalPoints;
    // Re-reading or recording more doesn't award twice.
    const again = ok(await ctx.get('/api/investments/rewards'));
    expect(again.summary.totalPoints).toBe(total);
    expect(again.newlyAwarded).toHaveLength(0);
    const ledger = (await ctx.rawDb.query<{ rule: string }>(`SELECT rule FROM stock_points_ledger WHERE rule LIKE 't\\_%' AND (rule LIKE '%subscription%' OR rule LIKE '%offering%' OR rule LIKE '%allocation%' OR rule LIKE '%application%')`)).rows;
    expect(new Set(ledger.map((r) => r.rule)).size).toBe(ledger.length);
  });
});

describe('isolation', () => {
  it("another account can't see or touch your offerings, applications, allocations or rights", async () => {
    const { p } = await setup();
    const s = await asset(p, 'سهم', 'TSTR');
    await buy(p, { assetId: s, quantity: '100', unitPrice: '10', tradeDate: d(60) });
    const o = await offering();
    const a = await application({ offeringId: o, portfolioId: p, applicationDate: d(8), requestedQuantity: '100' });
    await submit(a);
    ok(await ctx.post(`${appUrl(a)}/payments`, { date: d(7), amount: '1000' }));
    const alloc = ok(await ctx.post(`${appUrl(a)}/allocations`, { resultDate: d(3), quantity: '100' })).allocations[0].id;
    const r = ok(await ctx.post('/api/investments/corporate-actions', { action: { actionType: 'rights', assetId: s, exDate: d(30), ratioNew: '1', ratioBase: '10', eligibleQuantity: '100', subscriptionPrice: '8' } }), 201).actionId;

    const other = await ctx.registerUser('user.b@example.com', testPhone());
    const as = (m: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => ctx.request(m, url, body, other.cookie);
    for (const [m, url, body] of [
      ['GET', `/api/investments/offerings/${o}`],
      ['PUT', `/api/investments/offerings/${o}`, IPO],
      ['GET', appUrl(a)],
      ['POST', `${appUrl(a)}/payments`, { date: d(7), amount: '1' }],
      ['POST', `${appUrl(a)}/allocation-final`, { date: d(2) }],
      ['POST', `/api/investments/subscriptions/allocations/${alloc}/deliver`, { deliveredOn: d(1), newAssetName: 'x' }],
      ['GET', `/api/investments/rights/${r}`],
      ['POST', `/api/investments/rights/${r}/sell`, { date: d(1), quantity: '1', unitPrice: '1' }],
    ] as const) {
      expect((await as(m, url, body)).status, `${m} ${url}`).toBe(404);
    }
    expect((await as('GET', '/api/investments/offerings')).body.data).toEqual([]);
    expect((await as('GET', '/api/investments/subscriptions/applications')).body.data).toEqual([]);
    expect((await as('GET', '/api/investments/rights')).body.data).toEqual([]);
    // Unauthenticated: 401.
    expect((await ctx.request('GET', '/api/investments/offerings')).status).toBe(401);
  });
});

describe('admin offering calendar', () => {
  it('admins publish official offerings with their source; users follow a copy, see changes and take them', async () => {
    await setup();
    const user = await ctx.registerUser('investor@example.com', testPhone());
    const as = (m: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) => ctx.request(m, url, body, user.cookie);
    await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
    const body = { ...IPO, companyName: 'طرح تقويم تجريبي', symbol: 'TSTC' };
    // An official entry needs its source and the date it was checked.
    expect((await ctx.post('/api/admin/market/offerings', body)).status).toBe(400);
    const id = ok(await ctx.post('/api/admin/market/offerings', { ...body, verifiedOn: d(1) }), 201).id as number;
    expect((await as('POST', '/api/admin/market/offerings', { ...body, verifiedOn: d(1) })).status).toBe(403);
    expect((await as('GET', '/api/admin/market/offerings')).status).toBe(403);

    let list = (await as('GET', '/api/investments/offerings')).body.data;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ offeringId: null, catalogId: id, verification: 'official', state: 'open' });
    const f1 = await as('POST', `/api/investments/offerings/catalog/${id}/follow`, {});
    expect(f1.status).toBe(201);
    const mine = f1.body.data.offeringId;
    const f2 = await as('POST', `/api/investments/offerings/catalog/${id}/follow`, {});
    expect(f2.status).toBe(200);
    expect(f2.body.data.offeringId).toBe(mine);
    list = (await as('GET', '/api/investments/offerings')).body.data;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ offeringId: mine, verification: 'official', catalogChanged: false });

    // The admin corrects the price: the user's copy keeps its terms and shows the change until they take it.
    ok(await ctx.put(`/api/admin/market/offerings/${id}`, { ...body, offerPrice: '11', verifiedOn: d(0) }));
    expect((ok(await ctx.get('/api/admin/market/offerings')) as any[]).find((x) => x.id === id).followers).toBe(1);
    list = (await as('GET', '/api/investments/offerings')).body.data;
    expect(list[0]).toMatchObject({ catalogChanged: true, offerPrice: '10.0000' });
    const synced = await as('POST', `/api/investments/offerings/${mine}/sync`, {});
    expect(synced.status).toBe(200);
    expect(synced.body.data.offering).toMatchObject({ offerPrice: '11.0000', verification: 'official' });
    expect(synced.body.data.catalog.changed).toBe(false);

    // Archived entries are no longer offered to accounts that don't follow them.
    ok(await ctx.post(`/api/admin/market/offerings/${id}/status`, { status: 'archived' }));
    expect((await ctx.get('/api/investments/offerings')).body.data).toEqual([]);
    expect((await as('GET', '/api/investments/offerings')).body.data).toHaveLength(1);
  });
});

describe('deleting a portfolio', () => {
  it('takes its applications, money and rights records with it (offerings you follow stay)', async () => {
    const { p } = await setup();
    const s = await asset(p, 'سهم', 'TSTR');
    await buy(p, { assetId: s, quantity: '100', unitPrice: '10', tradeDate: d(60) });
    const o = await offering();
    const a = await application({ offeringId: o, portfolioId: p, applicationDate: d(8), requestedQuantity: '100' });
    await submit(a);
    ok(await ctx.post(`${appUrl(a)}/payments`, { date: d(7), amount: '1000' }));
    const r = ok(await ctx.post('/api/investments/corporate-actions', { action: { actionType: 'rights', assetId: s, exDate: d(30), ratioNew: '1', ratioBase: '10', eligibleQuantity: '100', subscriptionPrice: '8', subscriptionEnd: ahead(5) } }), 201).actionId;
    ok(await ctx.post(`/api/investments/rights/${r}/sell`, { date: d(1), quantity: '2', unitPrice: '1' }));
    expect((await ctx.del(`/api/investments/portfolios/${p}`)).status).toBe(204);
    for (const t of ['investment_subscription_applications', 'investment_rights_movements', 'investment_transactions']) {
      expect((await ctx.rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]!.n, t).toBe(0);
    }
    expect(ok(await ctx.get('/api/investments/offerings'))).toHaveLength(1);
  });
});
