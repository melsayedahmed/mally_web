/**
 * Refresh of the connected news sources (independent of the stock-price
 * provider). Per source:
 *
 * 1. Read its feeds / listing pages (polite-http: timeouts, per-host gap,
 *    retries with backoff). A feed that fails is recorded; the others go on.
 * 2. Keep each article once (canonical link, then the feed's id); drop items
 *    without a headline, a link on the source's own site, or a usable time —
 *    a time is never invented (Al Mal items wait for their page's own time).
 * 3. Check new links (newest first, at most `maxChecksPerSource` a run): the
 *    destination page's title against the feed headline → verified_match /
 *    likely_match / mismatch / unverifiable. Links still unchecked are stored
 *    as unverifiable with no checked_at and checked on a later run; an
 *    unverifiable check of a story from the last 7 days is retried after an hour.
 * 4. Companies are matched only for verified/likely stories.
 * 5. Store: new rows with the original headline, link, publisher, time, time
 *    kind, language, retrieval time; a re-check updates only its own columns.
 *    Stories older than 180 days are removed.
 * 6. One market_data_runs row per source (kind 'news') with the counts and the
 *    failed feeds.
 *
 * Writes only market_news and market_data_runs. Never touches user data or XP.
 */
import { type NewsIntegrity, integrityVerdict, matchCompanies, parseFeedDate, wallTimeToUtc } from '@pfm/shared';
import type { Database } from '../db/client';
import { canonicalUrl } from './news';
import { type NewsSource, type ParsedItem, parseAlmalList, parseAlmalSitemap, parseHead, parseNewsSitemap, parseRss } from './news-sources';
import { type PoliteHttp, safeSourceUrl } from './polite-http';
import { logRun } from './refresh';

export const SOURCE_NEWS_KEEP_DAYS = 180;
export const DEFAULT_CHECKS_PER_SOURCE = 40;
const RECHECK_AFTER_MS = 3_600_000;
const RECHECK_WITHIN_DAYS = 7;
const SITEMAP_MIN_AGE_MS = 30 * 60_000;

export interface SourceRunOutcome {
  source: string;
  status: 'ok' | 'partial' | 'failed';
  counts: Record<string, number>;
  failedFeeds: string[];
}

export interface SourceRefreshOutcome {
  skipped?: 'running' | 'none';
  sources: SourceRunOutcome[];
}

interface Candidate {
  url: string;
  headline: string;
  guid: string | null;
  publishedAt: string | null;
  timeKind: ParsedItem['timeKind'];
}

/** Per process: the Al Mal sitemap's validators and parsed times, so it is re-read only when needed and changed. */
const sitemapCache = new Map<string, { etag: string | null; lastModified: string | null; times: Map<string, string>; fetchedAt: number }>();
export function resetNewsCaches() {
  sitemapCache.clear();
}

let running = false;

/** One refresh of the given sources. A second call while one runs returns { skipped: 'running' }. */
export async function refreshSourceNews(db: Database, sources: readonly NewsSource[], http: PoliteHttp, opts: { maxChecksPerSource?: number; now?: () => Date; sitemapMinAgeMs?: number } = {}): Promise<SourceRefreshOutcome> {
  if (!sources.length) return { skipped: 'none', sources: [] };
  if (running) return { skipped: 'running', sources: [] };
  running = true;
  try {
    // Sources on the same host run one after another; different hosts in parallel (the per-host gap holds either way).
    const groups = new Map<string, NewsSource[]>();
    for (const s of sources) groups.set(s.hosts[0]!, [...(groups.get(s.hosts[0]!) ?? []), s]);
    const results = await Promise.all(
      [...groups.values()].map(async (group) => {
        const out: SourceRunOutcome[] = [];
        for (const s of group) out.push(await refreshOne(db, s, http, opts.maxChecksPerSource ?? DEFAULT_CHECKS_PER_SOURCE, opts.now ?? (() => new Date()), opts.sitemapMinAgeMs ?? SITEMAP_MIN_AGE_MS));
        return out;
      }),
    );
    const order = new Map(sources.map((s, i) => [s.id, i]));
    return { sources: results.flat().sort((a, b) => order.get(a.source)! - order.get(b.source)!) };
  } finally {
    running = false;
  }
}

