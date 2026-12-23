/**
 * Investment Decision Intelligence through the API (migration 0101): the decision uses the latest
 * intraday reading while indicators stay daily, exit rules are saved per portfolio, a saved price
 * re-evaluates and notifies only material changes, touched targets and triggered stops (each once),
 * suggested quantities stay within the holding, nothing financial or XP changes, and another account
 * sees nothing. Illustrative data only (TST* symbols, round numbers).
 */
import { addDays, today } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
afterEach(() => ctx?.close());

const d = (days: number) => addDays(today(), -days);
const range = (i: number) => (60 + 5 * Math.sin(i / 4)).toFixed(2);

async function setup(quantity = '100') {
  ctx = await createTestContext();
  const pf = await ctx.post('/api/investments/portfolios', { name: 'محفظة القرارات', initialDate: d(200), initialCapital: '20000' });
  expect(pf.status, JSON.stringify(pf.body)).toBe(201);
  const p = pf.body.data.portfolio.id as number;
  const as = await ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'سهم القرار', symbol: 'TSTQ' });
  const a = as.body.data.assetId as number;
  const buy = await ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: d(150), assetId: a, quantity, unitPrice: '50' });
  expect(buy.status, JSON.stringify(buy.body)).toBe(201);
  // 60 daily closes in a range (one untimed price a day), up to two days ago.
  for (let i = 61; i >= 2; i--) expect((await price(a, range(61 - i), d(i))).status).toBe(200);
  return { p, a };
}
const price = (a: number, value: string, priceDate: string, priceTime?: string) => ctx.put(`/api/investments/assets/${a}/price`, { price: value, priceDate, ...(priceTime ? { priceTime } : {}) });
const report = async (p: number) => {
  const r = await ctx.get(`/api/investments/portfolios/${p}/intelligence/decisions`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.data;
};
const lastId = async () => (await ctx.rawDb.query<{ n: number }>("SELECT coalesce(max(id), 0)::int AS n FROM notifications")).rows[0]!.n;
const since = async (id: number) =>
  (await ctx.rawDb.query<{ title: string; message: string; dedupe_key: string; action_url: string }>("SELECT title, message, dedupe_key, action_url FROM notifications WHERE type = 'investment_decision' AND id > $1 ORDER BY id", [id])).rows;
const counts = async () =>
  (
    await ctx.rawDb.query<{ tx: number; prices: number; wallets: string; xp: number; xpTotal: number }>(
      `SELECT (SELECT count(*) FROM investment_transactions)::int AS tx, (SELECT count(*) FROM investment_prices)::int AS prices,
              (SELECT coalesce(md5(string_agg(w::text, ',' ORDER BY w.id)), '') FROM wallets w) AS wallets, (SELECT count(*) FROM xp_transactions)::int AS xp,
              (SELECT coalesce(sum(xp), 0)::int FROM xp_transactions) AS "xpTotal"`,
    )
  ).rows[0]!;

describe('the decision report', () => {
  it('uses the latest intraday reading for the price, one close a day for the indicators', async () => {
    const { p, a } = await setup();
    await price(a, '61', d(1), '10:00');
    await price(a, '59', d(1), '12:00');
    await price(a, '60.5', d(1), '14:00');
    const r = await report(p);
    const h = r.holdings.find((x: any) => x.assetId === a);
    expect(h).toMatchObject({ price: '60.5000', priceDate: d(1), priceTime: '14:00', quantity: '100', averageCost: '50.0000', observations: 61 });
    expect(h.provenance).toMatchObject({ source: 'manual' });
    expect(h.unrealizedPercent).toBe('21.00');
    expect(['hold', 'hold_with_caution']).toContain(h.decision);
    expect(h.targets.length).toBeGreaterThan(0);
    expect(Number(h.targets[0].price)).toBeGreaterThan(60.5);
    expect(h.maxLossStop).toMatchObject({ price: '42.5000', method: 'max_loss' });
    expect(r.rules).toMatchObject({ target1Exit: 25, stopLossPercent: '15.00', trailingStopPercent: '10.00' });
    expect(r.summary.counts[h.decision]).toBe(1);
    expect(r.risk).toHaveProperty('level');
  });

  it('a stock with too few prices waits for data and gets no invented target', async () => {
    ctx = await createTestContext();
    const p = (await ctx.post('/api/investments/portfolios', { name: 'محفظة', initialDate: d(30), initialCapital: '5000' })).body.data.portfolio.id;
    const a = (await ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'سهم جديد', symbol: 'TSTN' })).body.data.assetId;
    await ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: d(10), assetId: a, quantity: '10', unitPrice: '20' });
    await price(a, '21', d(1));
    const h = (await report(p)).holdings[0];
    expect(h).toMatchObject({ decision: 'wait_for_data', reasons: ['too_few_prices'], targets: [], confidence: 'low', dataQuality: 'poor' });
  });

  it('reading it and saving your rules change no transaction, price, balance or XP', async () => {
    const { p } = await setup();
    const before = await counts();
    await report(p);
    const saved = await ctx.put(`/api/investments/portfolios/${p}/exit-rules`, { target1Exit: 50, target2Exit: 30, target3Exit: 20, stopLossPercent: '10', trailingStopPercent: '', trailingActivationPercent: '20' });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.data.rules).toEqual({ target1Exit: 50, target2Exit: 30, target3Exit: 20, stopLossPercent: '10.00', trailingStopPercent: null, trailingActivationPercent: '20.00' });
    expect(saved.body.data.holdings[0].trailing).toBeNull();
    expect(saved.body.data.holdings[0].maxLossStop.price).toBe('45.0000');
    expect(await counts()).toEqual(before);
    const bad = await ctx.put(`/api/investments/portfolios/${p}/exit-rules`, { target1Exit: 60, target2Exit: 30, target3Exit: 20, stopLossPercent: '10', trailingStopPercent: '5', trailingActivationPercent: '20' });
    expect(bad.status).toBe(400);
    expect((await report(p)).rules.target1Exit).toBe(50);
  });
});

