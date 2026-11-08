/**
 * Strategy Lab API (Step G): CSV preview and atomic import, duplicate and
 * corrected files, one price basis per series, undo protected by saved
 * experiments, strategies with revisions, backtests on imported prices only,
 * immutable and reproducible experiments, comparison, account isolation, and
 * no write to any financial, interaction, notification or XP table.
 */
import { addDays, weekdayOf } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
afterEach(async () => {
  await ctx?.close();
});

/** Tables Strategy Lab must never write. */
const GUARDED = ['wallets', 'income_transactions', 'expense_transactions', 'investment_transactions', 'investment_prices', 'investment_assets', 'market_quotes', 'notifications', 'xp_transactions', 'stock_interactions', 'stock_points_ledger'];
async function fingerprint() {
  const out: Record<string, number> = {};
  for (const t of GUARDED) out[t] = (await ctx.rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]!.n;
  out['totalXp'] = (await ctx.rawDb.query<{ n: number }>('SELECT coalesce(sum(total_xp), 0)::int AS n FROM gamification_profiles')).rows[0]!.n;
  return out;
}

function tradingDays(n: number, start = '2024-01-07'): string[] {
  const out: string[] = [];
  for (let d = start; out.length < n; d = addDays(d, 1)) if (weekdayOf(d) <= 4) out.push(d);
  return out;
}
/** A deterministic close series with rises and falls. */
const closes = (n: number, base = 50) => Array.from({ length: n }, (_, i) => (base + 8 * Math.sin(i / 4) + i / 20).toFixed(2));
function csv(symbol: string, n: number, opts: { base?: number; open?: boolean; isin?: string; skip?: number[] } = {}) {
  const days = tradingDays(n);
  const c = closes(n, opts.base);
  const rows = days.map((d, i) => (opts.skip?.includes(i) ? null : [symbol, d, ...(opts.open ? [c[i]] : []), c[i], ...(opts.isin ? [opts.isin] : [])].join(','))).filter(Boolean);
  return [`symbol,date,${opts.open ? 'open,' : ''}close${opts.isin ? ',isin' : ''}`, ...rows].join('\n');
}

const source = async (name = 'نشرة البورصة') => {
  const r = await ctx.post('/api/strategy-lab/sources', { name, kind: 'exchange' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data.id as number;
};
const qs = (o: Record<string, unknown>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)] as [string, string])).toString();
async function preview(text: string, o: Record<string, unknown>, cookie = ctx.user.cookie) {
  const res = await ctx.app.inject({ method: 'POST', url: `/api/strategy-lab/imports/preview?${qs({ fileName: 'prices.csv', adjustment: 'source_adjusted', ...o })}`, payload: Buffer.from(text, 'utf8'), headers: { cookie, 'content-type': 'application/octet-stream' } });
  return { status: res.statusCode, body: res.json() };
}
let req = 0;
async function confirm(text: string, o: Record<string, unknown>) {
  return ctx.post('/api/strategy-lab/imports', { fileName: 'prices.csv', adjustment: 'source_adjusted', content: Buffer.from(text, 'utf8').toString('base64'), requestId: `request-${++req}-abcdef`, ...o });
}

const STRATEGY = {
  name: 'اختراق',
  definition: { version: 1, entry: [{ kind: 'price_cross_above_sma', period: 10 }], exit: [{ kind: 'price_cross_below_sma', period: 10 }], stopLossPercent: 8 },
};
const ASSUME = { initialCapital: 100000, feePercent: 0.15, minFee: 2, slippagePercent: 0, sizing: { kind: 'equal_slots' }, maxOpenPositions: 2 };

