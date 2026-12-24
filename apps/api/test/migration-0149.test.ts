/**
 * Migration 0149 on a database that already has accounts and the administrator's plan settings: the Free plan gets no
 * assistant questions (it is for Pro), and the daily expense reminder gets its own switch — off for an account that had
 * switched the financial reminders off. The administrator's other limits and prices stay as they were.
 */
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate';
import { openTestDatabase, schemaBefore } from './helpers';

describe('migration 0149_assistant_pro_daily_reminder', () => {
  it('only the assistant limit and the new switch change', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0149'));
    const id = async (email: string) => (await db.query<{ id: number }>('INSERT INTO users (email) VALUES ($1) RETURNING id', [email])).rows[0]!.id;
    const [off, on, untouched] = [await id('off@example.com'), await id('on@example.com'), await id('untouched@example.com')];
    await db.query('INSERT INTO notification_preferences (user_id, in_app_financial) VALUES ($1, false), ($2, true)', [off, on]);
    await db.query(`UPDATE billing_settings SET pro_monthly_price = 77, free_limits = free_limits || '{"wallets": 9, "exportsPerMonth": null, "aiPerDay": 5}'`);
    const settings = async () => (await db.query<{ free_limits: Record<string, number | null>; price: string }>('SELECT free_limits, pro_monthly_price::text AS price FROM billing_settings')).rows[0]!;
    const before = await settings();

    expect((await runMigrations(db)).applied[0]).toBe('0149_assistant_pro_daily_reminder');

    expect(await settings()).toEqual({ ...before, free_limits: { ...before.free_limits, aiPerDay: 0 } });
    expect((await db.query('SELECT user_id, in_app_financial AS financial, in_app_expense_reminder AS daily FROM notification_preferences ORDER BY user_id')).rows).toEqual([
      { user_id: off, financial: false, daily: false },
      { user_id: on, financial: true, daily: true },
    ]);
    // An account that never opened the settings: on, like every switch in the app.
    await db.query('INSERT INTO notification_preferences (user_id) VALUES ($1)', [untouched]);
    expect((await db.query('SELECT in_app_expense_reminder AS daily FROM notification_preferences WHERE user_id = $1', [untouched])).rows).toEqual([{ daily: true }]);
  });
});
