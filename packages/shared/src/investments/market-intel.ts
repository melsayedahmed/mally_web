/**
 * Market Intelligence & News (pure, read-only, deterministic).
 *
 * Items are licensed-provider headlines (stored with their original link,
 * publisher, publication and retrieval times — never the article text) and
 * the corporate events you recorded (dividends, bonus shares, splits, rights,
 * spin-offs) with their own dates, source reference and verification.
 * Nothing is invented: a missing date, link or publisher stays missing.
 *
 * Classification is rule-based and explained: reliability from the source,
 * the event type and impact direction from fixed word lists (headline only)
 * or from the event's kind, with the words that matched as evidence. No AI is
 * used. Impact is context, never a forecast: a headline is never rated with
 * high confidence, and no price effect is estimated. Sentiment counts each
 * story once (near-duplicate headlines are grouped) and is not given on a
 * small sample.
 */
import { type IsoDate, addDays } from '../dates';
import type { CompanyMatch } from './news-match';
import type { NewsIntegrity } from './news-integrity';
import type { NewsTimeKind } from './news-time';
import type { SignalCode, SignalDirection } from './scanner';
import type { MarketDataState } from './schemas';

// ---------------------------------------------------------------- vocabularies

/** From most to least reliable. user_recorded: an event you entered (see its verification). */
export const NEWS_RELIABILITY = ['official_disclosure', 'official_company', 'licensed_publisher', 'established_publisher', 'user_recorded', 'unverified'] as const;
export type NewsReliability = (typeof NEWS_RELIABILITY)[number];
export const RELIABILITY_RANK: Readonly<Record<NewsReliability, number>> = {
  official_disclosure: 5,
  official_company: 4,
  licensed_publisher: 3,
  established_publisher: 2,
  user_recorded: 1,
  unverified: 0,
};

export const NEWS_CATEGORIES = ['market', 'disclosure', 'event', 'company_news'] as const;
export type NewsCategory = (typeof NEWS_CATEGORIES)[number];

export const EVENT_TYPES = [
  'dividend',
  'general_assembly',
  'capital_increase',
  'split',
  'bonus',
  'rights',
  'spinoff',
  'merger',
  'earnings',
  'financial_statements',
  'suspension',
  'resumption',
  'disclosure',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export type ImpactDirection = 'positive' | 'negative' | 'neutral';
export type ImpactConfidence = 'high' | 'medium' | 'low' | 'insufficient';
export type ImpactReason =
  | 'positive_terms'
  | 'negative_terms'
  | 'mixed_terms'
  | 'no_terms'
  | 'cash_dividend'
  | 'no_value_change'
  | 'rights_dilution'
  | 'spinoff_value_split'
  | 'cancelled';

export interface NewsImpact {
  direction: ImpactDirection;
  confidence: ImpactConfidence;
  reason: ImpactReason;
  /** The words of the headline that matched (articles), or the event's kind. */
  evidence: string[];
  /** Direct: about the stock itself. */
  directness: 'direct' | 'indirect';
  /** Confirmed by an official or verified source; otherwise reported only. */
  confirmed: boolean;
}

// ---------------------------------------------------------------- reliability

/** Hosts whose pages are official disclosures (the exchange and the regulator). */
export const OFFICIAL_HOSTS = ['egx.com.eg', 'fra.gov.eg'] as const;
/**
 * Established public news publishers (a judgement list, kept short and
 * editable; it says nothing about licensing — that is the provider's).
 */
export const ESTABLISHED_HOSTS = [
  'reuters.com',
  'bloomberg.com',
  'ft.com',
  'wsj.com',
  'zawya.com',
  'enterprise.press',
  'enterpriseam.com',
  'ahram.org.eg',
  'dailynewsegypt.com',
  'mubasher.info',
  'arabfinance.com',
  'amwalalghad.com',
  'almalnews.com',
  'alborsaanews.com',
  'businesstodayegypt.com',
  'egypttoday.com',
] as const;

const hostOf = (url: string | null): string | null => {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.hostname.toLowerCase().replace(/^www\./, '') : null;
  } catch {
    return null;
  }
};
const onHost = (host: string | null, list: readonly string[]) => !!host && list.some((h) => host === h || host.endsWith(`.${h}`));

