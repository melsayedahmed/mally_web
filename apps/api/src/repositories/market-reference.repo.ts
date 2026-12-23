/** Reference series you enter (treasury bills, certificates, inflation, CPI) and the dollar rate you already record. */
import type { IsoDate, ReferencePoint } from '@pfm/shared';
import { syncAutoRates } from '../services/currency.service';
import type { Queryable } from '../db/client';

/** Every recorded point of these series, oldest first, by series. */
export async function referencePoints(q: Queryable, series: readonly string[]): Promise<Map<string, ReferencePoint[]>> {
  const out = new Map<string, ReferencePoint[]>(series.map((s) => [s, []]));
  if (!series.length) return out;
  const { rows } = await q.query<{ series: string; date: IsoDate; value: string }>(
    'SELECT series, obs_date AS date, value::text AS value FROM market_reference_rates WHERE series = ANY($1::text[]) ORDER BY series, obs_date',
    [series],
  );
  for (const r of rows) out.get(r.series)?.push({ date: r.date, value: r.value });
  return out;
}

/** Save values (one per series and day; a day already recorded is replaced, its old value kept in audit_log). Returns how many changed. */
export async function upsertReferencePoints(q: Queryable, rows: readonly { series: string; date: IsoDate; value: string }[]): Promise<number> {
  if (!rows.length) return 0;
  const { rows: out } = await q.query<{ id: number }>(
    `INSERT INTO market_reference_rates AS r (series, obs_date, value)
       SELECT s, d, v FROM unnest($1::text[], $2::date[], $3::numeric[]) AS x(s, d, v)
     ON CONFLICT (user_id, series, obs_date) DO UPDATE SET value = EXCLUDED.value WHERE r.value IS DISTINCT FROM EXCLUDED.value
     RETURNING r.id`,
    [rows.map((r) => r.series), rows.map((r) => r.date), rows.map((r) => r.value)],
  );
  return out.length;
}

export async function deleteReferencePoint(q: Queryable, series: string, date: IsoDate): Promise<boolean> {
  const { rows } = await q.query('DELETE FROM market_reference_rates WHERE series = $1 AND obs_date = $2 RETURNING id', [series, date]);
  return rows.length > 0;
}

/**
 * The pound's price of one dollar on each recorded day (EGP per USD), oldest first: the mid rate of your USD→EGP
 * rates (the average of buy and sell when no mid is recorded), or the inverse of EGP→USD ones.
 */
export async function usdEgpRates(q: Queryable): Promise<ReferencePoint[]> {
  // The automatic rates (0143) brought up to date first.
  await syncAutoRates(q);
  const { rows } = await q.query<{ date: IsoDate; rate: string }>(
    `SELECT effective_date AS date,
            (CASE WHEN base_currency = 'USD' THEN coalesce(mid_rate, (buy_rate + sell_rate) / 2)
                  ELSE 1 / coalesce(mid_rate, (buy_rate + sell_rate) / 2) END)::numeric(18,6)::text AS rate
       FROM exchange_rates
      WHERE (base_currency = 'USD' AND quote_currency = 'EGP') OR (base_currency = 'EGP' AND quote_currency = 'USD')
      ORDER BY effective_date, id`,
  );
  // One value per day (the last recorded that day).
  const byDay = new Map<string, string>();
  for (const r of rows) byDay.set(r.date, r.rate);
  return [...byDay].map(([date, value]) => ({ date: date as IsoDate, value }));
}
