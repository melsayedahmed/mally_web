/**
 * The notification center's reminders: one filter for all reminders and one
 * per feature (installments, cards, budgets, certificates, associations,
 * recurring), each reminder's own date, one notice per event however often
 * the reminder run repeats, and only the account's own notices.
 */
import { REMINDER_FEATURES, REMINDER_FEATURE_TYPES, reminderDateOf, reminderFeatureOf } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { notify } from '../src/services/notifications.service';
import { type TestContext, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const types = async (query: string) => ((await ctx.get(`/api/notifications?${query}`)).body.data.items as { type: string }[]).map((n) => n.type).sort();

describe('reminders in the notification center', () => {
  beforeEach(async () => {
    const add = (category: 'financial' | 'certificates' | 'security', type: string, metadata: Record<string, unknown> = {}) =>
      notify(ctx.rawDb, ctx.user.id, { category, type, title: type, message: 'm', metadata, dedupeKey: `t:${type}` });
    await add('financial', 'debt_installment_due', { dueDate: '2026-11-05' });
    await add('financial', 'credit_card_due', { dueDate: '2026-11-20' });
    await add('financial', 'budget_threshold');
    await add('certificates', 'return_due', { dueDate: '2026-11-03' });
    await add('certificates', 'certificate_maturity', { maturityDate: '2027-01-15' });
    await add('financial', 'association_due', { dueDate: '2026-11-01' });
    await add('financial', 'recurring_due', { date: '2026-11-02' });
    await add('security', 'password_changed');
  });

  it('one filter for every reminder, and one per feature; other notices stay out of them', async () => {
    const all = await types('feature=reminders&limit=50');
    expect(all).toHaveLength(7);
    expect(all).not.toContain('password_changed');
    expect(await types('feature=installments')).toEqual(['debt_installment_due']);
    expect(await types('feature=certificates')).toEqual(['certificate_maturity', 'return_due']);
    expect(await types('feature=associations')).toEqual(['association_due']);
    expect(await types('feature=recurring')).toEqual(['recurring_due']);
    expect(await types('feature=budgets')).toEqual(['budget_threshold']);
    expect(await types('feature=cards')).toEqual(['credit_card_due']);
    // Combined with read status: none read yet.
    expect(await types('feature=reminders&status=read')).toEqual([]);
    expect((await ctx.get('/api/notifications?feature=other')).status).toBe(400);
  });

  it('each type belongs to one feature; a reminder shows the date it is about', () => {
    const seen = REMINDER_FEATURES.flatMap((f) => REMINDER_FEATURE_TYPES[f]);
    expect(new Set(seen).size).toBe(seen.length);
    expect(reminderFeatureOf('return_due')).toBe('certificates');
    expect(reminderFeatureOf('new_login')).toBeNull();
    expect(reminderDateOf({ dueDate: '2026-11-05' })).toBe('2026-11-05');
    expect(reminderDateOf({ maturityDate: '2027-01-15' })).toBe('2027-01-15');
    expect(reminderDateOf({ date: '2026-11-02' })).toBe('2026-11-02');
    expect(reminderDateOf({ dueDate: 'soon' })).toBeNull();
  });

  it('never twice for the same event, and never another account’s', async () => {
    expect(await notify(ctx.rawDb, ctx.user.id, { category: 'financial', type: 'association_due', title: 'x', message: 'm', dedupeKey: 't:association_due' })).toBe(false);
    expect(await types('feature=associations')).toEqual(['association_due']);
    const b = await ctx.registerUser('b.reminders@example.com', testPhone());
    const theirs = (await ctx.request('GET', '/api/notifications?feature=reminders', undefined, b.cookie)).body.data.items;
    expect(theirs).toEqual([]);
  });
});