/** A web link as given, or null when it isn't an http(s) URL (a reference that is not a link stays text). */
export function safeLink(value: string | null | undefined): string | null {
  if (!value) return null;
  return hostOf(value.trim()) ? value.trim() : null;
}

/** An article's reliability from where it was published (never "official" unless the link is an official host). */
export function articleReliability(url: string | null, opts: { licensedHosts?: readonly string[] } = {}): NewsReliability {
  const host = hostOf(url);
  if (onHost(host, OFFICIAL_HOSTS)) return 'official_disclosure';
  if (onHost(host, opts.licensedHosts ?? [])) return 'licensed_publisher';
  if (onHost(host, ESTABLISHED_HOSTS)) return 'established_publisher';
  return 'unverified';
}

/** A recorded event's reliability: an official link, a licensed provider, or your own record. */
export function eventReliability(verification: 'unverified' | 'user_verified' | 'provider_verified', sourceReference: string | null): NewsReliability {
  if (onHost(hostOf(safeLink(sourceReference)), OFFICIAL_HOSTS)) return verification === 'unverified' ? 'user_recorded' : 'official_disclosure';
  if (verification === 'provider_verified') return 'licensed_publisher';
  return 'user_recorded';
}

// ---------------------------------------------------------------- text rules (headlines only)

/** Lower case, Arabic letters unified, diacritics, tatweel and punctuation removed. */
export function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}%]+/gu, ' ')
    .trim();
}

const EVENT_RULES: [EventType, RegExp][] = [
  ['suspension', /\b(suspend\w*|halt\w*)\b|ايقاف التداول|وقف التداول|تعليق التداول/],
  ['resumption', /\bresum\w*\b|استئناف التداول|عوده التداول/],
  ['dividend', /\bdividends?\b|\bcoupon\b|توزيع(ات)? (ارباح|نقدي\w*)|كوبون/],
  ['general_assembly', /\bgeneral (assembly|meeting)\b|\b(agm|egm)\b|الجمعيه العامه|جمعيه عامه/],
  ['capital_increase', /\bcapital increase\b|زياده راس ?المال/],
  ['rights', /\brights? (issue|offering)\b|حق الاكتتاب|حقوق الاكتتاب/],
  ['bonus', /\bbonus shares?\b|اسهم مجانيه/],
  ['split', /\b(stock|share) split\b|تجزئه السهم|تجزئه الاسهم/],
  ['merger', /\b(merger|acquisition|acquires?|takeover)\b|استحواذ|اندماج/],
  ['financial_statements', /\bfinancial statements?\b|القوائم الماليه|قوائم ماليه/],
  ['earnings', /\b(earnings|net profit|results)\b|نتائج الاعمال|صافي (ربح|الربح|ارباح|الارباح)/],
  ['disclosure', /\bdisclos\w*\b|افصاح/],
];

/** The corporate event a headline names, if any (first rule that matches). */
export function headlineEventType(headline: string): EventType | null {
  const n = normalizeText(headline);
  return EVENT_RULES.find(([, re]) => re.test(n))?.[0] ?? null;
}

const POSITIVE = /\b(rises?|rose|jumps?|jumped|surges?|surged|gains?|growth|grows?|record|beats?|upgraded?|wins?|won|awarded|approv\w*|expan\w*)\b|ارتفاع|يرتفع|ترتفع|نمو|قفزه|مكاسب|قياسي\w*|يفوز|فوز|موافقه|توسع\w*/g;
const NEGATIVE = /\b(falls?|fell|drops?|dropped|declines?|declined|loss|losses|plunge\w*|slump\w*|downgraded?|miss(es|ed)?|suspend\w*|halt\w*|fined?|lawsuit|default\w*|cuts?|warning)\b|انخفاض|تراجع|هبوط|خسائر|خساره|خفض|ايقاف|غرامه|دعوي|تعثر|تحذير/g;

