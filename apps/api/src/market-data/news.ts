/**
 * Headlines from a news source, checked before anything is stored: an
 * article without a headline, a web link or a valid publication time is
 * dropped (never completed with made-up values), tickers are matched to the
 * symbols being tracked (an article about none of them is dropped), and the
 * same article is kept once — by link (tracking parameters, fragment and a
 * trailing slash ignored) or by the source's own id.
 */
import type { RawArticle } from './provider';

export interface CleanArticle {
  url: string;
  headline: string;
  source: string | null;
  publishedAt: string;
  symbols: string[];
}

export interface NormalizedNews {
  articles: CleanArticle[];
  dropped: { missingFields: number; unrelated: number; duplicates: number };
}

/** A canonical web link, or null when it is not an http(s) URL. */
export function canonicalUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2000) return null;
  let u: URL;
  try {
    u = new URL(value.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  u.hash = '';
  for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$)/i.test(k)) u.searchParams.delete(k);
  u.hostname = u.hostname.toLowerCase();
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, '');
  return u.toString();
}

const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, max) : null);

export function normalizeArticles(raw: readonly RawArticle[], tracked: readonly string[], now: Date = new Date()): NormalizedNews {
  const wanted = new Set(tracked.map((s) => s.toUpperCase()));
  const dropped = { missingFields: 0, unrelated: 0, duplicates: 0 };
  const byUrl = new Map<string, CleanArticle>();
  const ids = new Set<string>();
  for (const a of raw) {
    const url = canonicalUrl(a.url);
    const headline = text(a.headline, 500);
    const published = typeof a.publishedAt === 'string' || a.publishedAt instanceof Date ? new Date(a.publishedAt) : null;
    // A publication time more than a day ahead is not a real time.
    if (!url || !headline || !published || Number.isNaN(published.getTime()) || published.getTime() > now.getTime() + 86_400_000) {
      dropped.missingFields++;
      continue;
    }
    const symbols = [
      ...new Set(
        (Array.isArray(a.symbols) ? a.symbols : [])
          .filter((s): s is string => typeof s === 'string')
          .map((s) => s.trim().toUpperCase().replace(/\.EGX$/, ''))
          .filter((s) => wanted.has(s)),
      ),
    ];
    if (!symbols.length) {
      dropped.unrelated++;
      continue;
    }
    const id = typeof a.externalId === 'string' || typeof a.externalId === 'number' ? String(a.externalId) : null;
    const seen = byUrl.get(url);
    if (seen || (id && ids.has(id))) {
      dropped.duplicates++;
      if (seen) seen.symbols = [...new Set([...seen.symbols, ...symbols])];
      continue;
    }
    if (id) ids.add(id);
    byUrl.set(url, { url, headline, source: text(a.source, 200) ?? new URL(url).hostname.replace(/^www\./, ''), publishedAt: published.toISOString(), symbols });
  }
  return { articles: [...byUrl.values()], dropped };
}
