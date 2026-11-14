/**
 * Permanent card deletion («حذف نهائي من النظام», support action card.purge):
 * the primary administrator only (the app's original owner account), after a
 * preview, with a reason, the card's name typed and the administrator's
 * password. The card and everything that belongs only to it go — as if it
 * had never been added — even with a debt, installments, statements and
 * payments recorded without a wallet; records shared with another wallet or
 * part of the app block it instead (nothing changes). No money row is
 * written; every other wallet and card keeps its balance. One transaction
 * (all or nothing), audited (the audit row survives), and nothing brings the
 * card back: reminders, recurring jobs, the AI assistant, a retry.
 */
import { randomUUID } from 'node:crypto';
import { addDays, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cardNotifications, creditCardReminders } from '../src/services/credit-card.service';
import { type TestContext, type TestUser, TEST_CRON_SECRET, TEST_PASSWORD, balanceOf, count, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let primary: TestUser;
let admin: TestUser;
let user: TestUser;
let food: number;
let bank: number;

const TODAY = '2026-10-25';
// The real clock, not TODAY: the app refuses a recurring rule that starts in the past, and it reads today's date itself.
const RULE_START = addDays(today(), 1);
const REASON = 'طلب دعم رقم 7781: المستخدم طلب حذف البطاقة نهائياً';

async function setup(poolMax?: number) {
  ctx = await createTestContext(poolMax ? { poolMax } : {});
  user = ctx.user;
  primary = await ctx.registerUser(`owner.${randomUUID().slice(0, 8)}@example.com`, testPhone());
  admin = await ctx.registerUser(`admin.${randomUUID().slice(0, 8)}@example.com`, testPhone());
  // The primary administrator: the original owner account (set by the migrations in a real database).
  await ctx.rawDb.query(`UPDATE users SET role = 'admin', is_legacy_owner = true WHERE id = $1`, [primary.id]);
  await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [admin.id]);
  food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
  bank = await createWallet(ctx, 'البنك', '50000', '2025-01-01');
}
beforeEach(() => setup());
afterEach(() => ctx.close());

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const as = (u: TestUser | null, method: Method, url: string, body?: unknown) => ctx.request(method, url, body, u?.cookie);
const base = (userId = user.id) => `/api/admin/support/users/${userId}`;
const previewAs = (who: TestUser | null, cardId: number) => as(who, 'POST', `${base()}/preview`, { action: 'card.purge', entityId: cardId });
async function purgeAs(who: TestUser, cardId: number, extra: Record<string, unknown> = {}) {
  const p = await previewAs(primary, cardId);
  return as(who, 'POST', `${base()}/actions`, {
    action: 'card.purge',
    entityId: cardId,
    reason: REASON,
    confirm: true,
    fingerprint: p.body.data?.fingerprint ?? 'a'.repeat(64),
    password: TEST_PASSWORD,
    confirmText: p.body.data?.confirmText ?? '',
    ...extra,
  });
}
const audit = async () => (await ctx.rawDb.query<{ action: string; outcome: string; error_code: string | null; reason: string; admin_id: number; entity_id: number; summary: any }>('SELECT * FROM admin_actions ORDER BY id')).rows;

