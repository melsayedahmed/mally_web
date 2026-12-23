/**
 * Automatic gold and silver prices (0144): Egyptian gold-price sites tried in order, each page read its own way, the
 * first complete and believable answer kept as the fetch's prices per purity (a purity a page doesn't list is worked
 * out from the purest one); the world price checks every answer and, when no site answers, stands in for them moved
 * by the last local gap. Each account gets the readings as its own «سعر الذهب اليوم» — every update kept, each day's
 * latest as that day's price — the first time it reads its gold or silver after a fetch.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { METAL_SOURCES, WORLD_ADJUSTED_SOURCE, WORLD_SOURCE, WORLD_SOURCES, completeQuotes, pageText, refreshMetalPrices } from '../src/market-data/metal-prices';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

type Prices = Record<number, [number, number]>;
const GOLD: Prices = { 24: [6440, 6382.75], 22: [5903.25, 5851], 21: [5635, 5585], 18: [4830, 4787.25], 14: [3756.75, 3723.25] };
const SILVER: Prices = { 999: [79, 76], 925: [73.25, 70.25], 900: [71.25, 68.25], 800: [63.25, 60.75], 600: [47.5, 45.5] };
const scale = (p: Prices, f: number): Prices => Object.fromEntries(Object.entries(p).map(([k, [a, b]]) => [k, [+(a * f).toFixed(2), +(b * f).toFixed(2)]]));
const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

/** Each site's own markup, as fetched on 2026-12-23 (trimmed). */
const pages = (gold: Prices = GOLD, silver: Prices = SILVER) => ({
  'isagha.com gold': `<header>21K عيار 21 ▲ شراء ${gold[21]![1]} ج.م بيع ${gold[21]![0]} ج.م</header><table>${Object.entries(gold)
    .reverse()
    .map(([k, [a, b]]) => `<tr><td>عيار ${k}</td><td>${a} ج.م</td><td>198.25 ج.م</td><td>${b} ج.م</td><td>&#8206;-3.5 ج.م</td></tr>`)
    .join('')}</table>`,
  'edahabapp.com': `<p>سعر جرام الذهب عيار 21 الأكثر تداولاً</p><table><tr><th>العيار</th><th>بيع</th><th>شراء</th></tr>${[24, 21, 18, 14]
    .map((k) => `<tr><td>${k}</td><td>الذهب عيار ${k}</td><td>${fmt(gold[k]![0])} جنيه</td><td>${fmt(gold[k]![1])} جنيه</td></tr>`)
    .join('')}</table>`,
  'goldbullioneg.com': `<nav>سعر الذهب عيار 24 سعر الذهب عيار 22</nav><div>عيار ٢١ شراء من المحل 5,625 ج</div><h3>كل العيارات · جنيه للجرام</h3><span>شراء / بيع</span>${[24, 22, 21, 18, 14]
    .map((k) => `<div><b>عيار ${k}</b> <i>${fmt(gold[k]![0])}</i> <i>${fmt(gold[k]![1])}</i></div>`)
    .join('')} <div>الدولار 53.90</div>`,
  'gold-price-today.com': `<table><tr><th>العيار</th><th>سعر البيع</th><th>سعر الشراء</th></tr>${[24, 21, 18, 14]
    .map((k) => `<tr><td>عيار ${k}</td><td>${fmt(gold[k]![0])} جنيه</td><td>${fmt(gold[k]![1])} جنيه</td></tr>`)
    .join('')}</table><p>نصاب الزكاة 85 جرام × عيار 24 544,425 جنيه (قيمة تقريبية)</p>`,
  'isagha.com silver': `<table>${Object.entries(silver)
    .map(([k, [a, b]]) => `<tr><td>عيار ${k}</td><td>${a} ج.م</td><td>7 ج.م</td><td>${b} ج.م</td><td>4.25 ج.م</td></tr>`)
    .join('')}</table>`,
  'eg-silverprice.today': JSON.stringify({ ok: true, stale: false, ts: Math.floor(Date.now() / 1000), grams: Object.fromEntries(Object.entries(silver).map(([k, [a, b]]) => [k, +((a + b) / 2).toFixed(2)])) }),
});
/** The world price on 2026-12-23: an ounce of gold $3,604.12, of silver $41.54, the dollar 53.95 pounds. */
const world = (goldOunce = 3604.12, silverOunce = 41.54, egp = 53.95) => JSON.stringify({ date: '2026-12-23', usd: { xau: 1 / goldOunce, xag: 1 / silverOunce, egp } });

const keyOf = Object.fromEntries(METAL_SOURCES.map((s) => [s.url, s.name === 'isagha.com' ? `isagha.com ${s.metal}` : s.name]));
for (const s of WORLD_SOURCES) keyOf[s.url] = s.name;
/** A fetcher answering from `byKey` (a missing one fails like a network error). */
const fetcher = (byKey: Record<string, string>) => async (url: string) => {
  const body = byKey[keyOf[url]!];
  if (body === undefined) throw new Error('fetch failed');
  return body;
};
const all = (over: Record<string, string> = {}) => ({ ...pages(), 'currency-api (jsDelivr)': world(), ...over });
const goldOf = (res: Awaited<ReturnType<typeof refreshMetalPrices>>) => res.metals.find((m) => m.metal === 'gold')!;
const silverOf = (res: Awaited<ReturnType<typeof refreshMetalPrices>>) => res.metals.find((m) => m.metal === 'silver')!;

describe('reading the sites', () => {
  it('reads every site’s own page; a purity it doesn’t list comes from the purest one', async () => {
    for (const s of METAL_SOURCES) {
      const res = await refreshMetalPrices(ctx.rawDb, { sources: [s], fetcher: fetcher(all()), date: '2026-12-23' });
      const m = res.metals.find((x) => x.metal === s.metal)!;
      expect(m.source, s.name).toBe(s.name);
      expect(m.local).toBe(true);
    }
    const edahab = await refreshMetalPrices(ctx.rawDb, { sources: METAL_SOURCES.filter((s) => s.name === 'edahabapp.com'), fetcher: fetcher(all()), date: '2026-12-23' });
    // 22K isn't on that page: 22/24 of 24K. The rest as listed, buy the higher of the two.
    expect(goldOf(edahab).quotes).toEqual({
      24: { buy: '6440.00', sell: '6382.75' },
      22: { buy: '5903.33', sell: '5850.85' },
      21: { buy: '5635.00', sell: '5585.00' },
      18: { buy: '4830.00', sell: '4787.25' },
    });
    // No silver site in that list: the world price moved by the gap of the silver readings kept just before.
    expect(silverOf(edahab).source).toBe(WORLD_ADJUSTED_SOURCE);
    // The silver feed has one price per purity: buy = sell.
    const feed = await refreshMetalPrices(ctx.rawDb, { sources: METAL_SOURCES.filter((s) => s.name === 'eg-silverprice.today'), fetcher: fetcher(all()), date: '2026-12-23' });
    expect(silverOf(feed).quotes![999]).toEqual({ buy: '77.50', sell: '77.50' });
  });

  it('page text: tags, entities, Arabic digits and direction marks', () => {
    expect(pageText('<p>عيار&nbsp;٢١</p><script>var x = "عيار 21 1 ج.م"</script> ٥٬٦٢٥٫٥ &#8206;ج')).toBe(' عيار 21 5,625.5 ج');
    expect(completeQuotes('gold', new Map([[14, [1, 1]]]))).toBeNull();
  });

  it('falls back through the sites in order: down, changed, stale — the next one answers', async () => {
    const stale = pages(scale(GOLD, 0.6))['goldbullioneg.com'];
    const res = await refreshMetalPrices(ctx.rawDb, {
      fetcher: fetcher(all({ 'isagha.com gold': '<html>Just a moment…</html>', 'edahabapp.com': undefined as unknown as string, 'goldbullioneg.com': stale })),
      date: '2026-12-23',
    });
    expect(goldOf(res)).toMatchObject({ source: 'gold-price-today.com', local: true });
    expect(goldOf(res).tried.map((t) => (t.error === null ? null : t.error.replace(/ [\d.]+/g, ' N')))).toEqual(['unexpected page', 'fetch failed', '24: N is too far from the world price N', null]);
    // A page that prices 21K above 24K is broken too.
    const upside = pages({ ...GOLD, 21: [6500, 6450] });
    const bad = await refreshMetalPrices(ctx.rawDb, { sources: METAL_SOURCES.filter((s) => s.metal === 'gold').slice(0, 1), fetcher: fetcher(all({ 'isagha.com gold': upside['isagha.com gold'] })), date: '2026-12-23' });
    expect(goldOf(bad).tried[0]!.error).toBe('21 is priced above 22');
    expect(goldOf(bad).source).toBe(WORLD_ADJUSTED_SOURCE);
  });

  it('no site answers: the world price, moved by the last local gap — or as it is without one', async () => {
    const down = { 'currency-api (jsDelivr)': world(3604.12 * 1.1) };
    // No local reading yet: the world price as it is, buy = sell.
    const first = await refreshMetalPrices(ctx.rawDb, { fetcher: fetcher(down), date: '2026-12-22' });
    const worldGram = ((3604.12 * 1.1) / 31.1034768) * 53.95;
    expect(goldOf(first)).toMatchObject({ source: WORLD_SOURCE, local: false });
    expect(Number(goldOf(first).quotes![24]!.buy)).toBeCloseTo(worldGram, 1);
    expect(goldOf(first).quotes![21]!.buy).toBe(goldOf(first).quotes![21]!.sell);
    // A local reading at today's world price, then the sites go down and gold rises 10% in the world.
    await refreshMetalPrices(ctx.rawDb, { fetcher: fetcher(all()), date: '2026-12-23' });
    const res = await refreshMetalPrices(ctx.rawDb, { fetcher: fetcher(down), date: '2026-12-23' });
    expect(goldOf(res)).toMatchObject({ source: WORLD_ADJUSTED_SOURCE, local: false });
    expect(Number(goldOf(res).quotes![24]!.buy)).toBeCloseTo(6440 * 1.1, 0);
    expect(Number(goldOf(res).quotes![24]!.sell)).toBeCloseTo(6382.75 * 1.1, 0);
    expect(Number(silverOf(res).quotes![999]!.buy)).toBeCloseTo(79, 1);
    // Nothing at all: nothing kept, and it says so.
    const none = await refreshMetalPrices(ctx.rawDb, { fetcher: fetcher({}), date: '2026-12-24' });
    expect(none.metals.map((m) => m.source)).toEqual([null, null]);
    expect(none.world.tried).toHaveLength(2);
  });

  it('without the world price a site is checked against the last price kept', async () => {
    await refreshMetalPrices(ctx.rawDb, { fetcher: fetcher(all()), date: '2026-12-23' });
    const jump = pages(scale(GOLD, 1.5));
    const res = await refreshMetalPrices(ctx.rawDb, {
      fetcher: fetcher({ ...pages(), 'isagha.com gold': jump['isagha.com gold'], 'edahabapp.com': pages(scale(GOLD, 1.02))['edahabapp.com'] }),
      date: '2026-12-24',
    });
    expect(res.world.source).toBeNull();
    expect(goldOf(res)).toMatchObject({ source: 'edahabapp.com', quotes: { 24: { buy: '6568.80' } } });
    expect(goldOf(res).tried[0]!.error).toMatch(/too far from the last price/);
  });

  it('the internal job needs the scheduler’s secret', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/api/internal/metal-prices' })).statusCode).toBe(404);
  });
});

type Price = { date: string; karat: number; buyPricePerGram: string; sellPricePerGram: string; autoSource: string | null; updatedAt: string };

describe('an account’s automatic prices', () => {
  it('every reading kept, each day’s latest is that day’s price; holdings are valued with it', async () => {
    await refreshMetalPrices(ctx.rawDb, { fetcher: fetcher(all()), date: '2026-12-22' });
    await refreshMetalPrices(ctx.rawDb, { fetcher: fetcher(all(pages(scale(GOLD, 1.01), scale(SILVER, 1.02)))), date: '2026-12-23' });
    await refreshMetalPrices(ctx.rawDb, { fetcher: fetcher(all(pages(scale(GOLD, 1.02), scale(SILVER, 1.03)))), date: '2026-12-23' });

    const gold = (await ctx.get('/api/gold')).body.data.latestPrices as Price[];
    expect(gold.map((p) => p.karat).sort()).toEqual([18, 21, 22, 24]);
    expect(gold.find((p) => p.karat === 21)).toMatchObject({ date: '2026-12-23', buyPricePerGram: '5747.70', sellPricePerGram: '5696.70', autoSource: 'isagha.com' });
    const silver = (await ctx.get('/api/gold?metal=silver')).body.data.latestPrices as Price[];
    const s925 = scale(SILVER, 1.03)[925]!;
    expect(silver.find((p) => p.karat === 925)).toMatchObject({ buyPricePerGram: s925[0].toFixed(2), sellPricePerGram: s925[1].toFixed(2), autoSource: 'isagha.com' });

    // History: both days, the second with both of its readings, marked automatic.
    const history = (await ctx.get('/api/gold/prices/history?karat=24')).body.data as { points: { date: string; buyPricePerGram: string; updates: { source: string; autoSource: string; buyPricePerGram: string }[] }[] };
    expect(history.points.map((p) => [p.date, p.buyPricePerGram, p.updates.length])).toEqual([
      ['2026-12-22', '6440.00', 1],
      ['2026-12-23', '6568.80', 2],
    ]);
    expect(history.points[1]!.updates.map((u) => [u.source, u.autoSource, u.buyPricePerGram])).toEqual([
      ['auto', 'isagha.com', '6504.40'],
      ['auto', 'isagha.com', '6568.80'],
    ]);

    // Read again: nothing doubled.
    await ctx.get('/api/gold');
    const counts = async () => (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM gold_price_updates')).rows[0]!.n;
    expect(await counts()).toBe(24);

    // A silver piece of 10 g (925) is worth what a shop pays for it now.
    const piece = await ctx.post('/api/gold', { date: '2026-12-23', metal: 'silver', karat: 925, weightGrams: '10', purchasePrice: '700' });
    expect(piece.status, JSON.stringify(piece.body)).toBe(201);
    expect(piece.body.data).toMatchObject({ saleValue: (Number(s925[1].toFixed(2)) * 10).toFixed(2), valueSource: 'market_price' });
  });

  it('another account gets its own copy; typing a price earns no XP any more', async () => {
    await refreshMetalPrices(ctx.rawDb, { fetcher: fetcher(all()), date: '2026-12-23' });
    await ctx.get('/api/gold');
    const owners = (await ctx.rawDb.query<{ n: number }>('SELECT count(DISTINCT user_id)::int AS n FROM gold_pricing')).rows[0]!.n;
    expect(owners).toBe(1);
    const other = await ctx.registerUser('metal.b@example.com', '01055500002');
    const theirs = await ctx.request('GET', '/api/gold', undefined, other.cookie);
    expect(theirs.body.data.latestPrices).toHaveLength(4);
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(DISTINCT user_id)::int AS n FROM gold_pricing')).rows[0]!.n).toBe(2);

    const typed = await ctx.put('/api/gold/prices', { date: '2026-12-23', karat: 21, buyPricePerGram: '5600', sellPricePerGram: '5550' });
    expect(typed.status).toBe(200);
    expect((await ctx.rawDb.query(`SELECT 1 FROM xp_transactions WHERE action = 'daily_gold_prices'`)).rows).toHaveLength(0);
  });
});
