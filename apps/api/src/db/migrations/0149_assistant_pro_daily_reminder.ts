import type { Migration } from './types';

/**
 * The assistant for Pro only, and the daily expense reminder (2026-12-24).
 *
 * - billing_settings.free_limits.aiPerDay becomes 0, now and by default: 0 means the Free plan has no assistant
 *   questions, so the assistant asks for Pro (a trial counts as Pro). The administrator can still open it to Free
 *   accounts later by writing a number in the plan settings. No other limit changes.
 * - notification_preferences.in_app_expense_reminder: the switch of the evening reminder sent on a day without a
 *   recorded expense (on by default). An account that had switched the financial reminders off — the expense reminder
 *   was one of them — keeps it off.
 */
export const migration: Migration = {
  id: '0149_assistant_pro_daily_reminder',
  sql: /* sql */ `
ALTER TABLE billing_settings ALTER COLUMN free_limits
  SET DEFAULT '{"wallets":5,"transactionsPerMonth":100,"activeBudgets":3,"associations":2,"creditCards":1,"metalRecords":5,"aiPerDay":0,"exportsPerMonth":3}';
UPDATE billing_settings SET free_limits = jsonb_set(free_limits, '{aiPerDay}', '0');

ALTER TABLE notification_preferences ADD COLUMN in_app_expense_reminder BOOLEAN NOT NULL DEFAULT true;
UPDATE notification_preferences SET in_app_expense_reminder = false WHERE NOT in_app_financial;
`,
};
