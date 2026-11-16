/**
 * The one display formatter for plain numbers: counts, XP, quantities, prices,
 * grams, rates and percentages (amounts of money use formatMoney, built on the
 * same locale rule).
 *
 * - Grouped thousands in the interface language: English "1,250,000.5";
 *   Arabic in the app's convention, Latin digits with "," and "."
 *   (ar-EG-u-nu-latn), as dates and amounts are already shown.
 * - Decimal strings (the API's exact values, e.g. "1234.5678") are formatted
 *   as strings, never through a float, so no precision is lost. Numbers are
 *   formatted as given.
 * - Trailing fraction zeros are dropped unless a minimum is asked for
 *   ("8.500" → "8.5"; with minimumFractionDigits 2 → "8.50").
 * - null, undefined, NaN, ±Infinity and text that isn't a number show "—".
 *
 * Display only: the result is never parsed back or used in a calculation,
 * a sort, a filter, an export or an input's value.
 */
import { appLocale } from './i18n';

export interface NumberFormatOptions {
  minimumFractionDigits?: number;
  /** Default 2. */
  maximumFractionDigits?: number;
  /** A decimal string keeps exactly its own decimal places ("6.00" → "6.00", "12.5" → "12.5"), as the API gave it. */
  keepDecimals?: boolean;
  /** 'exceptZero' shows "+" on positive values; 'always' also on zero. Negatives always show "−" (unless 'never'). */
  signDisplay?: 'auto' | 'always' | 'exceptZero' | 'never';
}

export type NumericInput = number | string | null | undefined;

/** What a value that can't be shown as a number is shown as. */
export const NO_NUMBER = '—';

const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)$/;
const formatters = new Map<string, Intl.NumberFormat>();

function cached(opts: Intl.NumberFormatOptions, locale = appLocale()): Intl.NumberFormat {
  const key = `${locale}|${JSON.stringify(opts)}`;
  let f = formatters.get(key);
  if (!f) formatters.set(key, (f = new Intl.NumberFormat(locale, opts)));
  return f;
}

/** The value as Intl takes it (an exact decimal string, or a finite number); null when it isn't a number. */
function numeric(value: NumericInput): number | Intl.StringNumericLiteral | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const s = value.trim();
  return DECIMAL.test(s) ? (s as Intl.StringNumericLiteral) : null;
}

/** The app's sign characters for figures (the same as amounts): a true minus, and "+" only when asked. */
export const MINUS = '−';

/**
 * A number with grouped thousands in the interface language: 1250000 →
 * "1,250,000"; "1234.56" → "1,234.56"; -25000 → "−25,000". The sign is
 * written before the digits with the app's own minus sign (as amounts are),
 * so it reads the same in Arabic and English. A value that rounds to zero
 * has no sign.
 */
export function formatNumber(value: NumericInput, options: NumberFormatOptions = {}): string {
  const v = numeric(value);
  if (v === null) return NO_NUMBER;
  const given = options.keepDecimals && typeof v === 'string' ? (v.split('.')[1]?.length ?? 0) : null;
  const max = given ?? options.maximumFractionDigits ?? 2;
  const min = given ?? Math.min(options.minimumFractionDigits ?? 0, max);
  const negative = typeof v === 'number' ? v < 0 : v.startsWith('-');
  const magnitude = typeof v === 'number' ? Math.abs(v) : (v.replace(/^[+-]/, '') as Intl.StringNumericLiteral);
  const digits = cached({ minimumFractionDigits: min, maximumFractionDigits: max }).format(magnitude);
  const zero = !/[1-9]/.test(digits);
  const display = options.signDisplay ?? 'auto';
  const sign = zero || display === 'never' ? (display === 'always' ? '+' : '') : negative ? MINUS : display === 'auto' ? '' : '+';
  return `${sign}${digits}`;
}

/** A whole count (records, users, XP, days): 15000 → "15,000". */
export function formatCount(value: NumericInput): string {
  return formatNumber(value, { maximumFractionDigits: 0 });
}

/**
 * A percentage given in percent units ("12.5" → "12.5%"), with grouped
 * thousands and the sign when asked. The "%" follows the number in both
 * languages, as the app has always shown it.
 */
export function formatPercent(value: NumericInput, options: NumberFormatOptions = {}): string {
  const n = formatNumber(value, options);
  return n === NO_NUMBER ? n : `${n}%`;
}

/**
 * A short chart label: 1250000 → "1.3M" (English) / "1.3 مليون" (Arabic).
 * English uses en-US short forms (K, M, B, T): from CLDR 48 (ICU 78, e.g.
 * Node 22.23) en-GB writes "1.3m" / "2.5bn", so the label would depend on
 * the browser's or server's version. en-US gives the same labels everywhere.
 */
export function formatCompact(value: NumericInput, maximumFractionDigits = 1): string {
  const v = numeric(value);
  if (v === null) return NO_NUMBER;
  return cached({ notation: 'compact', maximumFractionDigits }, appLocale(undefined, 'en-US')).format(v);
}