async function refreshOne(db: Database, s: NewsSource, http: PoliteHttp, maxChecks: number, now: () => Date, sitemapMinAgeMs: number): Promise<SourceRunOutcome> {
  const started = now();
  const c: Record<string, number> = { feeds: s.feeds.length, feedsOk: 0, feedsFailed: 0, retries: 0, items: 0, unique: 0, offsite: 0, noTime: 0, old: 0, duplicates: 0, new: 0, checked: 0, deferred: 0, verified_match: 0, likely_match: 0, mismatch: 0, unverifiable: 0, sitemapFetched: 0, sitemapNotModified: 0 };
  const failedFeeds: string[] = [];
  const byUrl = new Map<string, Candidate>();
  const guids = new Set<string>();
  try {
    // 1–2. Feeds → unique candidates.
    for (const f of s.feeds) {
      const accept = f.kind === 'rss' ? 'application/rss+xml, application/xml, text/xml' : f.kind === 'news_sitemap' ? 'application/xml, text/xml' : 'text/html';
      const r = await http.get(f.url, { hosts: s.hosts, accept, maxBytes: 3_000_000 });
      c.retries! += r.attempts - 1;
      let parsed: ParsedItem[] = [];
      if (r.ok && r.body !== null) {
        try {
          parsed = f.kind === 'rss' ? parseRss(r.body) : f.kind === 'news_sitemap' ? parseNewsSitemap(r.body, s.language) : parseAlmalList(r.body, new URL(r.finalUrl).origin);
        } catch (err) {
          failedFeeds.push(`${f.label}: ${(err as Error).message.slice(0, 60)}`);
          c.feedsFailed!++;
          continue;
        }
        c.feedsOk!++;
      } else {
        failedFeeds.push(`${f.label}: ${r.error ?? `HTTP ${r.status}`}${r.attempts > 1 ? ` after ${r.attempts} tries` : ''}`);
        c.feedsFailed!++;
        continue;
      }
      for (const p of parsed) {
        c.items!++;
        const url = canonicalUrl(p.link);
        if (!url || !safeSourceUrl(url, s.hosts)) {
          c.offsite!++;
          continue;
        }
        if (byUrl.has(url) || (p.guid && guids.has(p.guid))) continue;
        if (p.guid) guids.add(p.guid);
        const publishedAt = p.time ? parseFeedDate(p.time) : null;
        byUrl.set(url, { url, headline: p.headline.slice(0, 500), guid: p.guid, publishedAt, timeKind: publishedAt ? p.timeKind : null });
      }
    }
    c.unique = byUrl.size;

    // Existing rows: what is new, and what needs a (re)check.
    const urls = [...byUrl.keys()];
    const { rows: existing } = urls.length
      ? await db.query<{ url: string; integrity: NewsIntegrity | null; checked_at: Date | null; published_at: Date }>('SELECT url, integrity, checked_at, published_at FROM market_news WHERE provider = $1 AND url = ANY($2::text[])', [s.id, urls])
      : { rows: [] };
    const known = new Map(existing.map((e) => [e.url, e]));
    // The same story listed again under another link (a site redesign, a re-slugged article): the same headline from
    // this source within a day of a stored one is not stored twice.
    const unknown = [...byUrl.values()].filter((x) => !known.has(x.url) && x.publishedAt);
    const { rows: relisted } = unknown.length
      ? await db.query<{ i: number }>(
          `SELECT c.i FROM unnest($2::text[], $3::timestamptz[]) WITH ORDINALITY AS c(headline, at, i)
            WHERE EXISTS (SELECT 1 FROM market_news n WHERE n.provider = $1 AND n.headline = c.headline AND abs(extract(epoch FROM n.published_at - c.at)) < 86400)`,
          [s.id, unknown.map((x) => x.headline), unknown.map((x) => x.publishedAt)],
        )
      : { rows: [] };
    const duplicates = new Set(relisted.map((r) => unknown[Number(r.i) - 1]!.url));
    c.duplicates = duplicates.size;
    const cutoff = started.getTime() - SOURCE_NEWS_KEEP_DAYS * 86_400_000;
    const fresh: Candidate[] = [];
    const recheck: Candidate[] = [];
    for (const cand of byUrl.values()) {
      const k = known.get(cand.url);
      if (duplicates.has(cand.url)) continue;
      if (!k) {
        if (cand.publishedAt && Date.parse(cand.publishedAt) < cutoff) {
          c.old!++;
          continue;
        }
        fresh.push(cand);
      } else if (k.integrity === 'unverifiable' && (!k.checked_at || (started.getTime() - k.checked_at.getTime() > RECHECK_AFTER_MS && started.getTime() - k.published_at.getTime() < RECHECK_WITHIN_DAYS * 86_400_000))) {
        recheck.push({ ...cand, publishedAt: k.published_at.toISOString() });
      }
    }
    const newestFirst = (a: Candidate, b: Candidate) => (b.publishedAt ?? '9999').localeCompare(a.publishedAt ?? '9999');
    const queue = [...fresh.sort(newestFirst), ...recheck.sort(newestFirst)];
    const toCheck = new Set(queue.slice(0, maxChecks).map((q) => q.url));

    // 3. Link checks (and Al Mal's publication time from the page itself).
    for (const cand of queue) {
      const isNew = !known.has(cand.url);
      let integrity: NewsIntegrity = 'unverifiable';
      let finalUrl: string | null = null;
      let checkedAt: Date | null = null;
      let publishedAt = cand.publishedAt;
      let timeKind = cand.timeKind;
      if (toCheck.has(cand.url)) {
        const r = await http.get(cand.url, { hosts: s.hosts, accept: 'text/html', maxBytes: 262_144, headOnly: true });
        c.retries! += r.attempts - 1;
        c.checked!++;
        checkedAt = now();
        const head = r.ok && r.body ? parseHead(r.body) : { ogTitle: null, title: null, publishedTime: null };
        // Slugs may come percent-encoded (the sitemap) or not (a redirect): compared decoded.
        const idOf = (u: string) => {
          const id = s.articleId ? (u.match(s.articleId)?.[1] ?? null) : null;
          if (id === null) return null;
          try {
            return decodeURIComponent(id);
          } catch {
            return id;
          }
        };
        const a = idOf(cand.url);
        const b = r.ok ? idOf(r.finalUrl) : null;
        const verdict = integrityVerdict(cand.headline, { reached: r.ok && r.status === 200, onSourceSite: r.error !== 'offsite_redirect' && r.error !== 'bad_url', idChanged: !!a && !!b && a !== b, ogTitle: head.ogTitle, title: head.title }, s.publisherWords);
        integrity = verdict.status;
        if (r.ok && canonicalUrl(r.finalUrl) !== cand.url) finalUrl = r.finalUrl.slice(0, 2000);
        if (!publishedAt && head.publishedTime) {
          publishedAt = parseFeedDate(head.publishedTime);
          if (publishedAt) timeKind = 'publisher';
        }
      } else if (isNew) {
        c.deferred!++;
      }
      if (!publishedAt && s.sitemap && isNew && toCheck.has(cand.url) && cand.guid) {
        const t = (await sitemapTimes(s, http, c, cand.guid, sitemapMinAgeMs)).get(cand.guid);
        if (t) {
          publishedAt = wallTimeToUtc(t);
          if (publishedAt) timeKind = 'sitemap';
        }
      }
      if (!publishedAt) {
        // No time from the feed, the page or the sitemap: not stored (never dated by guess); tried again next run.
        c.noTime!++;
        continue;
      }
      if (Date.parse(publishedAt) > started.getTime() + 86_400_000) {
        c.noTime!++;
        continue;
      }
      const usable = integrity === 'verified_match' || integrity === 'likely_match';
      const symbols = usable ? matchCompanies(cand.headline).map((m) => m.symbol).slice(0, 50) : [];
      if (checkedAt) c[integrity] = (c[integrity] ?? 0) + 1;
      if (isNew) {
        c.new!++;
        await db.query(
          `INSERT INTO market_news (provider, url, headline, source_name, published_at, symbols, retrieved_at, language, time_kind, integrity, final_url, checked_at)
           VALUES ($1, $2, $3, $4, $5, $6::text[], $7, $8, $9, $10, $11, $12)
           ON CONFLICT (provider, url) DO NOTHING`,
          [s.id, cand.url, cand.headline, s.publisher, publishedAt, symbols, started.toISOString(), s.language, timeKind, integrity, finalUrl, checkedAt?.toISOString() ?? null],
        );
      } else if (checkedAt) {
        // A re-check changes only the check's own columns; the headline, link, times and publisher stay as first stored.
        await db.query('UPDATE market_news SET integrity = $3, final_url = $4, checked_at = $5, symbols = $6::text[] WHERE provider = $1 AND url = $2', [s.id, cand.url, integrity, finalUrl, checkedAt.toISOString(), symbols]);
      }
    }
    await db.query(`DELETE FROM market_news WHERE provider = $1 AND published_at < now() - make_interval(days => $2)`, [s.id, SOURCE_NEWS_KEEP_DAYS]);
    const status: SourceRunOutcome['status'] = c.feedsOk === 0 ? 'failed' : c.feedsFailed ? 'partial' : 'ok';
    c.ms = now().getTime() - started.getTime();
    await logRun(db, s.id, 'news', status, started, failedFeeds.length ? failedFeeds.join(' · ').slice(0, 500) : null, c);
    return { source: s.id, status, counts: c, failedFeeds };
  } catch (err) {
    c.ms = now().getTime() - started.getTime();
    const detail = `unexpected: ${(err as Error).message?.slice(0, 200) ?? 'error'}`;
    await logRun(db, s.id, 'news', 'failed', started, detail, c).catch(() => undefined);
    return { source: s.id, status: 'failed', counts: c, failedFeeds: [...failedFeeds, detail] };
  }
}

/** The sitemap's times, re-read at most every 30 min (conditional request) and only when an id is missing. */
async function sitemapTimes(s: NewsSource, http: PoliteHttp, c: Record<string, number>, wanted: string, minAgeMs: number): Promise<Map<string, string>> {
  const cached = sitemapCache.get(s.id);
  if (cached && (cached.times.has(wanted) || Date.now() - cached.fetchedAt < minAgeMs)) return cached.times;
  const r = await http.get(s.sitemap!, { hosts: s.hosts, accept: 'application/xml, text/xml', maxBytes: 6_000_000, ifNoneMatch: cached?.etag ?? null, ifModifiedSince: cached?.lastModified ?? null });
  c.retries! += r.attempts - 1;
  if (r.notModified && cached) {
    c.sitemapNotModified!++;
    cached.fetchedAt = Date.now();
    return cached.times;
  }
  if (!r.ok || !r.body) return cached?.times ?? new Map();
  c.sitemapFetched!++;
  const times = parseAlmalSitemap(r.body);
  sitemapCache.set(s.id, { etag: r.etag, lastModified: r.lastModified, times, fetchedAt: Date.now() });
  return times;
}
