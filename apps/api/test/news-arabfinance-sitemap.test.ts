/**
 * Arab Finance after its 2026-11-30 redesign: every RSS feed (/{ar,en}/rss/rssbycat/1..10) answers 404, so both
 * sources read the site's Google News sitemap instead (robots.txt allows it; ~55 latest stories with headline, link,
 * publication time with zone and language). Fake web, the real source definitions, the exact format the site serves.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NEWS_SOURCES, enabledSources, parseNewsSitemap } from '../src/market-data/news-sources';
import { refreshSourceNews, resetNewsCaches } from '../src/market-data/news-refresh';
import { createPoliteHttp } from '../src/market-data/polite-http';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext | null = null;
afterEach(async () => {
  await ctx?.close();
  ctx = null;
});
beforeEach(() => resetNewsCaches());

const SITEMAP = 'https://www.arabfinance.com/sitemap-google-news.xml';
const AR = NEWS_SOURCES.find((s) => s.id === 'arabfinance_ar')!;
const EN = NEWS_SOURCES.find((s) => s.id === 'arabfinance_en')!;

// Arabic slugs as the site writes them in the sitemap: percent-encoded UTF-8.
const AR_SLUG_1 = 'صندوق-التأمين-الاجتماعي-يرفع-حصته';
const AR_SLUG_2 = 'إقبال-متزايد-على-الصناديق-الاستثمارية';
const arUrl = (slug: string) => `https://www.arabfinance.com/ar/news/newdetails/${encodeURIComponent(slug)}`;
const enUrl = (slug: string) => `https://www.arabfinance.com/en/news/newdetails/${slug}`;

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);
/** "2026-12-03T15:44:00+02:00": Cairo wall time with its zone, as the sitemap writes it. */
const cairo = (d: Date) => `${new Date(d.getTime() + 2 * 3_600_000).toISOString().slice(0, 19)}+02:00`;

const item = (loc: string, name: string, lang: string, at: Date | null, title: string | null) => `
  <url>
    <loc>${loc}</loc>
    <news:news>
      <news:publication><news:name>${name}</news:name><news:language>${lang}</news:language></news:publication>
      ${at ? `<news:publication_date>${cairo(at)}</news:publication_date>` : ''}
      ${title === null ? '' : `<news:title>${title}</news:title>`}
    </news:news>
  </url>`;
const sitemap = (items: string) =>
  `<?xml version="1.0" encoding="utf-8"?>\n<urlset xmlns:news="http://www.google.com/schemas/sitemap-news/0.9" xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${items}\n</urlset>`;
const page = (title: string, publisher: string) =>
  `<!DOCTYPE html><html><head><meta charSet="utf-8"/><title>${title} | ${publisher}</title><meta property="og:title" content="${title} | ${publisher}"/></head><body>BODY NEVER READ</body></html>`;

type Reply = { status?: number; body?: string; headers?: Record<string, string> } | (() => never);
function fakeWeb(pages: Record<string, Reply>) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    const p = pages[url];
    if (!p) return new Response('<html>404</html>', { status: 404 });
    if (typeof p === 'function') return p();
    return new Response(p.body ?? null, { status: p.status ?? 200, headers: { 'content-type': 'application/xml; charset=utf-8', ...p.headers } });
  }) as typeof fetch;
  return { http: createPoliteHttp({ fetchImpl, perHostGapMs: 0, sleep: async () => undefined }), calls };
}

const stored = async (provider: string) =>
  (
    await ctx!.rawDb.query<{ url: string; headline: string; published_at: Date; time_kind: string; integrity: string; language: string; source_name: string }>(
      'SELECT url, headline, published_at, time_kind, integrity, language, source_name FROM market_news WHERE provider = $1 ORDER BY published_at DESC',
      [provider],
    )
  ).rows;

describe('the sources', () => {
  it('both Arab Finance sources read the Google News sitemap (no RSS feed is left) and stay on by default', () => {
    for (const s of [AR, EN]) {
      expect(s.feeds).toEqual([{ url: SITEMAP, label: 'google-news-sitemap', kind: 'news_sitemap' }]);
      expect(s.feeds.some((f) => f.url.includes('/rss/'))).toBe(false);
    }
    expect(enabledSources(undefined).map((s) => s.id)).toEqual(expect.arrayContaining(['arabfinance_ar', 'arabfinance_en']));
  });
});

