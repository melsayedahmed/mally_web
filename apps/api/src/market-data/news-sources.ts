/**
 * Connected news sources (public RSS feeds and listing pages) and their parsers.
 * Only the headline, link, time and the feed's id of each item are read — an
 * item's description or full text (some feeds embed it) is never read or kept.
 *
 * Approved in Step E.2: Arab Finance (Arabic + English; since its 2026-11-30 redesign removed the RSS feeds — every
 * /rss/rssbycat URL answers 404 — its Google News sitemap, the machine-readable list of its latest stories it publishes
 * for news aggregators and allows in robots.txt: headline, link, publication time with zone, language), Al Mal
 * (Arabic listing pages; time from each article's own metadata, else its
 * sitemap read as Cairo time), Daily News Egypt (business feed). Amwal Al Ghad
 * and Invest-Gate are defined but off by default (see `enabledByDefault`).
 */
import type { NewsTimeKind } from '@pfm/shared';

export type SourceFeedKind = 'rss' | 'almal_list' | 'news_sitemap';

export interface NewsSourceFeed {
  url: string;
  label: string;
  kind: SourceFeedKind;
}

export interface NewsSource {
  /** market_news.provider and market_data_runs.provider (^[a-z0-9_]{1,30}$). */
  id: string;
  publisher: string;
  language: 'ar' | 'en';
  /** The source's own hosts: every feed, article link and redirect must stay on them. */
  hosts: readonly string[];
  feeds: readonly NewsSourceFeed[];
  /** Words of the publisher's name, ignored when comparing a headline with a page title. */
  publisherWords: readonly string[];
  /** The article id in a link, to notice a redirect to a different article. */
  articleId?: RegExp;
  /** Al Mal only: sitemap with each article's time (Cairo clock written with a "Z"). */
  sitemap?: string;
  enabledByDefault: boolean;
}

/**
 * Arab Finance: one Google News sitemap for both languages (~55 latest stories, cached 5 min by the site); each source
 * keeps the stories in its own language. Article links are /<lang>/news/newdetails/<slug> (numeric ids before the redesign).
 */
