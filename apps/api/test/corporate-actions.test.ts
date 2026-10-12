/**
 * Corporate actions end to end — illustrative data only (TST* symbols, round
 * numbers), not official EGX announcements:
 * bonus shares, splits / reverse splits, rights (full, partial, none),
 * spin-offs (known and pending cost), fractions (rounded down, cash in lieu,
 * kept), cash dividends (record date, cancellation, eligibility after a
 * bonus), duplicates and idempotency, cancellation safeguards, valuation /
 * profit regression, the unified history, isolation, and no wallet effects.
 */
import { addDays, today } from '@pfm/shared';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let open: TestContext | null = null;
afterEach(async () => {
  const c = open;
  open = null;
  await c?.close();
});

const d = (days: number) => addDays(today(), -days);

async function setup(capital = '20000') {
  ctx = await createTestContext();
  open = ctx;
  const bank = await createWallet(ctx, 'البنك', '50000.00', '2025-01-01');
  const res = await ctx.post('/api/investments/portfolios', { name: 'محفظة الاختبار', initialDate: d(200), initialCapital: capital });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { bank, p: res.body.data.portfolio.id as number };
}
const asset = async (p: number, name: string, symbol?: string) => {
  const res = await ctx.post(`/api/investments/portfolios/${p}/assets`, { name, symbol });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.assetId as number;
};
const tx = async (p: number, body: Record<string, unknown>) => {
  const res = await ctx.post(`/api/investments/portfolios/${p}/transactions`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.transactionId as number;
};
const price = async (a: number, value: string, date: string) => expect((await ctx.put(`/api/investments/assets/${a}/price`, { price: value, priceDate: date })).status).toBe(200);
const detail = async (p: number) => (await ctx.get(`/api/investments/portfolios/${p}`)).body.data;
const holding = async (p: number, a: number) => (await detail(p)).holdings.find((h: any) => h.asset.id === a);
const create = async (action: Record<string, unknown>, apply = false) => {
  const res = await ctx.post('/api/investments/corporate-actions', { action, apply });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.action;
};
const counts = async () => (await ctx.rawDb.query<{ t: number; m: number }>('SELECT (SELECT count(*)::int FROM investment_transactions) AS t, (SELECT count(*)::int FROM wallet_movements) AS m')).rows[0]!;

describe('bonus shares', () => {
  it('1 free for every 5: quantity up, total cost unchanged, average cost down, no income or cash; prices before are adjusted for valuation only', async () => {
    const { bank, p } = await setup();
    const a = await asset(p, 'سهم تجريبي أ', 'TSTA');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '50', fees: '10' });
    await price(a, '60', d(40));
    const before = await detail(p);
    const c0 = await counts();
    const wallet = await balanceOf(ctx, bank);

    // Eligibility comes from the history: more than held the day before the ex-date is refused.
    expect((await ctx.post('/api/investments/corporate-actions', { action: { actionType: 'bonus', assetId: a, exDate: d(32), effectiveDate: d(30), ratioNew: '1', ratioBase: '5', eligibleQuantity: '150' } })).status).toBe(422);
    const held = (await ctx.get(`/api/investments/assets/${a}/held?date=${d(33)}`)).body.data;
    expect(held.quantity).toBe('100');

    const rid = randomUUID();
    const body = { action: { actionType: 'bonus', assetId: a, announcementDate: d(45), exDate: d(32), recordDate: d(31), effectiveDate: d(30), ratioNew: '1', ratioBase: '5', eligibleQuantity: '100', sourceReference: 'إفصاح تجريبي', requestId: rid }, apply: true };
    const r1 = await ctx.post('/api/investments/corporate-actions', body);
    expect(r1.status, JSON.stringify(r1.body)).toBe(201);
    // A retried request returns the same action; a second action of the same day is refused.
    const r2 = await ctx.post('/api/investments/corporate-actions', body);
    expect(r2.status).toBe(200);
    expect(r2.body.data.actionId).toBe(r1.body.data.actionId);
    expect((await ctx.post('/api/investments/corporate-actions', { ...body, action: { ...body.action, requestId: randomUUID() } })).status).toBe(409);

    const act = r1.body.data.action;
    expect(act.state).toBe('applied');
    expect(act.impact.result).toMatchObject({ before: { quantity: '100', costBasis: '5010.00', averageCost: '50.1000' }, after: { quantity: '120', costBasis: '5010.00', averageCost: '41.7500' }, delivered: '20', fraction: '0', realized: null });
    expect(act.impact.priceFactor).toBe('0.83333333');

    const h = await holding(p, a);
    expect(h).toMatchObject({ quantity: '120', costBasis: '5010.00', averageCost: '41.7500', realized: '0.00', dividends: '0.00' });
    // The price of 60 was recorded before the bonus: valued as 50 per share now (60 × 5/6); the stored price is unchanged.
    expect(h.price).toMatchObject({ price: '50', recordedPrice: '60.0000' });
    expect(h.marketValue).toBe('6000.00');
    const after = await detail(p);
    expect(after.figures).toMatchObject({ cash: before.figures.cash, realized: '0.00', dividends: '0.00', value: before.figures.value });
    expect(after.prices[0].price).toBe('60.0000');
    // No artificial jump in the value history.
    const values = after.performance.map((x: any) => x.value);
    expect(values.at(-1)).toBe(before.figures.value);
    expect(await counts()).toEqual(c0);
    expect(await balanceOf(ctx, bank)).toBe(wallet);

    // A price after the bonus is used as it is.
    await price(a, '55', d(10));
    expect((await holding(p, a)).marketValue).toBe('6600.00');

    // Selling bonus shares makes the bonus a dependency: cancelling or unapplying it is refused.
    await tx(p, { type: 'sell', tradeDate: d(5), assetId: a, quantity: '110', unitPrice: '55' });
    expect((await ctx.post(`/api/investments/corporate-actions/${act.action.id}/cancel`, { reason: 'تجربة' })).status).toBe(422);
    expect((await ctx.post(`/api/investments/corporate-actions/${act.action.id}/unapply`, {})).status).toBe(422);
    // Realized on the sale uses the post-bonus average cost: 110 × 41.75 = 4,592.50.
    const sale = (await detail(p)).sales[0];
    expect(sale).toMatchObject({ costOfSold: '4592.50', proceeds: '6050.00', realized: '1457.50', provisional: false });
  });

  it('fractions: rounded down, paid in cash (realized like a sale of the fraction), or kept', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم كسور', 'TSTF');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '103', unitPrice: '50' });
    const base = { actionType: 'bonus', assetId: a, exDate: d(31), effectiveDate: d(30), ratioNew: '1', ratioBase: '5', eligibleQuantity: '103' };
    // Preview first: 20.6 shares → 20 delivered, 0.6 left.
    const pv = await ctx.post('/api/investments/corporate-actions/preview', { action: { ...base, fractionTreatment: 'round_down' } });
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.data.result).toMatchObject({ exactShares: '20.6', delivered: '20', fraction: '0.6' });
    expect(pv.body.data.problem).toBeNull();
    // Cash in lieu needs the amount; a cash amount needs that treatment.
    expect((await ctx.post('/api/investments/corporate-actions', { action: { ...base, fractionTreatment: 'cash_in_lieu' }, apply: true })).status).toBe(422);
    expect((await ctx.post('/api/investments/corporate-actions', { action: { ...base, cashInLieu: '30' }, apply: true })).status).toBe(400);
    const cash0 = (await detail(p)).figures.cash;
    const act = await create({ ...base, fractionTreatment: 'cash_in_lieu', cashInLieu: '30' }, true);
    // Cost of the fraction: 5,150 × 0.6 ÷ 123.6 = 25.00 → realized 5.00.
    expect(act.impact.result).toMatchObject({ delivered: '20', fraction: '0.6', cashInLieu: '30.00', realized: '5.00' });
    let f = (await detail(p)).figures;
    expect(f).toMatchObject({ realized: '5.00' });
    expect(Number(f.cash) - Number(cash0)).toBe(30);
    expect(await holding(p, a)).toMatchObject({ quantity: '123', costBasis: '5125.00' });
    // The realized report lists it (and the totals match the portfolio figure).
    const rep = (await ctx.get('/api/investments/realized')).body.data;
    expect(rep.rows).toEqual([expect.objectContaining({ kind: 'cash_in_lieu', quantity: '0.6', proceeds: '30.00', costOfSold: '25.00', realized: '5.00' })]);
    expect(rep.summary.totals.net).toBe('5.00');

    // Cancelling restores everything (nothing depends on it).
    expect((await ctx.post(`/api/investments/corporate-actions/${act.action.id}/cancel`, { reason: 'خطأ' })).status).toBe(200);
    f = (await detail(p)).figures;
    expect(f).toMatchObject({ realized: '0.00', cash: cash0 });
    expect(await holding(p, a)).toMatchObject({ quantity: '103', costBasis: '5150.00' });

    // Kept: fractional shares delivered.
    const kept = await create({ ...base, fractionTreatment: 'keep' }, true);
    expect(kept.impact.result).toMatchObject({ delivered: '20.6', fraction: '0' });
    expect(await holding(p, a)).toMatchObject({ quantity: '123.6', costBasis: '5150.00' });
  });
});

