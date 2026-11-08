/**
 * User management & support: who may use it, what an administrator sees (a
 * user's records without any amount), and the repair actions — run through
 * the app's own card and wallet rules, previewed, confirmed with a reason
 * (and the administrator's password to delete), refused when stale, rolled
 * back as a whole on failure, and audited (append-only) every time.
 */
import { randomUUID } from 'node:crypto';
import { addDays, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, type TestUser, TEST_PASSWORD, balanceOf, count, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let admin: TestUser;
let user: TestUser;
let food: number;

beforeEach(async () => {
  ctx = await createTestContext();
  user = ctx.user;
  admin = await ctx.registerUser(`admin.${randomUUID().slice(0, 8)}@example.com`, testPhone());
  await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [admin.id]);
  food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
});
afterEach(() => ctx.close());

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const as = (u: TestUser | null, method: Method, url: string, body?: unknown) => ctx.request(method, url, body, u?.cookie);
const base = (userId = user.id) => `/api/admin/support/users/${userId}`;
const sectionOf = (name: string, userId = user.id) => as(admin, 'GET', `${base(userId)}/sections/${name}`);
const previewOf = (action: string, entityId: number, extra: Record<string, unknown> = {}) => as(admin, 'POST', `${base()}/preview`, { action, entityId, ...extra });
const REASON = 'طلب دعم رقم 4521: المستخدم لا يستطيع حذف البطاقة';
async function run(action: string, entityId: number, extra: Record<string, unknown> = {}) {
  const p = await previewOf(action, entityId, extra);
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  return as(admin, 'POST', `${base()}/actions`, { action, entityId, reason: REASON, confirm: true, fingerprint: p.body.data.fingerprint, ...extra });
}
const audit = async () => (await ctx.rawDb.query<{ action: string; outcome: string; error_code: string | null; reason: string; admin_id: number; target_user_id: number; entity_id: number; summary: any; request_id: string | null }>('SELECT * FROM admin_actions ORDER BY id')).rows;