describe('monitoring', () => {
  it('a saved price notifies a stop once, a recovery to a target once, and nothing for an unchanged decision', async () => {
    const { p, a } = await setup();
    await price(a, '60', d(1), '10:00');
    const mark = await lastId();

    // Below your maximum loss (50 × 0.85 = 42.50): the decision becomes STOP_LOSS.
    await price(a, '40', d(1), '11:00');
    const stop = await since(mark);
    expect(stop.map((n) => n.dedupe_key).sort()).toEqual([expect.stringMatching(new RegExp(`^investment_decision:${a}:change:\\d+$`)), `investment_decision:${a}:stop:max_loss:42.5000`].sort());
    expect(stop.every((n) => n.action_url === `/investments/intelligence/risk?portfolio=${p}`)).toBe(true);
    expect(stop.find((n) => n.dedupe_key.includes(':stop:'))!.message).toContain('لم يُنفَّذ أي بيع');
    const h = (await report(p)).holdings[0];
    expect(h).toMatchObject({ decision: 'stop_loss', previous: 'stop_loss', action: { kind: 'full', quantity: '100' } });

    // Still below: the same decision and the same stop notify nothing new.
    const mark2 = await lastId();
    await price(a, '41', d(1), '12:00');
    expect(await since(mark2)).toEqual([]);

    // Back up through target 1: a material change and the target touch, once each.
    const t1 = Number(h.targets.find((t: any) => t.n === 1).price);
    await price(a, (t1 + 0.5).toFixed(2), d(1), '13:00');
    const back = await since(mark2);
    expect(back.map((n) => n.dedupe_key)).toEqual(expect.arrayContaining([expect.stringMatching(/:change:\d+$/), expect.stringMatching(/:target:1:/)]));
    expect(back.find((n) => n.dedupe_key.includes(':target:'))!.message).toContain('ليس تنفيذًا لبيع');
    const after = (await report(p)).holdings[0];
    expect(after.decision).toBe('partial_take_profit');
    expect(after.action).toMatchObject({ kind: 'partial', quantity: '25' });
    const mark3 = await lastId();
    await price(a, (t1 + 0.6).toFixed(2), d(1), '13:30');
    expect(await since(mark3)).toEqual([]);
  });

  it('the suggested quantity follows the holding after a partial sale and never exceeds it', async () => {
    const { p, a } = await setup('9');
    await price(a, '41', d(1), '10:00');
    expect((await report(p)).holdings[0].action).toMatchObject({ kind: 'full', quantity: '9' });
    const sale = await ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'sell', tradeDate: d(1), assetId: a, quantity: '7', unitPrice: '41' });
    expect(sale.status, JSON.stringify(sale.body)).toBe(201);
    const h = (await report(p)).holdings[0];
    expect(h.quantity).toBe('2');
    expect(Number(h.action.quantity)).toBeLessThanOrEqual(2);
    for (const t of h.targets) expect(Number(t.exitQuantity)).toBeLessThanOrEqual(2);
  });

  it('several readings earn the daily stock-price XP once, as before: monitoring awards nothing', async () => {
    const { a } = await setup();
    // The rule is off since 0145 (listed stocks are priced automatically); switched on, it behaves as before.
    await ctx.rawDb.query(`UPDATE xp_rules SET enabled = true WHERE action = 'daily_stock_prices'`);
    for (const t of ['10:00', '11:00', '12:00']) await price(a, '40', d(1), t);
    // Sixty-three prices saved today, with monitoring after each: the daily stock-price XP once, no other XP.
    const rows = (await ctx.rawDb.query<{ action: string; n: number }>('SELECT action, count(*)::int AS n FROM xp_transactions WHERE user_id = $1 GROUP BY action', [ctx.user.id])).rows;
    expect(rows.find((r) => r.action === 'daily_stock_prices')?.n).toBe(1);
    expect(rows.filter((r) => /decision|exit/.test(r.action))).toEqual([]);
  });
});

describe('isolation', () => {
  it("another account can't read the report, change the rules, or notify about my stock", async () => {
    const { p, a } = await setup();
    const other = await ctx.registerUser('decisions.b@example.com', '01055500993');
    const as = (method: Parameters<typeof ctx.request>[0], path: string, body?: unknown) => ctx.request(method, path, body, other.cookie);
    expect((await as('GET', `/api/investments/portfolios/${p}/intelligence/decisions`)).status).toBe(404);
    expect((await as('PUT', `/api/investments/portfolios/${p}/exit-rules`, { target1Exit: 10, target2Exit: 10, target3Exit: 10, stopLossPercent: '5', trailingStopPercent: '', trailingActivationPercent: '5' })).status).toBe(404);
    expect((await report(p)).rules.target1Exit).toBe(25);
    // The notify function only finds the caller's own decision states.
    const created = await ctx.rawDb.transaction(async (tx) => {
      await tx.query("SELECT set_config('app.user_id', $1, true)", [String(other.id)]);
      return (await tx.query<{ ok: boolean }>("SELECT notify_investment_decision($1, 'x:1', 't', 'm') AS ok", [a])).rows[0]!.ok;
    });
    expect(created).toBe(false);
  });
});