describe('splits and reverse splits', () => {
  it('1→5 split and 5→1 reverse split: quantity by the ratio, cost basis unchanged, average cost inverse; announced first, applied on its date', async () => {
    const { bank, p } = await setup();
    const a = await asset(p, 'سهم تجزئة', 'TSTS');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '50', fees: '10' });
    await price(a, '60', d(40));
    const before = await detail(p);
    const wallet = await balanceOf(ctx, bank);

    // A future split can be recorded, not applied.
    const future = await create({ actionType: 'split', assetId: a, effectiveDate: addDays(today(), 10), ratioBase: '1', ratioNew: '5' });
    expect(future.state).toBe('announced');
    expect(future.impact.result).toMatchObject({ before: { quantity: '100' }, after: { quantity: '500' } });
    expect((await ctx.post(`/api/investments/corporate-actions/${future.action.id}/apply`, {})).status).toBe(422);
    expect((await holding(p, a)).quantity).toBe('100');
    expect((await ctx.post(`/api/investments/corporate-actions/${future.action.id}/cancel`, { reason: 'تأجيل' })).status).toBe(200);

    const split = await create({ actionType: 'split', assetId: a, effectiveDate: d(30), ratioBase: '1', ratioNew: '5' }, true);
    expect(split.impact.result).toMatchObject({ before: { quantity: '100', averageCost: '50.1000' }, after: { quantity: '500', costBasis: '5010.00', averageCost: '10.0200' } });
    let h = await holding(p, a);
    expect(h).toMatchObject({ quantity: '500', costBasis: '5010.00', averageCost: '10.0200' });
    expect(h.price).toMatchObject({ price: '12', recordedPrice: '60.0000' });
    expect((await detail(p)).figures).toMatchObject({ value: before.figures.value, cash: before.figures.cash, realized: '0.00', unrealized: before.figures.unrealized });

    // Reverse split 5→1 of 500: back to 100.
    const rev = await create({ actionType: 'split', assetId: a, effectiveDate: d(20), ratioBase: '5', ratioNew: '1' }, true);
    expect(rev.impact.result).toMatchObject({ before: { quantity: '500' }, after: { quantity: '100', costBasis: '5010.00' } });
    h = await holding(p, a);
    expect(h).toMatchObject({ quantity: '100', averageCost: '50.1000' });
    // The split and the reverse split cancel out: the recorded price is used as it is.
    expect(h.price.price).toBe('60.0000');
    expect(h.price.recordedPrice).toBeUndefined();
    expect((await detail(p)).figures.value).toBe(before.figures.value);
    expect(await balanceOf(ctx, bank)).toBe(wallet);

    // Unapply the reverse split (nothing depends on it), edit, apply again.
    expect((await ctx.post(`/api/investments/corporate-actions/${rev.action.id}/unapply`, {})).status).toBe(200);
    expect((await holding(p, a)).quantity).toBe('500');
    const edited = await ctx.put(`/api/investments/corporate-actions/${rev.action.id}`, { action: { actionType: 'split', assetId: a, effectiveDate: d(20), ratioBase: '10', ratioNew: '1' } });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body.data.history.length).toBeGreaterThan(0);
    expect((await ctx.post(`/api/investments/corporate-actions/${rev.action.id}/apply`, {})).status).toBe(200);
    expect((await holding(p, a)).quantity).toBe('50');
    // Applying twice is refused.
    expect((await ctx.post(`/api/investments/corporate-actions/${rev.action.id}/apply`, {})).status).toBe(422);
  });

  it('reverse split with a fraction paid in cash; a split ratio that does not change anything is refused', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم تجميع', 'TSTR');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '103', unitPrice: '50' });
    expect((await ctx.post('/api/investments/corporate-actions', { action: { actionType: 'split', assetId: a, effectiveDate: d(30), ratioBase: '5', ratioNew: '5' } })).status).toBe(400);
    // 103 ÷ 5 = 20.6 → 20 shares + cash for 0.6; its cost 5,150 × 0.6 ÷ 20.6 = 150.00.
    const act = await create({ actionType: 'split', assetId: a, effectiveDate: d(30), ratioBase: '5', ratioNew: '1', fractionTreatment: 'cash_in_lieu', cashInLieu: '160' }, true);
    expect(act.impact.result).toMatchObject({ exactShares: '20.6', delivered: '20', fraction: '0.6', realized: '10.00' });
    expect(await holding(p, a)).toMatchObject({ quantity: '20', costBasis: '5000.00', averageCost: '250.0000' });
    expect((await detail(p)).figures.realized).toBe('10.00');
    // Selling more than the 20 shares left after it is refused.
    expect((await ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'sell', tradeDate: d(5), assetId: a, quantity: '21', unitPrice: '250' })).status).toBe(422);
  });
});

