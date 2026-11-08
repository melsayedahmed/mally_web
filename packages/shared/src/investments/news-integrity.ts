/**
 * Does a feed's link lead to the article its headline describes?
 *
 * The destination page's own title (og:title, else <title>) is compared with
 * the feed headline, in both directions (feed words found in the title, and
 * title words found in the headline), after removing the publisher's name and
 * very common words. A rewritten title of the same story still shares its
 * distinctive words; an unrelated page (an article id reused for another
 * story) shares almost none. The feed headline and link are never replaced:
 * the verdict is stored beside them.
 *
 * - verified_match: score ≥ 0.6
 * - likely_match:   score ≥ 0.3
 * - mismatch:       a usable title (3+ distinctive words) scoring below 0.15
 *                   (practically no shared word: another article), or a
 *                   redirect to another article id
 * - unverifiable:   no reachable page, no usable title, a link outside the
 *                   source's own site, or a score from 0.15 to 0.3 (Arabic
 *                   plurals and rewrites can share few words with the same
 *                   story, so a low score alone doesn't prove another one)
 * Only the first two count for company matching, sentiment and analysis.
 */
import { normalizeText } from './market-intel';

export const NEWS_INTEGRITY = ['verified_match', 'likely_match', 'mismatch', 'unverifiable'] as const;
export type NewsIntegrity = (typeof NEWS_INTEGRITY)[number];

/** Statuses whose stories may be used for matching, sentiment, scanner and risk context. */
export const USABLE_INTEGRITY: ReadonlySet<NewsIntegrity> = new Set(['verified_match', 'likely_match']);
export const isUsableIntegrity = (s: NewsIntegrity | null | undefined): boolean => s === null || s === undefined || USABLE_INTEGRITY.has(s);

const STOP = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'to', 'for', 'and', 'with', 'by', 'at', 'from', 'as', 'its', 'is', 'are', 'after', 'over', 'into', 'news', 'egypt', 's',
  'في', 'من', 'علي', 'الي', 'عن', 'مع', 'بعد', 'خلال', 'او', 'و', 'ان', 'التي', 'الذي', 'هذا', 'هذه', 'مصر', 'اليوم',
]);

function distinctive(s: string, drop: ReadonlySet<string>): Set<string> {
  return new Set(normalizeText(s).split(' ').filter((w) => w.length > 1 && !STOP.has(w) && !drop.has(w)));
}

/** 0–1: the better of the two directions of word containment. */
export function titleScore(feedHeadline: string, destTitle: string, publisherWords: readonly string[] = []): number {
  const drop = new Set(publisherWords.flatMap((p) => normalizeText(p).split(' ')).filter(Boolean));
  const a = distinctive(feedHeadline, drop);
  const b = distinctive(destTitle, drop);
  if (!a.size || !b.size) return 0;
  let common = 0;
  for (const w of a) if (b.has(w)) common++;
  return Math.max(common / a.size, common / b.size);
}

export const MISMATCH_BELOW = 0.15;

export interface DestinationCheck {
  /** False when the request failed, timed out, or ended without a 200 page. */
  reached: boolean;
  /** The link (and every redirect) stayed on the source's own site. */
  onSourceSite: boolean;
  /** The final page's article id differs from the feed link's (only when both have one). */
  idChanged: boolean;
  ogTitle: string | null;
  title: string | null;
}

export function integrityVerdict(feedHeadline: string, d: DestinationCheck, publisherWords: readonly string[] = []): { status: NewsIntegrity; score: number | null } {
  if (!d.reached || !d.onSourceSite) return { status: 'unverifiable', score: null };
  const titles = [d.ogTitle, d.title].filter((t): t is string => !!t && t.trim().length > 0);
  if (!titles.length) return { status: 'unverifiable', score: null };
  const score = Math.max(...titles.map((t) => titleScore(feedHeadline, t, publisherWords)));
  if (d.idChanged) return { status: 'mismatch', score };
  if (score >= 0.6) return { status: 'verified_match', score };
  if (score >= 0.3) return { status: 'likely_match', score };
  const drop = new Set(publisherWords.flatMap((p) => normalizeText(p).split(' ')).filter(Boolean));
  const usable = titles.some((t) => distinctive(t, drop).size >= 3);
  return usable && score < MISMATCH_BELOW ? { status: 'mismatch', score } : { status: 'unverifiable', score };
}
