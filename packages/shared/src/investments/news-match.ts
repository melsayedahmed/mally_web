/**
 * EGX company matching for news headlines (deterministic, explained).
 *
 * A headline names a company through:
 * - its ticker in capitals (not a stop word such as MENA or EAST);
 * - its reference-list English name (legal suffixes dropped; a name made only
 *   of generic words such as "Arab Investment" is never used);
 * - a hand-kept alias (Arabic or English), with Arabic attached prefixes
 *   (و ف ب ل ك, and لل for names starting with ال; و also before a Latin name).
 * A name that points at two or more companies is ambiguous and matches none.
 * A sports headline matches no company (clubs carry company names). Every
 * match carries the words that produced it, so the page can show its evidence.
 */
import { EGX_ALIASES, SPORTS_TERMS, TICKER_STOP_WORDS } from './egx-aliases';
import { EGX_COMPANIES } from './egx-companies.data';
import { normalizeText } from './market-intel';

export type MatchVia = 'ticker' | 'name' | 'alias';
export interface CompanyMatch {
  symbol: string;
  /** The reference list's English name. */
  name: string;
  via: MatchVia;
  /** The text that matched (ticker, name or alias as written in the list). */
  evidence: string;
}

const GENERIC = new Set(['company', 'co', 'for', 'and', 'the', 'of', 'sae', 'plc', 'egypt', 'egyptian', 'misr', 'holding', 'holdings', 'group', 'investment', 'investments', 'development', 'al', 'el', 'in', 'egp', 'us', 'dollars', 'international', 'national', 'arab', 'arabian', 'bank', 'housing', 'industries', 'industrial', 'real', 'estate', 'financial', 'services', 'trading', 'new', 'general']);
const AR_PREFIXES = ['', 'و', 'ب', 'ل', 'ف', 'ك', 'وب', 'ول'];

interface Entry { symbol: string; alias: string; norm: string; lang: 'ar' | 'en'; via: 'name' | 'alias' }
interface Matcher { forms: { symbol: string; alias: string; via: 'name' | 'alias'; form: string }[]; names: Map<string, string>; ambiguous: Map<string, string[]>; byNorm: Map<string, Set<string>> }

let built: Matcher | null = null;

function cleanName(name: string): string {
  return normalizeText(name.replace(/\s-\s?in (egp|us dollars)$/i, '').replace(/\b(s\.?a\.?e\.?|plc|company|co\.)(?=\s|$)/gi, ' '));
}

function matcher(): Matcher {
  if (built) return built;
  const names = new Map(EGX_COMPANIES.map(([s, n]) => [s, n] as const));
  const entries: Entry[] = [];
  for (const [symbol, name] of EGX_COMPANIES) {
    const parts = [name.replace(/\(.*?\)/g, ' '), ...[...name.matchAll(/\(([^)]+)\)/g)].map((m) => m[1]!)];
    for (const p of parts) {
      const norm = cleanName(p);
      const words = norm.split(' ').filter(Boolean);
      const distinctive = words.filter((w) => !GENERIC.has(w) && w.length > 1);
      const acronym = /^[A-Z]{3,}$/.test(p.trim()) && !TICKER_STOP_WORDS.has(p.trim());
      if (distinctive.length && norm.length >= 6 && (words.length >= 2 || acronym)) entries.push({ symbol, alias: p.trim(), norm, lang: 'en', via: 'name' });
    }
  }
  for (const [symbol, a] of Object.entries(EGX_ALIASES)) {
    if (!names.has(symbol)) continue; // an alias for a company not in the reference list is not used
    for (const x of a.en ?? []) entries.push({ symbol, alias: x, norm: normalizeText(x), lang: 'en', via: 'alias' });
    for (const x of a.ar ?? []) entries.push({ symbol, alias: x, norm: normalizeText(x), lang: 'ar', via: 'alias' });
  }
  const byNorm = new Map<string, Set<string>>();
  for (const e of entries) (byNorm.get(e.norm) ?? byNorm.set(e.norm, new Set()).get(e.norm)!).add(e.symbol);
  const ambiguous = new Map([...byNorm.entries()].filter(([, s]) => s.size > 1).map(([k, s]) => [k, [...s].sort()]));
  const forms: Matcher['forms'] = [];
  for (const e of entries) {
    if (ambiguous.has(e.norm) || !e.norm) continue;
    // A Latin name inside an Arabic headline can carry the attached "و" ("ماستركارد وEBank").
    const variants = e.lang === 'ar' ? [...AR_PREFIXES.map((p) => p + e.norm), ...(e.norm.startsWith('ال') ? ['لل', 'ولل', 'بال', 'وال', 'فال'].map((p) => p + e.norm.slice(2)) : [])] : [e.norm, `و${e.norm}`];
    for (const v of new Set(variants)) forms.push({ symbol: e.symbol, alias: e.alias, via: e.via, form: ` ${v} ` });
  }
  built = { forms, names, ambiguous, byNorm };
  return built;
}

