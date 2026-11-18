/**
 * Display formatting.
 *
 * - Calendar dates ("YYYY-MM-DD") have no time and no timezone; they are
 *   formatted at UTC midnight purely so the written day never shifts.
 * - Instants (created_at, updated_at, audit times — UTC ISO strings from the
 *   API) are shown in the configured application timezone, never the browser's.
 * - In the interface language: Arabic (Egypt, Latin digits) or English
 *   (day before month, as dates are written in Egypt). Only the display
 *   changes — never a stored date or the business day.
 */
import { appTimeZone, currentLanguage, formatNumber } from '@pfm/shared';

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(kind: string, ar: string, en: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const lang = currentLanguage();
  const key = `${kind}|${lang}|${opts.timeZone ?? ''}`;
  let f = formatters.get(key);
  if (!f) formatters.set(key, (f = new Intl.DateTimeFormat(lang === 'en' ? en : ar, opts)));
  return f;
}

const asUtc = (iso: string) => new Date(`${iso}T00:00:00Z`);

export const formatDate = (iso: string) =>
  formatter('long', 'ar-EG-u-nu-latn', 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(asUtc(iso));
export const formatShortDate = (iso: string) => formatter('short', 'ar-EG-u-nu-latn', 'en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(asUtc(iso));
/** Month and year ("نوفمبر 2026" / "Nov 2026"): time-axis labels of charts spanning more than a year. */
export const formatMonthYear = (iso: string) => formatter('monthYear', 'ar-EG-u-nu-latn', 'en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(asUtc(iso));
export const formatWeekday =(iso: string) => formatter('weekday', 'ar-EG', 'en-GB', { weekday: 'long', timeZone: 'UTC' }).format(asUtc(iso));

// Built lazily: the app timezone is configured at startup from GET /api/config.
const timestampFormatter = () => formatter('timestamp', 'ar-EG-u-nu-latn', 'en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: appTimeZone() });

/** Drop trailing fraction zeros of a decimal string: "8.500" → "8.5", "27.0000" → "27". No float conversion. */
export const trimDecimal = (value: string) => (value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value);

/**
 * An exact decimal for display (grams, rates, factors): grouped thousands in
 * the interface language, trailing fraction zeros dropped, no precision lost
 * ("1250.500" → "1,250.5"). Never for an input's value: those stay trimDecimal.
 */
export const formatDecimal = (value: string) => formatNumber(value, { maximumFractionDigits: 8 });

/** An instant (UTC ISO-8601) shown in the application timezone. */
export const formatTimestamp = (ts: string) => timestampFormatter().format(new Date(ts));
