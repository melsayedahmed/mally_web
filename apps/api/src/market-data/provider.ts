/**
 * Market data, provider-neutral. Business logic only sees this interface;
 * a provider adapter (eodhd.ts) is one implementation of it.
 *
 * A provider is used only when it is configured AND the operator confirms
 * the right to show its prices to this app's users
 * (MARKET_DATA_LICENSE_CONFIRMED=true). Configured without that
 * confirmation it stays "pending_license" and is never called. Without a
 * provider everything works with manual prices.
 *
 * Keys stay on the server: they are read from the environment, sent only to
 * the provider, and never logged or returned (errors carry a kind and a
 * short message, never the request URL).
 */
import { FinanceDecimal, type IsoDate, MARKET_BENCHMARKS, type MarketBenchmarkId, type MarketDataState } from '@pfm/shared';
import type { NewsSource } from './news-sources';

export type ProviderDataType = 'real_time' | 'delayed' | 'end_of_day';

export interface ProviderSecurity {
  symbol: string;
  nameEn: string | null;
  nameAr: string | null;
  isin: string | null;
  currency: string;
}

export interface ProviderQuote {
  symbol: string;
  /** Up to 4 decimals, > 0. */
  price: string;
  currency: string;
  marketDate: IsoDate;
  marketTime: string | null;
  metadata: Record<string, unknown>;
}

export interface MarketDataProvider {
  /** Stored with every security and quote (provenance). */
  readonly id: string;
  readonly name: string;
  readonly dataType: ProviderDataType;
  /** Listed EGX equities the provider covers. */
  listSecurities(): Promise<ProviderSecurity[]>;
  /** Latest permitted quote for each symbol; symbols without one are reported missing (never priced at zero). */
  latestQuotes(symbols: readonly string[]): Promise<{ quotes: ProviderQuote[]; missing: string[] }>;
  /** Permitted daily history, oldest first. */
  history(symbol: string, from: IsoDate, to: IsoDate): Promise<ProviderQuote[]>;
  /** Daily closes of an index, by the provider's own index symbol, oldest first (optional). */
  indexHistory?(symbol: string, from: IsoDate, to: IsoDate): Promise<ProviderIndexClose[]>;
}

/** One trading day of an index in points; open / high / low only when the provider supplies all three consistently. */
export interface ProviderIndexClose {
  date: IsoDate;
  close: string;
  open?: string | null;
  high?: string | null;
  low?: string | null;
}

/** Open / high / low of a day when all three are usable and consistent with the close (low ≤ open, close ≤ high); otherwise none. */
export function indexRange(close: string, open: unknown, high: unknown, low: unknown): { open: string; high: string; low: string } | null {
  const [o, h, l] = [priceString(open), priceString(high), priceString(low)];
  if (!o || !h || !l) return null;
  const [c, O, H, L] = [close, o, h, l].map((v) => new FinanceDecimal(v));
  return L!.lte(H!) && L!.lte(O!) && O!.lte(H!) && L!.lte(c!) && c!.lte(H!) ? { open: o, high: h, low: l } : null;
}

/** An article as a news source returns it; every field is checked before anything is stored (see news.ts). */
export interface RawArticle {
  externalId?: unknown;
  url: unknown;
  headline: unknown;
  source?: unknown;
  publishedAt: unknown;
  symbols: unknown;
}

export interface NewsProvider {
  readonly id: string;
  readonly name: string;
  /** Articles about these tickers published since `from`. */
  latest(symbols: readonly string[], from: IsoDate): Promise<RawArticle[]>;
}

export type MarketDataErrorKind = 'auth' | 'quota' | 'unavailable' | 'not_found' | 'bad_response';

export class MarketDataError extends Error {
  override readonly name = 'MarketDataError';
  constructor(
    readonly kind: MarketDataErrorKind,
    message: string,
  ) {
    super(message);
  }
}

