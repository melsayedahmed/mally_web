/**
 * Price writes commit on their own (performance): the portfolio is locked for the write only, then the
 * decision check and the response run in a transaction of their own. Concurrent single and bulk updates on
 * one portfolio all succeed, nothing is lost or duplicated, the final decision state reflects the latest
 * prices, a refused write saves nothing, wallets are untouched, and a finished request transaction refuses
 * any further statement. Runs on PGlite and, with TEST_DATABASE_URL, on PostgreSQL with real concurrency
 * (separate connections). Synthetic data only (TST* symbols, round numbers).
 */
import { addDays, today } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { openRequestTransaction } from '../src/db/tenant';
import { followUpPortfolio, pendingFollowUps } from '../src/services/price-write-followup.service';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext | undefined;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined;
});

const d = (days: number) => addDays(today(), -days);
const ok = async (res: Promise<{ status: number; body: any }>) => {
  const r = await res;
  expect([200, 201], JSON.stringify(r.body)).toContain(r.status);
  return r.body.data;
};

async function setup(assets: number) {
  ctx = await createTestContext({ poolMax: 10 });
  const p = (await ok(ctx!.post('/api/investments/portfolios', { name: 'محفظة التزامن', initialDate: d(400), initialCapital: '1000000' }))).portfolio.id as number;
  const ids: number[] = [];
  for (let i = 0; i < assets; i++) {
    const a = (await ok(ctx!.post(`/api/investments/portfolios/${p}/assets`, { name: `سهم ${i}`, symbol: `TSTC${i}` }))).assetId as number;
    await ok(ctx!.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: d(300), assetId: a, quantity: '100', unitPrice: '50' }));
    await ok(ctx!.put(`/api/investments/assets/${a}/price`, { price: '50', priceDate: d(5) }));
    ids.push(a);
  }
  return { p, ids };
}
const walletState = async () => (await ctx!.rawDb.query('SELECT kind, source_id, wallet_id, amount::text, date::text FROM wallet_movements ORDER BY kind, source_id')).rows;
const states = async (p: number) =>
  new Map((await ctx!.rawDb.query<{ asset_id: number; price: string }>('SELECT asset_id, price::text FROM investment_decision_states WHERE portfolio_id = $1', [p])).rows.map((r) => [r.asset_id, r.price]));