/** A headline's impact from fixed word lists: never "high" (a headline is not the facts), "insufficient" when no word matches. */
export function articleImpact(headline: string, reliability: NewsReliability): NewsImpact {
  const n = normalizeText(headline);
  const pos = [...new Set(n.match(POSITIVE) ?? [])];
  const neg = [...new Set(n.match(NEGATIVE) ?? [])];
  const confirmed = reliability === 'official_disclosure' || reliability === 'official_company';
  const base = { directness: 'direct' as const, confirmed };
  if (!pos.length && !neg.length) return { ...base, direction: 'neutral', confidence: 'insufficient', reason: 'no_terms', evidence: [] };
  if (pos.length && neg.length) return { ...base, direction: 'neutral', confidence: 'low', reason: 'mixed_terms', evidence: [...pos, ...neg] };
  const terms = pos.length ? pos : neg;
  const confidence: ImpactConfidence = terms.length >= 2 && RELIABILITY_RANK[reliability] >= RELIABILITY_RANK.licensed_publisher ? 'medium' : 'low';
  return { ...base, direction: pos.length ? 'positive' : 'negative', confidence, reason: pos.length ? 'positive_terms' : 'negative_terms', evidence: terms };
}

export type RecordedEventKind = 'cash_dividend' | 'bonus' | 'split' | 'rights' | 'spinoff';

/** A recorded event's impact by its kind (no word guessing): cash for a dividend; share-count changes alone don't change value. */
export function eventImpact(kind: RecordedEventKind, cancelled: boolean, verification: 'unverified' | 'user_verified' | 'provider_verified', reliability: NewsReliability): NewsImpact {
  const confirmed = verification !== 'unverified';
  const base = { directness: 'direct' as const, confirmed, evidence: [kind] };
  if (cancelled) return { ...base, direction: 'neutral', confidence: 'low', reason: 'cancelled' };
  const confidence: ImpactConfidence = !confirmed ? 'low' : reliability === 'official_disclosure' ? 'high' : 'medium';
  if (kind === 'cash_dividend') return { ...base, direction: 'positive', confidence, reason: 'cash_dividend' };
  if (kind === 'rights') return { ...base, direction: 'neutral', confidence, reason: 'rights_dilution' };
  if (kind === 'spinoff') return { ...base, direction: 'neutral', confidence, reason: 'spinoff_value_split' };
  return { ...base, direction: 'neutral', confidence, reason: 'no_value_change' };
}

// ---------------------------------------------------------------- items

export interface IntelStock {
  assetId: number;
  name: string;
  symbol: string | null;
  portfolioId: number;
  portfolioName: string;
  /** You hold shares now (else: watched — in a portfolio with no shares). */
  held: boolean;
  /** Today's scanner signals for the stock. */
  signals: { code: SignalCode; direction: SignalDirection }[];
}

export interface IntelEventDates {
  announcement: IsoDate | null;
  ex: IsoDate | null;
  record: IsoDate | null;
  effective: IsoDate | null;
  payment: IsoDate | null;
  subscriptionEnd: IsoDate | null;
}

export interface IntelEvent {
  source: 'action' | 'dividend';
  id: number;
  kind: RecordedEventKind;
  /** The record's own state (e.g. announced, applied, expected, received, cancelled). */
  state: string;
  cancelled: boolean;
  verification: 'unverified' | 'user_verified' | 'provider_verified';
  provenance: 'manual' | 'provider';
  /** Your reference to the source, as entered (a link only when it is one). */
  sourceReference: string | null;
  terms: { ratioNew: string | null; ratioBase: string | null; perShare: string | null; subscriptionPrice: string | null };
  dates: IntelEventDates;
}

export interface IntelItem {
  /** article-<id> | action-<id> | dividend-<id> */
  key: string;
  kind: 'article' | 'event';
  category: NewsCategory;
  eventType: EventType | null;
  /** The original headline (articles); events have none — the page names them from their kind and stock. */
  headline: string | null;
  publisher: string | null;
  /** The original link, unchanged; null when there is none. */
  url: string | null;
  publishedAt: string | null;
  retrievedAt: string | null;
  event: IntelEvent | null;
  reliability: NewsReliability;
  stocks: IntelStock[];
  impact: NewsImpact;
  /** Items telling the same story share this key (the earliest, most reliable one's). */
  storyKey: string;
  /** How many other items tell the same story. */
  similar: number;
  relevance: number;
  /** Articles from a connected news source (RSS / listing); absent for events and licensed-provider headlines. */
  article?: IntelArticleMeta;
}