describe('rights issues', () => {
  it('the entitlement adds nothing; a confirmed subscription is a purchase at the subscription price (partial, full, undo); expiry; fractional rights rounded down', async () => {
    const { bank, p } = await setup();
    const a = await asset(p, 'سهم حقوق', 'TSTI');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '103', unitPrice: '50' });
    const before = await detail(p);
    const c0 = await counts();
    const wallet = await balanceOf(ctx, bank);

    const r = await create({ actionType: 'rights', assetId: a, exDate: d(40), recordDate: d(39), ratioNew: '1', ratioBase: '4', eligibleQuantity: '103', subscriptionPrice: '10', subscriptionStart: d(35), subscriptionEnd: addDays(today(), 5) });
    // 103 ÷ 4 = 25.75 → 25 rights; cost of all 250.00. Nothing recorded yet.
    expect(r.state).toBe('available');
    expect(r.impact.rights).toMatchObject({ entitled: '25', fraction: '0.75', fullCost: '250.00' });
    expect((await detail(p)).figures).toEqual(before.figures);
    expect(await counts()).toEqual(c0);
    expect((await ctx.post(`/api/investments/corporate-actions/${r.action.id}/apply`, {})).status).toBe(422);

    // Too many, before the window: refused.
    expect((await ctx.post(`/api/investments/corporate-actions/${r.action.id}/exercise`, { quantity: '26', date: d(10) })).status).toBe(422);
    expect((await ctx.post(`/api/investments/corporate-actions/${r.action.id}/exercise`, { quantity: '10', date: d(36) })).status).toBe(422);
    // Partial: 10 shares at 10 + 1 fee = 101.
    const rid = randomUUID();
    const ex = await ctx.post(`/api/investments/corporate-actions/${r.action.id}/exercise`, { quantity: '10', date: d(10), fees: '1', requestId: rid });
    expect(ex.status, JSON.stringify(ex.body)).toBe(200);
    expect(ex.body.data.state).toBe('partially_subscribed');
    // Retried: same result, still one purchase.
    expect((await ctx.post(`/api/investments/corporate-actions/${r.action.id}/exercise`, { quantity: '10', date: d(10), fees: '1', requestId: rid })).status).toBe(200);
    expect((await counts()).t).toBe(c0.t + 1);
    let h = await holding(p, a);
    expect(h).toMatchObject({ quantity: '113', costBasis: '5251.00' });
    expect(Number(before.figures.cash) - Number((await detail(p)).figures.cash)).toBe(101);
    // The purchase is linked: it is changed through the action, not edited directly.
    const exerciseTx = ex.body.data.action.exerciseTransactionId;
    expect((await ctx.post(`/api/investments/transactions/${exerciseTx}/correct`, { reason: 'x', transaction: { type: 'buy', tradeDate: d(10), assetId: a, quantity: '11', unitPrice: '10' } })).status).toBe(422);
    expect((await ctx.post(`/api/investments/corporate-actions/${r.action.id}/cancel`, { reason: 'x' })).status).toBe(422);
    expect((await ctx.post(`/api/investments/corporate-actions/${r.action.id}/exercise`, { quantity: '5', date: d(9) })).status).toBe(422);

    // Undo: the purchase is reversed (kept with the reason), the rights are available again.
    const undo = await ctx.post(`/api/investments/corporate-actions/${r.action.id}/undo-exercise`, { reason: 'تصحيح' });
    expect(undo.status, JSON.stringify(undo.body)).toBe(200);
    expect(undo.body.data.state).toBe('available');
    expect((await holding(p, a)).quantity).toBe('103');
    expect((await detail(p)).figures.cash).toBe(before.figures.cash);
    const reversed = (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_transactions WHERE id = $1 AND reversed_at IS NOT NULL', [exerciseTx])).rows[0]!.n;
    expect(reversed).toBe(1);

    // Full subscription, funded with new capital (a stand-alone deposit, no wallet).
    const full = await ctx.post(`/api/investments/corporate-actions/${r.action.id}/exercise`, { quantity: '25', date: d(8), fundFromNewCapital: true });
    expect(full.status, JSON.stringify(full.body)).toBe(200);
    expect(full.body.data.state).toBe('subscribed');
    h = await holding(p, a);
    expect(h).toMatchObject({ quantity: '128', costBasis: '5400.00' });
    // Rights subscriptions are purchases, never free shares or income.
    expect((await detail(p)).figures).toMatchObject({ realized: '0.00', dividends: '0.00' });
    expect(await balanceOf(ctx, bank)).toBe(wallet);

    // Not exercised by the end of the window: expired.
    const old = await create({ actionType: 'rights', assetId: a, exDate: d(90), ratioNew: '1', ratioBase: '10', eligibleQuantity: '100', subscriptionPrice: '20', subscriptionEnd: d(60) });
    expect(old.state).toBe('expired');
    expect((await ctx.post(`/api/investments/corporate-actions/${old.action.id}/exercise`, { quantity: '1', date: d(5) })).status).toBe(422);
  });
});

