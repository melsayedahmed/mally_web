/**
 * Market Intelligence & News end to end: recorded events with their own dates
 * and verification, licensed headlines (mock provider) with the original link,
 * publication and retrieval times, near-duplicates grouped, reliability never
 * "official" without an official link, portfolio-aware matching, and nothing
 * written (no record, notification, interaction or XP), per account.
 */
import { addDays, today } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { type MarketData, type MarketDataProvider, type NewsProvider, type RawArticle } from '../src/market-data/provider';
import { refreshMarketData, refreshNews } from '../src/market-data/refresh';
import { type TestContext, balanceOf, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
afterEach(async () => {
  await ctx?.close();
});

const d = (days: number) => addDays(today(), -days);
const URL_OFFICIAL = 'https://www.egx.com.eg/ar/NewsDetails.aspx?NewsID=123';

function mockMarket(news: () => Promise<RawArticle[]>): MarketData {
  const provider: MarketDataProvider = {
    id: 'mock',
    name: 'Mock provider (tests)',
    dataType: 'end_of_day',
    listSecurities: async () => [
      { symbol: 'TSTP', nameEn: 'Test Listed Co (mock)', nameAr: null, isin: null, currency: 'EGP' },
      { symbol: 'TSTW', nameEn: 'Test Watched Co (mock)', nameAr: null, isin: null, currency: 'EGP' },
    ],
    latestQuotes: async () => ({ quotes: [], missing: [] }),
    history: async () => [],
    indexHistory: async () => [],
  };
  const feed: NewsProvider = { id: 'mock', name: 'Mock news (tests)', latest: news };
  return { state: 'active', provider, providerId: 'mock', providerName: provider.name, dataType: 'end_of_day', benchmarks: [], news: { state: 'active', provider: feed, providerId: 'mock', providerName: feed.name } };
}

async function setup(options: Parameters<typeof createTestContext>[0] = {}) {
  ctx = await createTestContext(options);
  const bank = await createWallet(ctx, 'البنك', '50000.00', '2025-01-01');
  const res = await ctx.post('/api/investments/portfolios', { name: 'محفظة الاختبار', initialDate: d(200), initialCapital: '20000' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { bank, p: res.body.data.portfolio.id as number };
}
const ok = async (res: Promise<{ status: number; body: any }>, status = 201) => {
  const r = await res;
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body.data;
};
const NEWS = '/api/investments/intelligence/news';

const TABLES = ['investment_portfolios', 'investment_assets', 'investment_transactions', 'investment_prices', 'investment_dividends', 'investment_corporate_actions', 'investment_alerts', 'investment_journal_entries', 'market_news', 'wallets', 'notifications', 'xp_transactions', 'stock_interactions', 'stock_points_ledger'];
async function fingerprint(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of TABLES) out[t] = (await ctx.rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]!.n;
  out.totalXp = (await ctx.rawDb.query<{ n: number }>('SELECT coalesce(sum(total_xp), 0)::int AS n FROM gamification_profiles')).rows[0]!.n;
  return out;
}

describe('recorded events', () => {
  it('your dividends and corporate actions, with their own dates and verification; nothing inferred; no provider is not "live news"', async () => {
    const { p } = await setup();
    const a = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'سهم أ', symbol: 'TSTA' }))).assetId as number;
    const w = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'سهم مراقب', symbol: 'TSTW' }))).assetId as number;
    await ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: d(100), assetId: a, quantity: '100', unitPrice: '50' }));
    await ok(ctx.post('/api/investments/dividends', { assetId: a, status: 'expected', perShare: '1.5', quantity: '100', paymentDate: addDays(today(), 20) }));
    const {
      action: { action: bonus },
    } = await ok(ctx.post('/api/investments/corporate-actions', { action: { actionType: 'bonus', assetId: a, announcementDate: d(10), exDate: addDays(today(), 5), effectiveDate: addDays(today(), 7), ratioNew: '1', ratioBase: '5', eligibleQuantity: '100', sourceReference: URL_OFFICIAL, verification: 'user_verified' } }));
    // A watched stock (no shares): an announced split, its reference is text, not a link.
    const splitRes = await ctx.post('/api/investments/corporate-actions', { action: { actionType: 'split', assetId: w, announcementDate: d(3), effectiveDate: addDays(today(), 40), ratioNew: '2', ratioBase: '1', sourceReference: 'خطاب الشركة رقم 5' } });
    const plain = splitRes.status === 201 ? (splitRes.body.data.action.action as { id: number }) : null;
    expect(plain, JSON.stringify(splitRes.body).slice(0, 200)).not.toBeNull();

    const v = await ok(ctx.get(NEWS), 200);
    expect(v.source).toMatchObject({ ai: 'unavailable', notifications: 'unavailable' });
    expect(v.source.state).not.toBe('active');
    expect(v.items.filter((i: { kind: string }) => i.kind === 'article')).toEqual([]);
    const byKey = Object.fromEntries(v.items.map((i: { key: string }) => [i.key, i]));

    const div = v.items.find((i: { key: string }) => i.key.startsWith('dividend-'));
    expect(div).toMatchObject({ kind: 'event', category: 'event', eventType: 'dividend', headline: null, url: null, publishedAt: null, reliability: 'user_recorded' });
    // A dividend record has no announcement date: it stays empty.
    expect(div.event.dates).toMatchObject({ announcement: null, payment: addDays(today(), 20) });
    expect(div.impact).toMatchObject({ direction: 'positive', confidence: 'low', confirmed: false, reason: 'cash_dividend' });
    expect(div.stocks[0]).toMatchObject({ assetId: a, held: true, portfolioId: p });

    const b = byKey[`action-${bonus.id}`];    // Verified against an official EGX link: an official disclosure, with the link as entered.
    expect(b).toMatchObject({ reliability: 'official_disclosure', url: URL_OFFICIAL, eventType: 'bonus' });
    expect(b.event.dates).toMatchObject({ announcement: d(10), ex: addDays(today(), 5), effective: addDays(today(), 7) });
    expect(b.impact).toMatchObject({ direction: 'neutral', confidence: 'high', reason: 'no_value_change', confirmed: true });
    // An upcoming event of a held stock ranks above an unverified one.
    const s = byKey[`action-${plain!.id}`];
    expect(s).toMatchObject({ reliability: 'user_recorded', url: null });
    expect(s.event.sourceReference).toBe('خطاب الشركة رقم 5');
    expect(s.stocks[0]).toMatchObject({ assetId: w, held: false });
    expect(b.relevance).toBeGreaterThan(s.relevance);
  });
});

