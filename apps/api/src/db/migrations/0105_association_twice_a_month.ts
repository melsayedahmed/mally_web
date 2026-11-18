import type { Migration } from './types';

/**
 * Twice-a-month associations (مرتين شهريًا): installments on two fixed days of
 * every month (e.g. the 1st and the 15th), not every 14 days.
 *
 * - frequency also accepts 'semimonthly' (the old CHECK is replaced by a wider one).
 * - month_day_1 / month_day_2: the two days (1–31; a day a month lacks means
 *   its last day). Set for twice-a-month associations only and NULL for every
 *   other one, so every existing row (all NULL) passes unchanged. The first day
 *   is at most 27 so the two days never land on the same date, even in February.
 *
 * Additive: no row, payment, payout, expense or stored date is changed.
 */
export const migration: Migration = {
  id: '0105_association_twice_a_month',
  sql: /* sql */ `
ALTER TABLE associations DROP CONSTRAINT associations_frequency_check;
ALTER TABLE associations
  ADD CONSTRAINT associations_frequency_check CHECK (frequency IN ('monthly', 'semimonthly', 'biweekly', 'weekly')),
  ADD COLUMN month_day_1 SMALLINT,
  ADD COLUMN month_day_2 SMALLINT,
  ADD CONSTRAINT chk_associations_month_days CHECK (
    -- IS NOT NULL first: a CHECK that comes out NULL would pass.
    (frequency = 'semimonthly' AND month_day_1 IS NOT NULL AND month_day_2 IS NOT NULL
      AND month_day_1 BETWEEN 1 AND 27 AND month_day_2 BETWEEN 2 AND 31 AND month_day_1 < month_day_2)
    OR (frequency <> 'semimonthly' AND month_day_1 IS NULL AND month_day_2 IS NULL)
  );
`,
};
