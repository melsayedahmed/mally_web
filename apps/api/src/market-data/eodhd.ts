/**
 * EODHD (eodhd.com) adapter — end-of-day prices for EGX (exchange code EGX).
 *
 * Written against EODHD's published endpoint formats:
 *   GET /exchange-symbol-list/EGX           listed symbols (Code, Name, Currency, Type, Isin)
 *   GET /eod-bulk-last-day/EGX?symbols=…    last trading day per symbol (code, date, close, …)
 *   GET /eod/{CODE}.EGX?from&to             daily history (date, close, …)
 *   GET /eod/{INDEX SYMBOL}?from&to         an index's daily open / high / low / close (symbol from MARKET_DATA_BENCHMARKS)
 *   GET /news?s={CODE}.EGX&from&limit       headlines (date, title, link, symbols)
 * Only end-of-day closes are used and they are labelled as such, never as
 * live prices. Responses are validated row by row; a row without a usable
 * positive close is skipped (reported missing), never stored as zero.
 *
 * Using it requires an EODHD plan that covers EGX and an agreement that
 * permits showing the prices to this app's users (MARKET_DATA_LICENSE_CONFIRMED);
 * headlines additionally need MARKET_NEWS_LICENSE_CONFIRMED. Only headline,
 * link, date and tickers are kept — article text is never stored or shown.
 */
import { type IsoDate, isValidIsoDate } from '@pfm/shared';
import { z } from 'zod';
import { type FetchOptions, type MarketDataConfig, MarketDataError, type MarketDataProvider, type NewsProvider, type ProviderIndexClose, type ProviderQuote, type ProviderSecurity, type RawArticle, getJson, indexRange, priceString } from './provider';

const EXCHANGE = 'EGX';

const symbolRow = z.object({
  Code: z.string(),
  Name: z.string().nullish(),
  Currency: z.string().nullish(),
  Type: z.string().nullish(),
  Isin: z.string().nullish(),
});
const bulkRow = z.object({ code: z.string(), date: z.string(), close: z.unknown(), volume: z.unknown().optional() });
const historyRow = z.object({ date: z.string(), close: z.unknown(), volume: z.unknown().optional() });
const indexRow = z.object({ date: z.string(), close: z.unknown(), open: z.unknown().optional(), high: z.unknown().optional(), low: z.unknown().optional() });

const array = (data: unknown) => {
  if (!Array.isArray(data)) throw new MarketDataError('bad_response', 'رد غير مفهوم من مزود الأسعار');
  return data;
};
const cleanSymbol = (code: string) => code.trim().toUpperCase();
const validSymbol = (s: string) => /^[A-Z0-9.]{1,20}$/.test(s);