const TODAY = '2026-10-25';
// The real clock, not TODAY: the app refuses a recurring rule that starts in the past, and it reads today's date itself.
const RULE_START = addDays(today(), 1);
const newCard = async (name = 'بطاقة الدعم') => {
  const res = await ctx.post('/api/credit-cards', { name, creditLimit: '30000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2025-01-01' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data as { id: number; walletId: number };
};
const buy = (id: number, amount: string) => ctx.post(`/api/credit-cards/${id}/purchases?date=${TODAY}`, { date: '2026-10-10', amount, categoryId: food, description: 'مشتريات خاصة' });
/** Everything a support action must leave as it was. */
const ledger = async (walletIds: number[]) => ({
  expenses: await count(ctx, 'expense_transactions'),
  incomes: await count(ctx, 'income_transactions'),
  transfers: await count(ctx, 'wallet_transfers'),
  statements: await count(ctx, 'credit_card_statements'),
  plans: await count(ctx, 'credit_card_installment_plans'),
  balances: await Promise.all(walletIds.map((w) => balanceOf(ctx, w))),
});

describe('who may use it', () => {
  it('administrators only — signed out 401, a user 403 — and never on their own or another administrator’s account', async () => {
    const other = await ctx.registerUser('second.admin@example.com', testPhone());
    await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [other.id]);
    const urls: [Method, string, unknown?][] = [
      ['GET', `${base()}/sections/wallets`],
      ['GET', `${base()}/diagnostics`],
      ['POST', `${base()}/preview`, { action: 'wallet.archive', entityId: 1 }],
      ['POST', `${base()}/actions`, { action: 'wallet.archive', entityId: 1, reason: REASON, confirm: true, fingerprint: 'a'.repeat(64) }],
      ['GET', `${base()}/audit`],
      ['GET', '/api/admin/support/audit'],
    ];
    for (const [m, url, body] of urls) {
      expect((await as(null, m, url, body)).status, url).toBe(401);
      expect((await as(user, m, url, body)).status, url).toBe(403);
    }
    expect((await sectionOf('wallets', admin.id)).status).toBe(403);
    expect((await sectionOf('wallets', other.id)).status).toBe(403);
    expect((await sectionOf('wallets', 999_999)).status).toBe(404);
    expect((await sectionOf('nothing')).status).toBe(400);
    // Refusals of actions are audited too.
    const own = await as(admin, 'POST', `${base(other.id)}/actions`, { action: 'wallet.archive', entityId: 1, reason: REASON, confirm: true, fingerprint: 'a'.repeat(64) });
    expect(own.status).toBe(403);
    expect((await audit()).map((a) => [a.target_user_id, a.outcome, a.error_code])).toEqual([[other.id, 'failed', 'FORBIDDEN']]);
  });

  it('another account’s record is "not found": ids only reach the chosen account’s rows', async () => {
    const other = await ctx.registerUser('other@example.com', testPhone());
    const theirs = (await ctx.request('POST', '/api/credit-cards', { name: 'بطاقتهم', creditLimit: '1000', repaymentMode: 'purchase_days', repaymentDays: 30, openingDate: '2025-01-01' }, other.cookie)).body.data;
    expect((await previewOf('card.disable', theirs.id)).status).toBe(404);
    expect((await previewOf('wallet.archive', theirs.walletId)).status).toBe(404);
    expect((await as(admin, 'POST', `${base()}/actions`, { action: 'card.disable', entityId: theirs.id, reason: REASON, confirm: true, fingerprint: 'a'.repeat(64) })).status).toBe(404);
    expect((await ctx.rawDb.query('SELECT status FROM credit_cards WHERE id = $1', [theirs.id])).rows[0]).toEqual({ status: 'active' });
  });
});

describe('finding and browsing an account', () => {
  it('search by account number, name or email; sections list only that account’s records and never an amount; looking changes nothing', async () => {
    await ctx.rawDb.query(`UPDATE users SET full_name = 'منى عبد الرحمن' WHERE id = $1`, [user.id]);
    for (const search of [`#${user.id}`, String(user.id), 'عبد الرحمن', user.email.slice(0, 6)]) {
      const res = await as(admin, 'GET', `/api/admin/users?search=${encodeURIComponent(search)}`);
      expect(res.body.data.items.map((u: { id: number }) => u.id), search).toContain(user.id);
    }
    const wallet = await createWallet(ctx, 'المحفظة السرية', '12345.67');
    await ctx.post('/api/expenses', { date: '2026-10-05', amount: '230.40', walletId: wallet, categoryId: food, description: 'وصف خاص جداً' });
    const card = await newCard();
    await buy(card.id, '987.65');
    const other = await ctx.registerUser('neighbour@example.com', testPhone());
    await ctx.request('POST', '/api/wallets', { name: 'محفظة الجار', type: 'cash', openingBalance: '50', openingDate: '2026-01-01' }, other.cookie);

    const before = { statements: await count(ctx, 'credit_card_statements'), audit: await count(ctx, 'audit_log') };
    const all: string[] = [];
    for (const name of ['wallets', 'cards', 'transactions', 'installments', 'associations', 'metals', 'investments', 'certificates', 'recurring', 'subscription']) {
      const res = await sectionOf(name);
      expect(res.status, `${name} ${JSON.stringify(res.body)}`).toBe(200);
      all.push(JSON.stringify(res.body));
    }
    const text = all.join('\n');
    expect(text).toContain('المحفظة السرية');
    expect(text).toContain('بطاقة الدعم');
    expect(text).not.toContain('محفظة الجار');
    for (const secret of ['12345', '230.4', '987.65', '987', 'وصف خاص', 'مشتريات خاصة']) expect(text, secret).not.toContain(secret);
    const wallets = (await sectionOf('wallets')).body.data;
    const w = wallets.records.find((r: { id: number }) => r.id === wallet);
    expect(w.fields.find((f: { label: string }) => f.label === 'الرصيد صفر').value).toBe(false);
    expect(w.actions).toEqual(['wallet.rename', 'wallet.archive', 'wallet.delete']);
    // A card's wallet is managed through its card.
    expect(wallets.records.find((r: { id: number }) => r.id === card.walletId).actions).toEqual([]);
    expect((await sectionOf('transactions')).body.data.total).toBe(2);
    // Looking leaves no trace in the user's data; it is in the security log.
    expect({ statements: await count(ctx, 'credit_card_statements'), audit: await count(ctx, 'audit_log') }).toEqual(before);
    const views = await ctx.rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM security_events WHERE kind = 'admin_support_viewed' AND user_id = $1`, [admin.id]);
    expect(views.rows[0]!.n).toBe(12); // ten sections, then wallets and transactions again
  });
});

describe('the card a user cannot delete', () => {
  it('preview explains the history is kept; deleting needs a reason and the admin’s password; every record stays; restore brings it back; all audited and the user told', async () => {
    const bank = await createWallet(ctx, 'البنك', '5000.00', '2025-01-01');
    const card = await newCard();
    expect((await buy(card.id, '400')).status).toBe(201);
    const p = (await previewOf('card.delete', card.id)).body.data;
    expect(p).toMatchObject({ action: 'card.delete', allowed: true, sensitive: true, changesHistory: false, changesBalances: false, reversible: true, target: { userId: user.id, email: user.email } });
    expect(p.effects.join(' ')).toContain('تبقى كل مشترياتها');
    expect(p.related).toContainEqual({ label: 'حركات (مشتريات وسداد)', count: 1 });
    const before = await ledger([bank, card.walletId]);

    const send = (extra: Record<string, unknown>) => as(admin, 'POST', `${base()}/actions`, { action: 'card.delete', entityId: card.id, confirm: true, fingerprint: p.fingerprint, reason: REASON, ...extra });
    expect((await send({ reason: 'قصير' })).status).toBe(400);
    expect((await send({ confirm: false, password: TEST_PASSWORD })).status).toBe(400);
    expect((await send({})).status).toBe(400);
    expect((await send({ password: 'not-the-password' })).body.error.code).toBe('INVALID_PASSWORD');
    const done = await send({ password: TEST_PASSWORD });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.data.record).toMatchObject({ id: card.id, status: 'deleted' });

    expect(await ledger([bank, card.walletId])).toEqual(before);
    expect((await ctx.rawDb.query('SELECT deleted_at IS NOT NULL AS deleted, status FROM credit_cards WHERE id = $1', [card.id])).rows[0]).toEqual({ deleted: true, status: 'disabled' });
    const rows = await audit();
    // Invalid requests (short reason, not confirmed) never start; a missing or wrong password is an audited failure.
    expect(rows.map((a) => [a.action, a.outcome, a.error_code])).toEqual([
      ['card.delete', 'failed', 'INVALID_PASSWORD'],
      ['card.delete', 'failed', 'INVALID_PASSWORD'],
      ['card.delete', 'succeeded', null],
    ]);
    expect(rows[2]).toMatchObject({ admin_id: admin.id, target_user_id: user.id, entity_id: card.id, reason: REASON, summary: { before: { status: 'active' }, after: { status: 'deleted' } } });
    expect(rows[2]!.request_id).toBeTruthy();
    expect(JSON.stringify(rows)).not.toContain('400');
    const notes = (await ctx.get('/api/notifications')).body.data.items;
    expect(notes.some((n: { type: string }) => n.type === 'support_change')).toBe(true);

    const restored = await run('card.restore', card.id);
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect((await ctx.rawDb.query('SELECT deleted_at, status FROM credit_cards WHERE id = $1', [card.id])).rows[0]).toEqual({ deleted_at: null, status: 'active' });
    expect(await ledger([bank, card.walletId])).toEqual(before);
  });

  it('a card that owes can’t be archived: the preview gives the card rule’s reason without the amount, and confirming is refused', async () => {
    const card = await newCard();
    await buy(card.id, '750.25');
    const p = (await previewOf('card.archive', card.id)).body.data;
    expect(p.allowed).toBe(false);
    expect(p.blockers.join(' ')).toContain('مستحق');
    expect(JSON.stringify({ ...p, fingerprint: null })).not.toContain('750');
    const res = await as(admin, 'POST', `${base()}/actions`, { action: 'card.archive', entityId: card.id, reason: REASON, confirm: true, fingerprint: p.fingerprint });
    expect(res.status).toBe(422);
    expect(res.body.error.message).not.toContain('750');
    expect((await ctx.rawDb.query('SELECT status FROM credit_cards WHERE id = $1', [card.id])).rows[0]).toEqual({ status: 'active' });
    // The card rule's own code.
    expect((await audit()).map((a) => [a.outcome, a.error_code])).toEqual([['failed', 'INVALID_STATE']]);
  });
});

describe('wallets', () => {
  it('in use: delete refused (archive instead); with a balance: archive refused, amount hidden; an empty one renames, archives, restores and is deleted', async () => {
    const used = await createWallet(ctx, 'محفظة مستخدمة', '500.00');
    await ctx.post('/api/expenses', { date: '2026-10-05', amount: '120', walletId: used, categoryId: food });
    const before = await ledger([used]);
    const del = (await previewOf('wallet.delete', used)).body.data;
    expect(del.allowed).toBe(false);
    expect(del.blockers.join(' ')).toContain('أرشفته');
    const arch = (await previewOf('wallet.archive', used)).body.data;
    expect(arch.allowed).toBe(false);
    expect(JSON.stringify(arch)).not.toMatch(/380/);
    expect((await run('wallet.delete', used, { password: TEST_PASSWORD })).status).toBe(422);
    expect(await ledger([used])).toEqual(before);

    const empty = await createWallet(ctx, 'محفظة فارغة');
    expect((await run('wallet.rename', empty, { name: 'محفظة قديمة' })).status).toBe(200);
    expect((await run('wallet.archive', empty)).status).toBe(200);
    expect((await previewOf('wallet.archive', empty)).body.data.blockers).toEqual(['المحفظة مؤرشفة بالفعل']);
    expect((await run('wallet.restore', empty)).status).toBe(200);
    expect((await ctx.rawDb.query('SELECT name, status FROM wallets WHERE id = $1', [empty])).rows[0]).toEqual({ name: 'محفظة قديمة', status: 'active' });
    expect((await run('wallet.delete', empty, { password: TEST_PASSWORD })).status).toBe(200);
    expect(await count(ctx, 'wallets')).toBeGreaterThan(0);
    expect((await ctx.rawDb.query('SELECT 1 FROM wallets WHERE id = $1', [empty])).rows).toHaveLength(0);
    expect(await ledger([used])).toEqual(before);
    // Renaming follows the app's own rules (no duplicate active name).
    const twin = await createWallet(ctx, 'توأم');
    expect((await previewOf('wallet.rename', twin, { name: 'محفظة مستخدمة' })).body.data.allowed).toBe(false);
  });

  it('a card’s wallet is changed only through the card', async () => {
    const card = await newCard();
    const p = (await previewOf('wallet.archive', card.walletId)).body.data;
    expect(p.allowed).toBe(false);
    expect(p.blockers[0]).toContain('استخدم إجراءات البطاقة');
  });
});

describe('safety', () => {
  it('a preview that went stale is refused; two confirmations of one preview run once', async () => {
    const card = await newCard();
    const p = (await previewOf('card.disable', card.id)).body.data;
    await buy(card.id, '10');
    const stale = await as(admin, 'POST', `${base()}/actions`, { action: 'card.disable', entityId: card.id, reason: REASON, confirm: true, fingerprint: p.fingerprint });
    expect(stale.status).toBe(409);
    expect((await ctx.rawDb.query('SELECT status FROM credit_cards WHERE id = $1', [card.id])).rows[0]).toEqual({ status: 'active' });

    const fresh = (await previewOf('card.disable', card.id)).body.data;
    const body = { action: 'card.disable', entityId: card.id, reason: REASON, confirm: true, fingerprint: fresh.fingerprint };
    const results = await Promise.all([as(admin, 'POST', `${base()}/actions`, body), as(admin, 'POST', `${base()}/actions`, body)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await audit()).map((a) => [a.outcome, a.error_code])).toEqual([
      ['failed', 'CONFLICT'],
      ['succeeded', null],
      ['failed', 'CONFLICT'],
    ]);
  });

  it('a step that fails part-way rolls the whole repair back, and the attempt is audited as failed', async () => {
    const card = await newCard();
    // The card row is updated first, then its wallet: make the wallet update fail.
    await ctx.rawDb.exec(`CREATE FUNCTION zz_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'disk full'; END; $$ LANGUAGE plpgsql`);
    await ctx.rawDb.exec(`CREATE TRIGGER zz_fail BEFORE UPDATE ON wallets FOR EACH ROW WHEN (NEW.id = ${card.walletId}) EXECUTE FUNCTION zz_fail()`);
    const res = await run('card.disable', card.id);
    expect(res.status).toBe(500);
    await ctx.rawDb.exec('DROP TRIGGER zz_fail ON wallets; DROP FUNCTION zz_fail()');
    expect((await ctx.rawDb.query('SELECT status FROM credit_cards WHERE id = $1', [card.id])).rows[0]).toEqual({ status: 'active' });
    expect((await audit()).map((a) => [a.action, a.outcome, a.error_code])).toEqual([['card.disable', 'failed', 'FAILED']]);
    expect(await count(ctx, 'notifications')).toBe((await ctx.rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND type <> 'support_change'`, [user.id])).rows[0]!.n);
  });

  it('the audit is append-only: no update or delete', async () => {
    const empty = await createWallet(ctx, 'للأرشفة');
    await run('wallet.archive', empty);
    await expect(ctx.rawDb.query(`UPDATE admin_actions SET reason = 'تم تغيير السبب لاحقاً'`)).rejects.toThrow(/append-only/);
    await expect(ctx.rawDb.query('DELETE FROM admin_actions')).rejects.toThrow(/append-only/);
    expect(await audit()).toHaveLength(1);
  });
});

