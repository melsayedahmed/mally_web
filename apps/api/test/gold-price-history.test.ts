/**
 * Gold price history (the chart on the gold page): one karat at a time, oldest
 * first, one point per day (the day's latest price, which is the current price
 * for the newest day), with every update recorded once in gold_price_updates.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

type History = {
  karat: number;
  currency: string;
  unit: string;
  points: { date: string; buyPricePerGram: string; sellPricePerGram: string; cashbackPerGram: string; savedAt: string; updates: { recordedAt: string; buyPricePerGram: string; sellPricePerGram: string; source: string }[] }[];
  daysByKarat: Record<string, number>;
};
const put = async (body: Record<string, unknown>) => {
  const res = await ctx.put('/api/gold/prices', body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data as { karat: number; date: string; buyPricePerGram: string }[];
};
const history = async (karat: number | string) => {
  const res = await ctx.get(`/api/gold/prices/history?karat=${karat}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data as History;
};
const updateRows = async () => (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM gold_price_updates')).rows[0]!.n;

describe('gold price history', () => {
  it('each karat has its own history, oldest first, in EGP per gram — never mixed', async () => {
    // Entered out of order on purpose.
    await put({ date: '2026-10-10', karat: 21, buyPricePerGram: '6300', sellPricePerGram: '6250' });
    await put({ date: '2026-09-01', karat: 21, buyPricePerGram: '6000', sellPricePerGram: '5950' });
    await put({ date: '2026-10-17', karat: 21, buyPricePerGram: '6250.50', sellPricePerGram: '6200' }); // a decrease
    await put({ date: '2026-10-17', karat: 24, buyPricePerGram: '7300', sellPricePerGram: '7250' });
    await put({ date: '2026-10-17', karat: 18, buyPricePerGram: '5480', sellPricePerGram: '5430' });
    await put({ date: '2026-10-17', karat: 22, buyPricePerGram: '6700', sellPricePerGram: '6650' });

    const h21 = await history(21);
    expect(h21).toMatchObject({ karat: 21, currency: 'EGP', unit: 'gram', daysByKarat: { 18: 1, 21: 3, 22: 1, 24: 1 } });
    expect(h21.points.map((p) => [p.date, p.buyPricePerGram, p.sellPricePerGram])).toEqual([
      ['2026-09-01', '6000.00', '5950.00'],
      ['2026-10-10', '6300.00', '6250.00'],
      ['2026-10-17', '6250.50', '6200.00'],
    ]);
    expect((await history(24)).points.map((p) => p.buyPricePerGram)).toEqual(['7300.00']);
    expect((await history('18')).points.map((p) => p.buyPricePerGram)).toEqual(['5480.00']);
    expect((await history(22)).points.map((p) => p.sellPricePerGram)).toEqual(['6650.00']);
  });

  it('every successful update is recorded once, with when it was made; a repeat of the same figures records nothing', async () => {
    const body = { date: '2026-10-17', karat: 21, buyPricePerGram: '6400', sellPricePerGram: '6350' };
    await put(body);
    await put(body); // double-sent
    await put({ ...body, buyPricePerGram: '6400.00' }); // same value, other spelling
    expect(await updateRows()).toBe(1);
    await put({ ...body, buyPricePerGram: '6420', sellPricePerGram: '6370' }); // a real change the same day
    await put({ ...body, cashbackPerGram: '5' }); // back to the first figures, with cash back
    expect(await updateRows()).toBe(3);

    const [day] = (await history(21)).points;
    // The day's point is its latest price; its updates are kept in order.
    expect(day).toMatchObject({ date: '2026-10-17', buyPricePerGram: '6400.00', sellPricePerGram: '6350.00', cashbackPerGram: '5.00' });
    expect(day!.updates.map((u) => [u.buyPricePerGram, u.sellPricePerGram, u.source])).toEqual([
      ['6400.00', '6350.00', 'manual'],
      ['6420.00', '6370.00', 'manual'],
      ['6400.00', '6350.00', 'manual'],
    ]);
    const times = day!.updates.map((u) => Date.parse(u.recordedAt));
    expect(times.every((t, i) => i === 0 || t >= times[i - 1]!)).toBe(true);
    expect(day!.updates[0]!.recordedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    // The effective date is the calendar day entered — no timezone shift.
    expect((await ctx.rawDb.query<{ date: string }>('SELECT date FROM gold_price_updates LIMIT 1')).rows[0]!.date).toBe('2026-10-17');
  });

  it("one karat's updates never enter another karat's history", async () => {
    await put({ date: '2026-10-17', karat: 24, buyPricePerGram: '7300', sellPricePerGram: '7250' });
    await put({ date: '2026-10-17', karat: 21, buyPricePerGram: '6400', sellPricePerGram: '6350' });
    await put({ date: '2026-10-17', karat: 21, buyPricePerGram: '6410', sellPricePerGram: '6360' });
    expect((await history(24)).points[0]!.updates).toHaveLength(1);
    expect((await history(21)).points[0]!.updates).toHaveLength(2);
  });

  it('the current price is the latest recorded day of each karat', async () => {
    await put({ date: '2026-10-15', karat: 21, buyPricePerGram: '6300', sellPricePerGram: '6250' });
    await put({ date: '2026-10-17', karat: 21, buyPricePerGram: '6400', sellPricePerGram: '6350' });
    const latest = await put({ date: '2026-10-16', karat: 21, buyPricePerGram: '6500', sellPricePerGram: '6450' }); // a correction to an earlier day
    const points = (await history(21)).points;
    const current = latest.find((p) => p.karat === 21)!;
    expect([current.date, current.buyPricePerGram]).toEqual([points.at(-1)!.date, points.at(-1)!.buyPricePerGram]);
    expect(current).toMatchObject({ date: '2026-10-17', buyPricePerGram: '6400.00' });
    expect(points.map((p) => p.buyPricePerGram)).toEqual(['6300.00', '6500.00', '6400.00']);
  });

  it('prices saved before the history existed are shown as they are, with no invented updates', async () => {
    await ctx.rawDb.query(`INSERT INTO gold_pricing (user_id, date, karat, buy_price_per_gram, sell_price_per_gram) VALUES ($1, '2025-12-01', 21, 5000, 4950)`, [ctx.user.id]);
    await put({ date: '2026-10-17', karat: 21, buyPricePerGram: '6400', sellPricePerGram: '6350' });
    expect((await history(21)).points.map((p) => [p.date, p.buyPricePerGram, p.updates.length])).toEqual([
      ['2025-12-01', '5000.00', 0],
      ['2026-10-17', '6400.00', 1],
    ]);
    expect(await updateRows()).toBe(1);
  });

  it('recording prices changes no purchase, sale, holding or wallet', async () => {
    const bank = await createWallet(ctx, 'البنك', '100000', '2026-01-01');
    const p = (await ctx.post('/api/gold', { date: '2026-05-01', karat: 21, weightGrams: '10', purchasePrice: '50000', walletId: bank })).body.data;
    await ctx.post('/api/gold/sales', { date: '2026-06-01', sourcePurchaseId: p.id, weightGrams: '2', grossProceeds: '12000', walletId: bank });
    const snap = async () => ({ gold: (await ctx.rawDb.query('SELECT * FROM gold_transactions ORDER BY id')).rows, balance: (await ctx.get(`/api/wallets/${bank}`)).body.data.balance.balance });
    const before = await snap();
    await put({ date: '2026-10-17', karat: 21, buyPricePerGram: '6400', sellPricePerGram: '6350' });
    await put({ date: '2026-10-17', karat: 21, buyPricePerGram: '6420', sellPricePerGram: '6370' });
    expect(await snap()).toEqual(before);
  });

  it('validates the karat; empty history is empty; the history is append-only and private', async () => {
    for (const k of ['20', 'abc', '']) expect((await ctx.get(`/api/gold/prices/history?karat=${k}`)).status, k).toBe(400);
    expect((await ctx.get('/api/gold/prices/history')).status).toBe(400);
    expect(await history(24)).toMatchObject({ points: [], daysByKarat: { 18: 0, 21: 0, 22: 0, 24: 0 } });
    const grants = await ctx.rawDb.query<{ p: string }>(`SELECT privilege_type AS p FROM information_schema.role_table_grants WHERE grantee = 'pfm_app' AND table_name = 'gold_price_updates' ORDER BY 1`);
    expect(grants.rows.map((g) => g.p)).toEqual(['INSERT', 'SELECT']);
    await put({ date: '2026-10-17', karat: 21, buyPricePerGram: '6400', sellPricePerGram: '6350' });
    const other = await ctx.registerUser('history.b@example.com', '01055500002');
    const res = await ctx.request('GET', '/api/gold/prices/history?karat=21', undefined, other.cookie);
    expect(res.body.data.points).toEqual([]);
    expect((await ctx.request('GET', '/api/gold/prices/history?karat=21')).status).toBe(401);
  });
});
