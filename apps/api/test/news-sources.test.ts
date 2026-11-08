/**
 * Connected news sources (Step E.2), with an in-memory fake web (no network):
 * feed / listing / page parsing, polite HTTP (retries with backoff, blocks,
 * redirects, URL safety, head-only reads), the refresh (dedupe, original
 * headline and link kept, times never invented, Cairo sitemap times,
 * headline-to-link status, failures in the run log, no overlap, no price
 * provider needed), and the news page (status shown, only usable stories
 * matched to your stocks, per account, nothing written, no XP).
 */
import { addDays, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type NewsSource, enabledSources, parseAlmalList, parseAlmalSitemap, parseHead, parseRss } from '../src/market-data/news-sources';
import { refreshSourceNews, resetNewsCaches } from '../src/market-data/news-refresh';
import { createPoliteHttp, safeSourceUrl } from '../src/market-data/polite-http';
import { type MarketData, NO_MARKET_DATA } from '../src/market-data/provider';
import { TEST_CRON_SECRET, type TestContext, balanceOf, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
afterEach(async () => {
  await ctx?.close();
});
beforeEach(() => resetNewsCaches());

// ---------------------------------------------------------------- fake web

type Page = { status?: number; body?: string; headers?: Record<string, string> } | ((init: RequestInit | undefined, n: number) => { status?: number; body?: string; headers?: Record<string, string> });
function fakeWeb(pages: Record<string, Page>) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const counts = new Map<string, number>();
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    const n = (counts.get(url) ?? 0) + 1;
    counts.set(url, n);
    // Like the real sites: a link without its trailing slash reaches the same page.
    const p = pages[url] ?? pages[`${url}/`];
    if (!p) return new Response('not found', { status: 404 });
    const r = typeof p === 'function' ? p(init, n) : p;
    return new Response(r.body ?? null, { status: r.status ?? 200, headers: r.headers ?? {} });
  }) as typeof fetch;
  const sleeps: number[] = [];
  const http = createPoliteHttp({ fetchImpl, perHostGapMs: 0, sleep: async (ms) => void sleeps.push(ms) });
  return { http, calls, sleeps };
}

const rss = (items: string) => `<?xml version="1.0" encoding="utf-8"?><rss version="2.0" xmlns:a10="http://www.w3.org/2005/Atom"><channel><title>T</title>${items}</channel></rss>`;
const head = (title: string, extra = '') => `<!doctype html><html><head><title>${title} | Site</title><meta property="og:title" content="${title}">${extra}</head><body>ARTICLE BODY NEVER READ</body></html>`;
const ago = (h: number) => new Date(Date.now() - h * 3_600_000);
const rfc = (d: Date) => d.toUTCString();

const AF: NewsSource = { id: 'aftest_en', publisher: 'Arab Finance', language: 'en', hosts: ['af.test'], feeds: [{ url: 'https://af.test/rss/1', label: 'rss/1', kind: 'rss' }, { url: 'https://af.test/rss/2', label: 'rss/2', kind: 'rss' }], publisherWords: ['Arab Finance'], articleId: /\/news\/(\d+)/, enabledByDefault: true };
const ALMAL: NewsSource = { id: 'almaltest_ar', publisher: 'Al Mal News', language: 'ar', hosts: ['almal.test'], feeds: [{ url: 'https://almal.test/category/stocks/1/', label: 'stocks', kind: 'almal_list' }], publisherWords: ['المال'], articleId: /almal\.test\/(\d{6,8})(?:\/|$)/, sitemap: 'https://almal.test/sitemap1.xml', enabledByDefault: true };

// ---------------------------------------------------------------- parsers