describe('historical CSV import', () => {
  it('preview writes nothing; confirm stores every accepted row atomically; the same file again is refused; a repeated confirm makes one import', async () => {
    ctx = await createTestContext();
    const before = await fingerprint();
    const s = await source();
    const text = csv('COMI', 30, { open: true });
    const p = await preview(text, { sourceId: s });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.data).toMatchObject({ ok: true, accepted: 30, rejectedTotal: 0, canConfirm: true, sameFile: null });
    expect(p.body.data.instruments[0].identity).toMatchObject({ kind: 'reference' });
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int n FROM imported_price_bars')).rows[0]!.n).toBe(0);

    const body = { fileName: 'prices.csv', adjustment: 'source_adjusted', sourceId: s, content: Buffer.from(text).toString('base64'), requestId: 'same-request-1234', decisions: [{ symbol: 'COMI', action: 'create_reference' }] };
    const r1 = await ctx.post('/api/strategy-lab/imports', body);
    expect(r1.status, JSON.stringify(r1.body)).toBe(201);
    expect(r1.body.data).toMatchObject({ bars: 30, instrumentsCreated: 1, repeated: false });
    const r2 = await ctx.post('/api/strategy-lab/imports', body);
    expect(r2.status).toBe(200);
    expect(r2.body.data).toMatchObject({ importBatchId: r1.body.data.importBatchId, repeated: true });

    const again = await preview(text, { sourceId: s });
    expect(again.body.data.sameFile).toMatchObject({ importBatchId: r1.body.data.importBatchId });
    expect(again.body.data.canConfirm).toBe(false);
    expect((await confirm(text, { sourceId: s, decisions: [{ symbol: 'COMI', action: 'existing', instrumentId: 1 }] })).status).toBe(409);

    const history = (await ctx.get('/api/strategy-lab/imports')).body.data;
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ bars: 30, mode: 'add_missing', adjustment: 'source_adjusted', status: 'completed' });
    expect((await ctx.get('/api/imports')).body.data[0]).toMatchObject({ dataset: 'price_history' });
    expect(await fingerprint()).toEqual(before);
  });

  it('rejects bad rows with reasons, keeps gaps as gaps, and a row with a bad value is never partly stored', async () => {
    ctx = await createTestContext();
    const s = await source();
    const text = 'symbol,date,close\nCOMI,2024-01-07,10\nCOMI,2024-01-08,"12,5"\nCOMI,2024-01-12,10\nCOMI,2024-02-07,11';
    const p = await preview(text, { sourceId: s });
    expect(p.body.data.accepted).toBe(2);
    expect(p.body.data.rejectedCounts).toEqual({ bad_number: 1, non_trading_day: 1 });
    expect(p.body.data.instruments[0].coverage.gaps).toHaveLength(1);
    const r = await confirm(text, { sourceId: s, decisions: [{ symbol: 'COMI', action: 'create_reference' }] });
    expect(r.body.data).toMatchObject({ bars: 2, rejected: 2 });
    const batch = (await ctx.get('/api/imports')).body.data[0];
    expect(batch.status).toBe('partial');
  });

  it('a corrected file shows the differences; add-missing keeps old values, correction replaces only its dates; another source never touches it', async () => {
    ctx = await createTestContext();
    const s = await source();
    await confirm('symbol,date,close\nCOMI,2024-01-07,10\nCOMI,2024-01-08,11', { sourceId: s, decisions: [{ symbol: 'COMI', action: 'create_reference' }] });
    const fixed = 'symbol,date,close\nCOMI,2024-01-08,11.5\nCOMI,2024-01-09,12';
    const p = await preview(fixed, { sourceId: s });
    expect(p.body.data.modeRequired).toBe(true);
    expect(p.body.data.instruments[0].diff).toMatchObject({ added: ['2024-01-09'], changedTotal: 1, missingFromFile: [] });
    const add = await confirm(fixed, { sourceId: s, mode: 'add_missing', decisions: [{ symbol: 'COMI', action: 'existing', instrumentId: 1 }] });
    expect(add.body.data).toMatchObject({ bars: 1, skipped: 1 });
    const series = async (src: number) => (await ctx.get(`/api/strategy-lab/instruments/1/series?sourceId=${src}`)).body.data;
    expect((await series(s)).bars.map((b: { close: string }) => b.close)).toEqual(['10.0000', '11.0000', '12.0000']);
    const fixed2 = 'symbol,date,close\nCOMI,2024-01-08,11.5\nCOMI,2024-01-10,12.5';
    const corr = await confirm(fixed2, { sourceId: s, mode: 'correction', decisions: [{ symbol: 'COMI', action: 'existing', instrumentId: 1 }] });
    expect(corr.body.data.bars).toBe(2);
    const after = await series(s);
    expect(after.bars.map((b: { close: string }) => b.close)).toEqual(['10.0000', '11.5000', '12.0000', '12.5000']);
    expect(after.superseded).toBe(1);

    const other = await source('وسيط');
    await confirm('symbol,date,close\nCOMI,2024-01-07,10.2', { sourceId: other, decisions: [{ symbol: 'COMI', action: 'existing', instrumentId: 1 }] });
    expect((await series(s)).bars[0].close).toBe('10.0000');
    const cross = await preview('symbol,date,close\nCOMI,2024-01-07,10\nCOMI,2024-01-14,10', { sourceId: s });
    expect(cross.body.data.instruments[0].crossSource[0].summary).toMatchObject({ overlapDays: 1, differingDays: 1 });
  });

  it('one price basis per series: an as-traded file can’t join a source-adjusted series of the same source', async () => {
    ctx = await createTestContext();
    const s = await source();
    await confirm('symbol,date,close\nCOMI,2024-01-07,10', { sourceId: s, decisions: [{ symbol: 'COMI', action: 'create_reference' }] });
    const p = await preview('symbol,date,close\nCOMI,2024-01-08,10', { sourceId: s, adjustment: 'as_traded' });
    expect(p.body.data.instruments[0].basisConflict).toBe(true);
    const r = await confirm('symbol,date,close\nCOMI,2024-01-08,10', { sourceId: s, adjustment: 'as_traded', decisions: [{ symbol: 'COMI', action: 'existing', instrumentId: 1 }] });
    expect(r.status).toBe(409);
  });

  it('a delisted company is declared with its period; rows outside it are rejected; ISIN identity holds', async () => {
    ctx = await createTestContext();
    const s = await source();
    const text = 'symbol,date,close,isin\nGONE,2010-01-03,5,EGS00000A012\nGONE,2010-01-04,5.5,EGS00000A012\nGONE,2012-01-03,6,EGS00000A012';
    const p = await preview(text, { sourceId: s });
    expect(p.body.data.instruments[0].identity).toMatchObject({ kind: 'declare', isin: 'EGS00000A012' });
    expect((await confirm(text, { sourceId: s, decisions: [] })).status).toBe(422);
    const r = await confirm(text, { sourceId: s, decisions: [{ symbol: 'GONE', action: 'declare', name: 'شركة مشطوبة', listedOn: '2005-01-01', delistedOn: '2011-06-30' }] });
    expect(r.body.data).toMatchObject({ bars: 2, rejected: 1, instrumentsCreated: 1 });
    const ins = (await ctx.get('/api/strategy-lab/instruments')).body.data[0];
    expect(ins).toMatchObject({ symbol: 'GONE', status: 'delisted', isin: 'EGS00000A012', identityBasis: 'user_declared', identityEvidence: 'isin' });
    const conflict = await preview('symbol,date,close,isin\nOTHR,2010-01-05,5,EGS00000A012', { sourceId: s });
    expect(conflict.body.data.instruments[0].identity).toMatchObject({ kind: 'conflict', reason: 'isin_other_symbol' });
  });
});