describe('parseNewsSitemap', () => {
  const at = new Date('2026-12-03T13:44:00Z');
  const xml = sitemap(
    item(arUrl(AR_SLUG_1), 'آراب فاينانس', 'ar', at, 'صندوق التأمين الاجتماعي يرفع حصته في مصر لتأمينات الحياة إلى 4.28%') +
      item(enUrl('egx-closes-thursday-trading-session-lower'), 'Arab Finance', 'en', at, 'EGX closes Thursday&#8217;s trading session lower &amp; more') +
      item(enUrl('no-title'), 'Arab Finance', 'en', at, null) +
      `<url><loc>https://www.arabfinance.com/en/about</loc></url>`,
  );

  it('keeps the stories in the source’s language, with the headline decoded and the publisher’s time with its zone', () => {
    expect(parseNewsSitemap(xml, 'ar')).toEqual([
      { headline: 'صندوق التأمين الاجتماعي يرفع حصته في مصر لتأمينات الحياة إلى 4.28%', link: arUrl(AR_SLUG_1), guid: null, time: '2026-12-03T15:44:00+02:00', timeKind: 'publisher' },
    ]);
    expect(parseNewsSitemap(xml, 'en')).toEqual([
      { headline: 'EGX closes Thursday’s trading session lower & more', link: enUrl('egx-closes-thursday-trading-session-lower'), guid: null, time: '2026-12-03T15:44:00+02:00', timeKind: 'publisher' },
    ]);
  });

  it('an item without a time is kept without one (never invented); a page that is not a sitemap is an error', () => {
    expect(parseNewsSitemap(sitemap(item(enUrl('x'), 'Arab Finance', 'en', null, 'Undated')), 'en')).toEqual([{ headline: 'Undated', link: enUrl('x'), guid: null, time: null, timeKind: null }]);
    expect(() => parseNewsSitemap('<!DOCTYPE html><html><body>Not found</body></html>', 'en')).toThrow('not a sitemap');
  });
});

/** The redesigned site (Next.js): the head has no title; it is streamed into the body, after icons with their own <svg><title>. */
const streamedPage = (title: string) =>
  `<!DOCTYPE html><html lang="en"><head><meta charSet="utf-8"/><link rel="stylesheet" href="/_next/static/css/a.css"/></head><body>` +
  `<svg viewBox="0 0 24 24"><title>Menu</title><path d="M0 0"/></svg><nav>SECRET NAV TEXT</nav>` +
  `<title>${title}\r\n\r\n | Arab Finance</title><meta property="og:title" content="${title} | Arab Finance"/>` +
  `<article>ARTICLE BODY NEVER KEPT</article></body></html>`;

describe('link check on a page that streams its title after the head', () => {
  it('the title after the head is read; icons’ titles and the rest of the page are not kept', async () => {
    const u = enUrl('egx-closes-thursday-trading-session-lower');
    const w = fakeWeb({ [u]: { body: streamedPage('EGX closes Thursday’s trading session lower'), headers: { 'content-type': 'text/html' } } });
    const r = await w.http.get(u, { hosts: ['arabfinance.com'], accept: 'text/html', maxBytes: 262_144, headOnly: true });
    expect(r.ok).toBe(true);
    expect(r.body).toContain('<title>EGX closes Thursday’s trading session lower');
    expect(r.body).toContain('og:title');
    for (const x of ['Menu', 'SECRET NAV TEXT', 'ARTICLE BODY NEVER KEPT', '<svg']) expect(r.body).not.toContain(x);
  });

  it('a page with its title in the head is still cut at the head', async () => {
    const u = enUrl('classic');
    const w = fakeWeb({ [u]: { body: `<html><head><title>Classic | Arab Finance</title></head><body>BODY<title>Other</title></body></html>`, headers: { 'content-type': 'text/html' } } });
    const r = await w.http.get(u, { hosts: ['arabfinance.com'], accept: 'text/html', maxBytes: 262_144, headOnly: true });
    expect(r.body).toBe('<html><head><title>Classic | Arab Finance</title></head>');
  });

  it('end to end: the story is verified against the streamed title', async () => {
    ctx = await createTestContext();
    const u = enUrl('egx-closes-thursday-trading-session-lower');
    const w = fakeWeb({
      [SITEMAP]: { body: sitemap(item(u, 'Arab Finance', 'en', hoursAgo(1), 'EGX closes Thursday’s trading session lower')) },
      [u]: { body: streamedPage('EGX closes Thursday’s trading session lower'), headers: { 'content-type': 'text/html' } },
    });
    await refreshSourceNews(ctx.rawDb, [EN], w.http);
    expect((await stored('arabfinance_en'))[0]).toMatchObject({ integrity: 'verified_match' });
  });
});

