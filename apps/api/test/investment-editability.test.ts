/**
 * Editing investment records after the fact — illustrative data only (TST*
 * symbols, round numbers): initial capital (stand-alone and from a wallet),
 * an old purchase, a transaction's note, manual prices and valuations, an
 * applied corporate action, an exercised rights issue, a received dividend,
 * deleting a stock, failed edits leaving nothing changed, and isolation.
 */
import { addDays, today } from '@pfm/shared';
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

async function setup(body: Record<string, unknown> = {}) {
  ctx = await createTestContext();
  open = ctx;
  const bank = await createWallet(ctx, 'البنك', '50000.00', '2025-01-01');
  const res = await ctx.post('/api/investments/portfolios', { name: 'محفظة التعديل', initialDate: d(200), initialCapital: '20000', ...body });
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
const detail = async (p: number) => (await ctx.get(`/api/investments/portfolios/${p}`)).body.data;
const holding = async (p: number, a: number) => (await detail(p)).holdings.find((h: any) => h.asset.id === a);
const live = (det: any) => det.transactions.filter((t: any) => !t.reversedAt);
const rows = async () =>
  (await ctx.rawDb.query<{ t: number; r: number; m: number; d: string }>(
    `SELECT (SELECT count(*)::int FROM investment_transactions) AS t, (SELECT count(*)::int FROM investment_transactions WHERE reversed_at IS NOT NULL) AS r,
            (SELECT count(*)::int FROM wallet_movements) AS m, (SELECT coalesce(string_agg(ratio_new::text || ':' || ratio_base::text, ','), '') FROM investment_corporate_actions) AS d`,
  )).rows[0]!;

/** Every recorded price of a portfolio, newest first (the paged list; the detail carries only each stock's latest). */
const listed = async (p: number) => (await ctx.get(`/api/investments/portfolios/${p}/prices?pageSize=100`)).body.data.items;

describe('initial capital', () => {
  it('stand-alone: correcting the opening deposit changes portfolio cash by the difference only — no wallet moves; a cut below what was spent is refused and nothing changes', async () => {
    const { bank, p } = await setup();
    const wallet = await balanceOf(ctx, bank);
    const a = await asset(p, 'سهم تجريبي', 'TSTA');
    await tx(p, { type: 'buy', tradeDate: d(150), assetId: a, quantity: '100', unitPrice: '120' });
    const opening = live(await detail(p)).find((t: any) => t.type === 'deposit');
    expect(opening).toMatchObject({ grossAmount: '20000.00', notes: 'رأس المال المبدئي' });

    // Below the 12,000 spent on the purchase: cash would go negative — refused, the original stays.
    const before = await rows();
    const bad = await ctx.post(`/api/investments/transactions/${opening.id}/correct`, { reason: 'تجربة', transaction: { type: 'deposit', tradeDate: d(200), amount: '10000', notes: 'رأس المال المبدئي' } });
    expect(bad.status).toBe(422);
    expect(await rows()).toEqual(before);

    const ok = await ctx.post(`/api/investments/transactions/${opening.id}/correct`, { reason: 'المبلغ الصحيح في كشف الحساب', transaction: { type: 'deposit', tradeDate: d(200), amount: '15000', notes: 'رأس المال المبدئي' } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const after = await detail(p);
    expect(after.figures).toMatchObject({ contributions: '15000.00', cash: '3000.00', costBasis: '12000.00' });
    // The original stays on record (reversed, with the reason); one opening deposit counts.
    const deposits = after.transactions.filter((t: any) => t.type === 'deposit');
    expect(deposits).toHaveLength(2);
    expect(deposits.find((t: any) => t.id === opening.id).reversalReason).toBe('المبلغ الصحيح في كشف الحساب');
    expect(deposits.find((t: any) => !t.reversedAt).correctsId).toBe(opening.id);
    expect((await rows()).m).toBe(before.m);
    expect(await balanceOf(ctx, bank)).toBe(wallet);
  });

  it('from a wallet: the correction returns the old debit and takes the new amount, once', async () => {
    ctx = await createTestContext();
    open = ctx;
    const bank = await createWallet(ctx, 'البنك', '50000.00', '2025-01-01');
    const res = await ctx.post('/api/investments/portfolios', { name: 'مرتبطة', fundingMode: 'linked', initialDate: d(30), initialCapital: '10000', initialWalletId: bank });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const p = res.body.data.portfolio.id;
    expect(await balanceOf(ctx, bank)).toBe('40000.00');
    const opening = live(await detail(p))[0];
    const ok = await ctx.post(`/api/investments/transactions/${opening.id}/correct`, { reason: 'تصحيح المبلغ', transaction: { type: 'deposit', tradeDate: d(30), amount: '12500', walletId: bank } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(await balanceOf(ctx, bank)).toBe('37500.00');
    expect((await detail(p)).figures).toMatchObject({ contributions: '12500.00', cash: '12500.00' });
  });
});

describe('transactions', () => {
  it('editing an old purchase recomputes the later sale, average cost and realized profit; an edit that would oversell is refused and changes nothing', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم قديم', 'TSTB');
    const buy = await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '50' });
    await tx(p, { type: 'sell', tradeDate: d(50), assetId: a, quantity: '50', unitPrice: '60' });
    expect((await detail(p)).figures.realized).toBe('500.00');

    const ok = await ctx.post(`/api/investments/transactions/${buy}/correct`, { reason: 'سعر التنفيذ الصحيح', transaction: { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '40', fees: '0' } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    let det = await detail(p);
    expect(det.figures).toMatchObject({ realized: '1000.00', cash: '19000.00', costBasis: '2000.00' });
    expect(await holding(p, a)).toMatchObject({ quantity: '50', averageCost: '40.0000' });

    // 40 shares could not cover the later sale of 50: refused, nothing changes.
    const current = live(det).find((t: any) => t.type === 'buy').id;
    const before = await rows();
    const bad = await ctx.post(`/api/investments/transactions/${current}/correct`, { reason: 'x', transaction: { type: 'buy', tradeDate: d(100), assetId: a, quantity: '40', unitPrice: '40' } });
    expect(bad.status).toBe(422);
    expect(await rows()).toEqual(before);
    det = await detail(p);
    expect(det.figures.realized).toBe('1000.00');
  });

  it('a note is edited in place: no reversal, nothing financial changes, the old note stays in the history; a reversed transaction is not edited', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم ملاحظات', 'TSTN');
    const buy = await tx(p, { type: 'buy', tradeDate: d(10), assetId: a, quantity: '10', unitPrice: '10', notes: 'قديمة' });
    const before = await detail(p);
    const c0 = await rows();
    const res = await ctx.put(`/api/investments/transactions/${buy}/notes`, { notes: 'ملاحظة جديدة' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = await detail(p);
    expect(after.transactions.find((t: any) => t.id === buy).notes).toBe('ملاحظة جديدة');
    expect(after.figures).toEqual(before.figures);
    expect(await rows()).toEqual(c0);
    const history = (await ctx.get(`/api/investments/transactions/${buy}/history`)).body.data;
    expect(history[0].oldData.notes).toBe('قديمة');
    expect((await ctx.put(`/api/investments/transactions/${buy}/notes`, { notes: 'x'.repeat(501) })).status).toBe(400);
    await ctx.post(`/api/investments/transactions/${buy}/reverse`, { reason: 'خطأ' });
    expect((await ctx.put(`/api/investments/transactions/${buy}/notes`, { notes: 'بعد العكس' })).status).toBe(422);
  });
});

describe('manual prices and valuations', () => {
  it('a price is edited in place (value, date, note) and the holding is revalued; another price on the same date is refused; delete works', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم سعر', 'TSTP');
    await tx(p, { type: 'buy', tradeDate: d(20), assetId: a, quantity: '10', unitPrice: '10' });
    await ctx.put(`/api/investments/assets/${a}/price`, { price: '12', priceDate: d(5) });
    await ctx.put(`/api/investments/assets/${a}/price`, { price: '11', priceDate: d(3) });
    const [latest, older] = (await listed(p));
    expect((await holding(p, a)).marketValue).toBe('110.00');

    const res = await ctx.put(`/api/investments/prices/${latest.id}`, { price: '13.5', priceDate: d(2), note: 'إغلاق' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await holding(p, a)).marketValue).toBe('135.00');
    expect((await listed(p))).toHaveLength(2);
    // Moving it onto the date of the other price: refused with the field.
    const dup = await ctx.put(`/api/investments/prices/${latest.id}`, { price: '13.5', priceDate: older.priceDate });
    expect(dup.status).toBe(409);
    expect(dup.body.error.fields.priceDate).toBeTruthy();
    expect((await ctx.put(`/api/investments/prices/${latest.id}`, { price: '0', priceDate: d(2) })).status).toBe(400);
    expect((await ctx.put(`/api/investments/prices/${latest.id}`, { price: '1', priceDate: addDays(today(), 1) })).status).toBe(422);
    expect(Number((await ctx.get(`/api/investments/prices/${latest.id}/history`)).body.data[0].oldData.price)).toBe(11);

    expect((await ctx.del(`/api/investments/prices/${latest.id}`)).status).toBe(200);
    expect((await holding(p, a)).marketValue).toBe('120.00');
  });

  it('a manual valuation is edited in place; a second one on the same date is refused', async () => {
    const { p } = await setup();
    await ctx.post(`/api/investments/portfolios/${p}/valuation-mode`, { valuationMode: 'manual' });
    await ctx.put(`/api/investments/portfolios/${p}/valuations`, { valuationDate: d(10), value: '21000' });
    await ctx.put(`/api/investments/portfolios/${p}/valuations`, { valuationDate: d(5), value: '21500' });
    const [v5, v10] = (await detail(p)).valuations;
    const res = await ctx.put(`/api/investments/valuations/${v5.id}`, { valuationDate: d(4), value: '22000', note: 'كشف' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.figures).toMatchObject({ value: '22000.00', valuationDate: d(4) });
    expect((await ctx.put(`/api/investments/valuations/${v5.id}`, { valuationDate: v10.valuationDate, value: '1' })).status).toBe(409);
  });
});

describe('corporate actions', () => {
  it('an applied bonus is edited in one step: holdings follow the new ratio, cost unchanged; an edit that later sales cannot support is refused and nothing changes; a cancelled one is not edited', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم منحة', 'TSTM');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '50' });
    const base = { actionType: 'bonus', assetId: a, exDate: d(31), effectiveDate: d(30), ratioNew: '1', ratioBase: '5', eligibleQuantity: '100' };
    const created = await ctx.post('/api/investments/corporate-actions', { action: base, apply: true });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.data.actionId;
    expect(await holding(p, a)).toMatchObject({ quantity: '120', costBasis: '5000.00' });

    const edit = await ctx.put(`/api/investments/corporate-actions/${id}`, { action: { ...base, ratioBase: '4', notes: 'النسبة الصحيحة' } });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect(edit.body.data.state).toBe('applied');
    expect(await holding(p, a)).toMatchObject({ quantity: '125', costBasis: '5000.00', averageCost: '40.0000' });
    expect((await detail(p)).figures).toMatchObject({ realized: '0.00', dividends: '0.00', cash: '15000.00' });

    // 120 sold after the bonus: a 1-for-10 bonus (110 shares) cannot support that sale.
    await tx(p, { type: 'sell', tradeDate: d(10), assetId: a, quantity: '120', unitPrice: '45' });
    const before = await rows();
    const bad = await ctx.put(`/api/investments/corporate-actions/${id}`, { action: { ...base, ratioBase: '10' } });
    expect(bad.status).toBe(422);
    expect(await rows()).toEqual(before);
    expect((await holding(p, a)).quantity).toBe('5');
    // The change history keeps both versions.
    const history = (await ctx.get(`/api/investments/corporate-actions/${id}`)).body.data.history;
    expect(history.length).toBeGreaterThanOrEqual(2);

    const other = await ctx.post('/api/investments/corporate-actions', { action: { ...base, effectiveDate: d(20), exDate: d(21), eligibleQuantity: '125' } });
    expect(other.status, JSON.stringify(other.body)).toBe(201);
    await ctx.post(`/api/investments/corporate-actions/${other.body.data.actionId}/cancel`, { reason: 'مكرر' });
    expect((await ctx.put(`/api/investments/corporate-actions/${other.body.data.actionId}`, { action: { ...base, effectiveDate: d(20), notes: 'x' } })).status).toBe(422);
  });

  it('an exercised rights issue: notes and source stay editable; its terms are refused until the subscription is undone', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم حقوق', 'TSTR');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '50' });
    const terms = { actionType: 'rights', assetId: a, exDate: d(40), ratioNew: '1', ratioBase: '4', eligibleQuantity: '100', subscriptionPrice: '10', subscriptionStart: d(35), subscriptionEnd: addDays(today(), 5) };
    const r = await ctx.post('/api/investments/corporate-actions', { action: terms });
    const id = r.body.data.actionId;
    expect((await ctx.post(`/api/investments/corporate-actions/${id}/exercise`, { quantity: '25', date: d(10) })).status).toBe(200);

    const notes = await ctx.put(`/api/investments/corporate-actions/${id}`, { action: { ...terms, notes: 'إشعار الاكتتاب', verification: 'user_verified' } });
    expect(notes.status, JSON.stringify(notes.body)).toBe(200);
    expect(notes.body.data.action).toMatchObject({ notes: 'إشعار الاكتتاب', verification: 'user_verified' });
    expect((await ctx.put(`/api/investments/corporate-actions/${id}`, { action: { ...terms, subscriptionPrice: '12' } })).status).toBe(422);
    expect((await holding(p, a)).costBasis).toBe('5250.00');

    expect((await ctx.post(`/api/investments/corporate-actions/${id}/undo-exercise`, { reason: 'السعر خطأ' })).status).toBe(200);
    expect((await ctx.put(`/api/investments/corporate-actions/${id}`, { action: { ...terms, subscriptionPrice: '12' } })).status).toBe(200);
  });
});

describe('dividends', () => {
  it('a received dividend is corrected in one step: income and cash from the corrected amounts, counted once; the original transaction kept reversed; a reason is required; other fields change on the record only', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم توزيع', 'TSTD');
    await tx(p, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '50' });
    const res = await ctx.post('/api/investments/dividends', { assetId: a, status: 'received', perShare: '1', quantity: '100', exDate: d(40), paymentDate: d(30) });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = res.body.data.dividendId;
    expect((await detail(p)).figures.dividends).toBe('100.00');
    const body = { perShare: '1.5', quantity: '100', exDate: d(40), paymentDate: d(29), taxes: '7.5' };

    // Without a reason: refused, nothing changes.
    const c0 = await rows();
    const noReason = await ctx.post(`/api/investments/dividends/${id}/correct`, body);
    expect(noReason.status).toBe(422);
    expect(noReason.body.error.fields.reason).toBeTruthy();
    expect(await rows()).toEqual(c0);
    // Unchanged money on the record still must match the holding: more shares than held is refused.
    expect((await ctx.post(`/api/investments/dividends/${id}/correct`, { ...body, quantity: '150', reason: 'x' })).status).toBe(422);

    const ok = await ctx.post(`/api/investments/dividends/${id}/correct`, { ...body, reason: 'القيمة المعتمدة 1.5' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const det = await detail(p);
    expect(det.figures).toMatchObject({ dividends: '142.50', cash: '15142.50' });
    const divs = det.transactions.filter((t: any) => t.type === 'dividend');
    expect(divs).toHaveLength(2);
    expect(divs.filter((t: any) => !t.reversedAt)).toHaveLength(1);
    const view = ok.body.data;
    expect(view.entries).toHaveLength(1);
    expect(view.entries[0]).toMatchObject({ status: 'received', gross: '150.00', taxes: '7.50', net: '142.50', paymentDate: d(29) });
    expect(view.figuresDividends).toBe('142.50');

    // Source and notes only: the record changes, no new transaction.
    const c1 = await rows();
    const meta = await ctx.post(`/api/investments/dividends/${id}/correct`, { ...body, notes: 'إشعار البنك', verification: 'user_verified' });
    expect(meta.status, JSON.stringify(meta.body)).toBe(200);
    expect(await rows()).toEqual(c1);
    expect(meta.body.data.records[0]).toMatchObject({ notes: 'إشعار البنك', verification: 'user_verified' });
    // A record that is not received is edited with PUT instead.
    const pending = await ctx.post('/api/investments/dividends', { assetId: a, status: 'confirmed', perShare: '2', quantity: '100', exDate: d(5), paymentDate: today() });
    expect((await ctx.post(`/api/investments/dividends/${pending.body.data.dividendId}/correct`, { ...body, reason: 'x' })).status).toBe(422);
  });
});

describe('stocks', () => {
  it('a stock with records cannot be deleted; an unused one can', async () => {
    const { p } = await setup();
    const used = await asset(p, 'سهم مستخدم', 'TSTU');
    const unused = await asset(p, 'سهم غير مستخدم', 'TSTX');
    await tx(p, { type: 'buy', tradeDate: d(10), assetId: used, quantity: '1', unitPrice: '10' });
    expect((await ctx.del(`/api/investments/assets/${used}`)).status).toBe(422);
    const res = await ctx.del(`/api/investments/assets/${unused}`);
    expect(res.status).toBe(200);
    expect(res.body.data.assets.map((x: any) => x.id)).toEqual([used]);
  });
});

describe('isolation', () => {
  it('another account cannot edit these records', async () => {
    const { p } = await setup();
    const a = await asset(p, 'سهم خاص', 'TSTO');
    const buy = await tx(p, { type: 'buy', tradeDate: d(50), assetId: a, quantity: '100', unitPrice: '10' });
    await ctx.put(`/api/investments/assets/${a}/price`, { price: '12', priceDate: d(5) });
    const priceId = (await listed(p))[0].id;
    const div = await ctx.post('/api/investments/dividends', { assetId: a, status: 'received', perShare: '1', quantity: '100', exDate: d(40), paymentDate: d(30) });
    const c0 = await rows();

    const other = await ctx.registerUser('other.edit@example.com', '01055507777');
    const as = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => ctx.request(method, url, body, other.cookie);
    expect((await as('PUT', `/api/investments/transactions/${buy}/notes`, { notes: 'x' })).status).toBe(404);
    expect((await as('POST', `/api/investments/transactions/${buy}/correct`, { reason: 'x', transaction: { type: 'buy', tradeDate: d(50), assetId: a, quantity: '1', unitPrice: '1' } })).status).toBe(404);
    expect((await as('PUT', `/api/investments/prices/${priceId}`, { price: '1', priceDate: d(5) })).status).toBe(404);
    expect((await as('DELETE', `/api/investments/prices/${priceId}`)).status).toBe(404);
    expect((await as('POST', `/api/investments/dividends/${div.body.data.dividendId}/correct`, { perShare: '9', quantity: '100', paymentDate: d(30), reason: 'x' })).status).toBe(404);
    expect((await as('PUT', `/api/investments/portfolios/${p}`, { name: 'x' })).status).toBe(404);
    expect((await as('DELETE', `/api/investments/assets/${a}`)).status).toBe(404);
    expect(await rows()).toEqual(c0);
    expect((await detail(p)).transactions.find((t: any) => t.id === buy).notes).toBeNull();

    // No session: refused.
    expect((await ctx.request('PUT', `/api/investments/transactions/${buy}/notes`, { notes: 'x' }, '')).status).toBe(401);
  });
});