const newCard = async (name: string, extra: Record<string, unknown> = {}) => {
  const res = await ctx.post('/api/credit-cards', { name, creditLimit: '30000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2025-01-01', ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data as { id: number; walletId: number };
};
const statementCard = (name: string) => newCard(name, { creditLimit: '80000', repaymentMode: 'statement', statementClosingDay: 20, dueRule: 'days_after_close', paymentDueDays: 15 });
const buy = (id: number, amount: string, date: string) => ctx.post(`/api/credit-cards/${id}/purchases?date=${TODAY}`, { date, amount, categoryId: food, description: 'مشتريات' });
const plan = async (cardId: number, firstDueDate = '2026-11-10') => {
  const res = await ctx.post(`/api/credit-cards/${cardId}/installments?date=${TODAY}`, { description: 'ثلاجة', amount: '6000', date: '2026-10-10', categoryId: food, count: 6, firstDueDate, method: 'interest_free' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.plan as { id: number };
};
const cardRows = async (cardId: number, walletId: number) =>
  (
    await ctx.rawDb.query<Record<string, number>>(
      `SELECT (SELECT count(*)::int FROM credit_cards WHERE id = $1) AS cards,
              (SELECT count(*)::int FROM wallets WHERE id = $2) AS wallets,
              (SELECT count(*)::int FROM credit_card_statements WHERE card_id = $1) AS statements,
              (SELECT count(*)::int FROM credit_card_charges WHERE card_id = $1) AS charges,
              (SELECT count(*)::int FROM credit_card_installment_plans WHERE card_id = $1) AS plans,
              (SELECT count(*)::int FROM credit_card_installments l WHERE NOT EXISTS (SELECT 1 FROM credit_card_installment_plans p WHERE p.id = l.plan_id)) AS orphan_lines,
              (SELECT count(*)::int FROM credit_card_installment_payments x WHERE NOT EXISTS (SELECT 1 FROM credit_card_installments l WHERE l.id = x.line_id)) AS orphan_payments,
              (SELECT count(*)::int FROM expense_transactions WHERE wallet_id = $2) AS expenses,
              (SELECT count(*)::int FROM income_transactions WHERE wallet_id = $2) AS incomes,
              (SELECT count(*)::int FROM recurring_transactions WHERE wallet_id = $2 OR to_wallet_id = $2) AS recurring,
              (SELECT count(*)::int FROM notifications WHERE action_url LIKE '/credit-cards/' || $1 || '%' OR dedupe_key LIKE 'credit-card%:' || $1 || ':%') AS notifications`,
      [cardId, walletId],
    )
  ).rows[0]!;
const overview = async () => (await ctx.get(`/api/credit-cards?date=${TODAY}`)).body.data;
const walletList = async () => (await ctx.get('/api/wallets')).body.data as { id: number; status: string }[];

/** A card with everything: a debt, a closed statement, an installment plan (paid, unpaid and scheduled lines), reminders, a recurring purchase, a pending AI purchase. */
async function fullCard(name = 'بطاقة للحذف') {
  const c = await statementCard(name);
  expect((await buy(c.id, '4000', '2026-09-10')).status).toBe(201);
  expect((await buy(c.id, '1500', '2026-10-01')).status).toBe(201);
  const p = await plan(c.id);
  const lines = (await ctx.get(`/api/credit-cards/installments/${p.id}?date=${TODAY}`)).body.data.lines;
  // One installment paid from money the app doesn't track (no wallet: it belongs to the card alone).
  const paid = await ctx.post(`/api/credit-cards/installment-lines/${lines[0].id}/pay?date=${TODAY}`, { method: 'external', date: '2026-10-12', notes: 'من حساب خارج التطبيق' });
  expect(paid.status, JSON.stringify(paid.body)).toBe(201);
  const rule = await ctx.post('/api/recurring-transactions', { kind: 'expense', name: 'اشتراك على البطاقة', amount: '200', walletId: c.walletId, categoryId: food, frequency: 'monthly', startDate: RULE_START });
  expect(rule.status, JSON.stringify(rule.body)).toBe(201);
  await creditCardReminders(ctx.rawDb, '2026-11-01', user.id);
  // Its due reminder and an alert, as the reminder job writes them (keyed by card, due date and stage).
  await ctx.rawDb.query(
    `INSERT INTO notifications (user_id, category, type, title, message, action_url, dedupe_key) VALUES
       ($1, 'financial', 'credit_card_due', 'موعد سداد البطاقة', 'اقترب موعد السداد', '/credit-cards/' || $2, 'credit-card:' || $2 || ':2026-11-04:3'),
       ($1, 'financial', 'credit_card_utilization', 'استخدام البطاقة', 'تجاوزت 80%', '/credit-cards/' || $2, 'credit-card-utilization:' || $2 || ':80:2026-10')`,
    [user.id, String(c.id)],
  );
  // A pending AI assistant purchase on this card (never confirmed).
  const conv = await ctx.rawDb.query<{ id: number }>(`INSERT INTO ai_conversations (user_id, title) VALUES ($1, 'x') RETURNING id`, [user.id]);
  await ctx.rawDb.query(
    `INSERT INTO ai_actions (user_id, conversation_id, tool, payload, preview, request_id, expires_at) VALUES ($1, $2, 'record_card_purchase', $3, '{}', $4, now() + interval '1 day')`,
    [user.id, conv.rows[0]!.id, JSON.stringify({ tool: 'record_card_purchase', cardId: c.id, categoryId: food, amount: '50', date: TODAY, description: null }), randomUUID()],
  );
  return { ...c, planId: p.id };
}

describe('who may delete a card permanently', () => {
  it('the primary administrator only: offered and allowed to them; refused to other administrators, users and the signed-out — on every endpoint', async () => {
    const c = await newCard('بطاقة');
    const actionsFor = async (who: TestUser) => (await as(who, 'GET', `${base()}/sections/cards`)).body.data.records.find((r: { id: number }) => r.id === c.id).actions;
    expect(await actionsFor(primary)).toContain('card.purge');
    expect(await actionsFor(admin)).not.toContain('card.purge');

    expect((await previewAs(admin, c.id)).status).toBe(403);
    expect((await previewAs(user, c.id)).status).toBe(403);
    expect((await previewAs(null, c.id)).status).toBe(401);
    // A direct request with a valid preview's fingerprint, password and name is still refused.
    const direct = await purgeAs(admin, c.id);
    expect(direct.status).toBe(403);
    expect(direct.body.error.message).toContain('الرئيسي');
    expect((await purgeAs(user, c.id)).status).toBe(403);
    expect((await ctx.rawDb.query('SELECT 1 FROM credit_cards WHERE id = $1', [c.id])).rows).toHaveLength(1);
    expect((await audit()).map((a) => [a.admin_id, a.outcome, a.error_code])).toEqual([[admin.id, 'failed', 'FORBIDDEN']]);

    // The owner flag alone is not enough: an owner account that is no longer an administrator is refused too.
    await ctx.rawDb.query(`UPDATE users SET role = 'user' WHERE id = $1`, [primary.id]);
    expect((await as(primary, 'POST', `${base()}/preview`, { action: 'card.purge', entityId: c.id })).status).toBe(403);
  });

  it('a reason, the confirmation, the typed card name and the password are all required', async () => {
    const c = await newCard('بطاقة السفر');
    const p = (await previewAs(primary, c.id)).body.data;
    expect(p).toMatchObject({ allowed: true, sensitive: true, confirmText: 'بطاقة السفر', changesBalances: true, changesHistory: true, reversible: false });
    const body = { action: 'card.purge', entityId: c.id, reason: REASON, confirm: true, fingerprint: p.fingerprint, password: TEST_PASSWORD, confirmText: 'بطاقة السفر' };
    const send = (b: Record<string, unknown>) => as(primary, 'POST', `${base()}/actions`, b);
    expect((await send({ ...body, reason: 'قصير' })).status).toBe(400);
    expect((await send({ ...body, confirm: undefined })).status).toBe(400);
    expect((await send({ ...body, confirmText: 'بطاقة' })).status).toBe(400);
    expect((await send({ ...body, confirmText: undefined })).status).toBe(400);
    expect((await send({ ...body, password: 'wrong-password' })).status).toBe(400);
    expect((await ctx.rawDb.query('SELECT 1 FROM credit_cards WHERE id = $1', [c.id])).rows).toHaveLength(1);
    expect((await send(body)).status).toBe(200);
    expect((await ctx.rawDb.query('SELECT 1 FROM credit_cards WHERE id = $1', [c.id])).rows).toHaveLength(0);
  });
});

describe('deleting a card permanently', () => {
  it('a card without records: the card and its wallet are gone', async () => {
    const c = await newCard('بطاقة فارغة');
    const res = await purgeAs(primary, c.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await cardRows(c.id, c.walletId)).toMatchObject({ cards: 0, wallets: 0 });
  });

  it('a "deleted (record preserved)" card with a debt, statements, installments, reminders and pending work: all of it goes, nothing else changes', async () => {
    await ctx.put('/api/salary/schedule', { frequency: 'monthly', anchorDate: '2025-01-01', amountSource: 'per_payment', slots: [{ day: 1, amount: '20000' }] });
    const c = await fullCard();
    // Another card of the same user, and another user's card: untouched.
    const keep = await newCard('بطاقة باقية');
    expect((await buy(keep.id, '700', '2026-10-05')).status).toBe(201);
    await plan(keep.id, '2026-11-20');
    const stranger = await ctx.registerUser('stranger@example.com', testPhone());
    const theirs = (await ctx.request('POST', '/api/credit-cards', { name: 'بطاقة للحذف', creditLimit: '1000', repaymentMode: 'purchase_days', repaymentDays: 30, openingDate: '2025-01-01' }, stranger.cookie)).body.data;
    expect((await ctx.request('POST', `/api/credit-cards/${theirs.id}/purchases?date=${TODAY}`, { date: '2026-10-10', amount: '300', categoryId: (await ctx.request('GET', '/api/categories', undefined, stranger.cookie)).body.data[0].id }, stranger.cookie)).status).toBe(201);

    // The user deletes it first: it has records, so it is kept as "deleted (record preserved)".
    expect((await ctx.del(`/api/credit-cards/${c.id}?date=${TODAY}`)).body.data).toEqual({ mode: 'keep_history', status: 'disabled' });
    const owed = (await overview()).deletedCards[0].figures.outstanding;
    expect(Number(owed)).toBeGreaterThan(0);
    const section = (await as(primary, 'GET', `${base()}/sections/cards`)).body.data.records.find((r: { id: number }) => r.id === c.id);
    expect(section.status.label).toBe('محذوف (السجل محفوظ)');
    expect(section.actions).toEqual(['card.restore', 'card.purge']);

    const before = {
      bank: await balanceOf(ctx, bank),
      keep: (await ctx.get(`/api/credit-cards/${keep.id}?date=${TODAY}`)).body.data.figures,
      keepWallet: await balanceOf(ctx, keep.walletId),
      transfers: await count(ctx, 'wallet_transfers'),
      stranger: await ctx.rawDb.query(`SELECT (SELECT count(*) FROM credit_cards WHERE user_id = $1) AS c, (SELECT count(*) FROM expense_transactions WHERE user_id = $1) AS e`, [stranger.id]),
      otherExpenses: (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM expense_transactions WHERE wallet_id <> $1', [c.walletId])).rows[0]!.n,
      report: (await ctx.get('/api/reports/monthly?year=2026&month=10')).body.data,
    };
    const rowsBefore = await cardRows(c.id, c.walletId);
    expect(rowsBefore).toMatchObject({ cards: 1, wallets: 1, plans: 1 });
    expect(rowsBefore.statements).toBeGreaterThan(0);
    expect(rowsBefore.recurring).toBe(1);
    expect(rowsBefore.notifications).toBeGreaterThan(0);

    // The preview: allowed, with what goes (counts, never an amount).
    const p = (await previewAs(primary, c.id)).body.data;
    expect(p.allowed, JSON.stringify(p.blockers)).toBe(true);
    const related = Object.fromEntries(p.related.map((r: { label: string; count: number }) => [r.label, r.count]));
    expect(related['خطط تقسيط (تُحذف)']).toBe(1);
    expect(related['أقساط في جداولها (تُحذف)']).toBe(6);
    expect(related['منها أقساط غير مدفوعة أو مجدولة']).toBe(5);
    expect(related['سدادات أقساط مسجلة (تُحذف)']).toBe(1);
    expect(related['معاملات متكررة على البطاقة (تُحذف)']).toBe(1);
    expect(related['إجراءات المساعد الذكي المعلقة (تُلغى)']).toBe(1);
    expect(JSON.stringify(p)).not.toContain(owed);

    const res = await purgeAs(primary, c.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    // Gone: card, wallet, statements, charges, plan, lines, payments, its expenses, recurring rule, reminders; no orphans.
    expect(await cardRows(c.id, c.walletId)).toEqual({ cards: 0, wallets: 0, statements: 0, charges: 0, plans: 0, orphan_lines: 0, orphan_payments: 0, expenses: 0, incomes: 0, recurring: 0, notifications: 0 });
    expect((await ctx.rawDb.query(`SELECT status FROM ai_actions WHERE payload->>'cardId' = $1`, [String(c.id)])).rows).toEqual([{ status: 'cancelled' }]);
    // Not in the card list, the deleted list, the wallets, the support section; not restorable.
    const o = await overview();
    expect(o.cards.map((x: { id: number }) => x.id)).toEqual([keep.id]);
    expect(o.deletedCards).toEqual([]);
    expect((await walletList()).some((w) => w.id === c.walletId)).toBe(false);
    expect((await as(primary, 'GET', `${base()}/sections/cards`)).body.data.records.map((r: { id: number }) => r.id)).toEqual([keep.id]);
    expect((await ctx.post(`/api/credit-cards/${c.id}/restore?date=${TODAY}`, {})).status).toBe(404);
    expect((await ctx.get(`/api/credit-cards/${c.id}?date=${TODAY}`)).status).toBe(404);

    // Its debt and installments no longer count anywhere; the other card's do, unchanged.
    expect(o.totals.outstanding).toBe(before.keep.outstanding);
    expect(JSON.stringify(o.calendar)).not.toContain(`"cardId":${c.id}`);
    const salary = (await ctx.get('/api/salary/plan?year=2026&month=11&date=2026-10-25')).body.data;
    expect(JSON.stringify(salary)).not.toContain(`"cardId":${c.id}`);
    expect(JSON.stringify(salary)).toContain(`"cardId":${keep.id}`);
    expect((await ctx.get(`/api/credit-cards/${keep.id}?date=${TODAY}`)).body.data.figures).toEqual(before.keep);

    // No money row was written and no other wallet moved; other users untouched.
    expect(await balanceOf(ctx, bank)).toBe(before.bank);
    expect(await balanceOf(ctx, keep.walletId)).toBe(before.keepWallet);
    expect(await count(ctx, 'wallet_transfers')).toBe(before.transfers);
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM expense_transactions WHERE wallet_id <> $1', [c.walletId])).rows[0]!.n).toBe(before.otherExpenses);
    expect((await ctx.rawDb.query(`SELECT (SELECT count(*) FROM credit_cards WHERE user_id = $1) AS c, (SELECT count(*) FROM expense_transactions WHERE user_id = $1) AS e`, [stranger.id])).rows).toEqual(before.stranger.rows);

    // Reports: the card's spending and its debt leave them; net position rises by exactly what the card owed.
    // A card's debt is a liability of its own (never inside the wallets' total): the card debt falls by what it
    // owed, the wallets' total does not move.
    const report = (await ctx.get('/api/reports/monthly?year=2026&month=10')).body.data;
    expect(Number(report.money.netFinancialPosition)).toBeCloseTo(Number(before.report.money.netFinancialPosition) + Number(owed), 2);
    expect(Number(report.money.creditCardDebt)).toBeCloseTo(Number(before.report.money.creditCardDebt) - Number(owed), 2);
    expect(report.money.totalWalletBalance).toBe(before.report.money.totalWalletBalance);

    // Audited with the reason and what was removed (counts only); the audit row outlives the card.
    const [entry] = await audit();
    expect(entry).toMatchObject({ action: 'card.purge', outcome: 'succeeded', reason: REASON, admin_id: primary.id, entity_id: c.id });
    expect(entry!.summary.removed).toMatchObject({ plans: 1, installments: 6, unpaidInstallments: 5, recurring: 1 });
    expect(entry!.summary.after).toEqual({ removed: true });
    expect(JSON.stringify(entry!.summary)).not.toContain(owed);
    // The user is told.
    expect((await ctx.rawDb.query(`SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'support_change'`, [user.id])).rows).toHaveLength(1);

    // Nothing brings it back: reminders, the daily jobs (recurring, card notices), the AI assistant's confirm, a retry.
    expect((await cardNotifications(ctx.db, '2026-11-08')).filter((n) => JSON.stringify(n).includes(`/credit-cards/${c.id}`))).toEqual([]);
    const jobs = await ctx.app.inject({ method: 'GET', url: '/api/internal/daily-jobs', headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } });
    expect(jobs.statusCode).toBe(200);
    expect((await purgeAs(primary, c.id)).status).toBe(404);
    expect(await cardRows(c.id, c.walletId)).toMatchObject({ cards: 0, wallets: 0, expenses: 0, recurring: 0, notifications: 0 });
  });

  it('records shared with another wallet block it: a card payment from the bank — listed, nothing changed, the refusal audited', async () => {
    const c = await newCard('بطاقة مسددة');
    expect((await buy(c.id, '1000', '2026-10-05')).status).toBe(201);
    expect((await ctx.post(`/api/credit-cards/${c.id}/repayments?date=${TODAY}`, { fromWalletId: bank, date: '2026-10-12', amount: '400' })).status).toBe(201);
    const before = { rows: await cardRows(c.id, c.walletId), bank: await balanceOf(ctx, bank), transfers: await count(ctx, 'wallet_transfers') };

    const p = (await previewAs(primary, c.id)).body.data;
    expect(p.allowed).toBe(false);
    expect(p.blockers).toHaveLength(1);
    expect(p.blockers[0]).toContain('تحويلات بين محفظة البطاقة ومحافظ أخرى');
    expect(p.blockers[0]).toContain(': 1');

    const res = await purgeAs(primary, c.id);
    expect(res.status).toBe(422);
    expect({ rows: await cardRows(c.id, c.walletId), bank: await balanceOf(ctx, bank), transfers: await count(ctx, 'wallet_transfers') }).toEqual(before);
    expect((await audit()).map((a) => [a.action, a.outcome, a.error_code])).toEqual([['card.purge', 'failed', 'BUSINESS_RULE']]);

    // Once the payment is undone (by the user, on the card page), the card can go — and the bank keeps what it had after the undo.
    const transfer = (await ctx.rawDb.query<{ id: number }>('SELECT id FROM wallet_transfers WHERE to_wallet_id = $1', [c.walletId])).rows[0]!.id;
    expect((await ctx.post(`/api/credit-cards/${c.id}/repayments/${transfer}/reverse?date=${TODAY}`, { reason: 'سداد مكرر' })).status).toBe(200);
    const bankAfterUndo = await balanceOf(ctx, bank);
    expect((await purgeAs(primary, c.id)).status).toBe(200);
    expect(await balanceOf(ctx, bank)).toBe(bankAfterUndo);
    expect(await cardRows(c.id, c.walletId)).toMatchObject({ cards: 0, wallets: 0 });
  });

  it('a preferred-wallet link is removed, the record stays', async () => {
    const c = await newCard('بطاقة مفضلة');
    const assoc = await ctx.post('/api/associations', { name: 'جمعية', startDate: '2026-10-01', installmentsCount: 10, shareAmount: '1000' });
    expect(assoc.status, JSON.stringify(assoc.body)).toBe(201);
    await ctx.rawDb.query('UPDATE associations SET default_wallet_id = $2 WHERE id = $1', [assoc.body.data.id, c.walletId]);
    expect((await previewAs(primary, c.id)).body.data.related.find((x: { label: string }) => x.label.startsWith('محفظة مفضلة')).count).toBe(1);
    expect((await purgeAs(primary, c.id)).status).toBe(200);
    expect((await ctx.rawDb.query('SELECT default_wallet_id FROM associations WHERE id = $1', [assoc.body.data.id])).rows).toEqual([{ default_wallet_id: null }]);
  });

  it('all or nothing: a failure part-way rolls every change back (and is audited as failed)', async () => {
    const c = await fullCard();
    const rows = await cardRows(c.id, c.walletId);
    // Make the very last step (deleting the card's wallet) fail.
    await ctx.rawDb.query(`CREATE FUNCTION zz_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated failure'; END $$`);
    await ctx.rawDb.query(`CREATE TRIGGER zz_fail BEFORE DELETE ON wallets FOR EACH ROW EXECUTE FUNCTION zz_fail()`);
    const res = await purgeAs(primary, c.id);
    expect(res.status).toBe(500);
    expect(await cardRows(c.id, c.walletId)).toEqual(rows);
    expect((await ctx.rawDb.query(`SELECT status FROM ai_actions WHERE payload->>'cardId' = $1`, [String(c.id)])).rows).toEqual([{ status: 'pending' }]);
    expect((await audit()).map((a) => [a.action, a.outcome])).toEqual([['card.purge', 'failed']]);
    await ctx.rawDb.query('DROP TRIGGER zz_fail ON wallets');
    expect((await purgeAs(primary, c.id)).status).toBe(200);
  });

  it('a record that changed after the preview is refused (the preview must be seen again)', async () => {
    const c = await newCard('بطاقة متغيرة');
    const p = (await previewAs(primary, c.id)).body.data;
    expect((await buy(c.id, '100', '2026-10-20')).status).toBe(201);
    const res = await as(primary, 'POST', `${base()}/actions`, { action: 'card.purge', entityId: c.id, reason: REASON, confirm: true, fingerprint: p.fingerprint, password: TEST_PASSWORD, confirmText: p.confirmText });
    expect(res.status).toBe(409);
    expect(await cardRows(c.id, c.walletId)).toMatchObject({ cards: 1, wallets: 1, expenses: 1 });
  });
});

describe('at the same time', () => {
  beforeEach(async () => {
    await ctx.close();
    await setup(3);
  });

  it('two deletions of the same card: one succeeds, the other finds nothing — no partial state', async () => {
    const c = await fullCard();
    const p = (await previewAs(primary, c.id)).body.data;
    const body = { action: 'card.purge', entityId: c.id, reason: REASON, confirm: true, fingerprint: p.fingerprint, password: TEST_PASSWORD, confirmText: p.confirmText };
    const results = await Promise.all([as(primary, 'POST', `${base()}/actions`, body), as(primary, 'POST', `${base()}/actions`, body)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(await cardRows(c.id, c.walletId)).toMatchObject({ cards: 0, wallets: 0, plans: 0, orphan_lines: 0, orphan_payments: 0, expenses: 0 });
  });
});