describe('price writes commit on their own', () => {
  it('concurrent single updates of different stocks of one portfolio: all saved, the response and the decision state show the latest prices', async () => {
    const { p, ids } = await setup(8);
    const wallets = await walletState();
    const results = await Promise.all(ids.map((a, i) => ctx!.put(`/api/investments/assets/${a}/price`, { price: String(60 + i), priceDate: d(1) })));
    for (const r of results) expect(r.status, JSON.stringify(r.body)).toBe(200);
    // Each response is the portfolio after its own write (at least).
    results.forEach((r, i) => expect(r.body.data.holdings.find((h: any) => h.asset.id === ids[i]).price).toMatchObject({ price: `${60 + i}.0000`, date: d(1) }));
    const det = await ok(ctx!.get(`/api/investments/portfolios/${p}`));
    ids.forEach((a, i) => expect(det.holdings.find((h: any) => h.asset.id === a).price.price).toBe(`${60 + i}.0000`));
    expect((await ctx!.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_prices WHERE price_date = $1', [d(1)])).rows[0]!.n).toBe(ids.length);
    // The checks ran one at a time after the writes: the last one saw every price.
    const s = await states(p);
    ids.forEach((a, i) => expect(s.get(a)).toBe(`${60 + i}.0000`));
    expect(await walletState()).toEqual(wallets);
  });

  it('the same stock and day written at once: one record, one of the two prices, no error', async () => {
    const { p, ids } = await setup(1);
    const a = ids[0]!;
    const [x, y] = await Promise.all(['71', '72'].map((v) => ctx!.put(`/api/investments/assets/${a}/price`, { price: v, priceDate: d(1) })));
    expect([x!.status, y!.status]).toEqual([200, 200]);
    const rows = (await ctx!.rawDb.query<{ price: string }>('SELECT price::text FROM investment_prices WHERE asset_id = $1 AND price_date = $2', [a, d(1)])).rows;
    expect(rows).toHaveLength(1);
    expect(['71.0000', '72.0000']).toContain(rows[0]!.price);
    expect((await states(p)).get(a)).toBe(rows[0]!.price);
  });

  it('single and bulk updates of one portfolio at once: no deadlock, every price saved', async () => {
    const { p, ids } = await setup(6);
    const bulk = ctx!.post('/api/investments/prices/bulk', { method: 'bulk', rows: ids.slice(0, 3).map((a, i) => ({ assetId: a, date: d(2), price: String(80 + i) })) });
    const singles = ids.slice(3).map((a, i) => ctx!.put(`/api/investments/assets/${a}/price`, { price: String(90 + i), priceDate: d(2) }));
    const all = await Promise.all([bulk, ...singles]);
    for (const r of all) expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(all[0]!.body.data).toMatchObject({ dryRun: false, created: 3, issues: [] });
    const det = await ok(ctx!.get(`/api/investments/portfolios/${p}`));
    expect(ids.map((a) => det.holdings.find((h: any) => h.asset.id === a).price.price)).toEqual(['80.0000', '81.0000', '82.0000', '90.0000', '91.0000', '92.0000']);
    const s = await states(p);
    expect(ids.map((a) => s.get(a))).toEqual(['80.0000', '81.0000', '82.0000', '90.0000', '91.0000', '92.0000']);
  });

  it('a refused write saves nothing; the next saved one is kept exactly once', async () => {
    const { ids } = await setup(1);
    const a = ids[0]!;
    const before = await ctx!.rawDb.query('SELECT id FROM investment_prices ORDER BY id');
    // A future date and a duplicate timed reading are refused before anything is committed.
    expect((await ctx!.put(`/api/investments/assets/${a}/price`, { price: '70', priceDate: addDays(today(), 1) })).status).toBe(422);
    await ok(ctx!.put(`/api/investments/assets/${a}/price`, { price: '70', priceDate: d(3), priceTime: '10:00' }));
    const afterOne = (await ctx!.rawDb.query('SELECT id FROM investment_prices ORDER BY id')).rows;
    expect(afterOne.length).toBe(before.rows.length + 1);
    expect((await ctx!.put(`/api/investments/assets/${a}/price`, { price: '71', priceDate: d(3), priceTime: '10:00' })).status).toBe(409);
    expect((await ctx!.rawDb.query('SELECT id FROM investment_prices ORDER BY id')).rows).toEqual(afterOne);
  });

  it('a bulk save with a refused row saves nothing (all or nothing) and runs no check', async () => {
    const { p, ids } = await setup(2);
    const before = await states(p);
    const res = await ctx!.post('/api/investments/prices/bulk', { method: 'bulk', rows: [{ assetId: ids[0], date: d(1), price: '60' }, { assetId: ids[0], date: d(1), price: '61' }] });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ dryRun: true });
    expect(res.body.data.issues.length).toBeGreaterThan(0);
    expect((await ctx!.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_prices WHERE price_date = $1', [d(1)])).rows[0]!.n).toBe(0);
    expect(await states(p)).toEqual(before);
  });
});

describe('a finished request transaction', () => {
  it('refuses any statement after it is committed or rolled back (its connection may already serve another request)', async () => {
    ctx = await createTestContext();
    for (const commit of [true, false]) {
      const txn = await openRequestTransaction(ctx!.rawDb, ctx!.user.id, async () => 'done');
      await txn.result;
      await txn.db.query('SELECT 1');
      await txn.finish(commit);
      await expect(txn.db.query('SELECT 1')).rejects.toThrow(/already finished/);
      // Deciding twice changes nothing.
      await txn.finish(!commit);
    }
  });
});

describe('one follow-up per portfolio at a time, shared while it waits', () => {
  it('a write joins a follow-up that has not started; one already running gets exactly one more after it; nothing is left behind', async () => {
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const run = (name: string, wait?: Promise<void>) => async () => {
      started.push(name);
      await wait;
      return name;
    };
    const first = followUpPortfolio('7|x', run('first', gate));
    await Promise.resolve(); // first has started (it is running, held by the gate)
    await new Promise((r) => setTimeout(r, 0));
    const second = followUpPortfolio('7|x', run('second'));
    const third = followUpPortfolio('7|x', run('third')); // joins the waiting second
    const other = followUpPortfolio('8|x', run('other')); // another portfolio never waits
    expect(await other).toBe('other');
    expect(started).toEqual(['first', 'other']);
    release();
    expect(await Promise.all([first, second, third])).toEqual(['first', 'second', 'second']);
    expect(started).toEqual(['first', 'other', 'second']);
    expect(pendingFollowUps()).toBe(0);
  });

  it('a failed follow-up reaches every write waiting for it and does not block the next one', async () => {
    let fail!: (e: Error) => void;
    const failing = followUpPortfolio('9|x', () => new Promise<string>((_, reject) => (fail = reject)));
    await new Promise((r) => setTimeout(r, 0));
    const waiting = [followUpPortfolio('9|x', async () => 'next'), followUpPortfolio('9|x', async () => 'never')];
    fail(new Error('boom'));
    await expect(failing).rejects.toThrow('boom');
    expect(await Promise.all(waiting)).toEqual(['next', 'next']);
    expect(pendingFollowUps()).toBe(0);
  });
});