describe('parsers', () => {
  it('RSS: headline, link, id and time with its kind; the description and full text are never read', () => {
    const xml = rss(`
      <item><guid isPermaLink="false">49343</guid><link>http://arabfinance.com/en/news/newdetails/49343</link><title>Egypt&amp;#8217;s Insurance Sector</title><description>Summary</description><a10:updated>2026-11-07T09:00:00+02:00</a10:updated></item>
      <item><title><![CDATA[SAIB Bank delivers 50 boats]]></title><link>https://dailynewsegypt.com/2026/11/07/saib</link><pubDate>Sat, 07 Nov 2026 15:41:22 +0000</pubDate><content:encoded><![CDATA[<p>FULL ARTICLE TEXT</p>]]></content:encoded></item>
      <item><title>No link</title></item>`);
    const items = parseRss(xml);
    expect(items).toEqual([
      { headline: 'Egypt’s Insurance Sector', link: 'http://arabfinance.com/en/news/newdetails/49343', guid: '49343', time: '2026-11-07T09:00:00+02:00', timeKind: 'feed_updated' },
      { headline: 'SAIB Bank delivers 50 boats', link: 'https://dailynewsegypt.com/2026/11/07/saib', guid: null, time: 'Sat, 07 Nov 2026 15:41:22 +0000', timeKind: 'publisher' },
    ]);
    expect(JSON.stringify(items)).not.toContain('FULL ARTICLE TEXT');
  });

  it('RSS: content before the XML declaration (the Invest-Gate failure) and Atom entries', () => {
    expect(parseRss(`\n\n<!-- notice -->\n${rss('<item><title>A</title><link>https://x.test/a</link></item>')}`)).toHaveLength(1);
    expect(parseRss('<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>B</title><link href="https://x.test/b"/><updated>2026-11-07T10:00:00Z</updated></entry></feed>')[0]).toMatchObject({ link: 'https://x.test/b', timeKind: 'feed_updated' });
    expect(() => parseRss('<html><body>not a feed</body></html>')).toThrow();
  });

  it('Al Mal listing: an entity in the slug no longer cuts the link short', () => {
    const html = '<a href="/2145734/&#171;ذا-بورد-كونسالتنج&#187;-طلعت-مصطفى/" title="&#171;ذا بورد كونسالتنج&#187;: طلعت مصطفى تتصدر المبيعات">x</a><a href="/2145734/dup/" title="duplicate of the same id">y</a><a href="/category/stocks/1/" title="not an article">z</a>';
    const items = parseAlmalList(html);
    expect(items).toHaveLength(1);
    expect(items[0]!.headline).toBe('«ذا بورد كونسالتنج»: طلعت مصطفى تتصدر المبيعات');
    expect(decodeURIComponent(items[0]!.link)).toBe('https://almalnews.com/2145734/«ذا-بورد-كونسالتنج»-طلعت-مصطفى/');
    expect(items[0]!.link).not.toContain('#');
    expect(items[0]).toMatchObject({ guid: '2145734', time: null, timeKind: null });
  });

  it('page head and sitemap', () => {
    expect(parseHead('<head><meta content="Title B" property="og:title"><title>T &amp; C</title><meta property="article:published_time" content="2026-11-07T16:06:39+02:00"></head>')).toEqual({ ogTitle: 'Title B', title: 'T & C', publishedTime: '2026-11-07T16:06:39+02:00' });
    expect(parseAlmalSitemap('<url><loc>https://almalnews.com/2145693/slug/</loc><lastmod>2026-11-07T16:06:39Z</lastmod></url>').get('2145693')).toBe('2026-11-07T16:06:39Z');
  });

  it('the approved default sources; Mubasher is not one of them', () => {
    const ids = enabledSources(undefined).map((s) => s.id);
    expect(ids).toEqual(['arabfinance_ar', 'arabfinance_en', 'almal_ar', 'dailynewsegypt_en']);
    expect(enabledSources('all').map((s) => s.id).some((id) => id.includes('mubasher'))).toBe(false);
    expect(enabledSources('off')).toEqual([]);
    expect(enabledSources('almal_ar').map((s) => s.id)).toEqual(['almal_ar']);
    for (const s of enabledSources('all')) expect(s.id).toMatch(/^[a-z0-9_]{1,30}$/);
  });
});

// ---------------------------------------------------------------- polite HTTP

