/**
 * Display formatting.
 *
 * - Calendar dates ("YYYY-MM-DD") have no time and no timezone; they are
 *   formatted at UTC midnight purely so the written day never shifts.
 * - Instants (created_at, updated_at, audit times — UTC ISO strings from the
 *   API) are shown in the configured application timezone, never the browser's.
 */
import { appTimeZone } from '@pfm/shared';

const longDate = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const weekday = new Intl.DateTimeFormat('ar-EG', { weekday: 'long', timeZone: 'UTC' });

const asUtc = (iso: string) => new Date(`${iso}T00:00:00Z`);

export const formatDate = (iso: string) => longDate.format(asUtc(iso));
export const formatShortDate = (iso: string) => shortDate.format(asUtc(iso));
export const formatWeekday = (iso: string) => weekday.format(asUtc(iso));

// Built lazily: the app timezone is configured at startup from GET /api/config.
const timestampFormatters = new Map<string, Intl.DateTimeFormat>();
function timestampFormatter(): Intl.DateTimeFormat {
  const timeZone = appTimeZone();
  let f = timestampFormatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short', timeZone });
    timestampFormatters.set(timeZone, f);
  }
  return f;
}

/** Drop trailing fraction zeros of a decimal string: "8.500" → "8.5", "27.0000" → "27". No float conversion. */
export const trimDecimal = (value: string) => (value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value);

/** An instant (UTC ISO-8601) shown in the application timezone. */
export const formatTimestamp = (ts: string) => timestampFormatter().format(new Date(ts));
