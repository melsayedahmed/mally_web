/**
 * News search ("company, ticker or headline"), one definition for the page and
 * the API so both agree on what a query finds.
 *
 * A query is normalized like headlines (case, Arabic hamza/taa marbuta/alif
 * maqsura, diacritics and tatweel, punctuation) and split into words. A story
 * matches when:
 * - every query word appears in its text (headline, or a recorded event's
 *   title, plus the names and tickers of its linked stocks and companies), so a
 *   full or partial headline in either language finds it; or
 * - the query names a listed company (its ticker, reference English name or an
 *   Arabic/English alias, whole or in part) and the story is assigned to that
 *   company. Only usable stories are ever assigned companies, so an unchecked,
 *   mismatched or unverifiable story is found by its own words only, never by a
 *   company it might be about.
 */
import { EGX_ALIASES } from './egx-aliases';
import { EGX_COMPANIES } from './egx-companies.data';
import { normalizeText } from './market-intel';

/** Longest query considered (characters); longer input is cut, never rejected. */
export const NEWS_SEARCH_MAX = 120;
/** A company name or alias is searched in part only from this many characters (tickers: 2). */
const MIN_NAME_PART = 3;

export interface NewsQuery {
  /** The normalized words; empty means "no search". */
  terms: string[];
  /** Listed companies the query names (sorted tickers). */
  symbols: string[];
}

let companyForms: { symbol: string; ticker: string; names: string[] }[] | null = null;
function forms() {
  if (companyForms) return companyForms;
  companyForms = EGX_COMPANIES.map(([symbol, nameEn]) => {
    const a = EGX_ALIASES[symbol];
    const names = [nameEn, ...(a?.en ?? []), ...(a?.ar ?? [])].map(normalizeText).filter(Boolean);
    return { symbol, ticker: symbol.toLowerCase(), names: [...new Set(names)] };
  });
  return companyForms;
}

/** The listed companies a query names: a ticker it starts, or a name/alias containing it. */
export function searchCompanySymbols(query: string): string[] {
  const n = normalizeText(query.slice(0, NEWS_SEARCH_MAX));
  if (n.length < 2) return [];
  const out = new Set<string>();
  for (const c of forms()) {
    if (!n.includes(' ') && c.ticker.startsWith(n)) out.add(c.symbol);
    else if (n.length >= MIN_NAME_PART && c.names.some((name) => name.includes(n))) out.add(c.symbol);
  }
  return [...out].sort();
}

export function parseNewsQuery(query: string | null | undefined): NewsQuery {
  const raw = (query ?? '').slice(0, NEWS_SEARCH_MAX);
  const terms = [...new Set(normalizeText(raw).split(' ').filter(Boolean))];
  return { terms, symbols: terms.length ? searchCompanySymbols(raw) : [] };
}

export interface NewsSearchable {
  /** The headline, or a recorded event's title. */
  text: string;
  /** Companies assigned to a usable story (empty otherwise). */
  companies: readonly { symbol: string; name: string }[];
  /** Your stocks linked to the item. */
  stocks: readonly { name: string; symbol: string | null }[];
}

export function matchesNewsQuery(item: NewsSearchable, query: NewsQuery): boolean {
  if (!query.terms.length) return true;
  if (query.symbols.length && item.companies.some((c) => query.symbols.includes(c.symbol))) return true;
  const hay = normalizeText([item.text, ...item.companies.flatMap((c) => [c.symbol, c.name]), ...item.stocks.flatMap((s) => [s.name, s.symbol ?? ''])].join(' '));
  return query.terms.every((w) => hay.includes(w));
}
