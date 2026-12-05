/**
 * EGX upgrade, phase 1: bulk prices (typed, pasted, CSV), OHLCV, funds at NAV, more indices entered by hand and used
 * in comparisons, and the raw / adjusted series with the jumps that look like unrecorded corporate actions.
 * Price records only: wallets, transactions and quantities never change.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let bank: number;
beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '100000.00', '2025-01-01');
});
afterEach(() => ctx.close());

const portfolio = async (name: string) => {
  const res = await ctx.post('/api/investments/portfolios', { name, initialDate: '2026-01-01', initialCapital: '50000' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.portfolio.id as number;
};
const asset = async (portfolioId: number, body: Record<string, unknown>) => {
  const res = await ctx.post(`/api/investments/portfolios/${portfolioId}/assets`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.assetId as number;
};
const buy = async (portfolioId: number, assetId: number, quantity: string, unitPrice: string, tradeDate = '2026-02-01') => {
  const res = await ctx.post(`/api/investments/portfolios/${portfolioId}/transactions`, { type: 'buy', tradeDate, assetId, quantity, unitPrice });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
};
const prices = async (assetId: number) =>
  (await ctx.db.query<{ price_date: string; price: string; open: string | null; high: string | null; low: string | null; volume: string | null; entry_method: string }>(
    `SELECT price_date::text, price::text, open::text, high::text, low::text, volume::text, entry_method FROM investment_prices WHERE asset_id = $1 ORDER BY price_date`,
    [assetId],
  )).rows;

describe('bulk prices', () => {
  it('the sheet lists each symbol once (held in two portfolios), then the save writes it to both, with OHLCV', async () => {
    const p1 = await portfolio('ثاندر');
    const p2 = await portfolio('الأهلي');
    const a1 = await asset(p1, { name: 'مدينة مصر', symbol: 'MASR' });
    const a2 = await asset(p2, { name: 'مدينة مصر', symbol: 'masr' });
    const fund = await asset(p1, { name: 'صندوق الأهلي', assetType: 'fund' });
    await buy(p1, a1, '100', '4');
    await buy(p2, a2, '50', '4.2');
    await buy(p1, fund, '10', '120');

    const sheet = (await ctx.get('/api/investments/prices/bulk-sheet')).body.data;
    expect(sheet.map((r: { symbol: string | null; name: string; assetIds: number[]; quantity: string; assetType: string }) => [r.symbol, r.assetIds.length, r.quantity, r.assetType])).toEqual([
      ['MASR', 2, '150', 'stock'],
      [null, 1, '10', 'fund'],
    ]);

    const body = {
      method: 'paste',
      rows: [
        { symbol: 'MASR', date: '2026-11-19', price: '4.50', open: '4.40', high: '4.60', low: '4.35', volume: '1,200,000' },
        { assetId: fund, date: '2026-11-19', price: '131.25' },
      ],
    };
    const preview = (await ctx.post('/api/investments/prices/bulk?dryRun=true', body)).body.data;
    expect(preview).toMatchObject({ dryRun: true, rows: 2, records: 3, created: 3, updated: 0, issues: [] });
    expect(await prices(a1)).toEqual([]);

    const before = await balanceOf(ctx, bank);
    const saved = (await ctx.post('/api/investments/prices/bulk', body)).body.data;
    expect(saved).toMatchObject({ dryRun: false, records: 3, created: 3, portfolioIds: [p1, p2].sort((a, b) => a - b) });
    expect(await prices(a1)).toEqual([{ price_date: '2026-11-19', price: '4.5000', open: '4.4000', high: '4.6000', low: '4.3500', volume: '1200000', entry_method: 'paste' }]);
    expect((await prices(a2))[0]).toMatchObject({ price: '4.5000', volume: '1200000' });
    expect((await prices(fund))[0]).toMatchObject({ price: '131.2500', open: null, entry_method: 'paste' });
    // The fund is valued at its NAV per unit; the wallet is untouched.
    const d = (await ctx.get(`/api/investments/portfolios/${p1}`)).body.data;
    expect(d.holdings.find((h: { asset: { id: number } }) => h.asset.id === fund)).toMatchObject({ marketValue: '1312.50', asset: { assetType: 'fund' } });
    expect(await balanceOf(ctx, bank)).toBe(before);

    // The same day again with a new close only: replaced, the bar kept while it still contains the close.
    const again = (await ctx.post('/api/investments/prices/bulk', { method: 'bulk', rows: [{ symbol: 'MASR', date: '2026-11-19', price: '4.55' }] })).body.data;
    expect(again).toMatchObject({ created: 0, updated: 2 });
    expect((await prices(a1))[0]).toMatchObject({ price: '4.5500', high: '4.6000', low: '4.3500', volume: '1200000', entry_method: 'bulk' });
    // A close outside the stored bar drops the bar (never a contradictory record); the volume stays.
    await ctx.post('/api/investments/prices/bulk', { method: 'bulk', rows: [{ symbol: 'MASR', date: '2026-11-19', price: '5' }] });
    expect((await prices(a1))[0]).toMatchObject({ price: '5.0000', open: null, high: null, low: null, volume: '1200000' });
    // The old values are kept in the audit log.
    const audit = await ctx.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'investment_prices'`);
    expect(audit.rows[0]!.n).toBeGreaterThanOrEqual(4);
  });

  it('all or nothing: one bad row saves none, and every row says why', async () => {
    const p1 = await portfolio('ثاندر');
    const a1 = await asset(p1, { name: 'المصرية للمنتجعات', symbol: 'EGTS' });
    await buy(p1, a1, '100', '4');
    const res = (
      await ctx.post('/api/investments/prices/bulk', {
        method: 'csv',
        rows: [
          { symbol: 'EGTS', date: '2026-11-19', price: '4.5' },
          { symbol: 'NOPE', date: '2026-11-19', price: '4.5' },
          { symbol: 'EGTS', date: '2099-01-01', price: '4.5' },
          { symbol: 'EGTS', date: '2026-11-19', price: '4.6' },
          { symbol: 'EGTS', date: '2026-11-18', price: '4.6', high: '4.5' },
        ],
      })
    ).body.data;
    expect(res.dryRun).toBe(true);
    expect(res.issues.map((i: { index: number }) => i.index)).toEqual([1, 2, 3, 4]);
    expect(res.issues[0].message).toMatch(/NOPE/);
    expect(res.issues[1].message).toMatch(/المستقبل/);
    expect(res.issues[2].message).toMatch(/مكرر/);
    expect(await prices(a1)).toEqual([]);
  });

  it('a close beside a reading after 14:30 is refused in bulk (beside earlier readings it is fine); another user’s asset is not found', async () => {
    const p1 = await portfolio('ثاندر');
    const a1 = await asset(p1, { name: 'أوراسكوم', symbol: 'ORAS' });
    expect((await ctx.put(`/api/investments/assets/${a1}/price`, { price: '300', priceDate: '2026-11-19', priceTime: '11:00' })).status).toBe(200);
    expect((await ctx.put(`/api/investments/assets/${a1}/price`, { price: '300', priceDate: '2026-11-18', priceTime: '15:00' })).status).toBe(200);
    const fine = (await ctx.post('/api/investments/prices/bulk?dryRun=true', { rows: [{ assetId: a1, date: '2026-11-19', price: '301' }] })).body.data;
    expect(fine.issues).toEqual([]);
    const res = (await ctx.post('/api/investments/prices/bulk', { rows: [{ assetId: a1, date: '2026-11-18', price: '301' }] })).body.data;
    expect(res.issues[0].message).toMatch(/15:00/);
    const other = await ctx.registerUser('other@example.com', testPhone());
    const res2 = await ctx.request('POST', '/api/investments/prices/bulk', { rows: [{ assetId: a1, date: '2026-11-18', price: '301' }] }, other.cookie);
    expect(res2.body.data.issues[0].message).toMatch(/غير موجود/);
  });

  it('the single-price form takes open / high / low / volume too, and refuses a bar that does not contain the close', async () => {
    const p1 = await portfolio('ثاندر');
    const a1 = await asset(p1, { name: 'جي بي كورب', symbol: 'GBCO' });
    expect((await ctx.put(`/api/investments/assets/${a1}/price`, { price: '20', priceDate: '2026-11-19', priceTime: '', open: '19', high: '21', low: '18.5', volume: '5000' })).status).toBe(200);
    expect((await prices(a1))[0]).toMatchObject({ open: '19.0000', high: '21.0000', low: '18.5000', volume: '5000', entry_method: 'single' });
    expect((await ctx.put(`/api/investments/assets/${a1}/price`, { price: '20', priceDate: '2026-11-18', priceTime: '', high: '19' })).status).toBe(400);
  });
});

describe('indices entered by hand', () => {
  it('any defined index in bulk (all or nothing); comparisons use them when no provider is active', async () => {
    const bad = (await ctx.post('/api/investments/benchmarks/closes/bulk', { rows: [{ benchmark: 'EGX30', date: '2026-11-19', close: '40000' }, { benchmark: 'NOPE', date: '2026-11-19', close: '1' }] })).body.data;
    expect(bad.issues).toHaveLength(1);
    const rows = [
      { benchmark: 'EGX30', date: '2026-01-02', close: '30000' },
      { benchmark: 'EGX30', date: '2026-11-19', close: '40000' },
      { benchmark: 'EGX30TR', date: '2026-11-19', close: '15000' },
      { benchmark: 'EGX33SHARIAH', date: '2026-11-19', close: '3500' },
      { benchmark: 'SECBANKS', date: '2026-11-19', close: '9000' },
    ];
    expect((await ctx.post('/api/investments/benchmarks/closes/bulk', { rows })).body.data).toMatchObject({ dryRun: false, updated: 5 });
    const statuses = (await ctx.get('/api/investments/benchmarks')).body.data;
    const byId = new Map(statuses.map((s: { id: string }) => [s.id, s]));
    expect(byId.get('EGX30TR')).toMatchObject({ kind: 'total_return_index', group: 'main', manualLast: { date: '2026-11-19', close: '40000.0000'.replace('40000', '15000') } });
    expect(byId.get('SECBANKS')).toMatchObject({ group: 'sector' });
    // The change history of each value is kept.
    const h = await ctx.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM market_index_manual_updates`);
    expect(h.rows[0]!.n).toBe(5);
  });
});

describe('raw and adjusted prices', () => {
  it('a jump like a 1-for-2 bonus is flagged; recording the bonus restates the earlier prices and clears it', async () => {
    const p1 = await portfolio('ثاندر');
    const a1 = await asset(p1, { name: 'مدينة مصر', symbol: 'MASR' });
    await buy(p1, a1, '100', '30', '2026-03-01');
    await ctx.post('/api/investments/prices/bulk', {
      rows: [
        { symbol: 'MASR', date: '2026-03-08', price: '30' },
        { symbol: 'MASR', date: '2026-03-09', price: '20' },
        { symbol: 'MASR', date: '2026-03-10', price: '21' },
      ],
    });
    const before = (await ctx.get(`/api/investments/assets/${a1}/adjusted-prices`)).body.data;
    expect(before.suspected).toHaveLength(1);
    expect(before.suspected[0].reading).toEqual({ kind: 'bonus', newShares: '1', perShares: '2', multiplier: '1.5' });
    expect(before.points.map((p: { raw: string; split: string }) => [p.raw, p.split])).toEqual([
      ['30', '30'],
      ['20', '20'],
      ['21', '21'],
    ]);

    const action = await ctx.post('/api/investments/corporate-actions', {
      action: { actionType: 'bonus', assetId: a1, exDate: '2026-03-09', effectiveDate: '2026-03-09', ratioNew: '1', ratioBase: '2', eligibleQuantity: '100' },
      apply: true,
    });
    expect(action.status, JSON.stringify(action.body)).toBe(201);
    const after = (await ctx.get(`/api/investments/assets/${a1}/adjusted-prices`)).body.data;
    expect(after.suspected).toEqual([]);
    expect(after.points.map((p: { raw: string; split: string }) => [p.raw, p.split])).toEqual([
      ['30', '20'],
      ['20', '20'],
      ['21', '21'],
    ]);
    expect(after.actions).toEqual([{ date: '2026-03-09', kind: 'bonus', factor: '0.666667' }]);
    // Recorded prices never change.
    expect((await prices(a1)).map((p) => p.price)).toEqual(['30.0000', '20.0000', '21.0000']);
  });
});