describe('spin-offs and in-kind distributions', () => {
  it('pending cost: the new holding is recorded, both costs pending (no invented profit); confirmed allocation moves cost; sales while pending are provisional', async () => {
    const { bank, p } = await setup();
    const a = await asset(p, 'الشركة الأم (تجريبي)', 'TSTP');
    const b = await asset(p, 'الشركة المنقسمة (تجريبي)', 'TSTQ');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '100' });
    await price(a, '80', d(20));
    await price(b, '40', d(20));
    const wallet = await balanceOf(ctx, bank);
    const cash0 = (await detail(p)).figures.cash;

    // Cash in lieu cannot be valued while the cost is pending.
    expect((await ctx.post('/api/investments/corporate-actions', { action: { actionType: 'spinoff', assetId: a, targetAssetId: b, effectiveDate: d(30), ratioNew: '1', ratioBase: '2', eligibleQuantity: '100', fractionTreatment: 'cash_in_lieu', cashInLieu: '5' } })).status).toBe(400);
    expect((await ctx.post('/api/investments/corporate-actions', { action: { actionType: 'spinoff', assetId: a, targetAssetId: a, effectiveDate: d(30), ratioNew: '1', ratioBase: '2', eligibleQuantity: '100' } })).status).toBe(400);

    const s = await create({ actionType: 'spinoff', assetId: a, targetAssetId: b, exDate: d(31), effectiveDate: d(30), ratioNew: '1', ratioBase: '2', eligibleQuantity: '100' }, true);
    expect(s.state).toBe('cost_pending');
    expect(s.impact.result).toMatchObject({ delivered: '50', costMoved: null, target: { assetId: b, after: { quantity: '50' } } });
    let ha = await holding(p, a);
    let hb = await holding(p, b);
    expect(ha).toMatchObject({ quantity: '100', costBasis: '10000.00', costPending: true, unrealized: null, totalReturn: null });
    expect(hb).toMatchObject({ quantity: '50', costBasis: '0.00', costPending: true, unrealized: null, marketValue: '2000.00' });
    let f = (await detail(p)).figures;
    expect(f).toMatchObject({ pendingCostHoldings: 2, unrealized: '0.00', cash: cash0, realized: '0.00' });
    // The value counts both holdings once each: 100 × 80 + 50 × 40 + cash.
    expect(f.value).toBe((8000 + 2000 + Number(cash0)).toFixed(2));

    // A sale while the cost is pending is provisional.
    await tx(p, { type: 'sell', tradeDate: d(10), assetId: b, quantity: '10', unitPrice: '40' });
    expect((await ctx.get('/api/investments/realized')).body.data.rows[0]).toMatchObject({ provisional: true });

    // Confirm the allocation: 20% of the parent's cost moves to the new holding.
    const al = await ctx.post(`/api/investments/corporate-actions/${s.action.id}/allocation`, { allocationPercent: '20' });
    expect(al.status, JSON.stringify(al.body)).toBe(200);
    expect(al.body.data.state).toBe('applied');
    ha = await holding(p, a);
    hb = await holding(p, b);
    expect(ha).toMatchObject({ costBasis: '8000.00', costPending: false, unrealized: '0.00' });
    // 2,000 moved; 10 of 50 sold at 400 ⇒ cost 400, realized 0; 40 left at 1,600.
    expect(hb).toMatchObject({ quantity: '40', costBasis: '1600.00', costPending: false, unrealized: '0.00', realized: '0.00' });
    f = (await detail(p)).figures;
    expect(f).toMatchObject({ pendingCostHoldings: 0, realized: '0.00' });
    expect((await ctx.get('/api/investments/realized')).body.data.rows[0]).toMatchObject({ provisional: false, costOfSold: '400.00' });
    expect(await balanceOf(ctx, bank)).toBe(wallet);

    // The new holding's sale depends on the spin-off: it cannot be cancelled now.
    expect((await ctx.post(`/api/investments/corporate-actions/${s.action.id}/cancel`, { reason: 'x' })).status).toBe(422);
    // A stock with corporate actions cannot be deleted.
    expect((await ctx.del(`/api/investments/assets/${b}`)).status).toBe(422);
  });
});