describe('licensed headlines (mock provider)', () => {
  it('keeps the original link, publisher, publication and retrieval times; groups near-duplicates; "official" only for an official link', async () => {
    const t1 = new Date(Date.now() - 5 * 3_600_000).toISOString();
    const t2 = new Date(Date.now() - 4 * 3_600_000).toISOString();
    const t3 = new Date(Date.now() - 3 * 3_600_000).toISOString();
    const market = mockMarket(async () => [
      { url: 'https://www.zawya.com/en/a-1', headline: 'Test Listed Co net profit rises 20% on record sales', source: 'Zawya', publishedAt: t1, symbols: ['TSTP.EGX'] },
      { url: 'https://other.example/copy', headline: 'Test Listed Co net profit rises 20% on record sales growth', publishedAt: t2, symbols: ['TSTP'] },
      { url: URL_OFFICIAL, headline: 'إفصاح: إيقاف التداول على سهم الشركة مؤقتا', source: 'EGX', publishedAt: t3, symbols: ['TSTP'] },
      { url: 'https://blog.example/w', headline: 'Watched company plans expansion', publishedAt: t3, symbols: ['TSTW'] },
    ]);
    const { p } = await setup({ marketData: market });
    await refreshMarketData(ctx.rawDb, market);
    const sec = async (s: string) => (await ctx.get(`/api/investments/securities?q=${s}`)).body.data.results[0].id as number;
    const a = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { securityId: await sec('TSTP'), priceSource: 'manual' }))).assetId as number;
    const w = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { securityId: await sec('TSTW'), priceSource: 'manual' }))).assetId as number;
    await ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: d(30), assetId: a, quantity: '10', unitPrice: '100' }));
    expect(await refreshNews(ctx.rawDb, market)).toMatchObject({ status: 'ok', stored: 4 });

    const v = await ok(ctx.get(NEWS), 200);
    expect(v.source).toMatchObject({ state: 'active', providerName: 'Mock news (tests)' });
    const arts = v.items.filter((i: { kind: string }) => i.kind === 'article');
    expect(arts).toHaveLength(4);
    const by = (u: string) => arts.find((i: { url: string }) => i.url === u);

    const zawya = by('https://www.zawya.com/en/a-1');
    expect(zawya).toMatchObject({ publisher: 'Zawya', publishedAt: t1, reliability: 'established_publisher', category: 'event', eventType: 'earnings' });
    expect(Date.parse(zawya.retrievedAt)).toBeGreaterThan(Date.parse(t1));
    expect(zawya.impact).toMatchObject({ direction: 'positive', confidence: 'low', reason: 'positive_terms', confirmed: false });
    expect(zawya.impact.evidence).toEqual(expect.arrayContaining(['rises', 'record']));
    expect(zawya.stocks).toEqual([expect.objectContaining({ assetId: a, held: true })]);

    // The copy: kept with its own link and publisher (the host, since none was given), grouped under the more reliable report.
    const copy = by('https://other.example/copy');
    expect(copy).toMatchObject({ publisher: 'other.example', reliability: 'unverified', storyKey: zawya.key, similar: 1 });
    expect(zawya).toMatchObject({ storyKey: zawya.key, similar: 1 });

    const official = by(URL_OFFICIAL);
    expect(official).toMatchObject({ reliability: 'official_disclosure', category: 'disclosure', eventType: 'suspension' });
    expect(official.impact).toMatchObject({ direction: 'negative', confirmed: true });
    expect(official.impact.confidence).not.toBe('high');

    const watched = by('https://blog.example/w');
    expect(watched.stocks).toEqual([expect.objectContaining({ assetId: w, held: false })]);
    expect(watched.reliability).toBe('unverified');

    // Detail: the other report of the story, and your own position (held stocks only).
    const det = await ok(ctx.get(`${NEWS}/${zawya.key}`), 200);
    expect(det.sameStory).toEqual([expect.objectContaining({ key: copy.key, url: 'https://other.example/copy' })]);
    expect(det.exposure).toEqual([expect.objectContaining({ assetId: a, quantity: '10', portfolioId: p })]);
    expect((await ok(ctx.get(`${NEWS}/${watched.key}`), 200)).exposure).toEqual([]);
  });
});

