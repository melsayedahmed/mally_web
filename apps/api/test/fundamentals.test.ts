/**
 * EGX upgrade, phase 5: fundamentals you enter (EPS, book value, dividends per share) and the ratios they give at
 * your latest price; the calendar of your dates with your recorded dividends and corporate actions.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const ok = async (p: Promise<{ status: number; body: any }>, status = 201) => {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data;
};

async function setup() {
  const p = (await ok(ctx.post('/api/investments/portfolios', { name: 'ثاندر', initialDate: '2026-01-01', initialCapital: '50000' }))).portfolio.id;
  const a = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'التجاري الدولي', symbol: 'COMI' }))).assetId;
  await ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: '2026-02-01', assetId: a, quantity: '100', unitPrice: '80' }));
  await ok(ctx.put(`/api/investments/assets/${a}/price`, { price: '100', priceDate: '2026-11-01', priceTime: '' }), 200);
  return { p, a };
}

describe('fundamentals', () => {
  it('P/E, P/B and dividend yield at your latest price; a loss has no P/E; the dividend falls back to your records', async () => {
    const { a } = await setup();
    let v = await ok(ctx.get(`/api/investments/assets/${a}/fundamentals`), 200);
    expect(v).toMatchObject({ latest: null, pe: { available: false, reason: 'no_figure' }, dividendYield: { available: false, reason: 'no_figure' } });

    await ok(ctx.post('/api/investments/fundamentals', { symbol: 'comi', periodEnd: '2026-09-30', epsTtm: '12.5', bookValuePerShare: '40', sharesOutstanding: '3,000,000' }), 200);
    v = await ok(ctx.get(`/api/investments/assets/${a}/fundamentals`), 200);
    expect(v).toMatchObject({ pe: { available: true, value: '8.00' }, pb: { available: true, value: '2.50' }, marketCap: '300000000' });

    // A dividend you recorded in the last 12 months gives the yield when none is entered.
    await ok(ctx.post("/api/investments/dividends", { assetId: a, status: 'announced', perShare: '3', quantity: '100', exDate: '2026-10-01', paymentDate: '2026-10-15' }));
    v = await ok(ctx.get(`/api/investments/assets/${a}/fundamentals`), 200);
    expect(v).toMatchObject({ dividendYield: { available: true, value: '3.00' }, dividendBasis: 'recorded' });

    // A later period with a loss: P/E is not meaningful (never a negative P/E); the same period again replaces it.
    await ok(ctx.post('/api/investments/fundamentals', { symbol: 'COMI', periodEnd: '2026-10-31', epsTtm: '-2', dividendPerShare: '5' }), 200);
    v = await ok(ctx.get(`/api/investments/assets/${a}/fundamentals`), 200);
    expect(v).toMatchObject({ pe: { available: false, reason: 'not_meaningful' }, dividendYield: { value: '5.00' }, dividendBasis: 'entered' });
    expect(v.history).toHaveLength(2);
    expect((await ctx.post('/api/investments/fundamentals', { symbol: 'COMI', periodEnd: '2099-01-01', epsTtm: '1' })).status).toBe(422);
    expect((await ctx.post('/api/investments/fundamentals', { symbol: 'COMI', periodEnd: '2026-10-31' })).status).toBe(400);
  });
});

describe('calendar', () => {
  it('your dates with your recorded dividends (ex-date and payment), held stocks marked; other users see nothing', async () => {
    const { a } = await setup();
    await ok(ctx.post('/api/investments/calendar/events', { symbol: 'COMI', kind: 'agm', eventDate: '2026-12-10', title: 'الجمعية العامة العادية', url: 'https://www.egx.com.eg/' }));
    await ok(ctx.post('/api/investments/calendar/events', { kind: 'earnings', eventDate: '2027-01-20', title: 'نتائج الربع' }));
    await ok(ctx.post("/api/investments/dividends", { assetId: a, status: 'announced', perShare: '3', quantity: '100', exDate: '2026-12-01', paymentDate: '2026-12-15' }));
    const cal = await ok(ctx.get('/api/investments/calendar?from=2026-11-15&to=2027-02-01'), 200);
    expect(cal.map((e: { kind: string; date: string; held: boolean }) => [e.kind, e.date, e.held])).toEqual([
      ['ex_dividend', '2026-12-01', true],
      ['agm', '2026-12-10', true],
      ['dividend_payment', '2026-12-15', true],
      ['earnings', '2027-01-20', false],
    ]);
    expect((await ctx.post('/api/investments/calendar/events', { kind: 'agm', eventDate: '2026-12-10', title: 'x', url: 'http://insecure' })).status).toBe(400);
    const other = await ctx.registerUser('cal-other@example.com', '01099990002');
    const theirs = await ctx.request('GET', '/api/investments/calendar?from=2026-11-15&to=2027-02-01', undefined, other.cookie);
    expect(theirs.body.data).toEqual([]);
    const id = cal.find((e: { kind: string }) => e.kind === 'agm').id;
    expect((await ctx.request('DELETE', `/api/investments/calendar/events/${id}`, undefined, other.cookie)).status).toBe(404);
    expect((await ctx.del(`/api/investments/calendar/events/${id}`)).status).toBe(200);
  });
});
