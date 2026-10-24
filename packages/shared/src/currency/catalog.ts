/**
 * Currency catalog: every code of ISO 4217 list one (from the maintained
 * `currency-codes` package — code, numeric code, minor digits, English name),
 * with Arabic and English display names and symbols from the platform's
 * Unicode CLDR data (Intl.DisplayNames / Intl.NumberFormat; the English name
 * of the ISO list when a platform has none).
 *
 * Kinds, as ISO 4217 marks them: circulating currencies; funds (IsFund in the
 * ISO list); precious metals; special codes (units of account, testing, "no
 * currency"). Historical codes are not in list one and are not offered.
 *
 * An account's ledger currency (`ledger`) must be a circulating currency with
 * two minor digits: the ledger stores every amount with exactly two decimals,
 * so a currency with none (JPY) or three (KWD) cannot be kept exactly. Such
 * currencies are still listed (and searchable) with the reason.
 */
import { publishDate, data as iso } from 'currency-codes';

export type CurrencyKind = 'current' | 'fund' | 'metal' | 'special';
export type AppLanguage = 'ar' | 'en';

/** ISO 4217 list one, IsFund="true". */
const FUNDS = new Set(['BOV', 'CHE', 'CHW', 'CLF', 'COU', 'MXV', 'USN', 'UYI', 'UYW']);
const METALS = new Set(['XAG', 'XAU', 'XPD', 'XPT']);
/** Units of account, bond-market units, testing and "no currency". */
const SPECIAL = new Set(['XBA', 'XBB', 'XBC', 'XBD', 'XDR', 'XSU', 'XTS', 'XUA', 'XXX']);

export const DEFAULT_CURRENCY = 'EGP';
export const CURRENCY_LIST_DATE: string = publishDate;

export interface CurrencyInfo {
  code: string;
  numeric: string;
  /** ISO minor units (decimal digits). */
  digits: number;
  kind: CurrencyKind;
  names: Record<AppLanguage, string>;
  symbols: Record<AppLanguage, string>;
  /** Can be an account's ledger currency (circulating, two decimals). */
  ledger: boolean;
  /** Why it can't be a ledger currency (null when it can). */
  ledgerBlock: 'not_circulating' | 'digits' | null;
}

const kindOf = (code: string): CurrencyKind => (FUNDS.has(code) ? 'fund' : METALS.has(code) ? 'metal' : SPECIAL.has(code) ? 'special' : 'current');

/** The established Arabic symbol the app has always shown for the pound. */
const AR_SYMBOL_OVERRIDES: Record<string, string> = { EGP: 'ج.م' };

function displayName(lang: AppLanguage, code: string, fallback: string): string {
  try {
    const name = new Intl.DisplayNames(lang, { type: 'currency', fallback: 'none' }).of(code);
    return name && name !== code ? name : fallback;
  } catch {
    return fallback;
  }
}

function symbolOf(lang: AppLanguage, code: string): string {
  if (lang === 'ar' && AR_SYMBOL_OVERRIDES[code]) return AR_SYMBOL_OVERRIDES[code];
  try {
    const part = new Intl.NumberFormat(lang === 'ar' ? 'ar-EG' : 'en-US', { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' })
      .formatToParts(0)
      .find((p) => p.type === 'currency');
    // Remove bidi marks some locales put around the symbol.
    const s = part?.value.replace(/[‎‏؜]/g, '').trim();
    return s || code;
  } catch {
    return code;
  }
}

let catalog: CurrencyInfo[] | null = null;
let byCode: Map<string, CurrencyInfo> | null = null;

/** Every ISO 4217 currency, sorted by code (built once, on first use). */
export function currencies(): readonly CurrencyInfo[] {
  if (!catalog) {
    catalog = iso
      .map((c): CurrencyInfo => {
        const kind = kindOf(c.code);
        const ledgerBlock = kind !== 'current' ? 'not_circulating' : c.digits !== 2 ? 'digits' : null;
        return {
          code: c.code,
          numeric: c.number,
          digits: c.digits,
          kind,
          names: { en: displayName('en', c.code, c.currency), ar: displayName('ar', c.code, c.currency) },
          symbols: { en: symbolOf('en', c.code), ar: symbolOf('ar', c.code) },
          ledger: ledgerBlock === null,
          ledgerBlock,
        };
      })
      .sort((a, b) => a.code.localeCompare(b.code));
    byCode = new Map(catalog.map((c) => [c.code, c]));
  }
  return catalog;
}

export function currencyInfo(code: string): CurrencyInfo | undefined {
  currencies();
  return byCode!.get(code.toUpperCase());
}

/** A circulating ISO currency with two decimals (a valid account ledger currency). */
export function isLedgerCurrency(code: string): boolean {
  return currencyInfo(code)?.ledger === true;
}

/** Lower-case, without Arabic diacritics / tatweel, with alef and yeh / teh marbuta forms unified. */
export function normalizeSearch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .trim();
}

/** Ties in a search (many currencies share "$" or "ريال") go to the most used ones first. */
const COMMON = ['EGP', 'USD', 'EUR', 'SAR', 'AED', 'GBP', 'KWD', 'QAR', 'JPY', 'CNY', 'CHF', 'CAD', 'AUD', 'TRY', 'JOD', 'OMR', 'BHD', 'MAD', 'INR'];
const rank = (code: string) => {
  const i = COMMON.indexOf(code);
  return i === -1 ? COMMON.length : i;
};

/**
 * Currencies matching a search by code, name (Arabic or English) or symbol.
 * Exact code first, then symbols, then codes / names that start with the
 * text, then the rest; within each, the most used currencies first.
 */
export function searchCurrencies(query: string, list: readonly CurrencyInfo[] = currencies()): CurrencyInfo[] {
  const q = normalizeSearch(query);
  if (!q) return [...list];
  const scored: [number, CurrencyInfo][] = [];
  for (const c of list) {
    const code = c.code.toLowerCase();
    const names = [c.names.en, c.names.ar].map(normalizeSearch);
    const symbols = [c.symbols.en, c.symbols.ar].map(normalizeSearch);
    let score = -1;
    if (code === q) score = 0;
    else if (symbols.includes(q)) score = 1;
    else if (code.startsWith(q) || names.some((n) => n.startsWith(q))) score = 2;
    else if (names.some((n) => n.includes(q)) || c.numeric === q) score = 3;
    if (score >= 0) scored.push([score, c]);
  }
  return scored.sort((a, b) => a[0] - b[0] || rank(a[1].code) - rank(b[1].code) || a[1].code.localeCompare(b[1].code)).map(([, c]) => c);
}