describe('read-only and per account', () => {
  it('writes nothing and earns nothing, however often or in parallel; another account sees none of it', async () => {
    const market = mockMarket(async () => [{ url: 'https://news.example/x', headline: 'خبر عن الشركة', publishedAt: new Date(Date.now() - 3_600_000).toISOString(), symbols: ['TSTP'] }]);
    const { bank, p } = await setup({ marketData: market });
    await refreshMarketData(ctx.rawDb, market);
    const security = (await ctx.get('/api/investments/securities?q=TSTP')).body.data.results[0].id;
    const a = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { securityId: security, priceSource: 'manual' }))).assetId as number;
    await ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: d(30), assetId: a, quantity: '10', unitPrice: '100' }));
    await ok(ctx.post('/api/investments/dividends', { assetId: a, status: 'announced', perShare: '1', quantity: '10', paymentDate: addDays(today(), 10) }));
    await refreshNews(ctx.rawDb, market);

    const before = await fingerprint();
    const wallet = await balanceOf(ctx, bank);
    const first = await ok(ctx.get(NEWS), 200);
    const key = first.items.find((i: { kind: string }) => i.kind === 'article').key as string;
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => ctx.get(i % 2 ? NEWS : `${NEWS}/${key}`)));
    for (const r of results) expect(r.status).toBe(200);
    const strip = (b: { data: { calculatedAt: string } }) => JSON.stringify({ ...b.data, calculatedAt: null });
    expect(new Set(results.filter((_, i) => i % 2).map((r) => strip(r.body))).size).toBe(1);
    expect(await fingerprint()).toEqual(before);
    expect(await balanceOf(ctx, bank)).toBe(wallet);

    // Another account: the same stored headline is not theirs (no matching stock), and the keys are not found.
    const other = await ctx.registerUser('other.news@example.com', testPhone());
    const as = (url: string) => ctx.request('GET', url, undefined, other.cookie);
    const theirs = await as(NEWS);
    expect(theirs.status).toBe(200);
    expect(theirs.body.data.items).toEqual([]);
    expect(JSON.stringify(theirs.body)).not.toContain('خبر عن الشركة');
    expect((await as(`${NEWS}/${key}`)).status).toBe(404);
    expect((await as(`${NEWS}/dividend-${first.items.find((i: { kind: string }) => i.kind === 'event').event.id}`)).status).toBe(404);
    // Malformed keys and signed-out requests.
    expect((await ctx.get(`${NEWS}/drop-table`)).status).toBe(404);
    expect((await ctx.get(`${NEWS}/article-999999`)).status).toBe(404);
    expect((await ctx.request('GET', NEWS)).status).toBe(401);
    expect((await ctx.request('GET', `${NEWS}/${key}`)).status).toBe(401);
  });
});
