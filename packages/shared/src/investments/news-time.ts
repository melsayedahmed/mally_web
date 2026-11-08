/**
 * Times of news items, without guessing.
 *
 * - A feed time is read only when it is a real, parseable date with its own
 *   zone (RFC 822 "Sat, 07 Nov 2026 14:43:21 +0000" or ISO 8601 with Z/offset).
 * - Al Mal's sitemap writes Cairo wall-clock time with a "Z" suffix (checked
 *   against the articles' own article:published_time). Such a time is read as
 *   Africa/Cairo local time through the IANA rules the runtime ships with, so
 *   summer (+3) and winter (+2) are both right — never a fixed offset.
 */

/** How an item's time is known. */
export const NEWS_TIME_KINDS = ['publisher', 'feed_updated', 'sitemap'] as const;
export type NewsTimeKind = (typeof NEWS_TIME_KINDS)[number];

const ZONED = /(Z|[+-]\d{2}:?\d{2}|\b(GMT|UT|UTC|EST|EDT|CST|CDT|MST|MDT|PST|PDT)\b)\s*$/i;

/** A feed date with an explicit zone → ISO instant; null when absent, unzoned or unparseable. */
export function parseFeedDate(value: string | null | undefined): string | null {
  const s = value?.trim();
  if (!s || s.length > 64 || !ZONED.test(s)) return null;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return null;
  const year = new Date(t).getUTCFullYear();
  return year >= 1990 && year <= 2100 ? new Date(t).toISOString() : null;
}

/** The zone's UTC offset in minutes at an instant (from Intl's IANA data). */
export function zoneOffsetMinutes(instantMs: number, zone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(instantMs))
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
  // Exact: both sides are whole seconds and zone offsets are whole minutes.
  return (asUtc - (instantMs - (((instantMs % 1000) + 1000) % 1000))) / 60_000;
}

/**
 * "2026-11-07T16:06:39" (wall clock in `zone`, any trailing Z or offset is
 * ignored on purpose) → ISO instant. In the repeated hour when summer time
 * ends the second occurrence (standard time) is used; a time inside the
 * skipped hour when it starts moves forward by the gap.
 */
export function wallTimeToUtc(wall: string, zone = 'Africa/Cairo'): string | null {
  const m = wall.trim().match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '0'].map(Number) as [number, number, number, number, number, number];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const naive = Date.UTC(y, mo - 1, d, h, mi, s);
  let t = naive - zoneOffsetMinutes(naive, zone) * 60_000;
  t = naive - zoneOffsetMinutes(t, zone) * 60_000;
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