/** Where a source article came from and how far it can be trusted. */
export interface IntelArticleMeta {
  /** The source's id, e.g. arabfinance_ar. */
  sourceId: string;
  language: 'ar' | 'en';
  /** publisher: the publisher's own publication time; feed_updated: the feed's update time; sitemap: the sitemap's time (Cairo clock). */
  timeKind: NewsTimeKind | null;
  integrity: NewsIntegrity;
  /** Where the link actually led (only when it differs from the original). */
  finalUrl: string | null;
  checkedAt: string | null;
  /** Listed companies the headline names (empty unless the link check passed). */
  companies: CompanyMatch[];
  /** Keys of items that look like the same story in the other language (shown as related, never merged). */
  related: string[];
}

/** Articles whose link check failed (mismatch / unverifiable) never count in matching, sentiment or analysis. */
export function usableArticle(i: Pick<IntelItem, 'article'>): boolean {
  return !i.article || i.article.integrity === 'verified_match' || i.article.integrity === 'likely_match';
}

export const ITEM_KEY = /^(article|action|dividend)-(\d{1,12})$/;

/** The date an item is filed under: publication, else the event's first known date. */
export function itemDate(i: Pick<IntelItem, 'publishedAt' | 'event'>): IsoDate | null {
  if (i.publishedAt) return i.publishedAt.slice(0, 10);
  const d = i.event?.dates;
  return d ? (d.announcement ?? d.ex ?? d.record ?? d.effective ?? d.subscriptionEnd ?? d.payment) : null;
}

/** An event date between today and 30 days ahead (the next thing that happens). */
export function upcomingDate(e: IntelEvent | null, today: IsoDate): IsoDate | null {
  if (!e || e.cancelled) return null;
  const d = e.dates;
  const until = addDays(today, 30);
  return [d.ex, d.record, d.effective, d.payment, d.subscriptionEnd].filter((x): x is IsoDate => !!x && x >= today && x <= until).sort()[0] ?? null;
}

/**
 * Relevance to you: held 30 / watched 20, + 5 per reliability step,
 * + 10 for an event date in the next 30 days, + 5 for news of the last 7 days.
 */
export function relevance(i: Pick<IntelItem, 'stocks' | 'reliability' | 'event' | 'publishedAt'>, today: IsoDate): number {
  const own = i.stocks.some((s) => s.held) ? 30 : i.stocks.length ? 20 : 0;
  const recent = i.publishedAt && i.publishedAt.slice(0, 10) >= addDays(today, -7) ? 5 : 0;
  return own + RELIABILITY_RANK[i.reliability] * 5 + (upcomingDate(i.event, today) ? 10 : 0) + recent;
}

// ---------------------------------------------------------------- duplicates

const words = (s: string) => new Set(normalizeText(s).split(' ').filter((w) => w.length >= 2));
export function headlineSimilarity(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return 0;
  let common = 0;
  for (const w of x) if (y.has(w)) common++;
  return common / (x.size + y.size - common);
}

/** Same story: headlines at least this similar (word overlap), about a shared stock, within this many days. */
export const DUPLICATE_SIMILARITY = 0.7;
export const DUPLICATE_DAYS = 3;

/**
 * Groups articles telling the same story. The representative is the most
 * reliable, then the earliest; every item keeps its own link and publisher.
 */