export function eodhdProvider(config: MarketDataConfig, fetchOptions: FetchOptions = {}): MarketDataProvider {
  const base = config.baseUrl ?? 'https://eodhd.com/api';
  const url = (path: string, params: Record<string, string> = {}) => {
    const qs = new URLSearchParams({ ...params, fmt: 'json', api_token: config.apiKey });
    return `${base}${path}?${qs.toString()}`;
  };
  const quote = (symbol: string, date: string, close: unknown, volume: unknown): ProviderQuote | null => {
    const price = priceString(close);
    if (!price || !isValidIsoDate(date)) return null;
    return { symbol, price, currency: 'EGP', marketDate: date as IsoDate, marketTime: null, metadata: typeof volume === 'number' && Number.isFinite(volume) ? { volume } : {} };
  };

  return {
    id: 'eodhd',
    name: 'EODHD',
    dataType: 'end_of_day',

    async listSecurities(): Promise<ProviderSecurity[]> {
      const rows = array(await getJson(url(`/exchange-symbol-list/${EXCHANGE}`), fetchOptions));
      const out: ProviderSecurity[] = [];
      for (const raw of rows) {
        const r = symbolRow.safeParse(raw);
        if (!r.success) continue;
        const symbol = cleanSymbol(r.data.Code);
        // Listed equities in EGP only (funds, bonds and other currencies are out of scope).
        if (!validSymbol(symbol) || r.data.Type !== 'Common Stock' || (r.data.Currency ?? 'EGP') !== 'EGP') continue;
        const isin = r.data.Isin?.trim().toUpperCase() || null;
        out.push({ symbol, nameEn: r.data.Name?.trim().slice(0, 200) || null, nameAr: null, isin: isin && /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(isin) ? isin : null, currency: 'EGP' });
      }
      return out;
    },

    async latestQuotes(symbols) {
      const wanted = new Set(symbols.map(cleanSymbol));
      if (!wanted.size) return { quotes: [], missing: [] };
      const rows = array(await getJson(url(`/eod-bulk-last-day/${EXCHANGE}`, { symbols: [...wanted].map((s) => `${s}.${EXCHANGE}`).join(',') }), fetchOptions));
      const quotes = new Map<string, ProviderQuote>();
      for (const raw of rows) {
        const r = bulkRow.safeParse(raw);
        if (!r.success) continue;
        const symbol = cleanSymbol(r.data.code.replace(/\.EGX$/i, ''));
        if (!wanted.has(symbol)) continue;
        const q = quote(symbol, r.data.date, r.data.close, r.data.volume);
        if (q) quotes.set(symbol, q);
      }
      return { quotes: [...quotes.values()], missing: [...wanted].filter((s) => !quotes.has(s)) };
    },

    async history(symbol, from, to) {
      const s = cleanSymbol(symbol);
      if (!validSymbol(s)) throw new MarketDataError('not_found', 'رمز غير صالح');
      const rows = array(await getJson(url(`/eod/${encodeURIComponent(s)}.${EXCHANGE}`, { from, to, order: 'a' }), fetchOptions));
      const out: ProviderQuote[] = [];
      for (const raw of rows) {
        const r = historyRow.safeParse(raw);
        if (!r.success) continue;
        const q = quote(s, r.data.date, r.data.close, r.data.volume);
        if (q) out.push(q);
      }
      return out.sort((a, b) => a.marketDate.localeCompare(b.marketDate));
    },

    async indexHistory(symbol, from, to) {
      if (!/^[A-Za-z0-9._^-]{1,30}$/.test(symbol)) throw new MarketDataError('not_found', 'رمز المؤشر غير صالح');
      const rows = array(await getJson(url(`/eod/${encodeURIComponent(symbol)}`, { from, to, order: 'a' }), fetchOptions));
      const days = new Map<string, ProviderIndexClose>();
      for (const raw of rows) {
        const r = indexRow.safeParse(raw);
        if (!r.success) continue;
        const close = priceString(r.data.close);
        // A day reported twice is ambiguous: neither value is kept.
        if (!close || !isValidIsoDate(r.data.date)) continue;
        if (days.has(r.data.date)) {
          days.set(r.data.date, { date: r.data.date as IsoDate, close: '' });
          continue;
        }
        days.set(r.data.date, { date: r.data.date as IsoDate, close, ...(indexRange(close, r.data.open, r.data.high, r.data.low) ?? {}) });
      }
      return [...days.values()].filter((d) => d.close).sort((a, b) => a.date.localeCompare(b.date));
    },
  };
}

const NEWS_BATCH = 50;

/** EODHD headlines for EGX tickers (fields are validated again in news.ts). */
export function eodhdNews(config: MarketDataConfig, fetchOptions: FetchOptions = {}): NewsProvider {
  const base = config.baseUrl ?? 'https://eodhd.com/api';
  return {
    id: 'eodhd',
    name: 'EODHD',
    async latest(symbols, from) {
      const out: RawArticle[] = [];
      for (const symbol of symbols) {
        const s = cleanSymbol(symbol);
        if (!validSymbol(s)) continue;
        const qs = new URLSearchParams({ s: `${s}.${EXCHANGE}`, from, limit: String(NEWS_BATCH), offset: '0', fmt: 'json', api_token: config.apiKey });
        const rows = array(await getJson(`${base}/news?${qs.toString()}`, fetchOptions));
        for (const raw of rows) {
          if (!raw || typeof raw !== 'object') continue;
          const r = raw as Record<string, unknown>;
          out.push({ url: r.link, headline: r.title, publishedAt: r.date, symbols: r.symbols, source: null });
        }
      }
      return out;
    },
  };
}
