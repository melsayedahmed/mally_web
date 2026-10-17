/**
 * Admin: stock exchange section — authorization, the seeded exchange and its
 * validation, admin-entered securities (validation, duplicates, use by
 * accounts as counts only, archive), provider sync through a mock provider
 * (TST* symbols — not real listings; no live API), admin edits kept through
 * syncs, sync failures recorded without secrets, settings, the audit log,
 * and no change to any user's records.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { MarketData, MarketDataProvider } from '../src/market-data/provider';
import { MarketDataError } from '../src/market-data/provider';
import { refreshMarketData } from '../src/market-data/refresh';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
afterEach(async () => ctx?.close());

const KEY = 'secret-key-NEVER-SHOWN';

function mockProvider() {
  const state = { fail: false };
  const provider: MarketDataProvider = {
    id: 'mock',
    name: 'Mock provider (tests)',
    dataType: 'end_of_day',
    listSecurities: async () => {
      if (state.fail) throw new MarketDataError('auth', 'مزود الأسعار رفض مفتاح الوصول أو الاشتراك لا يشمل هذه البيانات');
      return [
        { symbol: 'TSTA', nameEn: 'Test Company A', nameAr: null, isin: null, currency: 'EGP' },
        { symbol: 'TSTB', nameEn: 'Test Company B', nameAr: null, isin: null, currency: 'EGP' },
      ];
    },
    latestQuotes: async (symbols) => ({ quotes: [], missing: [...symbols] }),
    history: async () => [],
  };
  const market: MarketData = { state: 'active', provider, providerId: 'mock', providerName: provider.name, dataType: 'end_of_day' };
  return { state, market };
}

async function asAdmin(options: Parameters<typeof createTestContext>[0] = {}) {
  ctx = await createTestContext(options);
  await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
}
/** Lets the next manual sync run (they are limited to one a minute). */
const ageRuns = () => ctx.rawDb.query(`UPDATE market_data_runs SET finished_at = finished_at - interval '5 minutes', started_at = started_at - interval '5 minutes'`);