describe('refresh', () => {
  it('Arabic and English: each source stores its own stories once — UTF-8 headline, link, exact time, link checked', async () => {
    ctx = await createTestContext();
    const t1 = hoursAgo(2);
    const t2 = hoursAgo(5);
    const xml = sitemap(
      item(arUrl(AR_SLUG_1), 'آراب فاينانس', 'ar', t1, 'صندوق التأمين الاجتماعي يرفع حصته في مصر لتأمينات الحياة إلى 4.28%') +
        item(arUrl(AR_SLUG_2), 'آراب فاينانس', 'ar', t2, 'إقبال متزايد على الصناديق الاستثمارية يشعل المنافسة مع فوائد الودائع البنكية') +
        item(enUrl('egypt-and-italy-sign-fourth-tranche'), 'Arab Finance', 'en', t1, 'Egypt and Italy sign fourth tranche under debt swap program'),
    );
    const w = fakeWeb({
      [SITEMAP]: { body: xml },
      [arUrl(AR_SLUG_1)]: { body: page('صندوق التأمين الاجتماعي يرفع حصته في مصر لتأمينات الحياة إلى 4.28%', 'آراب فاينانس'), headers: { 'content-type': 'text/html; charset=utf-8' } },
      [arUrl(AR_SLUG_2)]: { body: page('إقبال متزايد على الصناديق الاستثمارية يشعل المنافسة مع فوائد الودائع البنكية', 'آراب فاينانس'), headers: { 'content-type': 'text/html; charset=utf-8' } },
      [enUrl('egypt-and-italy-sign-fourth-tranche')]: { body: page('Egypt and Italy sign fourth tranche under debt swap program', 'Arab Finance'), headers: { 'content-type': 'text/html; charset=utf-8' } },
    });
    const out = await refreshSourceNews(ctx.rawDb, [AR, EN], w.http);
    expect(out.sources.map((s) => [s.source, s.status])).toEqual([
      ['arabfinance_ar', 'ok'],
      ['arabfinance_en', 'ok'],
    ]);
    expect(out.sources[0]!.counts).toMatchObject({ feeds: 1, feedsOk: 1, items: 2, unique: 2, new: 2, verified_match: 2, noTime: 0 });
    expect(out.sources[1]!.counts).toMatchObject({ feeds: 1, feedsOk: 1, items: 1, new: 1, verified_match: 1 });

    const ar = await stored('arabfinance_ar');
    expect(ar.map((r) => r.headline)).toEqual(['صندوق التأمين الاجتماعي يرفع حصته في مصر لتأمينات الحياة إلى 4.28%', 'إقبال متزايد على الصناديق الاستثمارية يشعل المنافسة مع فوائد الودائع البنكية']);
    expect(ar[0]).toMatchObject({ language: 'ar', source_name: 'Arab Finance', time_kind: 'publisher', integrity: 'verified_match' });
    // The link opens the article (percent-encoded Arabic slug); the time is the publisher's, to the minute.
    expect(decodeURIComponent(ar[0]!.url)).toBe(decodeURIComponent(arUrl(AR_SLUG_1)));
    expect(ar[0]!.published_at.toISOString()).toBe(new Date(Math.floor(t1.getTime() / 1000) * 1000).toISOString());
    expect((await stored('arabfinance_en')).map((r) => [r.headline, r.language])).toEqual([['Egypt and Italy sign fourth tranche under debt swap program', 'en']]);

    // The next run (same sitemap): nothing new, nothing twice, the pages are not fetched again.
    const before = w.calls.length;
    const again = await refreshSourceNews(ctx.rawDb, [AR, EN], w.http);
    expect(again.sources.map((s) => s.counts.new)).toEqual([0, 0]);
    expect(w.calls.slice(before)).toEqual([SITEMAP, SITEMAP]);
    expect((await stored('arabfinance_ar')).length).toBe(2);
  });

  it('the same story listed again under another link within a day is not stored twice (old numeric links → new slugs)', async () => {
    ctx = await createTestContext();
    const t = hoursAgo(3);
    await ctx.rawDb.query(
      `INSERT INTO market_news (provider, url, headline, source_name, published_at, retrieved_at, language, time_kind, integrity)
       VALUES ('arabfinance_en', 'http://arabfinance.com/en/news/newdetails/50363', 'EGX closes Thursday trading session lower', 'Arab Finance', $1, now(), 'en', 'feed_updated', 'verified_match')`,
      [new Date(t.getTime() - 600_000)],
    );
    const w = fakeWeb({
      [SITEMAP]: {
        body: sitemap(item(enUrl('egx-closes-thursday-trading-session-lower'), 'Arab Finance', 'en', t, 'EGX closes Thursday trading session lower') + item(enUrl('other'), 'Arab Finance', 'en', t, 'Gold prices jump')),
      },
      [enUrl('other')]: { body: page('Gold prices jump', 'Arab Finance'), headers: { 'content-type': 'text/html' } },
    });
    const out = await refreshSourceNews(ctx.rawDb, [EN], w.http);
    expect(out.sources[0]!.counts).toMatchObject({ duplicates: 1, new: 1 });
    expect((await stored('arabfinance_en')).map((r) => r.headline).sort()).toEqual(['EGX closes Thursday trading session lower', 'Gold prices jump']);
    // A week later the same headline is a new story (a daily market wrap), stored again.
    const w2 = fakeWeb({
      [SITEMAP]: { body: sitemap(item(enUrl('egx-closes-thursday-trading-session-lower-2'), 'Arab Finance', 'en', hoursAgo(1), 'EGX closes Thursday trading session lower')) },
      [enUrl('egx-closes-thursday-trading-session-lower-2')]: { body: page('EGX closes Thursday trading session lower', 'Arab Finance'), headers: { 'content-type': 'text/html' } },
    });
    await ctx.rawDb.query(`UPDATE market_news SET published_at = published_at - interval '7 days' WHERE provider = 'arabfinance_en'`);
    expect((await refreshSourceNews(ctx.rawDb, [EN], w2.http)).sources[0]!.counts).toMatchObject({ duplicates: 0, new: 1 });
  });

  it('a story whose page has another title is stored as a mismatch (never as a verified story)', async () => {
    ctx = await createTestContext();
    const w = fakeWeb({
      [SITEMAP]: { body: sitemap(item(enUrl('cib-results'), 'Arab Finance', 'en', hoursAgo(1), 'CIB net profits rise 20%')) },
      [enUrl('cib-results')]: { body: page('Initial Unaudited Preliminary Financials for the Period ended on 30 Jun 2022', 'Arab Finance'), headers: { 'content-type': 'text/html' } },
    });
    await refreshSourceNews(ctx.rawDb, [EN], w.http);
    expect((await stored('arabfinance_en'))[0]).toMatchObject({ headline: 'CIB net profits rise 20%', integrity: 'mismatch' });
  });

  it('the sitemap gone (404) or unreachable: a failed run with the reason, nothing stored, nothing invented', async () => {
    ctx = await createTestContext();
    const gone = await refreshSourceNews(ctx.rawDb, [AR], fakeWeb({}).http);
    expect(gone.sources[0]).toMatchObject({ status: 'failed', failedFeeds: [expect.stringMatching(/^google-news-sitemap: /)] });
    const down = fakeWeb({
      [SITEMAP]: () => {
        throw new TypeError('fetch failed');
      },
    });
    const out = await refreshSourceNews(ctx.rawDb, [EN], down.http);
    expect(out.sources[0]).toMatchObject({ status: 'failed' });
    expect(out.sources[0]!.counts.new).toBe(0);
    expect(await stored('arabfinance_ar')).toEqual([]);
    expect(await stored('arabfinance_en')).toEqual([]);
    const runs = (await ctx.rawDb.query<{ provider: string; status: string; detail: string }>(`SELECT provider, status, detail FROM market_data_runs WHERE kind = 'news' ORDER BY id`)).rows;
    expect(runs).toEqual([
      expect.objectContaining({ provider: 'arabfinance_ar', status: 'failed', detail: expect.stringContaining('google-news-sitemap') }),
      expect.objectContaining({ provider: 'arabfinance_en', status: 'failed', detail: expect.stringContaining('google-news-sitemap') }),
    ]);
  });

  it('an HTML error page served with 200 instead of the sitemap is a failed feed, not an empty success', async () => {
    ctx = await createTestContext();
    const w = fakeWeb({ [SITEMAP]: { body: '<!DOCTYPE html><html><body>Maintenance</body></html>', headers: { 'content-type': 'text/html' } } });
    const out = await refreshSourceNews(ctx.rawDb, [AR], w.http);
    expect(out.sources[0]).toMatchObject({ status: 'failed', failedFeeds: ['google-news-sitemap: not a sitemap'] });
  });
});
