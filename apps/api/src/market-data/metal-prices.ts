/**
 * Automatic gold and silver prices (0144): every 6 hours the internal job reads Egyptian gold-price sites — public
 * pages, no key, no account — and keeps, per purity, what a customer pays per gram (buy) and what a shop pays for it
 * (sell) in metal_prices. Sources are tried in order; the first complete, believable answer wins:
 *
 *   gold:   1. isagha.com  2. edahabapp.com  3. goldbullioneg.com  4. gold-price-today.com
 *   silver: 1. isagha.com  2. eg-silverprice.today (its JSON feed: one price per purity, so buy = sell)
 *
 * Every run also reads the world price (ounce in dollars, from the free currency-api, with its dollar rate) as a
 * check and a fallback:
 * - A local answer is refused when its pure-metal price is too far from the world price (a stale, cached or broken
 *   page), when a purity is priced above a purer one, or when buy and sell are too far apart. Without a world price
 *   it is compared with the last price kept instead.
 * - When no local source answers, the world price is used, moved by the gap between the local and the world price
 *   of the last local reading (Egypt's market sits a few percent above or below the world) — or, with no local
 *   reading in the last 30 days, the world price as it is.
 * A purity a page doesn't list (22K on most sites) is worked out from the purest one it lists (22/24 of 24K).
 */
import { type Metal, METAL_PURITIES, today } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { recordAttempts } from './source-attempts';

/** Per purity: [one price, the other] as the page lists them (which is buy and which is sell is decided by size). */
export type RawPrices = Map<number, [number, number]>;

export interface MetalSource {
  name: string;
  metal: Metal;
  url: string;
  read: (body: string) => RawPrices | null;
}

export interface MetalQuote {
  buy: string;
  sell: string;
}
export type MetalQuotes = Record<number, MetalQuote>;

const GRAMS_PER_OUNCE = 31.1034768;

// ---------------------------------------------------------------- reading pages

/** A page's visible text: no scripts, styles or tags, entities decoded, Arabic digits as 0-9, one space between words. */
export function pageText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/٫/g, '.')
    .replace(/٬/g, ',')
    .replace(/[\u200e\u200f\u061c]/g, '')
    .replace(/\s+/g, ' ');
}

const NUMBER = String.raw`(\d[\d,]*(?:\.\d+)?)`;
const toNumber = (s: string) => Number(s.replace(/,/g, ''));

/** The first row per purity that `pattern` finds (purity, then two prices). */
function rows(text: string, pattern: RegExp): RawPrices | null {
  const out: RawPrices = new Map();
  for (const m of text.matchAll(pattern)) {
    const purity = Number(m[1]);
    const a = toNumber(m[2]!);
    const b = toNumber(m[3]!);
    if (!out.has(purity) && Number.isFinite(a) && Number.isFinite(b)) out.set(purity, [a, b]);
  }
  return out.size ? out : null;
}

/** isagha.com's table: «عيار 24 6440 ج.م 198.25 ج.م 6382.75 ج.م 153.25 ج.م» (sell to you, its gap, buy from you, its gap). */
const isaghaRows = (body: string) => rows(pageText(body), new RegExp(String.raw`عيار (\d{2,3}) ${NUMBER} ج\.م \S+ ج\.م ${NUMBER} ج\.م`, 'g'));
/** «عيار 24 6,429 جنيه 6,406 جنيه» (edahabapp.com, gold-price-today.com). */
const poundRows = (body: string) => rows(pageText(body), new RegExp(String.raw`عيار (\d{2}) ${NUMBER} جنيه ${NUMBER} جنيه`, 'g'));
/** goldbullioneg.com's «كل العيارات» list: «عيار 24 6,429 6,406 عيار 22 …». */
const bullionRows = (body: string) => {
  const text = pageText(body);
  const at = text.indexOf('كل العيارات');
  return at < 0 ? null : rows(text.slice(at, at + 600), new RegExp(String.raw`عيار (\d{2}) ${NUMBER} ${NUMBER}(?= )`, 'g'));
};
/** eg-silverprice.today's feed: { ok, stale, ts, grams: { "999": 74.75, … } } — one price per purity, fresh only. */
const silverFeed = (body: string): RawPrices | null => {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  const o = json as { ok?: unknown; stale?: unknown; ts?: unknown; grams?: Record<string, unknown> } | null;
  if (!o || o.ok !== true || o.stale !== false || typeof o.grams !== 'object' || !o.grams) return null;
  if (typeof o.ts === 'number' && Math.abs(Date.now() / 1000 - o.ts) > 24 * 3600) return null;
  const out: RawPrices = new Map();
  for (const [k, v] of Object.entries(o.grams)) {
    const n = typeof v === 'number' ? v : Number(v);
    if (Number.isFinite(n)) out.set(Number(k), [n, n]);
  }
  return out.size ? out : null;
};