export const MARKET_DATA_PROVIDERS = { eodhd: 'EODHD (EOD Historical Data)' } as const;
export type MarketDataProviderId = keyof typeof MARKET_DATA_PROVIDERS;

export interface MarketDataConfig {
  provider: MarketDataProviderId;
  apiKey: string;
  licenseConfirmed: boolean;
  baseUrl?: string;
  /** Benchmark index → the provider's symbol for it (MARKET_DATA_BENCHMARKS="EGX30=<symbol>"). */
  benchmarks?: { id: MarketBenchmarkId; symbol: string }[];
  /** News is licensed separately from prices (MARKET_NEWS_LICENSE_CONFIRMED). */
  newsLicenseConfirmed?: boolean;
}

/** Read MARKET_DATA_* settings; null when no provider is set. Problems are reported, not thrown. */
export function marketDataConfigFrom(env: NodeJS.ProcessEnv, problems: string[]): MarketDataConfig | null {
  const provider = env.MARKET_DATA_PROVIDER?.trim().toLowerCase();
  if (!provider) return null;
  if (!(provider in MARKET_DATA_PROVIDERS)) {
    problems.push(`MARKET_DATA_PROVIDER must be one of: ${Object.keys(MARKET_DATA_PROVIDERS).join(', ')}`);
    return null;
  }
  const apiKey = env.MARKET_DATA_API_KEY?.trim();
  if (!apiKey) {
    problems.push(`MARKET_DATA_PROVIDER is "${provider}" but MARKET_DATA_API_KEY is not set`);
    return null;
  }
  const baseUrl = env.MARKET_DATA_BASE_URL?.trim().replace(/\/+$/, '') || undefined;
  if (baseUrl && !/^(https:\/\/\S+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\S*)?)$/.test(baseUrl)) {
    problems.push('MARKET_DATA_BASE_URL must be an https:// URL (http is allowed only for localhost)');
  }
  const benchmarks: NonNullable<MarketDataConfig['benchmarks']> = [];
  for (const pair of (env.MARKET_DATA_BENCHMARKS ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const [id, symbol] = pair.split('=').map((x) => x?.trim() ?? '');
    const known = MARKET_BENCHMARKS.find((b) => b.id === id?.toUpperCase());
    if (!known || !symbol || !/^[A-Za-z0-9._^-]{1,30}$/.test(symbol)) {
      problems.push(`MARKET_DATA_BENCHMARKS entries are ID=SYMBOL with ID one of: ${MARKET_BENCHMARKS.map((b) => b.id).join(', ')}`);
      continue;
    }
    benchmarks.push({ id: known.id, symbol });
  }
  return {
    provider: provider as MarketDataProviderId,
    apiKey,
    licenseConfirmed: env.MARKET_DATA_LICENSE_CONFIRMED?.trim().toLowerCase() === 'true',
    baseUrl,
    benchmarks,
    newsLicenseConfirmed: env.MARKET_NEWS_LICENSE_CONFIRMED?.trim().toLowerCase() === 'true',
  };
}

/** What the app may do with market data right now. */
export interface MarketData {
  state: MarketDataState;
  /** Present only in the "active" state. */
  provider: MarketDataProvider | null;
  providerId: string | null;
  providerName: string | null;
  dataType: ProviderDataType | null;
  /** Benchmarks with a provider symbol (used only while the provider is active). */
  benchmarks?: { id: MarketBenchmarkId; symbol: string }[];
  /** Headlines: a separate state, since news rights are licensed separately. */
  news?: NewsData;
  /** Connected news sources (RSS / listing pages), refreshed on their own schedule — independent of the price provider. */
  newsSources?: readonly NewsSource[];
}

export interface NewsData {
  state: MarketDataState;
  /** Present only in the "active" state. */
  provider: NewsProvider | null;
  providerId: string | null;
  providerName: string | null;
}

export const NO_NEWS: NewsData = { state: 'not_configured', provider: null, providerId: null, providerName: null };
export const NO_MARKET_DATA: MarketData = { state: 'not_configured', provider: null, providerId: null, providerName: null, dataType: null };