const padded = (s: string) => ` ${normalizeText(s)} `;

/** True for a sports headline (its company-like names are clubs). */
export function isSportsHeadline(headline: string): boolean {
  const p = padded(headline);
  return SPORTS_TERMS.some((t) => p.includes(` ${t} `));
}

/** The listed companies a headline names, each once, with the evidence of the strongest match (ticker > alias > name). */
export function matchCompanies(headline: string): CompanyMatch[] {
  if (!headline || isSportsHeadline(headline)) return [];
  const m = matcher();
  const p = padded(headline);
  const found = new Map<string, CompanyMatch>();
  const rank: Record<MatchVia, number> = { ticker: 3, alias: 2, name: 1 };
  const add = (c: CompanyMatch) => {
    const prev = found.get(c.symbol);
    if (!prev || rank[c.via] > rank[prev.via]) found.set(c.symbol, c);
  };
  for (const f of m.forms) if (p.includes(f.form)) add({ symbol: f.symbol, name: m.names.get(f.symbol)!, via: f.via, evidence: f.alias });
  for (const t of headline.match(/\b[A-Z][A-Z0-9]{2,5}\b/g) ?? []) if (m.names.has(t) && !TICKER_STOP_WORDS.has(t)) add({ symbol: t, name: m.names.get(t)!, via: 'ticker', evidence: t });
  return [...found.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}

export type TickerResolution = { symbol: string; via: 'symbol' | 'name' } | { symbol: null; reason: 'ambiguous' | 'unknown'; candidates: string[] };

/**
 * The listed ticker of one of your stocks: its own symbol when the reference
 * list has it, else its name when that names exactly one company (a name that
 * fits several — "اوراسكم" — stays unmatched).
 */
export function resolveTicker(asset: { symbol: string | null; name: string }): TickerResolution {
  const m = matcher();
  if (asset.symbol && m.names.has(asset.symbol.toUpperCase())) return { symbol: asset.symbol.toUpperCase(), via: 'symbol' };
  const n = normalizeText(asset.name);
  if (!n) return { symbol: null, reason: 'unknown', candidates: [] };
  const exact = m.byNorm.get(n);
  const prefix = new Set<string>();
  for (const [norm, syms] of m.byNorm) if (norm.startsWith(`${n} `)) for (const s of syms) prefix.add(s);
  const candidates = [...new Set([...(exact ?? []), ...(exact ? [] : prefix)])].sort();
  if (candidates.length === 1) return { symbol: candidates[0]!, via: 'name' };
  return { symbol: null, reason: candidates.length ? 'ambiguous' : 'unknown', candidates };
}

/** The reference list's English name of a ticker (null when it isn't listed). */
export function companyName(symbol: string): string | null {
  return matcher().names.get(symbol) ?? null;
}

/** Names that fit several companies and therefore match none (for the page and tests). */
export function ambiguousNames(): ReadonlyMap<string, string[]> {
  return matcher().ambiguous;
}
