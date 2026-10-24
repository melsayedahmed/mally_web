/**
 * Hijri dates for the zakat year (الحول), from the Umm al-Qura calendar built
 * into the JavaScript runtime (ICU, `islamic-umalqura`) — no extra library.
 *
 * Approximation, stated to the user: Umm al-Qura is a calculated calendar.
 * The month start announced in Egypt (by sighting / Dar al-Ifta) can differ
 * from it by a day, so a hawl that ends within a day or two of the date is
 * shown with that caveat; the user can correct the start date at any time.
 */
import { type IsoDate, addDays } from '../dates';
import { appLocale } from '../i18n';

export interface HijriDate {
  year: number;
  month: number;
  day: number;
}

const parts = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' });
// The written Hijri date in the interface language (Arabic, or English: "12 Rabiʻ II 1448 AH").
const longFormat = (locale: string) => new Intl.DateTimeFormat(locale, { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });

const utc = (date: IsoDate) => new Date(`${date}T00:00:00Z`);

export function toHijri(date: IsoDate): HijriDate {
  const p = parts.formatToParts(utc(date));
  const n = (type: string) => Number(p.find((x) => x.type === type)?.value);
  return { year: n('year'), month: n('month'), day: n('day') };
}

/** «7 جمادى الأولى 1448 هـ». */
export function formatHijri(date: IsoDate): string {
  return longFormat(appLocale('ar-EG-u-ca-islamic-umalqura-nu-latn', 'en-GB-u-ca-islamic-umalqura')).format(utc(date));
}

const compare = (a: HijriDate, b: HijriDate) => a.year - b.year || a.month - b.month || a.day - b.day;

/**
 * The Gregorian date of the same Hijri day `years` Hijri years later (or
 * earlier, when negative). A day that the target month does not have (the
 * 30th of a 29-day month) becomes the first day after that month's end.
 */
export function addHijriYears(date: IsoDate, years: number): IsoDate {
  const from = toHijri(date);
  const target = { ...from, year: from.year + years };
  // A Hijri year is 354 or 355 days: start a little before and walk to the first day on or after the target.
  let d = addDays(date, Math.trunc(years * 354.367) - 4);
  for (let i = 0; i < 12; i++) {
    if (compare(toHijri(d), target) >= 0) return d;
    d = addDays(d, 1);
  }
  throw new RangeError(`Could not resolve the Hijri date ${target.year}-${target.month}-${target.day}`);
}