export function marketDataFrom(config: MarketDataConfig | null, create: (c: MarketDataConfig) => MarketDataProvider, createNews?: (c: MarketDataConfig) => NewsProvider): MarketData {
  if (!config) return NO_MARKET_DATA;
  const provider = create(config);
  const newsProvider = createNews?.(config) ?? null;
  // News needs the price agreement and its own confirmation.
  const news: NewsData = !newsProvider
    ? NO_NEWS
    : config.licenseConfirmed && config.newsLicenseConfirmed
      ? { state: 'active', provider: newsProvider, providerId: newsProvider.id, providerName: newsProvider.name }
      : { state: 'pending_license', provider: null, providerId: newsProvider.id, providerName: newsProvider.name };
  const benchmarks = config.benchmarks ?? [];
  return config.licenseConfirmed
    ? { state: 'active', provider, providerId: provider.id, providerName: provider.name, dataType: provider.dataType, benchmarks, news }
    : { state: 'pending_license', provider: null, providerId: provider.id, providerName: provider.name, dataType: provider.dataType, benchmarks, news };
}

// ---------------------------------------------------------------- HTTP with retries

export interface FetchOptions {
  retries?: number;
  baseDelayMs?: number;
  timeoutMs?: number;
  /** Injected in tests. */
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * GET JSON with exponential backoff on rate limits (429, honouring
 * Retry-After up to 30 s), server errors and network failures. Auth and
 * not-found errors are not retried. The URL (which may carry the key) never
 * appears in an error.
 */
export async function getJson(url: string, { retries = 3, baseDelayMs = 1000, timeoutMs = 20_000, fetchImpl = fetch, sleep = defaultSleep }: FetchOptions = {}): Promise<unknown> {
  let last: MarketDataError = new MarketDataError('unavailable', 'تعذر الاتصال بمزود الأسعار');
  let retryAfterMs: number | null = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep(retryAfterMs ?? baseDelayMs * 2 ** (attempt - 1));
    retryAfterMs = null;
    let res: Response;
    try {
      res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      last = new MarketDataError('unavailable', 'تعذر الاتصال بمزود الأسعار');
      continue;
    }
    if (res.ok) {
      try {
        return await res.json();
      } catch {
        throw new MarketDataError('bad_response', 'رد غير مفهوم من مزود الأسعار');
      }
    }
    if (res.status === 401 || res.status === 403) throw new MarketDataError('auth', 'مزود الأسعار رفض مفتاح الوصول أو الاشتراك لا يشمل هذه البيانات');
    if (res.status === 404) throw new MarketDataError('not_found', 'البيانات المطلوبة غير متاحة لدى المزود');
    if (res.status === 429 || res.status === 402) {
      const header = Number(res.headers.get('retry-after'));
      retryAfterMs = Number.isFinite(header) && header > 0 ? Math.min(header * 1000, 30_000) : null;
      last = new MarketDataError('quota', 'تم تجاوز حد الاستخدام لدى مزود الأسعار');
      if (res.status === 402) throw last;
      continue;
    }
    last = new MarketDataError('unavailable', `مزود الأسعار غير متاح حالياً (${res.status})`);
    if (res.status < 500) throw last;
  }
  throw last;
}

/** A provider number → price string with at most 4 decimals; null when not a usable positive price. */
export function priceString(value: unknown): string | null {
  const raw = typeof value === 'number' ? (Number.isFinite(value) ? String(value) : '') : typeof value === 'string' ? value.trim() : '';
  if (!/^\d+(\.\d+)?(e[+-]?\d+)?$/i.test(raw)) return null;
  const d = new FinanceDecimal(raw).toDecimalPlaces(4, FinanceDecimal.ROUND_HALF_UP);
  return d.gt(0) && d.lt('1e10') ? d.toFixed(4) : null;
}