export function groupStories<T extends Pick<IntelItem, 'key' | 'kind' | 'headline' | 'publishedAt' | 'reliability' | 'stocks'> & { article?: IntelArticleMeta | undefined }>(items: readonly T[]): Map<string, { storyKey: string; similar: number }> {
  // A failed link check never joins a story; same-wording headlines naming no stock of yours group too
  // (similar wording is required either way — a shared company alone never merges two stories).
  const articles = items.filter((i) => i.kind === 'article' && i.headline && i.publishedAt && usableArticle(i));
  const lang = (i: T) => i.article?.language ?? null;
  const parent = new Map(articles.map((a) => [a.key, a.key]));
  const find = (k: string): string => {
    const p = parent.get(k)!;
    return p === k ? k : find(p);
  };
  // Sorted by time, each article is compared only with those within DUPLICATE_DAYS (same result as all pairs).
  const byTime = [...articles].sort((a, b) => Date.parse(a.publishedAt!) - Date.parse(b.publishedAt!));
  const wordSets = new Map(byTime.map((a) => [a.key, words(a.headline!)]));
  const sim = (x: Set<string>, y: Set<string>) => {
    if (!x.size || !y.size) return 0;
    let common = 0;
    for (const w of x) if (y.has(w)) common++;
    return common / (x.size + y.size - common);
  };
  for (let i = 0; i < byTime.length; i++) {
    const a = byTime[i]!;
    const ta = Date.parse(a.publishedAt!);
    for (let j = i + 1; j < byTime.length; j++) {
      const b = byTime[j]!;
      if ((Date.parse(b.publishedAt!) - ta) / 86_400_000 > DUPLICATE_DAYS) break;
      const shared = a.stocks.some((s) => b.stocks.some((t) => t.assetId === s.assetId)) || (!a.stocks.length && !b.stocks.length && lang(a) !== null && lang(a) === lang(b));
      if (shared && sim(wordSets.get(a.key)!, wordSets.get(b.key)!) >= DUPLICATE_SIMILARITY) parent.set(find(b.key), find(a.key));
    }
  }
  const groups = new Map<string, T[]>();
  for (const a of articles) groups.set(find(a.key), [...(groups.get(find(a.key)) ?? []), a]);
  const out = new Map<string, { storyKey: string; similar: number }>();
  for (const members of groups.values()) {
    const lead = [...members].sort((a, b) => RELIABILITY_RANK[b.reliability] - RELIABILITY_RANK[a.reliability] || a.publishedAt!.localeCompare(b.publishedAt!) || a.key.localeCompare(b.key))[0]!;
    for (const m of members) out.set(m.key, { storyKey: lead.key, similar: members.length - 1 });
  }
  for (const i of items) if (!out.has(i.key)) out.set(i.key, { storyKey: i.key, similar: 0 });
  return out;
}

/** Arabic and English reports this close in time may be one story told twice. */
export const RELATED_HOURS = 24;

/**
 * Cross-language "related" links between source articles: the other language,
 * the same set of named companies (at least one), the same event type and
 * within 24 hours. Shown as related only — the two keep their own links and
 * count separately, because wording can't be compared across languages.
 */
export function relatedAcrossLanguages<T extends Pick<IntelItem, 'key' | 'headline' | 'publishedAt' | 'eventType'> & { article?: IntelArticleMeta | undefined }>(items: readonly T[]): Map<string, string[]> {
  const xs = items.filter((i) => i.article && i.publishedAt && usableArticle(i) && i.article.companies.length);
  const sig = (i: T) => i.article!.companies.map((c) => c.symbol).sort().join(',');
  const out = new Map<string, string[]>();
  for (let i = 0; i < xs.length; i++) {
    for (let j = i + 1; j < xs.length; j++) {
      const a = xs[i]!;
      const b = xs[j]!;
      if (a.article!.language === b.article!.language || a.eventType !== b.eventType || sig(a) !== sig(b)) continue;
      if (Math.abs(Date.parse(a.publishedAt!) - Date.parse(b.publishedAt!)) > RELATED_HOURS * 3_600_000) continue;
      out.set(a.key, [...(out.get(a.key) ?? []), b.key]);
      out.set(b.key, [...(out.get(b.key) ?? []), a.key]);
    }
  }
  return out;
}

// ---------------------------------------------------------------- sentiment

export type SentimentResult = 'positive' | 'negative' | 'neutral' | 'mixed' | 'insufficient';
/** Fewer distinct stories than this: no sentiment is given. */
export const MIN_SENTIMENT_STORIES = 5;

export interface Sentiment {
  result: SentimentResult;
  /** Distinct stories with a classified tone in the window. */
  stories: number;
  positive: number;
  negative: number;
  neutral: number;
  /** Stories whose headline gave no tone (not counted). */
  unclassified: number;
  from: IsoDate;
  to: IsoDate;
  byReliability: Partial<Record<NewsReliability, number>>;
  /** The stories that weigh most: most reliable, then most relevant. */
  contributors: string[];
}