describe('cash dividends in the corporate actions history', () => {
  it('record date and cancellation (never counted); eligibility after a bonus; the unified history with filters', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم توزيعات', 'TSTD');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '50' });
    await create({ actionType: 'bonus', assetId: a, exDate: d(61), effectiveDate: d(60), ratioNew: '1', ratioBase: '5', eligibleQuantity: '100' }, true);
    // After the bonus 120 shares are eligible; 121 are not.
    expect((await ctx.post('/api/investments/dividends', { assetId: a, status: 'announced', perShare: '1', quantity: '121', exDate: d(40), recordDate: d(39), paymentDate: d(30) })).status).toBe(422);
    const div = await ctx.post('/api/investments/dividends', { assetId: a, status: 'confirmed', perShare: '1', quantity: '120', exDate: d(40), recordDate: d(39), paymentDate: d(30), taxes: '12', verification: 'user_verified', sourceReference: 'إفصاح تجريبي' });
    expect(div.status, JSON.stringify(div.body)).toBe(201);
    const id = div.body.data.dividendId;
    expect(div.body.data.dividends.records[0]).toMatchObject({ recordDate: d(39), verification: 'user_verified', gross: '120.00', net: '108.00' });
    expect(div.body.data.dividends.summary.pending.confirmed.net).toBe('108.00');

    // Cancelled: kept, never counted; cannot then be received or edited.
    const c = await ctx.post(`/api/investments/dividends/${id}/cancel`, { reason: 'ألغت الشركة التوزيع' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body.data.records[0]).toMatchObject({ status: 'cancelled', cancelReason: 'ألغت الشركة التوزيع' });
    expect(c.body.data.summary.pending.confirmed.count).toBe(0);
    expect(c.body.data.summary.byStock[0].pendingNet).toBe('0.00');
    expect((await ctx.post(`/api/investments/dividends/${id}/receive`, { date: d(30) })).status).toBe(422);
    expect((await ctx.post(`/api/investments/dividends/${id}/cancel`, { reason: 'x' })).status).toBe(422);
    // The same dividend can be recorded again once the first one is cancelled.
    const again = await ctx.post('/api/investments/dividends', { assetId: a, status: 'received', perShare: '1', quantity: '120', exDate: d(40), paymentDate: d(30), taxes: '12' });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect((await ctx.get(`/api/investments/portfolios/${p}`)).body.data.figures.dividends).toBe('108.00');

    const v = (await ctx.get('/api/investments/corporate-actions')).body.data;
    expect(v.rows.map((r: any) => [r.kind, r.state])).toEqual(
      expect.arrayContaining([
        ['bonus', 'applied'],
        ['cash_dividend', 'cancelled'],
        ['cash_dividend', 'paid'],
      ]),
    );
    expect(v.rows.find((r: any) => r.kind === 'cash_dividend' && r.state === 'paid')).toMatchObject({ cashImpact: '108.00', impact: 'صافي 108.00 ج.م' });
    expect(v.rows.find((r: any) => r.kind === 'bonus')).toMatchObject({ terms: '1 سهم مجاني لكل 5', impact: '+20 سهم', group: 'completed' });
    expect((await ctx.get('/api/investments/corporate-actions?kind=cash_dividend')).body.data.rows).toHaveLength(2);
    expect((await ctx.get('/api/investments/corporate-actions?group=cancelled')).body.data.rows).toHaveLength(1);
    expect((await ctx.get(`/api/investments/corporate-actions?from=${d(50)}`)).body.data.rows.every((r: any) => r.date >= d(50))).toBe(true);
    expect((await ctx.get(`/api/investments/corporate-actions?portfolioId=${p + 999}`)).body.data.rows).toEqual([]);
  });
});

