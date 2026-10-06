import type { Migration } from './types';

/**
 * Notification emails (no existing data is changed).
 *
 * notifications.email_state tracks whether a notification has been considered
 * for email: 'pending' (new rows) → 'sent' | 'skipped' (the account's email
 * preferences say no, or it is too old) | 'failed'; 'sending' while a delivery
 * run holds it. Rows that existed before this migration keep NULL and are never
 * emailed. Delivery runs with the server's rights and reads each recipient's
 * address and email preferences itself; nothing here is exposed to clients.
 */
export const migration: Migration = {
  id: '0024_notification_email',
  sql: /* sql */ `
ALTER TABLE notifications ADD COLUMN email_state TEXT CHECK (email_state IN ('pending', 'sending', 'sent', 'skipped', 'failed'));
ALTER TABLE notifications ADD COLUMN email_at TIMESTAMPTZ;
-- Set after the column exists, so only notifications created from now on start as 'pending'.
ALTER TABLE notifications ALTER COLUMN email_state SET DEFAULT 'pending';
CREATE INDEX idx_notifications_email_queue ON notifications (id) WHERE email_state IN ('pending', 'sending');
`,
};
