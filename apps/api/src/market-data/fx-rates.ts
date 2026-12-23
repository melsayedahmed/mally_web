/**
 * Automatic exchange rates (0143): twice a day the internal job asks free public rate services — no key, no
 * account — for the supported currencies (SUPPORTED_CURRENCIES), each against the US dollar, and keeps the first
 * answer that is complete and believable in fx_rates (one row per currency and day; a later fetch that day replaces
 * it). Five services, tried in order, so one being down or late never leaves the rates stale:
 *
 *   1. open.er-api.com (ExchangeRate-API's open endpoint)
 *   2. fawazahmed0/currency-api on jsDelivr
 *   3. the same data on its Cloudflare Pages mirror
 *   4. FloatRates
 *   5. Coinbase's public exchange rates
 *
 * They give the market's mid rate, not a bank's buying and selling rates: the user confirms (and can change) the
 * rate of every operation. A source is refused when a currency is missing or not a positive number, or when it is
 * more than MAX_JUMP away from the last rate kept — unless a second source gives the same new rates (within
 * AGREE): a broken feed is never taken for a devaluation, a real one is (two independent services agree on it).
 */
import { SUPPORTED_CURRENCIES, today } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { recordAttempts } from './source-attempts';

/** Units of each currency for 1 USD. */
export type PerUsd = Record<string, string>;

export interface FxSource {
  name: string;
  url: string;
  /** The rates the answer gives (lower or upper case keys are both read), or null when it isn't the expected shape. */
  read: (body: unknown) => Record<string, unknown> | null;
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

export const FX_SOURCES: readonly FxSource[] = [
  { name: 'open.er-api.com', url: 'https://open.er-api.com/v6/latest/USD', read: (b) => (obj(b)?.result === 'success' ? obj(obj(b)?.rates) : null) },
  { name: 'currency-api (jsDelivr)', url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.min.json', read: (b) => obj(obj(b)?.usd) },
  { name: 'currency-api (pages.dev)', url: 'https://latest.currency-api.pages.dev/v1/currencies/usd.min.json', read: (b) => obj(obj(b)?.usd) },
  {
    name: 'floatrates.com',
    url: 'https://www.floatrates.com/daily/usd.json',
    read: (b) => {
      const o = obj(b);
      if (!o) return null;
      return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, obj(v)?.rate]));
    },
  },
  { name: 'coinbase.com', url: 'https://api.coinbase.com/v2/exchange-rates?currency=USD', read: (b) => (obj(obj(b)?.data)?.currency === 'USD' ? obj(obj(obj(b)?.data)?.rates) : null) },
];

/** How far a rate may move from the last one kept before a source alone is not believed (40%). */
export const MAX_JUMP = 0.4;
/** Two sources agree when every currency is within 2% of the other's. */
export const AGREE = 0.02;

const agree = (a: PerUsd, b: PerUsd) => Object.keys(a).every((c) => b[c] && Math.abs(Number(a[c]) / Number(b[c]) - 1) <= AGREE);

/** The supported currencies besides the dollar, each read from a source's answer. */
const WANTED = SUPPORTED_CURRENCIES.filter((c) => c !== 'USD');

/** A source's rates for every wanted currency (as decimal strings), or why not. */
export function readSource(source: FxSource, body: unknown, last: PerUsd): { rates: PerUsd } | { error: string } {
  const raw = source.read(body);
  if (!raw) return { error: 'unexpected answer' };
  const rates: PerUsd = { USD: '1' };
  for (const code of WANTED) {
    const v = raw[code] ?? raw[code.toLowerCase()];
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
    if (!Number.isFinite(n) || n <= 0) return { error: `no ${code}` };
    const before = last[code] ? Number(last[code]) : null;
    if (before && Math.abs(n / before - 1) > MAX_JUMP) return { error: `${code} ${n} is too far from ${before}` };
    // Eight decimals, as stored (the services send up to ~16 digits).
    rates[code] = n.toFixed(8);
  }
  return { rates };
}

export interface FxFetchResult {
  date: string;
  source: string | null;
  rates: PerUsd | null;
  tried: { source: string; error: string | null }[];
}

export type JsonFetcher = (url: string) => Promise<unknown>;

/** A JSON body, or a thrown error (timeout 15 s, one plain user agent, no cookies). */
export const fetchJson: JsonFetcher = async (url) => {
  const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'MallyFinance/1.0 (exchange rates; +https://mally-finance.com)' }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

/** The last rate kept for each currency (what a new answer is compared with). */
export async function lastRates(q: Queryable): Promise<PerUsd> {
  const { rows } = await q.query<{ currency: string; per_usd: string }>(
    `SELECT DISTINCT ON (currency) btrim(currency) AS currency, per_usd::text AS per_usd FROM fx_rates ORDER BY currency, rate_date DESC`,
  );
  return Object.fromEntries(rows.map((r) => [r.currency, r.per_usd]));
}

/** Ask the sources in order and keep the first good answer as today's rates (Cairo's day). */
export async function refreshFxRates(q: Queryable, opts: { fetcher?: JsonFetcher; sources?: readonly FxSource[]; date?: string } = {}): Promise<FxFetchResult> {
  const fetcher = opts.fetcher ?? fetchJson;
  const date = opts.date ?? today();
  const last = await lastRates(q);
  const tried: FxFetchResult['tried'] = [];
  // Answers refused only for a big move: a second one that agrees makes the move believable.
  const moved: PerUsd[] = [];
  for (const source of opts.sources ?? FX_SOURCES) {
    let read: ReturnType<typeof readSource>;
    try {
      const body = await fetcher(source.url);
      read = readSource(source, body, last);
      if ('error' in read && read.error.includes('too far')) {
        const fresh = readSource(source, body, {});
        if ('rates' in fresh) {
          if (moved.some((m) => agree(m, fresh.rates))) read = fresh;
          else moved.push(fresh.rates);
        }
      }
    } catch (err) {
      read = { error: err instanceof Error ? err.message.slice(0, 120) : 'failed' };
    }
    if ('error' in read) {
      tried.push({ source: source.name, error: read.error });
      continue;
    }
    tried.push({ source: source.name, error: null });
    const codes = Object.keys(read.rates);
    await q.query(
      `INSERT INTO fx_rates (currency, rate_date, per_usd, source, fetched_at)
       SELECT c, $2::date, r::numeric, $3, now() FROM unnest($1::text[], $4::text[]) AS x(c, r)
       ON CONFLICT (currency, rate_date) DO UPDATE SET per_usd = EXCLUDED.per_usd, source = EXCLUDED.source, fetched_at = EXCLUDED.fetched_at`,
      [codes, date, source.name, codes.map((c) => read.rates[c]!)],
    );
    await recordAttempts(q, 'fx', tried);
    return { date, source: source.name, rates: read.rates, tried };
  }
  await recordAttempts(q, 'fx', tried);
  return { date, source: null, rates: null, tried };
}