export const METAL_SOURCES: readonly MetalSource[] = [
  { name: 'isagha.com', metal: 'gold', url: 'https://market.isagha.com/prices', read: isaghaRows },
  { name: 'edahabapp.com', metal: 'gold', url: 'https://edahabapp.com/', read: poundRows },
  { name: 'goldbullioneg.com', metal: 'gold', url: 'https://goldbullioneg.com/', read: bullionRows },
  { name: 'gold-price-today.com', metal: 'gold', url: 'https://gold-price-today.com/egypt/', read: poundRows },
  { name: 'isagha.com', metal: 'silver', url: 'https://market.isagha.com/prices/silver', read: isaghaRows },
  { name: 'eg-silverprice.today', metal: 'silver', url: 'https://eg-silverprice.today/wp-json/esp/v1/prices', read: silverFeed },
];

/** The world price: the dollar price of an ounce of gold (xau) and silver (xag), and of the pound (egp). */
export const WORLD_SOURCES: readonly { name: string; url: string }[] = [
  { name: 'currency-api (jsDelivr)', url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.min.json' },
  { name: 'currency-api (pages.dev)', url: 'https://latest.currency-api.pages.dev/v1/currencies/usd.min.json' },
];

// ---------------------------------------------------------------- checks

/** How far a local pure-metal price may be from the world price (Egypt's gap has stayed within a few percent for gold, more for silver). */
export const WORLD_BAND: Record<Metal, [number, number]> = { gold: [0.8, 1.3], silver: [0.75, 1.6] };
/** Without a world price: how far a price may move from the last one kept. */
export const MAX_JUMP = 0.3;
/** Buy may be at most this much above sell. */
const MAX_SPREAD = 1.15;
/** A local reading this recent gives the gap used to move the world price. */
const GAP_DAYS = 30;

const PURE: Record<Metal, number> = { gold: 24, silver: 999 };
/** Share of pure metal (24K counted as pure; silver by its parts per thousand). */
const fraction = (metal: Metal, purity: number) => (metal === 'gold' ? purity / 24 : purity / 1000);
const money = (n: number) => n.toFixed(2);

/**
 * Every purity of the metal priced from what a page lists: buy = the higher of its two prices, sell = the lower;
 * a purity it doesn't list is worked out from the purest one it lists. Null when the page lists none we use.
 */
export function completeQuotes(metal: Metal, raw: RawPrices): MetalQuotes | null {
  const listed = [...METAL_PURITIES[metal]].filter((p) => raw.has(p)).sort((a, b) => b - a);
  const base = listed[0];
  if (base === undefined) return null;
  const [x, y] = raw.get(base)!;
  const out: MetalQuotes = {};
  for (const p of METAL_PURITIES[metal]) {
    const pair = raw.get(p);
    const [a, b] = pair ?? [(x * fraction(metal, p)) / fraction(metal, base), (y * fraction(metal, p)) / fraction(metal, base)];
    out[p] = { buy: money(Math.max(a, b)), sell: money(Math.min(a, b)) };
  }
  return out;
}

/** Why the quotes can't be believed, or null. `world` is the pure metal's price per gram; `last` the last pure buy kept. */
export function checkQuotes(metal: Metal, quotes: MetalQuotes, world: number | null, last: number | null): string | null {
  const purities = [...METAL_PURITIES[metal]].sort((a, b) => b - a);
  for (const p of purities) {
    const q = quotes[p];
    if (!q) return `no ${p}`;
    const buy = Number(q.buy);
    const sell = Number(q.sell);
    if (!(sell > 0) || !(buy >= sell)) return `bad ${p}`;
    if (buy / sell > MAX_SPREAD) return `${p}: buy ${buy} is too far from sell ${sell}`;
  }
  for (let i = 1; i < purities.length; i++) {
    if (Number(quotes[purities[i]!]!.buy) > Number(quotes[purities[i - 1]!]!.buy)) return `${purities[i]} is priced above ${purities[i - 1]}`;
  }
  const pure = Number(quotes[PURE[metal]]!.buy);
  if (world) {
    const [lo, hi] = WORLD_BAND[metal];
    if (pure / world < lo || pure / world > hi) return `${PURE[metal]}: ${pure} is too far from the world price ${world.toFixed(2)}`;
  } else if (last && Math.abs(pure / last - 1) > MAX_JUMP) {
    return `${PURE[metal]}: ${pure} is too far from the last price ${last}`;
  }
  return null;
}

// ---------------------------------------------------------------- the world price

export interface WorldPrices {
  source: string;
  /** Pure metal, per gram, in pounds. */
  gold: number;
  silver: number;
}

/** The world price per gram of pure gold and silver in pounds from a currency-api answer, or null. */
export function readWorld(body: unknown): Omit<WorldPrices, 'source'> | null {
  const usd = (body as { usd?: Record<string, unknown> } | null)?.usd;
  if (!usd || typeof usd !== 'object') return null;
  const xau = Number(usd.xau);
  const xag = Number(usd.xag);
  const egp = Number(usd.egp);
  if (!(xau > 0) || !(xag > 0) || !(egp > 0)) return null;
  const goldOunce = 1 / xau;
  const silverOunce = 1 / xag;
  // Believable dollar prices of an ounce and of the pound; anything else is a broken answer.
  if (goldOunce < 500 || goldOunce > 50_000 || silverOunce < 5 || silverOunce > 1_000 || egp < 1 || egp > 1_000) return null;
  return { gold: (goldOunce / GRAMS_PER_OUNCE) * egp, silver: (silverOunce / GRAMS_PER_OUNCE) * egp };
}

// ---------------------------------------------------------------- the job

export type TextFetcher = (url: string) => Promise<string>;

/** A page or feed as text, or a thrown error (timeout 20 s, one plain user agent, no cookies). */
export const fetchText: TextFetcher = async (url) => {
  const res = await fetch(url, {
    headers: { accept: 'text/html,application/json;q=0.9,*/*;q=0.8', 'accept-language': 'ar,en;q=0.8', 'user-agent': 'MallyFinance/1.0 (metal prices; +https://mally-finance.com)' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
};

const errorText = (err: unknown) => (err instanceof Error ? err.message.slice(0, 120) : 'failed');

export interface MetalRefresh {
  metal: Metal;
  source: string | null;
  local: boolean;
  quotes: MetalQuotes | null;
  tried: { source: string; error: string | null }[];
}

export interface MetalRefreshResult {
  date: string;
  world: { source: string | null; tried: { source: string; error: string | null }[] };
  metals: MetalRefresh[];
}

/** The last local reading per purity of a metal (its prices and the world price then), if recent enough. */
async function lastLocal(q: Queryable, metal: Metal): Promise<Map<number, { buy: number; sell: number; world: number | null }>> {
  const { rows: found } = await q.query<{ purity: number; buy: string; sell: string; world: string | null }>(
    `SELECT DISTINCT ON (purity) purity, buy_per_gram::text AS buy, sell_per_gram::text AS sell, world_per_gram::text AS world
       FROM metal_prices WHERE metal = $1 AND local AND fetched_at > now() - make_interval(days => $2)
      ORDER BY purity, fetched_at DESC, id DESC`,
    [metal, GAP_DAYS],
  );
  return new Map(found.map((r) => [Number(r.purity), { buy: Number(r.buy), sell: Number(r.sell), world: r.world === null ? null : Number(r.world) }]));
}

/** The last pure buy price kept for a metal (local or not), for the check when there is no world price. */
export async function lastPure(q: Queryable, metal: Metal): Promise<number | null> {
  const { rows: found } = await q.query<{ buy: string }>(`SELECT buy_per_gram::text AS buy FROM metal_prices WHERE metal = $1 AND purity = $2 ORDER BY fetched_at DESC, id DESC LIMIT 1`, [metal, PURE[metal]]);
  return found[0] ? Number(found[0].buy) : null;
}

/** The world price moved by the last local gap (or as it is): every purity, buy ≥ sell. */
function fromWorld(metal: Metal, worldPure: number, gaps: Map<number, { buy: number; sell: number; world: number | null }>): { quotes: MetalQuotes; adjusted: boolean } {
  const quotes: MetalQuotes = {};
  let adjusted = true;
  for (const p of METAL_PURITIES[metal]) {
    const world = worldPure * fraction(metal, p);
    const gap = gaps.get(p);
    if (gap?.world) {
      quotes[p] = { buy: money((world * gap.buy) / gap.world), sell: money((world * gap.sell) / gap.world) };
    } else {
      adjusted = false;
      quotes[p] = { buy: money(world), sell: money(world) };
    }
  }
  // All or nothing: one purity without a gap means the world price as it is for every purity.
  if (!adjusted) for (const p of METAL_PURITIES[metal]) quotes[p] = { buy: money(worldPure * fraction(metal, p)), sell: money(worldPure * fraction(metal, p)) };
  return { quotes, adjusted };
}

export const WORLD_SOURCE = 'السعر العالمي';
export const WORLD_ADJUSTED_SOURCE = 'السعر العالمي + فرق السوق المحلي';

/** Ask the sources in order and keep the first good answer per metal as this fetch's prices (Cairo's day). */
export async function refreshMetalPrices(
  q: Queryable,
  opts: { fetcher?: TextFetcher; sources?: readonly MetalSource[]; worldSources?: readonly { name: string; url: string }[]; date?: string } = {},
): Promise<MetalRefreshResult> {
  const fetcher = opts.fetcher ?? fetchText;
  const date = opts.date ?? today();

  const worldTried: MetalRefreshResult['world']['tried'] = [];
  let world: WorldPrices | null = null;
  for (const s of opts.worldSources ?? WORLD_SOURCES) {
    try {
      const read = readWorld(JSON.parse(await fetcher(s.url)));
      if (!read) {
        worldTried.push({ source: s.name, error: 'unexpected answer' });
        continue;
      }
      worldTried.push({ source: s.name, error: null });
      world = { source: s.name, ...read };
      break;
    } catch (err) {
      worldTried.push({ source: s.name, error: errorText(err) });
    }
  }
  await recordAttempts(q, 'world', worldTried);

  const metals: MetalRefresh[] = [];
  for (const metal of ['gold', 'silver'] as const) {
    const worldPure = world ? world[metal] : null;
    const last = await lastPure(q, metal);
    const tried: MetalRefresh['tried'] = [];
    let chosen: { source: string; quotes: MetalQuotes; local: boolean } | null = null;
    for (const source of (opts.sources ?? METAL_SOURCES).filter((s) => s.metal === metal)) {
      try {
        const raw = source.read(await fetcher(source.url));
        const quotes = raw && completeQuotes(metal, raw);
        const problem = quotes ? checkQuotes(metal, quotes, worldPure, last) : 'unexpected page';
        tried.push({ source: source.name, error: problem });
        if (!problem) {
          chosen = { source: source.name, quotes: quotes!, local: true };
          break;
        }
      } catch (err) {
        tried.push({ source: source.name, error: errorText(err) });
      }
    }
    if (!chosen && worldPure) {
      const { quotes, adjusted } = fromWorld(metal, worldPure, await lastLocal(q, metal));
      chosen = { source: adjusted ? WORLD_ADJUSTED_SOURCE : WORLD_SOURCE, quotes, local: false };
    }
    if (chosen) {
      const purities = Object.keys(chosen.quotes).map(Number);
      await q.query(
        `INSERT INTO metal_prices (metal, purity, price_date, buy_per_gram, sell_per_gram, world_per_gram, source, local)
         SELECT $1, p, $2::date, b::numeric, s::numeric, w::numeric, $6, $7
           FROM unnest($3::int[], $4::text[], $5::text[], $8::text[]) AS x(p, b, s, w)`,
        [
          metal,
          date,
          purities,
          purities.map((p) => chosen.quotes[p]!.buy),
          purities.map((p) => chosen.quotes[p]!.sell),
          chosen.source,
          chosen.local,
          purities.map((p) => (worldPure ? money(worldPure * fraction(metal, p)) : null)),
        ],
      );
    }
    await recordAttempts(q, metal, tried);
    metals.push({ metal, source: chosen?.source ?? null, local: chosen?.local ?? false, quotes: chosen?.quotes ?? null, tried });
  }
  return { date, world: { source: world?.source ?? null, tried: worldTried }, metals };
}