/**
 * The tone of the articles in [from, to], each story once (its lead item).
 * Positive or negative needs 60% of the stories and the other side under 20%;
 * mixed when both sides have 30% or more; otherwise neutral. News tone is not
 * market direction.
 */
export function sentiment(items: readonly IntelItem[], from: IsoDate, to: IsoDate): Sentiment {
  const leads = items.filter((i) => i.kind === 'article' && usableArticle(i) && i.storyKey === i.key && i.publishedAt && i.publishedAt.slice(0, 10) >= from && i.publishedAt.slice(0, 10) <= to);
  const toned = leads.filter((i) => i.impact.confidence !== 'insufficient');
  const count = (d: ImpactDirection) => toned.filter((i) => i.impact.direction === d).length;
  const positive = count('positive');
  const negative = count('negative');
  const neutral = count('neutral');
  const byReliability: Sentiment['byReliability'] = {};
  for (const i of toned) byReliability[i.reliability] = (byReliability[i.reliability] ?? 0) + 1;
  const n = toned.length;
  let result: SentimentResult = 'insufficient';
  if (n >= MIN_SENTIMENT_STORIES) {
    const p = positive / n;
    const q = negative / n;
    result = p >= 0.6 && q < 0.2 ? 'positive' : q >= 0.6 && p < 0.2 ? 'negative' : p >= 0.3 && q >= 0.3 ? 'mixed' : 'neutral';
  }
  const contributors = [...toned]
    .filter((i) => i.impact.direction !== 'neutral')
    .sort((a, b) => RELIABILITY_RANK[b.reliability] - RELIABILITY_RANK[a.reliability] || b.relevance - a.relevance || (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))
    .slice(0, 5)
    .map((i) => i.key);
  return { result, stories: n, positive, negative, neutral, unclassified: leads.length - n, from, to, byReliability, contributors };
}

// ---------------------------------------------------------------- the API's views

export interface MarketIntelSource {
  /** The licensed news provider's state on this server. */
  state: MarketDataState;
  providerName: string | null;
  lastRun: { status: 'ok' | 'partial' | 'failed'; finishedAt: string; detail: string | null } | null;
  /** Your stocks with a verified ticker (only those can be matched to articles). */
  trackedSymbols: number;
  /** Not connected: no approved AI provider; classification is rule-based. */
  ai: 'unavailable';
  /** News notifications are not built (they need a new notification kind). */
  notifications: 'unavailable';
  /** Connected news sources (RSS / listing), their freshness and last refresh. */
  feeds: SourceHealth[];
}

export interface SourceHealth {
  id: string;
  publisher: string;
  language: 'ar' | 'en';
  /** Feeds or pages read per refresh. */
  feeds: number;
  lastRun: { status: 'ok' | 'partial' | 'failed'; finishedAt: string; detail: string | null; counts: Record<string, number> } | null;
  /** Stored stories in the last 180 days, and the newest one's time. */
  stories: number;
  newestPublishedAt: string | null;
  /** Stories by link-check status. */
  integrity: Record<NewsIntegrity, number>;
}

export interface MarketIntelView {
  calculatedAt: string;
  asOf: IsoDate;
  source: MarketIntelSource;
  items: IntelItem[];
  /** Your stocks in active investment portfolios (held or watched). */
  stocks: IntelStock[];
}

export interface IntelExposure {
  assetId: number;
  name: string;
  symbol: string | null;
  portfolioId: number;
  portfolioName: string;
  quantity: string;
  marketValue: string;
  priced: boolean;
  weight: string | null;
}

export interface MarketIntelDetail {
  calculatedAt: string;
  item: IntelItem;
  /** Other items telling the same story, each with its own link and publisher. */
  sameStory: Pick<IntelItem, 'key' | 'headline' | 'publisher' | 'url' | 'publishedAt' | 'reliability'>[];
  /** Reports in the other language that may be the same story (related, never merged). */
  related: Pick<IntelItem, 'key' | 'headline' | 'publisher' | 'url' | 'publishedAt' | 'reliability'>[];
  /** Your own position in the related stocks (held ones only). */
  exposure: IntelExposure[];
}
