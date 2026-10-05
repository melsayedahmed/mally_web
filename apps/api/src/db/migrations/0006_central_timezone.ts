import type { Migration } from './types';

/**
 * The timezone is now system configuration (APP_TIMEZONE, default
 * Africa/Cairo), defined in one place and applied everywhere. The old
 * per-database settings column was a second, unvalidated definition — it is
 * removed. Its value was never editable from the UI and equals the default.
 */
export const migration: Migration = {
  id: '0006_central_timezone',
  sql: /* sql */ `
ALTER TABLE settings DROP COLUMN timezone;
`,
};
