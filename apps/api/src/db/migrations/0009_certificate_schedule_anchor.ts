import type { Migration } from './types';

/**
 * Audit fix: quarterly return dates are counted back from the maturity date
 * (see quarterlyReturnSchedule), so the final return always falls on maturity.
 * Schedules created earlier counted forward from a clamped issue date, which
 * only differs for maturities on 29 February. Re-date the returns that are
 * still expected; received returns keep their recorded history.
 */
export const migration: Migration = {
  id: '0009_certificate_schedule_anchor',
  sql: /* sql */ `
UPDATE certificate_returns r
   SET due_date = (c.maturity_date - make_interval(months => 3 * (c.duration_years * 4 - r.sequence)))::date
  FROM bank_certificates c
 WHERE c.id = r.certificate_id
   AND r.status = 'expected'
   AND r.due_date <> (c.maturity_date - make_interval(months => 3 * (c.duration_years * 4 - r.sequence)))::date;
`,
};
