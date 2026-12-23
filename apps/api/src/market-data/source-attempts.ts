/**
 * The last attempt of every automatic price source (0147, read by the admin's «مصادر الأسعار»): the fetches record
 * each source they try, the admin's check records every source. Bookkeeping only — a failure here never fails a fetch.
 */
import type { PriceFeed } from '@pfm/shared';
import type { Queryable } from '../db/client';

export interface SourceAttempt {
  source: string;
  error: string | null;
}

/** Keep the attempts of one feed (the latest replaces the one before; a success clears the failures in a row). */
export async function recordAttempts(q: Queryable, feed: PriceFeed, tried: readonly SourceAttempt[], byCheck = false): Promise<void> {
  if (!tried.length) return;
  try {
    // Older test databases have no table, and a connection that may not write it (the app role) skips it:
    // a failed INSERT would spoil a transaction the caller is in.
    const { rows } = await q.query<{ ok: boolean }>(
      `SELECT CASE WHEN to_regclass('public.price_source_checks') IS NULL THEN false ELSE has_table_privilege('public.price_source_checks', 'INSERT') END AS ok`,
    );
    if (!rows[0]?.ok) return;
    await q.query(
      `INSERT INTO price_source_checks (feed, source, tried_at, ok, error, by_check, last_ok_at, last_failed_at, failures_in_row)
       SELECT $1, s, now(), e IS NULL, e, $4, CASE WHEN e IS NULL THEN now() END, CASE WHEN e IS NOT NULL THEN now() END, CASE WHEN e IS NULL THEN 0 ELSE 1 END
         FROM unnest($2::text[], $3::text[]) AS x(s, e)
       ON CONFLICT (feed, source) DO UPDATE SET
         tried_at = EXCLUDED.tried_at, ok = EXCLUDED.ok, error = EXCLUDED.error, by_check = EXCLUDED.by_check,
         last_ok_at = coalesce(EXCLUDED.last_ok_at, price_source_checks.last_ok_at),
         last_failed_at = coalesce(EXCLUDED.last_failed_at, price_source_checks.last_failed_at),
         failures_in_row = CASE WHEN EXCLUDED.ok THEN 0 ELSE price_source_checks.failures_in_row + 1 END`,
      [feed, tried.map((t) => t.source.slice(0, 80)), tried.map((t) => (t.error === null ? null : t.error.slice(0, 200) || 'failed')), byCheck],
    );
  } catch {
    // Bookkeeping only: the prices matter more than the record of where they came from.
  }
}
