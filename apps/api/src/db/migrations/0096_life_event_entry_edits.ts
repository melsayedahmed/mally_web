import type { Migration } from './types';

/**
 * Life event entries can be corrected in place (amount, date, cost item,
 * occasion, notes) instead of only deleted and recorded again. The row keeps
 * its id and created_at; updated_at says when it was last corrected, and the
 * existing audit trigger keeps the old and new values. An entry linked to a
 * real transfer or expense keeps its money as it is (the service refuses it).
 */
export const migration: Migration = {
  id: '0096_life_event_entry_edits',
  sql: /* sql */ `
ALTER TABLE life_event_entries ADD COLUMN updated_at TIMESTAMPTZ;
GRANT UPDATE ON life_event_entries TO pfm_app;
`,
};
