/**
 * Reads of the connected sources' stories (market_news rows of those
 * providers) and their refresh health (market_data_runs). Shared market data:
 * the app role may only read these tables; nothing of any user is involved.
 */
import type { NewsIntegrity, NewsTimeKind } from '@pfm/shared';
import type { Queryable } from '../db/client';

export interface SourceNewsRow {
  id: number;
  provider: string;
  headline: string;
  sourceName: string | null;
  url: string;
  publishedAt: string;
  retrievedAt: string;
  symbols: string[];
  language: 'ar' | 'en' | null;
  timeKind: NewsTimeKind | null;
  integrity: NewsIntegrity | null;
  finalUrl: string | null;
  checkedAt: string | null;
}

const COLS = 'id, provider, headline, source_name, url, published_at, retrieved_at, symbols, language, time_kind, integrity, final_url, checked_at';
type Raw = { id: number; provider: string; headline: string; source_name: string | null; url: string; published_at: Date; retrieved_at: Date; symbols: string[]; language: 'ar' | 'en' | null; time_kind: NewsTimeKind | null; integrity: NewsIntegrity | null; final_url: string | null; checked_at: Date | null };
const map = (r: Raw): SourceNewsRow => ({
  id: r.id,
  provider: r.provider,
  headline: r.headline,
  sourceName: r.source_name,
  url: r.url,
  publishedAt: r.published_at.toISOString(),
  retrievedAt: r.retrieved_at.toISOString(),
  symbols: r.symbols,
  language: r.language,
  timeKind: r.time_kind,
  integrity: r.integrity,
  finalUrl: r.final_url,
  checkedAt: r.checked_at?.toISOString() ?? null,
});

/**
 * The headline normalized as `normalizeText` does for the words a search uses
 * (case, diacritics and tatweel removed, أ/إ/آ → ا, ة → ه, ى → ي). Punctuation is
 * left: a search word never contains it, so it can't change a substring test.
 */
const NORM_HEADLINE = `translate(lower(regexp_replace(headline, '[\\u064B-\\u0652\\u0640]', '', 'g')), 'أإآةى', 'اااهي')`;

/** At most this many stories found by a search, beyond the newest ones. */
export const SEARCH_LIMIT = 500;

/**
 * The newest stories of these sources since `from`, plus (beyond that cap)
 * every story naming one of `symbols`, plus, for a search, the stories whose
 * headline holds every search word or that name a company the search names,
 * plus the stories asked for by id (an opened story older than the newest ones).
 */
export async function sourceNews(
  q: Queryable,
  providers: readonly string[],
  f: { from: string; limit: number; symbols: readonly string[]; search?: { terms: readonly string[]; symbols: readonly string[] }; ids?: readonly number[] },
): Promise<SourceNewsRow[]> {
  if (!providers.length) return [];
  const terms = f.search?.terms ?? [];
  const { rows } = await q.query<Raw>(
    `(SELECT ${COLS} FROM market_news WHERE provider = ANY($1::text[]) AND published_at >= $2::date ORDER BY published_at DESC, id DESC LIMIT $3)
     UNION
     (SELECT ${COLS} FROM market_news WHERE provider = ANY($1::text[]) AND published_at >= $2::date AND symbols && $4::text[] ORDER BY published_at DESC LIMIT 300)
     UNION
     (SELECT ${COLS} FROM market_news WHERE provider = ANY($1::text[]) AND published_at >= $2::date AND cardinality($5::text[]) > 0
        AND ((SELECT bool_and(strpos(${NORM_HEADLINE}, w) > 0) FROM unnest($5::text[]) AS w) OR symbols && $6::text[])
        ORDER BY published_at DESC, id DESC LIMIT ${SEARCH_LIMIT})
     UNION
     (SELECT ${COLS} FROM market_news WHERE provider = ANY($1::text[]) AND id = ANY($7::int[]))
     ORDER BY published_at DESC, id DESC`,
    [[...providers], f.from, f.limit, [...f.symbols], [...terms], [...(f.search?.symbols ?? [])], [...(f.ids ?? [])]],
  );
  return rows.map(map);
}

export async function sourceNewsById(q: Queryable, providers: readonly string[], id: number): Promise<SourceNewsRow | null> {
  if (!providers.length) return null;
  const { rows } = await q.query<Raw>(`SELECT ${COLS} FROM market_news WHERE provider = ANY($1::text[]) AND id = $2`, [[...providers], id]);
  return rows[0] ? map(rows[0]) : null;
}

export interface SourceStats {
  provider: string;
  stories: number;
  newest: string | null;
  integrity: Record<string, number>;
  lastRun: { status: 'ok' | 'partial' | 'failed'; finishedAt: string; detail: string | null; counts: Record<string, number> } | null;
}

export async function sourceStats(q: Queryable, providers: readonly string[], from: string): Promise<SourceStats[]> {
  if (!providers.length) return [];
  const [counts, runs] = await Promise.all([
    q.query<{ provider: string; integrity: string | null; n: number; newest: Date | null }>(
      `SELECT provider, integrity, count(*)::int AS n, max(published_at) AS newest FROM market_news WHERE provider = ANY($1::text[]) AND published_at >= $2::date GROUP BY provider, integrity`,
      [[...providers], from],
    ),
    q.query<{ provider: string; status: 'ok' | 'partial' | 'failed'; finished_at: Date; detail: string | null; counts: Record<string, number> }>(
      `SELECT DISTINCT ON (provider) provider, status, finished_at, detail, counts FROM market_data_runs WHERE provider = ANY($1::text[]) AND kind = 'news' ORDER BY provider, finished_at DESC`,
      [[...providers]],
    ),
  ]);
  return providers.map((p) => {
    const cs = counts.rows.filter((r) => r.provider === p);
    const newest = cs.map((r) => r.newest).filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0];
    const run = runs.rows.find((r) => r.provider === p);
    return {
      provider: p,
      stories: cs.reduce((a, r) => a + r.n, 0),
      newest: newest?.toISOString() ?? null,
      integrity: Object.fromEntries(cs.map((r) => [r.integrity ?? 'unchecked', r.n])),
      lastRun: run ? { status: run.status, finishedAt: run.finished_at.toISOString(), detail: run.detail, counts: run.counts } : null,
    };
  });
}
