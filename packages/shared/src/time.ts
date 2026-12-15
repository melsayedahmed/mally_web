/**
 * The application timezone — one value for the whole system.
 *
 * It is defined once, by the API's APP_TIMEZONE environment setting (default
 * below). At startup the API calls `configureTimeZone()`; the web app receives
 * the same value from GET /api/config and calls it before rendering. After
 * that, code never passes a timezone around: it calls `today()`,
 * `currentPeriod()` or `appTimeZone()`.
 *
 * Model
 * - Instants (created_at, updated_at, audit changed_at…) are TIMESTAMPTZ in
 *   the database (stored as UTC), travel as UTC ISO-8601 strings, and are
 *   displayed in the app timezone.
 * - Financial dates are calendar dates (DATE, "YYYY-MM-DD") with no time and
 *   no timezone; "today" for them is today's date in the app timezone.
 */
import { type IsoDate, todayIn } from './dates';

/** Default for APP_TIMEZONE — the system is built for Egypt. */
export const DEFAULT_TIMEZONE = 'Africa/Cairo';

let configured: string = DEFAULT_TIMEZONE;

export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== 'string' || timeZone.trim() === '') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Set the application timezone. Called once at startup (API and web). */
export function configureTimeZone(timeZone: string): void {
  if (!isValidTimeZone(timeZone)) throw new RangeError(`Invalid timezone: "${timeZone}"`);
  configured = timeZone;
}

/** The configured application timezone (IANA name, e.g. "Africa/Cairo"). */
export function appTimeZone(): string {
  return configured;
}

/** Today's calendar date in the application timezone. `now` is injectable for tests. */
export function today(now: Date = new Date()): IsoDate {
  return todayIn(configured, now);
}

/** The time of day now in the application timezone, "HH:MM" (24-hour). `now` is injectable for tests. */
export function currentTime(now: Date = new Date(), opts: { seconds?: boolean } = {}): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: configured, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const part = (type: string) => parts.find((x) => x.type === type)?.value ?? '00';
  return `${part('hour')}:${part('minute')}${opts.seconds ? `:${part('second')}` : ''}`;
}