describe('admin stock exchange', () => {
  it('admins only: other accounts get 403, no session 401 — on every endpoint', async () => {
    await asAdmin();
    const user = await ctx.registerUser('plain.market@example.com', '01055501111');
    const calls: [string, string, unknown?][] = [
      ['GET', '/api/admin/market/overview'],
      ['GET', '/api/admin/market/runs'],
      ['PUT', '/api/admin/market/settings', { autoRefresh: false, symbolsRefreshDays: 3 }],
      ['POST', '/api/admin/market/sync', {}],
      ['GET', '/api/admin/market/exchanges'],
      ['POST', '/api/admin/market/exchanges', { code: 'TSTX', nameAr: 'تجريبية', currency: 'EGP' }],
      ['PUT', '/api/admin/market/exchanges/EGX', { code: 'EGX', nameAr: 'x', currency: 'EGP' }],
      ['POST', '/api/admin/market/exchanges/EGX/status', { status: 'archived' }],
      ['GET', '/api/admin/market/securities'],
      ['POST', '/api/admin/market/securities', { exchange: 'EGX', symbol: 'TSTQ', nameAr: 'x', currency: 'EGP' }],
      ['PUT', '/api/admin/market/securities/1', { exchange: 'EGX', symbol: 'TSTQ', nameAr: 'x', currency: 'EGP' }],
      ['POST', '/api/admin/market/securities/1/status', { status: 'archived' }],
    ];
    for (const [method, url, body] of calls) {
      expect((await ctx.request(method as 'GET', url, body, user.cookie)).status, `${method} ${url}`).toBe(403);
      expect((await ctx.request(method as 'GET', url, body, '')).status, `${method} ${url}`).toBe(401);
    }
    // Nothing was written by the refused calls.
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM market_exchanges')).rows[0]!.n).toBe(1);
    expect((await ctx.rawDb.query<{ auto: boolean }>('SELECT auto_refresh AS auto FROM market_settings')).rows[0]!.auto).toBe(true);
  });

  it('no provider: an explicit setup state, no sync; the seeded EGX exchange; exchange validation and safeguards', async () => {
    await asAdmin();
    const o = (await ctx.get('/api/admin/market/overview')).body.data;
    expect(o.provider).toMatchObject({ state: 'not_configured', id: null, name: null, dataType: null, canSync: false });
    expect(o.exchanges).toEqual({ total: 1, active: 1 });
    expect(o.securities).toMatchObject({ total: 0, provider: 0, manual: 0 });
    expect(o.pricing).toMatchObject({ providerPricedSecurities: 0, withoutQuote: 0, stale: 0, latestQuoteDate: null });
    expect(o.lastSuccess).toEqual({ symbols: null, quotes: null, benchmarks: null, news: null });
    const sync = await ctx.post('/api/admin/market/sync', {});
    expect(sync.status).toBe(422);

    const [egx] = (await ctx.get('/api/admin/market/exchanges')).body.data;
    // Trading days and hours are not assumed.
    expect(egx).toMatchObject({ code: 'EGX', nameAr: 'البورصة المصرية', nameEn: 'The Egyptian Exchange', country: 'EG', currency: 'EGP', timezone: 'Africa/Cairo', tradingDays: [], sessionOpen: null, sessionClose: null, status: 'active' });

    for (const bad of [
      { code: 'x', nameAr: 'تجريبية', currency: 'EGP' },
      { code: 'TSTX', nameAr: '', currency: 'EGP' },
      { code: 'TSTX', nameAr: 'تجريبية', currency: 'EG' },
      { code: 'TSTX', nameAr: 'تجريبية', currency: 'EGP', sessionOpen: '15:00', sessionClose: '10:00' },
      { code: 'TSTX', nameAr: 'تجريبية', currency: 'EGP', sessionOpen: '10:00' },
      { code: 'TSTX', nameAr: 'تجريبية', currency: 'EGP', tradingDays: [7] },
      { code: 'TSTX', nameAr: 'تجريبية', currency: 'EGP', timezone: 'not a zone!' },
    ]) {
      expect((await ctx.post('/api/admin/market/exchanges', bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await ctx.post('/api/admin/market/exchanges', { code: 'egx', nameAr: 'مكرر', currency: 'EGP' })).status).toBe(409);
    // Hours entered by the admin are stored as entered.
    const edit = await ctx.put('/api/admin/market/exchanges/EGX', { ...egx, tradingDays: [4, 0, 1, 2, 3], sessionOpen: '10:00', sessionClose: '14:30', notes: 'أدخلها المدير' });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect(edit.body.data[0]).toMatchObject({ tradingDays: [0, 1, 2, 3, 4], sessionOpen: '10:00', sessionClose: '14:30' });
    expect((await ctx.put('/api/admin/market/exchanges/EGX', { ...egx, code: 'EGY' })).status).toBe(422);
    expect((await ctx.put('/api/admin/market/exchanges/NONE', { ...egx, code: 'NONE' })).status).toBe(404);
  });

  it('admin-entered securities: validation, duplicates, offered to users without a provider, priced manually only, use shown as a count, archive hides them; user records never change', async () => {
    await asAdmin();
    for (const bad of [
      { exchange: 'EGX', symbol: 'tst-a', nameAr: 'x', currency: 'EGP' },
      { exchange: 'EGX', symbol: 'TSTQ', currency: 'EGP' },
      { exchange: 'EGX', symbol: 'TSTQ', nameAr: 'x', isin: 'BAD', currency: 'EGP' },
    ]) {
      expect((await ctx.post('/api/admin/market/securities', bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await ctx.post('/api/admin/market/securities', { exchange: 'NONE', symbol: 'TSTQ', nameAr: 'x', currency: 'EGP' })).status).toBe(422);
    const res = await ctx.post('/api/admin/market/securities', { exchange: 'EGX', symbol: 'tstq', nameAr: 'شركة تجريبية', nameEn: 'Test Company Q', currency: 'egp' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = res.body.data.id;
    expect((await ctx.post('/api/admin/market/securities', { exchange: 'EGX', symbol: 'TSTQ', nameAr: 'مكرر', currency: 'EGP' })).status).toBe(409);

    // A user (no provider configured) finds it and adds it — priced manually.
    const user = await ctx.registerUser('holder.market@example.com', '01055502222');
    const as = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) => ctx.request(method, url, body, user.cookie);
    const search = (await as('GET', '/api/investments/securities?q=tstq')).body.data;
    expect(search.results.map((s: any) => [s.symbol, s.nameAr, s.provider])).toEqual([['TSTQ', 'شركة تجريبية', 'manual']]);
    const p = (await as('POST', '/api/investments/portfolios', { name: 'محفظة', initialDate: '2026-01-01', initialCapital: '1000' })).body.data.portfolio.id;
    expect((await as('POST', `/api/investments/portfolios/${p}/assets`, { securityId: id, priceSource: 'provider' })).status).toBe(422);
    const added = await as('POST', `/api/investments/portfolios/${p}/assets`, { securityId: id });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const assetId = added.body.data.assetId;
    await as('POST', `/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: '2026-02-01', assetId, quantity: '10', unitPrice: '20' });
    // The user's own records (their copy of the name and symbol, transactions, figures); the embedded catalogue entry is reference data.
    const userState = async () => {
      const d = (await as('GET', `/api/investments/portfolios/${p}`)).body.data;
      return { assets: d.assets.map(({ security: _, ...x }: any) => x), transactions: d.transactions, figures: d.figures, holdings: d.holdings.map((h: any) => [h.quantity, h.costBasis]) };
    };
    const before = await userState();
    expect(before.assets[0]).toMatchObject({ name: 'شركة تجريبية', symbol: 'TSTQ' });

    // The admin sees a count of holdings, never who.
    const list = (await ctx.get('/api/admin/market/securities?source=manual')).body.data;
    expect(list).toMatchObject({ total: 1, page: 1 });
    expect(list.items[0]).toMatchObject({ symbol: 'TSTQ', provider: 'manual', inUse: 1, latestQuoteDate: null });
    const raw = JSON.stringify(await ctx.get('/api/admin/market/overview')) + JSON.stringify(list);
    expect(raw).not.toContain('holder.market@example.com');
    expect(raw).not.toMatch(/"(userId|email|portfolioId|quantity)"/);
    // In use: the symbol stays; the names can be corrected — the user's holding keeps its own copy.
    expect((await ctx.put(`/api/admin/market/securities/${id}`, { exchange: 'EGX', symbol: 'TSTR', nameAr: 'x', currency: 'EGP' })).status).toBe(422);
    expect((await ctx.put(`/api/admin/market/securities/${id}`, { exchange: 'EGX', symbol: 'TSTQ', nameAr: 'شركة تجريبية (معدّل)', currency: 'EGP' })).status).toBe(200);
    // Archive: hidden from search; the user's holding and history unchanged.
    expect((await ctx.post(`/api/admin/market/securities/${id}/status`, { status: 'archived' })).body.data).toMatchObject({ inUse: 1 });
    expect((await as('GET', '/api/investments/securities?q=tstq')).body.data.results).toEqual([]);
    expect(await userState()).toEqual(before);
    expect((await ctx.post('/api/admin/market/exchanges/EGX/status', { status: 'archived' })).status).toBe(200);
    expect((await ctx.post('/api/admin/market/exchanges/EGX/status', { status: 'active' })).status).toBe(200);
    expect(await userState()).toEqual(before);

    // Filters and pagination.
    expect((await ctx.get('/api/admin/market/securities?status=archived')).body.data.total).toBe(1);
    expect((await ctx.get('/api/admin/market/securities?status=active')).body.data.total).toBe(0);
    expect((await ctx.get('/api/admin/market/securities?search=معدّل')).body.data.total).toBe(1);
    expect((await ctx.get('/api/admin/market/securities?pageSize=2')).status).toBe(400);

    // Every change is in the security log (who and what, no secrets).
    const events = (await ctx.rawDb.query<{ user_id: number; detail: { entity: string; action: string } }>(`SELECT user_id, detail FROM security_events WHERE kind = 'admin_market_change' ORDER BY id`)).rows;
    expect(events.map((e) => `${e.detail.entity}:${e.detail.action}`)).toEqual(['security:create', 'security:update', 'security:archive', 'exchange:archive', 'exchange:restore']);
    expect(events.every((e) => e.user_id === ctx.user.id)).toBe(true);
  });

  it('provider sync: manual run, admin name and archive kept through syncs, failures recorded without secrets, settings pause the daily refresh only', async () => {
    const mock = mockProvider();
    await asAdmin({ marketData: mock.market });
    let o = (await ctx.get('/api/admin/market/overview')).body.data;
    expect(o.provider).toMatchObject({ state: 'active', id: 'mock', name: 'Mock provider (tests)', dataType: 'end_of_day', canSync: true });

    const run = await ctx.post('/api/admin/market/sync', {});
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    expect(run.body.data.symbols).toMatchObject({ status: 'ok', count: 2 });
    // Once a minute.
    expect((await ctx.post('/api/admin/market/sync', {})).status).toBe(422);

    const items = (await ctx.get('/api/admin/market/securities?source=provider')).body.data.items;
    expect(items.map((s: any) => s.symbol)).toEqual(['TSTA', 'TSTB']);
    const [a, b] = items;
    // Provider data: only the names may be corrected.
    expect((await ctx.put(`/api/admin/market/securities/${a.id}`, { exchange: 'EGX', symbol: 'TSTZ', nameEn: 'x', currency: 'EGP' })).status).toBe(422);
    expect((await ctx.put(`/api/admin/market/securities/${a.id}`, { exchange: 'EGX', symbol: 'TSTA', nameAr: 'الشركة التجريبية أ', nameEn: 'Test Company A', currency: 'EGP' })).status).toBe(200);
    await ctx.post(`/api/admin/market/securities/${b.id}/status`, { status: 'archived' });
    await ageRuns();
    expect((await ctx.post('/api/admin/market/sync', {})).status).toBe(200);
    const after = (await ctx.get('/api/admin/market/securities?source=provider')).body.data.items;
    expect(after.find((s: any) => s.id === a.id)).toMatchObject({ nameAr: 'الشركة التجريبية أ', active: true });
    expect(after.find((s: any) => s.id === b.id)).toMatchObject({ active: false, adminArchived: true });

    // A failing provider: recorded with its kind and message, never a key.
    mock.state.fail = true;
    await ageRuns();
    const failed = await ctx.post('/api/admin/market/sync', {});
    expect(failed.status).toBe(200);
    expect(failed.body.data.symbols).toMatchObject({ status: 'failed' });
    o = (await ctx.get('/api/admin/market/overview')).body.data;
    expect(o.recentFailures[0]).toMatchObject({ kind: 'symbols', status: 'failed', provider: 'mock' });
    expect(o.recentFailures[0].detail).toContain('auth');
    expect(o.lastSuccess.symbols).not.toBeNull();
    const runs = (await ctx.get('/api/admin/market/runs')).body.data;
    expect(runs.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(o) + JSON.stringify(runs)).not.toContain(KEY);

    // Settings: validated; paused = the daily job skips, a manual sync still runs.
    expect((await ctx.put('/api/admin/market/settings', { autoRefresh: false, symbolsRefreshDays: 0 })).status).toBe(400);
    const s = await ctx.put('/api/admin/market/settings', { autoRefresh: false, symbolsRefreshDays: 14 });
    expect(s.body.data).toMatchObject({ autoRefresh: false, symbolsRefreshDays: 14 });
    expect(await refreshMarketData(ctx.rawDb, mock.market)).toEqual({ skipped: 'paused' });
    mock.state.fail = false;
    await ageRuns();
    expect((await ctx.post('/api/admin/market/sync', {})).body.data.symbols).toMatchObject({ status: 'ok' });
  });
});

describe('stock market activity on the admin dashboard', () => {
  it('counts portfolios, offerings, applications and stock points across accounts — never an account, holding or amount; admins only', async () => {
    await asAdmin();
    const { testPhone } = await import('./helpers');
    const user = await ctx.registerUser('investor.activity@example.com', testPhone());
    const as = (m: 'GET' | 'POST', url: string, body?: unknown) => ctx.request(m, url, body, user.cookie);
    const p = (await as('POST', '/api/investments/portfolios', { name: 'محفظة', initialDate: '2026-01-02', initialCapital: '5000' })).body.data.portfolio.id;
    const o = (await as('POST', '/api/investments/offerings', { offeringType: 'ipo', companyName: 'طرح تجريبي', offerPrice: '10' })).body.data.offeringId;
    await as('POST', '/api/investments/subscriptions/applications', { offeringId: o, portfolioId: p, applicationDate: '2026-01-05', requestedQuantity: '100' });
    await as('GET', '/api/investments/rewards');
    const a = (await ctx.get('/api/admin/market/overview')).body.data.activity;
    expect(a).toMatchObject({
      users: 1,
      portfolios: { active: 1, archived: 0, linkedToWallets: 0 },
      offerings: { followedCopies: 0, userEntered: 1, unverified: 1 },
      applications: { draft: 1, submitted: 0, completed: 0, refundsPending: 0 },
    });
    expect(a.points.users).toBe(1);
    expect(a.points.points).toBeGreaterThan(0);
    const text = JSON.stringify(a);
    for (const leak of ['investor.activity', 'طرح تجريبي', 'محفظة', '5000']) expect(text).not.toContain(leak);
    expect((await as('GET', '/api/admin/market/overview')).status).toBe(403);
  });
});