const arabFinance = (language: 'ar' | 'en'): NewsSource => ({
  id: `arabfinance_${language}`,
  publisher: 'Arab Finance',
  language,
  hosts: ['arabfinance.com'],
  feeds: [{ url: 'https://www.arabfinance.com/sitemap-google-news.xml', label: 'google-news-sitemap', kind: 'news_sitemap' }],
  publisherWords: ['Arab Finance', 'آراب فاينانس', 'اراب فاينانس', 'عرب فاينانس'],
  articleId: /\/newdetails\/([^/?#]+)/,
  enabledByDefault: true,
});

export const NEWS_SOURCES: readonly NewsSource[] = [
  arabFinance('ar'),
  arabFinance('en'),
  {
    id: 'almal_ar',
    publisher: 'Al Mal News',
    language: 'ar',
    hosts: ['almalnews.com'],
    feeds: [
      { url: 'https://almalnews.com/category/stocks/1/', label: 'stocks', kind: 'almal_list' },
      { url: 'https://almalnews.com/category/economy-markets/1/', label: 'economy-markets', kind: 'almal_list' },
      { url: 'https://almalnews.com/latest-news/1', label: 'latest-news', kind: 'almal_list' },
    ],
    publisherWords: ['المال', 'جريدة المال', 'Al Mal'],
    articleId: /almalnews\.com\/(\d{6,8})(?:\/|$)/,
    sitemap: 'https://almalnews.com/sitemap1.xml',
    enabledByDefault: true,
  },
  {
    id: 'dailynewsegypt_en',
    publisher: 'Daily News Egypt',
    language: 'en',
    hosts: ['dailynewsegypt.com'],
    feeds: [{ url: 'https://dailynewsegypt.com/category/business/feed/', label: 'business', kind: 'rss' }],
    publisherWords: ['Daily News Egypt'],
    enabledByDefault: true,
  },
  {
    // Optional: in the proof of concept it added 10 items, none naming a listed company, and one story Arab Finance also had.
    id: 'amwalalghad_en',
    publisher: 'Amwal Al Ghad',
    language: 'en',
    hosts: ['amwalalghad.com'],
    feeds: [{ url: 'https://en.amwalalghad.com/feed/', label: 'all', kind: 'rss' }],
    publisherWords: ['Amwal Al Ghad'],
    enabledByDefault: false,
  },
  {
    // Parser fixed (content before the XML declaration) but not revalidated: off until it is.
    id: 'investgate_en',
    publisher: 'Invest-Gate',
    language: 'en',
    hosts: ['invest-gate.me'],
    feeds: [{ url: 'https://invest-gate.me/feed/', label: 'all', kind: 'rss' }],
    publisherWords: ['Invest-Gate', 'Invest Gate'],
    enabledByDefault: false,
  },
];

/** NEWS_SOURCES env: unset → the default set; "off" → none; "all" → every source; else a comma list of ids. */
export function enabledSources(setting: string | undefined): NewsSource[] {
  const v = setting?.trim().toLowerCase();
  if (!v) return NEWS_SOURCES.filter((s) => s.enabledByDefault);
  if (v === 'off' || v === 'none' || v === 'false') return [];
  if (v === 'all') return [...NEWS_SOURCES];
  const ids = new Set(v.split(',').map((x) => x.trim()).filter(Boolean));
  return NEWS_SOURCES.filter((s) => ids.has(s.id));
}

// ---------------------------------------------------------------- text

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', laquo: '«', raquo: '»', hellip: '…', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' };
function decodeOnce(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}
/** HTML/XML entities decoded (twice at most: feeds often double-encode). */
export function decodeEntities(s: string): string {
  const once = decodeOnce(s);
  return /&(#x?[0-9a-f]+|[a-z]{2,8});/i.test(once) ? decodeOnce(once) : once;
}
const clean = (s: string) => decodeEntities(s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- parsers

export interface ParsedItem {
  headline: string;
  link: string;
  guid: string | null;
  /** The time as written, and what it is. null: the item carries none (it is never invented). */
  time: string | null;
  timeKind: NewsTimeKind | null;
}

const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function field(block: string, tag: string): string | null {
  const m = block.match(new RegExp(`<${esc(tag)}(?:\\s[^>]*)?>([\\s\\S]*?)</${esc(tag)}>`, 'i'));
  return m ? clean(m[1]!) || null : null;
}

/** RSS 2.0 items or Atom entries. Content before the XML declaration (a stray BOM, blank lines or a notice) is ignored. */
export function parseRss(xml: string): ParsedItem[] {
  const start = xml.search(/<(rss|feed|rdf:RDF)\b/i);
  if (start < 0) throw new Error('not an RSS or Atom document');
  const doc = xml.slice(start);
  const out: ParsedItem[] = [];
  for (const m of doc.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/gi)) {
    const b = m[0];
    const headline = field(b, 'title');
    let link = field(b, 'link');
    if (!link) link = b.match(/<link\b[^>]*\bhref=["']([^"']+)["']/i)?.[1] ?? null;
    if (!headline || !link) continue;
    const pub = field(b, 'pubDate') ?? field(b, 'published');
    const upd = field(b, 'a10:updated') ?? field(b, 'updated') ?? field(b, 'dc:date');
    out.push({
      headline,
      link: decodeEntities(link).trim(),
      guid: field(b, 'guid') ?? field(b, 'id'),
      time: pub ?? upd,
      timeKind: pub ? 'publisher' : upd ? 'feed_updated' : null,
    });
  }
  return out;
}

/**
 * A Google News sitemap (<url><loc> + <news:news>: title, publication_date, language): the stories in `language`
 * (an item with no language is kept; one in another language is not). The time is the publisher's own, with its zone.
 */
export function parseNewsSitemap(xml: string, language: string): ParsedItem[] {
  if (!/<urlset\b/i.test(xml)) throw new Error('not a sitemap');
  const out: ParsedItem[] = [];
  for (const m of xml.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
    const b = m[1]!;
    if (!/<news:news\b/i.test(b)) continue;
    const lang = field(b, 'news:language');
    if (lang && lang.toLowerCase().split(/[-_]/)[0] !== language) continue;
    const headline = field(b, 'news:title');
    const link = field(b, 'loc');
    if (!headline || !link) continue;
    const time = field(b, 'news:publication_date');
    out.push({ headline, link: link.trim(), guid: null, time, timeKind: time ? 'publisher' : null });
  }
  return out;
}

/** Al Mal listing pages: article links (/<id>/<slug>/) with the headline in their title attribute; no time. */
export function parseAlmalList(html: string, base = 'https://almalnews.com'): ParsedItem[] {
  const seen = new Map<string, ParsedItem>();
  for (const m of html.matchAll(/<a\b[^>]*\bhref="(\/(\d{6,8})\/[^"]*)"[^>]*\btitle="([^"]{4,400})"/g)) {
    const id = m[2]!;
    if (seen.has(id)) continue;
    // Decode the href BEFORE making it a URL: "&#171;" in a slug would otherwise start a fragment and cut the link.
    let link: string;
    try {
      link = new URL(decodeEntities(m[1]!), base).toString();
    } catch {
      continue;
    }
    seen.set(id, { headline: clean(m[3]!), link, guid: id, time: null, timeKind: null });
  }
  return [...seen.values()];
}

/** An article page's <head>: og:title, <title> and article:published_time. */
export function parseHead(html: string): { ogTitle: string | null; title: string | null; publishedTime: string | null } {
  const meta = (prop: string) =>
    html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${esc(prop)}["'][^>]*content=["']([^"']*)["']`, 'i'))?.[1] ??
    html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${esc(prop)}["']`, 'i'))?.[1] ??
    null;
  const og = meta('og:title');
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const pub = meta('article:published_time');
  return { ogTitle: og ? clean(og) || null : null, title: title ? clean(title) || null : null, publishedTime: pub ? pub.trim() : null };
}

/** Al Mal sitemap: article id → its lastmod as written. */
export function parseAlmalSitemap(xml: string): Map<string, string> {
  return new Map([...xml.matchAll(/<loc>\s*https?:\/\/[^/<\s]+\/(\d{6,8})\/[^<]*<\/loc>\s*<lastmod>([^<]+)<\/lastmod>/g)].map((m) => [m[1]!, m[2]!.trim()]));
}