describe('polite HTTP', () => {
  it('retries temporary failures with backoff (Retry-After honoured), never a block', async () => {
    const w = fakeWeb({
      'https://af.test/flaky': (_i, n) => (n < 3 ? { status: n === 1 ? 503 : 429, headers: (n === 2 ? { 'retry-after': '7' } : {}) as Record<string, string> } : { body: 'ok' }),
      'https://af.test/blocked': { status: 403 },
      'https://af.test/waf': { body: '<html><title>Request Rejected</title></html>' },
    });
    const r = await w.http.get('https://af.test/flaky', { hosts: ['af.test'] });
    expect(r).toMatchObject({ ok: true, status: 200, attempts: 3, body: 'ok' });
    expect(w.sleeps).toEqual([5000, 7000]);
    expect(await w.http.get('https://af.test/blocked', { hosts: ['af.test'] })).toMatchObject({ ok: false, error: 'blocked', attempts: 1 });
    expect(await w.http.get('https://af.test/waf', { hosts: ['af.test'] })).toMatchObject({ ok: false, error: 'blocked', attempts: 1 });
  });

  it('gives up after the retries and says why', async () => {
    const w = fakeWeb({ 'https://af.test/down': { status: 502 } });
    expect(await w.http.get('https://af.test/down', { hosts: ['af.test'] })).toMatchObject({ ok: false, status: 502, attempts: 3, error: 'http_502' });
  });

  it('follows redirects by hand on the source site only, and records the chain', async () => {
    const w = fakeWeb({
      'http://af.test/news/1': { status: 301, headers: { location: 'https://af.test/news/1' } },
      'https://af.test/news/1': { status: 302, headers: { location: '/news/1/final' } },
      'https://af.test/news/1/final': { body: 'x' },
      'https://af.test/away': { status: 301, headers: { location: 'https://evil.test/x' } },
    });
    const r = await w.http.get('http://af.test/news/1', { hosts: ['af.test'] });
    expect(r.finalUrl).toBe('https://af.test/news/1/final');
    expect(r.chain.map((h) => h.status)).toEqual([301, 302, 200]);
    expect(await w.http.get('https://af.test/away', { hosts: ['af.test'] })).toMatchObject({ ok: false, error: 'offsite_redirect' });
    expect(w.calls.some((c) => c.url.includes('evil.test'))).toBe(false);
  });

  it('accepts only safe links', () => {
    expect(safeSourceUrl('https://www.af.test/a', ['af.test'])).not.toBeNull();
    expect(safeSourceUrl('https://sub.af.test/a', ['af.test'])).not.toBeNull();
    for (const bad of ['javascript:alert(1)', 'ftp://af.test/a', 'https://user:pw@af.test/a', 'https://af.test:8443/a', 'https://af.test.evil.test/a', 'https://evilaf.test/a', 'not a url']) expect(safeSourceUrl(bad, ['af.test'])).toBeNull();
  });

  it('reads an article page only up to </head>, and sends one clear user agent', async () => {
    const w = fakeWeb({ 'https://af.test/p': { body: `${head('Title')}${'x'.repeat(500_000)}` } });
    const r = await w.http.get('https://af.test/p', { hosts: ['af.test'], headOnly: true, maxBytes: 262_144 });
    expect(r.body!.length).toBeLessThan(200_000);
    expect(w.calls[0]!.headers['user-agent']).toMatch(/^PFM-News\//);
  });
});

// ---------------------------------------------------------------- refresh

const NEWS_COUNT = async (provider: string) => (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM market_news WHERE provider = $1', [provider])).rows[0]!.n;
const rows = async (provider: string) =>
  (await ctx.rawDb.query<any>('SELECT url, headline, source_name, published_at, retrieved_at, symbols, language, time_kind, integrity, final_url, checked_at FROM market_news WHERE provider = $1 ORDER BY url', [provider])).rows;

describe('refresh', () => {
  it('stores each article once with its original headline, link, publisher, time, time kind, language and link status — without any price provider', async () => {
    ctx = await createTestContext();
    const t1 = ago(2);
    const t2 = ago(3);
    const feed1 = rss(`
      <item><guid>101</guid><link>https://af.test/news/101</link><title>CIB raises returns on certificates</title><pubDate>${rfc(t1)}</pubDate></item>
      <item><guid>102</guid><link>https://af.test/news/102?utm_source=rss</link><title>Fawry records EGP 2.4bn revenues</title><a10:updated>${t2.toISOString()}</a10:updated></item>
      <item><guid>103</guid><link>https://af.test/news/103</link><title>Atlantica Holdings raises stake in Speed Medical to 15%</title><pubDate>${rfc(t2)}</pubDate></item>
      <item><guid>104</guid><link>https://af.test/news/104</link><title>Dead link story about Telecom Egypt</title><pubDate>${rfc(t2)}</pubDate></item>
      <item><guid>105</guid><link>https://elsewhere.test/news/105</link><title>Offsite item</title><pubDate>${rfc(t2)}</pubDate></item>
      <item><guid>106</guid><link>https://af.test/news/106</link><title>Undated item</title></item>
      <item><guid>107</guid><link>https://af.test/news/107</link><title>Old item</title><pubDate>${rfc(ago(24 * 400))}</pubDate></item>`);
    // The second feed repeats 101 (same link) — kept once.
    const feed2 = rss(`<item><guid>101</guid><link>https://af.test/news/101</link><title>CIB raises returns on certificates</title><pubDate>${rfc(t1)}</pubDate></item>`);
    const w = fakeWeb({
      'https://af.test/rss/1': { body: feed1 },
      'https://af.test/rss/2': { body: feed2 },
      'https://af.test/news/101': { body: head('Arab Finance - CIB raises returns on certificates') },
      'https://af.test/news/102': { body: head('Fawry records EGP 2.4bn revenues in Q1') },
      // Mubasher-style: the id kept, the page another article.
      'https://af.test/news/103': { body: head('Initial Unaudited Preliminary Financials for the Period ended on 30 Jun 2022') },
      'https://af.test/news/104': { status: 404 },
      'https://af.test/news/106': { body: head('Undated item') },
    });
    const before = { xp: (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM xp_transactions')).rows[0]!.n };
    const out = await refreshSourceNews(ctx.rawDb, [AF], w.http);
    expect(out.sources[0]).toMatchObject({ source: 'aftest_en', status: 'ok' });
    expect(out.sources[0]!.counts).toMatchObject({ feeds: 2, feedsOk: 2, unique: 6, offsite: 1, old: 1, new: 4, noTime: 1, verified_match: 2, mismatch: 1, unverifiable: 1 });

    const r = await rows('aftest_en');
    expect(r.map((x: any) => x.url)).toEqual(['https://af.test/news/101', 'https://af.test/news/102', 'https://af.test/news/103', 'https://af.test/news/104']);
    const [a, b, c, d] = r;
    expect(a).toMatchObject({ headline: 'CIB raises returns on certificates', source_name: 'Arab Finance', language: 'en', time_kind: 'publisher', integrity: 'verified_match', symbols: ['COMI'], final_url: null });
    expect(a.published_at.toISOString()).toBe(new Date(Math.floor(t1.getTime() / 1000) * 1000).toISOString());
    expect(a.retrieved_at.getTime()).toBeGreaterThan(a.published_at.getTime());
    expect(b).toMatchObject({ time_kind: 'feed_updated', integrity: 'verified_match', symbols: ['FWRY'] });
    // The mismatch keeps its original headline and link, and names no company.
    expect(c).toMatchObject({ headline: 'Atlantica Holdings raises stake in Speed Medical to 15%', integrity: 'mismatch', symbols: [] });
    expect(d).toMatchObject({ integrity: 'unverifiable', symbols: [] });
    expect(d.checked_at).not.toBeNull();

    // The run log: one row for the source, with its counts.
    const run = (await ctx.rawDb.query<any>(`SELECT provider, kind, status, counts FROM market_data_runs WHERE provider = 'aftest_en'`)).rows;
    expect(run).toHaveLength(1);
    expect(run[0]).toMatchObject({ kind: 'news', status: 'ok' });
    expect(run[0].counts.new).toBe(4);
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM xp_transactions')).rows[0]!.n).toBe(before.xp);

    // A second run: nothing duplicated; a changed feed headline doesn't overwrite the stored one; the dead link is not re-checked within the hour.
    const w2 = fakeWeb({
      'https://af.test/rss/1': { body: feed1.replace('CIB raises returns on certificates', 'CIB raises returns (edited headline)') },
      'https://af.test/rss/2': { body: feed2 },
      'https://af.test/news/106': { body: head('Undated item') },
    });
    const again = await refreshSourceNews(ctx.rawDb, [AF], w2.http);
    expect(again.sources[0]!.counts.new).toBe(0);
    expect(await NEWS_COUNT('aftest_en')).toBe(4);
    expect((await rows('aftest_en'))[0].headline).toBe('CIB raises returns on certificates');
    expect(w2.calls.some((x) => x.url === 'https://af.test/news/104')).toBe(false);
  });

  it('defers checks beyond the per-run limit (stored as not yet checked), then checks them newest first', async () => {
    ctx = await createTestContext();
    const items = Array.from({ length: 5 }, (_, i) => `<item><link>https://af.test/news/${200 + i}</link><title>Story number ${i} about markets today</title><pubDate>${rfc(ago(i + 1))}</pubDate></item>`).join('');
    const pages: Record<string, Page> = { 'https://af.test/rss/1': { body: rss(items) }, 'https://af.test/rss/2': { body: rss('') } };
    for (let i = 0; i < 5; i++) pages[`https://af.test/news/${200 + i}`] = { body: head(`Story number ${i} about markets today`) };
    const w = fakeWeb(pages);
    const first = await refreshSourceNews(ctx.rawDb, [AF], w.http, { maxChecksPerSource: 2 });
    expect(first.sources[0]!.counts).toMatchObject({ new: 5, checked: 2, deferred: 3, verified_match: 2 });
    const pending = (await rows('aftest_en')).filter((r: any) => r.checked_at === null);
    expect(pending).toHaveLength(3);
    expect(pending.every((r: any) => r.integrity === 'unverifiable')).toBe(true);
    await refreshSourceNews(ctx.rawDb, [AF], fakeWeb(pages).http, { maxChecksPerSource: 10 });
    expect((await rows('aftest_en')).every((r: any) => r.integrity === 'verified_match' && r.checked_at !== null)).toBe(true);
  });

  it('Al Mal: the page’s own publication time, else the sitemap read as Cairo time (conditional re-read), else not stored', async () => {
    ctx = await createTestContext();
    const list = '<a href="/2145693/a/" title="قطاع البنوك يتصدر تداولات البورصة المصرية"></a><a href="/2145651/b/" title="الأجانب يقودون مشتريات أدوات الدخل الثابت"></a><a href="/2145600/c/" title="خبر بلا وقت معروف في أي مكان"></a>';
    let sitemapHits = 0;
    const pages: Record<string, Page> = {
      'https://almal.test/category/stocks/1/': { body: list },
      'https://almal.test/2145693/a/': { body: head('قطاع البنوك يتصدر تداولات البورصة المصرية', '<meta property="article:published_time" content="2026-11-07T16:06:39+02:00">') },
      'https://almal.test/2145651/b/': { body: head('الأجانب يقودون مشتريات أدوات الدخل الثابت') },
      'https://almal.test/2145600/c/': { body: head('خبر بلا وقت معروف في أي مكان') },
      'https://almal.test/sitemap1.xml': (init) => {
        sitemapHits++;
        const h = (init?.headers ?? {}) as Record<string, string>;
        if (h['if-none-match'] === '"v1"') return { status: 304 };
        return { body: '<url><loc>https://almalnews.com/2145651/b/</loc><lastmod>2026-07-15T12:00:00Z</lastmod></url>', headers: { etag: '"v1"' } };
      },
    };
    const out = await refreshSourceNews(ctx.rawDb, [ALMAL], fakeWeb(pages).http);
    expect(out.sources[0]!.counts, JSON.stringify(out.sources[0]!.counts)).toMatchObject({ new: 2, noTime: 1, sitemapFetched: 1 });
    const r = await rows('almaltest_ar');
    const byUrl = Object.fromEntries(r.map((x: any) => [x.url.split('/')[3], x]));
    expect(byUrl['2145693']).toMatchObject({ time_kind: 'publisher', language: 'ar', integrity: 'verified_match' });
    expect(byUrl['2145693'].published_at.toISOString()).toBe('2026-11-07T14:06:39.000Z');
    // Summer (+3): the sitemap's "12:00:00Z" is 12:00 Cairo = 09:00 UTC.
    expect(byUrl['2145651']).toMatchObject({ time_kind: 'sitemap' });
    expect(byUrl['2145651'].published_at.toISOString()).toBe('2026-07-15T09:00:00.000Z');
    expect(r.some((x: any) => x.url.includes('2145600'))).toBe(false);
    // Within the cache window the sitemap is not read again, even for the still-undated item.
    await refreshSourceNews(ctx.rawDb, [ALMAL], fakeWeb(pages).http);
    expect(sitemapHits).toBe(1);
    // After it: a conditional request (If-None-Match) — unchanged, so 304 and no 2.3 MB download.
    const later = await refreshSourceNews(ctx.rawDb, [ALMAL], fakeWeb(pages).http, { sitemapMinAgeMs: 0 });
    expect(sitemapHits).toBe(2);
    expect(later.sources[0]!.counts).toMatchObject({ sitemapNotModified: 1, sitemapFetched: 0, new: 0 });
  });

  it('a redirected article keeps its original link and stores the final address apart; a failing source never stops another, and a failed re-run keeps earlier results', async () => {
    ctx = await createTestContext();
    const OTHER: NewsSource = { ...AF, id: 'othertest_en', hosts: ['other.test'], feeds: [{ url: 'https://other.test/rss', label: 'rss', kind: 'rss' }] };
    const feed = rss(`<item><link>http://af.test/news/501</link><title>Juhayna posts higher quarterly revenues</title><pubDate>${rfc(ago(2))}</pubDate></item>`);
    const pages: Record<string, Page> = {
      'https://af.test/rss/1': { body: feed },
      'https://af.test/rss/2': { body: rss('') },
      'http://af.test/news/501': { status: 301, headers: { location: 'https://af.test/news/501/juhayna-revenues' } },
      'https://af.test/news/501/juhayna-revenues': { body: head('Juhayna posts higher quarterly revenues') },
      // The other source is down entirely.
      'https://other.test/rss': { status: 503 },
    };
    const out = await refreshSourceNews(ctx.rawDb, [AF, OTHER], fakeWeb(pages).http);
    expect(out.sources.map((s) => [s.source, s.status])).toEqual([['aftest_en', 'ok'], ['othertest_en', 'failed']]);
    const [r] = await rows('aftest_en');
    expect(r).toMatchObject({ url: 'http://af.test/news/501', final_url: 'https://af.test/news/501/juhayna-revenues', headline: 'Juhayna posts higher quarterly revenues', integrity: 'verified_match', symbols: ['JUFO'] });

    // Next run: the first source is down too. Nothing stored before is changed, removed or duplicated.
    const before = await rows('aftest_en');
    const down = await refreshSourceNews(ctx.rawDb, [AF, OTHER], fakeWeb({}).http);
    expect(down.sources.every((s) => s.status === 'failed')).toBe(true);
    expect(await rows('aftest_en')).toEqual(before);
    const runs = (await ctx.rawDb.query<any>(`SELECT provider, status FROM market_data_runs WHERE kind = 'news' ORDER BY id`)).rows.map((x: any) => `${x.provider}:${x.status}`);
    // Sources on different hosts run in parallel, so their rows may come in either order.
    expect(runs.sort()).toEqual(['aftest_en:failed', 'aftest_en:ok', 'othertest_en:failed', 'othertest_en:failed']);
  });

  it('records a failed feed (partial) and a fully failed source, and never runs twice at once', async () => {
    ctx = await createTestContext();
    const w = fakeWeb({ 'https://af.test/rss/1': { body: rss('') }, 'https://af.test/rss/2': { status: 503 } });
    const out = await refreshSourceNews(ctx.rawDb, [AF], w.http);
    expect(out.sources[0]).toMatchObject({ status: 'partial' });
    expect(out.sources[0]!.failedFeeds[0]).toMatch(/rss\/2: http_503 after 3 tries/);
    const all = fakeWeb({});
    expect((await refreshSourceNews(ctx.rawDb, [AF], all.http)).sources[0]!.status).toBe('failed');
    const detail = (await ctx.rawDb.query<any>(`SELECT status, detail FROM market_data_runs WHERE provider = 'aftest_en' ORDER BY id`)).rows;
    expect(detail.map((d: any) => d.status)).toEqual(['partial', 'failed']);
    expect(detail[0].detail).toContain('rss/2');

    // Overlap: a second call while one runs is refused.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = createPoliteHttp({ perHostGapMs: 0, sleep: async () => undefined, fetchImpl: (async () => { await gate; return new Response(rss(''), { status: 200 }); }) as typeof fetch });
    const running = refreshSourceNews(ctx.rawDb, [AF], slow);
    expect(await refreshSourceNews(ctx.rawDb, [AF], slow)).toEqual({ skipped: 'running', sources: [] });
    release();
    expect((await running).sources).toHaveLength(1);
    expect(await refreshSourceNews(ctx.rawDb, [], slow)).toEqual({ skipped: 'none', sources: [] });
  });
});

// ---------------------------------------------------------------- the news page

const NEWS = '/api/investments/intelligence/news';
const TABLES = ['investment_portfolios', 'investment_assets', 'investment_transactions', 'investment_prices', 'investment_alerts', 'investment_journal_entries', 'market_news', 'market_data_runs', 'wallets', 'notifications', 'xp_transactions', 'stock_interactions', 'stock_points_ledger'];
async function fingerprint() {
  const out: Record<string, number> = {};
  for (const t of TABLES) out[t] = (await ctx.rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]!.n;
  out.totalXp = (await ctx.rawDb.query<{ n: number }>('SELECT coalesce(sum(total_xp), 0)::int AS n FROM gamification_profiles')).rows[0]!.n;
  return out;
}

describe('the news page with connected sources', () => {
  it('shows every stored story with its status; only usable ones are matched to your stocks; per account; reading writes nothing', async () => {
    const market: MarketData = { ...NO_MARKET_DATA, newsSources: [AF] };
    ctx = await createTestContext({ marketData: market });
    const bank = await createWallet(ctx, 'البنك', '50000.00', '2025-01-01');
    const p = (await ctx.post('/api/investments/portfolios', { name: 'محفظة', initialDate: addDays(today(), -100), initialCapital: '20000' })).body.data.portfolio.id;
    // Your stock has no verified ticker: "cib" names exactly one listed company (COMI).
    const asset = (await ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'cib' })).body.data.assetId;
    expect((await ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: addDays(today(), -30), assetId: asset, quantity: '10', unitPrice: '100' })).status).toBe(201);

    const feed = rss(`
      <item><link>https://af.test/news/301</link><title>CIB raises returns on certificates</title><pubDate>${rfc(ago(2))}</pubDate></item>
      <item><link>https://af.test/news/302</link><title>CIB announces profit surge and record growth</title><pubDate>${rfc(ago(3))}</pubDate></item>
      <item><link>https://af.test/news/303</link><title>Egypt inflation eases to 12% in October</title><pubDate>${rfc(ago(4))}</pubDate></item>`);
    const w = fakeWeb({
      'https://af.test/rss/1': { body: feed },
      'https://af.test/rss/2': { body: rss('') },
      'https://af.test/news/301': { body: head('CIB raises returns on certificates') },
      'https://af.test/news/302': { body: head('Distribution of Cash Dividends for another company entirely') },
      'https://af.test/news/303': { body: head('Egypt inflation eases to 12% in October') },
    });
    await refreshSourceNews(ctx.rawDb, [AF], w.http);

    const before = await fingerprint();
    const wallet = await balanceOf(ctx, bank);
    const v = (await ctx.get(NEWS)).body.data;
    const arts = v.items.filter((i: any) => i.article);
    expect(arts).toHaveLength(3);
    const by = Object.fromEntries(arts.map((i: any) => [i.url.split('/').pop(), i]));
    expect(by['301'].article).toMatchObject({ sourceId: 'aftest_en', language: 'en', timeKind: 'publisher', integrity: 'verified_match' });
    expect(by['301'].article.companies.map((c: any) => c.symbol)).toEqual(['COMI']);
    expect(by['301'].stocks.map((s: any) => s.assetId)).toEqual([asset]);
    expect(by['301'].headline).toBe('CIB raises returns on certificates');
    // The mismatched story names CIB in its headline, but is not matched or linked to your stock, and has no reading.
    expect(by['302'].article.integrity).toBe('mismatch');
    expect(by['302'].article.companies).toEqual([]);
    expect(by['302'].stocks).toEqual([]);
    expect(by['302'].impact.confidence).toBe('insufficient');
    expect(by['303']).toMatchObject({ category: 'market', stocks: [] });
    // Source health.
    expect(v.source.feeds).toHaveLength(1);
    expect(v.source.feeds[0]).toMatchObject({ id: 'aftest_en', publisher: 'Arab Finance', language: 'en', feeds: 2, stories: 3, integrity: { verified_match: 2, mismatch: 1, likely_match: 0, unverifiable: 0 } });
    expect(v.source.feeds[0].lastRun.status).toBe('ok');
    // Detail page of a source story.
    const d = (await ctx.get(`${NEWS}/${by['301'].key}`)).body.data;
    expect(d.item.article.integrity).toBe('verified_match');
    expect(d.exposure.map((e: any) => e.assetId)).toEqual([asset]);
    // Reading changed nothing.
    await Promise.all([ctx.get(NEWS), ctx.get(NEWS), ctx.get(`${NEWS}/${by['302'].key}`)]);
    expect(await fingerprint()).toEqual(before);
    expect(await balanceOf(ctx, bank)).toBe(wallet);

    // Another account: the same market stories, but none linked to a stock (they hold none); your stocks never appear.
    const other = await ctx.registerUser('other.sources@example.com', testPhone());
    const theirs = (await ctx.request('GET', NEWS, undefined, other.cookie)).body.data;
    expect(theirs.items.filter((i: any) => i.article)).toHaveLength(3);
    expect(theirs.items.every((i: any) => i.stocks.length === 0)).toBe(true);
    expect(JSON.stringify(theirs)).not.toContain('محفظة');
    expect(theirs.stocks).toEqual([]);
    expect((await ctx.request('GET', NEWS)).status).toBe(401);
  });

  it('search (Step E.3): reaches every stored story, not only the newest ones; Arabic/English names, aliases, tickers, partial headlines; only what it finds; opens an old story', async () => {
    const market: MarketData = { ...NO_MARKET_DATA, newsSources: [AF] };
    ctx = await createTestContext({ marketData: market });
    const ins = (id: number, headline: string, hoursAgo: number, extra: { integrity?: string | null; symbols?: string[]; checked?: boolean; language?: string } = {}) =>
      ctx.rawDb.query(
        `INSERT INTO market_news (provider, headline, source_name, url, published_at, retrieved_at, symbols, language, time_kind, integrity, checked_at)
         VALUES ('aftest_en', $1, 'Arab Finance', $2, now() - make_interval(secs => $3::float8 * 3600), now(), $4, $5, 'publisher', $6, $7)`,
        [headline, `https://af.test/news/${id}`, hoursAgo, extra.symbols ?? [], extra.language ?? 'en', extra.integrity === undefined ? 'verified_match' : extra.integrity, extra.checked === false ? null : new Date()],
      );
    // 420 newer filler stories push the targets out of the newest 400 the page loads.
    for (let i = 0; i < 420; i++) await ins(1000 + i, `Filler market wrap number ${i}`, 1 + i / 100);
    await ins(1, 'CIB raises returns on its certificates of deposit', 24 * 20, { symbols: ['COMI'] });
    await ins(2, 'فوري تحقق أرباحًا بقيمة 2.4 مليار جنيه', 24 * 21, { symbols: ['FWRY'], language: 'ar' });
    await ins(3, 'البنك التجاري الدولي يرفع العائد على الشهادات', 24 * 22, { integrity: 'unverifiable', checked: false, language: 'ar' });
    await ins(4, 'البورصة المصرية تربح 99 مليار جنيه', 24 * 23, { language: 'ar' });
    await ins(5, 'Telecom Egypt eyes higher revenues — wrong link', 24 * 24, { integrity: 'mismatch' });

    const keysOf = (v: any) => v.items.filter((i: any) => i.article).map((i: any) => Number(i.url.split('/').pop())).filter((n: number) => n < 1000).sort();
    const search = async (q: string) => (await ctx.get(`${NEWS}?q=${encodeURIComponent(q)}`)).body.data;
    // Without a search the old stories are beyond the newest 400.
    expect(keysOf((await ctx.get(NEWS)).body.data)).toEqual([]);

    const cases: [string, number[]][] = [
      ['COMI', [1]], // ticker → the story assigned to COMI (the unchecked Arabic one is not assigned)
      ['comi', [1]],
      ['Commercial International Bank', [1]], // English reference name
      ['CIB', [1]], // English alias
      ['التجاري الدولي', [1, 3]], // Arabic alias: the English story by company, the unchecked Arabic one by its words
      ['Fawry', [2]], // English name → Arabic story
      ['فوري', [2]], // Arabic alias
      ['FWRY', [2]],
      ['raises returns', [1]], // partial English headline
      ['CIB RAISES RETURNS ON ITS CERTIFICATES OF DEPOSIT', [1]], // full, other case
      ['البورصه المصريه', [4]], // partial Arabic, taa marbuta written as haa
      ['ارباحا', [2]], // hamza and tanween left out
      ['البورصة المصرية تربح 99 مليار جنيه', [4]], // full Arabic
      ['Telecom Egypt', [5]], // a mismatched story is still findable by its words (shown with its status)
      ['nothing like this anywhere', []],
    ];
    for (const [q, want] of cases) {
      const v = await search(q);
      expect(keysOf(v), q).toEqual(want);
      // Only what it finds: no filler (unfiltered) story comes back.
      expect(v.items.filter((i: any) => i.article && !want.includes(Number(i.url.split('/').pop()))), q).toEqual([]);
    }
    // The mismatched and unchecked stories carry no company, even when found.
    const tel = (await search('Telecom Egypt')).items.find((i: any) => i.article);
    expect(tel.article).toMatchObject({ integrity: 'mismatch', companies: [] });

    // An old story opened from a search is found by its id.
    const id1 = (await ctx.rawDb.query<{ id: number }>(`SELECT id FROM market_news WHERE url = 'https://af.test/news/1'`)).rows[0]!.id;
    const d = await ctx.get(`${NEWS}/article-${id1}`);
    expect(d.status).toBe(200);
    expect(d.body.data.item.headline).toBe('CIB raises returns on its certificates of deposit');

    // Validation: an over-long search is refused (400), a blank one is no search.
    expect((await ctx.get(`${NEWS}?q=${'x'.repeat(501)}`)).status).toBe(400);
    expect((await search('   ')).items.filter((i: any) => i.article).length).toBe(400);
  });

  it('the news cron path needs the cron secret and refuses overlap', async () => {
    ctx = await createTestContext({ marketData: { ...NO_MARKET_DATA, newsSources: [] } });
    expect((await ctx.request('GET', '/api/internal/news-refresh')).status).toBe(404);
    const res = await ctx.inject({ method: 'GET', url: '/api/internal/news-refresh', headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({ skipped: 'none', sources: [] });
  });
});