describe('diagnostics', () => {
  it('read-only findings; the card-wallet repair runs through the card rules and clears the finding; nothing financial changes', async () => {
    const card = await newCard();
    const money = await createWallet(ctx, 'محفظة مخفية', '300.00');
    await ctx.post('/api/recurring-transactions', { kind: 'expense', name: 'اشتراك شهري', amount: '20', walletId: money, categoryId: food, frequency: 'monthly', startDate: RULE_START, autoCreate: false });
    // Drift that the app's own screens would never produce.
    await ctx.rawDb.query(`UPDATE wallets SET status = 'archived' WHERE id IN ($1, $2)`, [card.walletId, money]);
    const before = await ledger([money, card.walletId]);
    const issues = (await as(admin, 'GET', `${base()}/diagnostics`)).body.data;
    expect(issues.map((i: { code: string; record: { id: number }; action: string | null }) => [i.code, i.record.id, i.action])).toEqual([
      ['card_wallet_status', card.id, 'card.sync_wallet'],
      ['archived_wallet_balance', money, 'wallet.restore'],
      ['recurring_unusable_wallet', expect.any(Number), null],
    ]);
    expect(JSON.stringify(issues)).not.toContain('300');
    expect(await ledger([money, card.walletId])).toEqual(before);

    expect((await run('card.sync_wallet', card.id)).status).toBe(200);
    expect((await ctx.rawDb.query('SELECT status FROM wallets WHERE id = $1', [card.walletId])).rows[0]).toEqual({ status: 'active' });
    expect((await previewOf('card.sync_wallet', card.id)).body.data.blockers[0]).toContain('لا يوجد ما يُصلح');
    const after = (await as(admin, 'GET', `${base()}/diagnostics`)).body.data;
    expect(after.map((i: { code: string }) => i.code)).toEqual(['archived_wallet_balance', 'recurring_unusable_wallet']);
    expect(await ledger([money, card.walletId])).toEqual(before);
  });
});

describe('the audit log', () => {
  it('per account and for all, newest first, administrators only', async () => {
    const a = await createWallet(ctx, 'أ');
    await run('wallet.archive', a);
    await run('wallet.restore', a);
    const mine = (await as(admin, 'GET', `${base()}/audit`)).body.data;
    expect(mine.map((e: { action: string }) => e.action)).toEqual(['wallet.restore', 'wallet.archive']);
    expect(mine[0]).toMatchObject({ admin: { id: admin.id, email: admin.email }, targetUserId: user.id, targetEmail: user.email, reason: REASON, outcome: 'succeeded' });
    const all = (await as(admin, 'GET', '/api/admin/support/audit?limit=1')).body.data;
    expect(all).toHaveLength(1);
    const older = (await as(admin, 'GET', `/api/admin/support/audit?before=${all[0].id}`)).body.data;
    expect(older.map((e: { action: string }) => e.action)).toEqual(['wallet.archive']);
  });
});