describe('strategies, backtests and experiments', () => {
  async function seeded() {
    ctx = await createTestContext();
    const s = await source();
    const r = await confirm(csv('COMI', 160, { open: true }) + '\n' + csv('ETEL', 160, { base: 30, open: true }).split('\n').slice(1).join('\n'), {
      sourceId: s,
      decisions: [
        { symbol: 'COMI', action: 'create_reference' },
        { symbol: 'ETEL', action: 'create_reference' },
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const st = await ctx.post('/api/strategy-lab/strategies', STRATEGY);
    expect(st.status, JSON.stringify(st.body)).toBe(201);
    const ids = (await ctx.get('/api/strategy-lab/instruments')).body.data.map((i: { id: number }) => i.id);
    const days = tradingDays(160);
    return { s, strategyId: st.body.data.id as number, ids, importId: r.body.data.importBatchId as number, from: days[20]!, to: days.at(-1)! };
  }
  const run = (x: Awaited<ReturnType<typeof seeded>>, over: Record<string, unknown> = {}) =>
    ctx.post('/api/strategy-lab/experiments', { strategyId: x.strategyId, sourceId: x.s, priceBasis: 'source_adjusted', instrumentIds: x.ids, periodFrom: x.from, periodTo: x.to, assumptions: ASSUME, name: 'تجربة', ...over });

  it('runs on imported prices, saves an immutable experiment with its inputs and seals, re-runs identically, and writes nothing else', async () => {
    const x = await seeded();
    const before = await fingerprint();
    const r = await run(x);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const e = r.body.data.experiment;
    expect(e).toMatchObject({ status: 'completed', priceBasis: 'source_adjusted', engineVersion: '1.0.0', importBatchIds: [x.importId], instrumentCount: 2 });
    expect(e.results.metrics.trades).toBeGreaterThan(0);
    expect(e.results.trades.every((t: { entryDate: string; entrySignalDate: string }) => t.entryDate > t.entrySignalDate)).toBe(true);
    expect(e.results.notOffered).toEqual(['sharpe', 'beta']);
    expect(e.inputHash).toMatch(/^[0-9a-f]{64}$/);
    expect(await fingerprint()).toEqual(before);

    const v = await ctx.post(`/api/strategy-lab/experiments/${e.id}/verify`, {});
    expect(v.body.data).toEqual({ reproduced: true, engineRunnable: true, inputsMatch: true, dataMatch: true, resultsMatch: true });

    // Editing the strategy makes a new revision; the saved experiment keeps its copy and still reproduces.
    const upd = await ctx.put(`/api/strategy-lab/strategies/${x.strategyId}`, { ...STRATEGY, definition: { ...STRATEGY.definition, stopLossPercent: 3 } });
    expect(upd.body.data.revision).toBe(2);
    const kept = (await ctx.get(`/api/strategy-lab/experiments/${e.id}`)).body.data;
    expect(kept.strategySnapshot.definition.stopLossPercent).toBe(8);
    expect((await ctx.post(`/api/strategy-lab/experiments/${e.id}/verify`, {})).body.data.reproduced).toBe(true);

    // A later import doesn't change the saved run; undoing the one it used is refused.
    await confirm('symbol,date,close\nCOMI,2025-01-05,99', { sourceId: x.s, decisions: [{ symbol: 'COMI', action: 'existing', instrumentId: x.ids[0] }] });
    expect((await ctx.post(`/api/strategy-lab/experiments/${e.id}/verify`, {})).body.data.reproduced).toBe(true);
    const undo = await ctx.post(`/api/strategy-lab/imports/${x.importId}/undo`, {});
    expect(undo.status).toBe(409);
    expect((await ctx.post(`/api/imports/${x.importId}/undo`, {})).status).toBe(409);

    // Only the name and notes can change; results are not updatable even directly.
    expect((await ctx.patch(`/api/strategy-lab/experiments/${e.id}`, { name: 'اسم جديد', notes: null })).body.data.name).toBe('اسم جديد');
    await expect(ctx.db.query(`UPDATE strategy_experiments SET results = '{}' WHERE id = $1`, [e.id])).rejects.toThrow();
    await expect(ctx.db.query(`UPDATE imported_price_bars SET close = 1`)).rejects.toThrow();

    // Deleting the strategy is refused while experiments exist; deleting the experiment allows the undo.
    expect((await ctx.del(`/api/strategy-lab/strategies/${x.strategyId}`)).status).toBe(409);
    expect((await ctx.del(`/api/strategy-lab/experiments/${e.id}`)).status).toBe(204);
    expect((await ctx.post(`/api/strategy-lab/imports/${x.importId}/undo`, {})).status).toBe(200);
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int n FROM imported_price_bars WHERE import_batch_id = $1', [x.importId])).rows[0]!.n).toBe(0);
  });

  it('compares experiments and names what differs; too little data saves nothing; another basis is excluded', async () => {
    const x = await seeded();
    const a = (await run(x)).body.data.experiment;
    const b = (await run(x, { assumptions: { ...ASSUME, feePercent: 0.5 }, name: 'رسوم أعلى' })).body.data.experiment;
    const cmp = await ctx.get(`/api/strategy-lab/experiments/compare?ids=${a.id},${b.id}`);
    expect(cmp.body.data.differences).toEqual(['assumptions']);
    expect(Number(b.results.metrics.totalFees)).toBeGreaterThan(Number(a.results.metrics.totalFees));

    const short = await run(x, { periodFrom: '2025-06-01', periodTo: '2025-07-01' });
    expect(short.status).toBe(200);
    expect(short.body.data.status).toBe('insufficient_data');
    const other = await run(x, { priceBasis: 'as_traded_app_adjusted' });
    expect(other.body.data).toMatchObject({ status: 'insufficient_data' });
    expect(other.body.data.detail.excludedByBasis).toHaveLength(2);
    expect((await ctx.get('/api/strategy-lab/experiments')).body.data).toHaveLength(2);
  });

  it('another account sees none of it and can’t run on it', async () => {
    const x = await seeded();
    const e = (await run(x)).body.data.experiment;
    const other = await ctx.registerUser('other.lab@example.com', testPhone());
    const as = (m: 'GET' | 'POST', url: string, body?: unknown) => ctx.request(m, url, body, other.cookie);
    for (const url of ['/api/strategy-lab/sources', '/api/strategy-lab/instruments', '/api/strategy-lab/imports', '/api/strategy-lab/strategies', '/api/strategy-lab/experiments']) expect((await as('GET', url)).body.data).toEqual([]);
    expect((await as('GET', `/api/strategy-lab/experiments/${e.id}`)).status).toBe(404);
    expect((await as('POST', `/api/strategy-lab/imports/${x.importId}/undo`)).status).toBe(404);
    expect((await as('POST', '/api/strategy-lab/experiments', { strategyId: x.strategyId, sourceId: x.s, priceBasis: 'source_adjusted', instrumentIds: x.ids, periodFrom: x.from, periodTo: x.to, assumptions: ASSUME })).status).toBe(404);
    expect((await ctx.get('/api/strategy-lab/experiments')).status).toBe(200);
    expect((await ctx.request('GET', '/api/strategy-lab/experiments', undefined, '')).status).toBe(401);
  });
});