describe('access', () => {
  it('needs a session; another account cannot read or change these records', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم', 'TSTX');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '50' });
    const act = await create({ actionType: 'bonus', assetId: a, effectiveDate: d(30), ratioNew: '1', ratioBase: '5', eligibleQuantity: '100' });
    const id = act.action.id;
    for (const url of ['/api/investments/corporate-actions', `/api/investments/corporate-actions/${id}`, `/api/investments/assets/${a}/held?date=${d(1)}`]) {
      expect((await ctx.request('GET', url, undefined, '')).status, url).toBe(401);
    }
    const other = await ctx.registerUser('other.actions@example.com', '01055508888');
    const as = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) => ctx.request(method, url, body, other.cookie);
    expect((await as('GET', '/api/investments/corporate-actions')).body.data.rows).toEqual([]);
    expect((await as('GET', `/api/investments/corporate-actions/${id}`)).status).toBe(404);
    expect((await as('GET', `/api/investments/assets/${a}/held?date=${d(1)}`)).status).toBe(404);
    for (const path of ['apply', 'unapply']) expect((await as('POST', `/api/investments/corporate-actions/${id}/${path}`, {})).status, path).toBe(404);
    expect((await as('POST', `/api/investments/corporate-actions/${id}/cancel`, { reason: 'x' })).status).toBe(404);
    expect((await as('PUT', `/api/investments/corporate-actions/${id}`, { action: { actionType: 'bonus', assetId: a, effectiveDate: d(30), ratioNew: '1', ratioBase: '2', eligibleQuantity: '100' } })).status).toBe(404);
    expect((await as('POST', '/api/investments/corporate-actions', { action: { actionType: 'bonus', assetId: a, effectiveDate: d(30), ratioNew: '1', ratioBase: '5', eligibleQuantity: '1' } })).status).toBe(404);
    expect((await as('POST', '/api/investments/corporate-actions/preview', { action: { actionType: 'split', assetId: a, effectiveDate: d(30), ratioNew: '2', ratioBase: '1' } })).status).toBe(404);
    // Nothing of ours changed.
    expect((await ctx.get(`/api/investments/corporate-actions/${id}`)).body.data.state).toBe('announced');
  });
});
