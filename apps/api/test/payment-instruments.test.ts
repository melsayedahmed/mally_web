/**
 * Payment instruments (P1·S4) through the API: an instrument says how a wallet's money is reached and holds no balance
 * of its own. A bank account's debit card and its InstaPay draw on the same wallet (its money counted once); a
 * standalone e-wallet stays its own wallet; a credit card stays a liability and takes no instrument. Relinking changes
 * where future records go, never a record already made; an instrument in use is archived, never deleted. Names are
 * unique within a wallet; a wallet with active instruments isn't archived, one with any instrument isn't deleted.
 * Every account sees only its own instruments, every change is audited, and no balance or report figure moves.
 */
import { today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TEST_PASSWORD, type TestContext, type TestUser, balanceOf, createTestContext, createWallet, idOf, testPhone } from './helpers';

let ctx: TestContext;
let bank: number;
let vf: number;
let card: { id: number; walletId: number };
const T = today();

async function ok<R = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<R> {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data as R;
}
async function refused(p: Promise<{ status: number; body: any }>, status: number, message?: RegExp) {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  if (message) expect(res.body.error.message).toMatch(message);
  return res.body;
}
const as = (u: TestUser) => ({
  get: (url: string) => ctx.request('GET', url, undefined, u.cookie),
  patch: (url: string, body: unknown) => ctx.request('PATCH', url, body, u.cookie),
  del: (url: string) => ctx.request('DELETE', url, undefined, u.cookie),
  post: (url: string, body: unknown) => ctx.request('POST', url, body, u.cookie),
});
const instrument = (body: Record<string, unknown>, status = 201) => ok<{ id: number; walletId: number; status: string; lastFour: string | null; usageCount: number }>(ctx.post('/api/instruments', body), status);

/** Every money figure the account shows: each wallet's balance, and the month's report money lines. */
async function figures() {
  const wallets = (await ok<{ id: number; balance: { balance: string } }[]>(ctx.get('/api/wallets?status=all'))).map((w) => [w.id, w.balance.balance]);
  const report = await ok<{ money: unknown; summary: unknown }>(ctx.get(`/api/reports/monthly?year=${T.slice(0, 4)}&month=${Number(T.slice(5, 7))}`));
  const movements = (await ctx.rawDb.query('SELECT count(*)::int AS n FROM wallet_movements')).rows[0];
  return { wallets, money: report.money, summary: report.summary, movements };
}

/** A record made with an instrument (S5 adds this to the API; here it is written as the database allows). */
async function expenseWith(walletId: number, instrumentId: number, amount = '100.00'): Promise<number> {
  const food = await idOf(ctx, 'expense_categories', 'أكل');
  const id = (await ok<{ id: number }>(ctx.post('/api/expenses', { date: T, amount, walletId, categoryId: food }), 201)).id;
  await ctx.rawDb.query('UPDATE expense_transactions SET instrument_id = $2 WHERE id = $1', [id, instrumentId]);
  return id;
}

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'حساب الأهلي', '5000.00');
  vf = (await ok<{ id: number }>(ctx.post('/api/wallets', { name: 'فودافون كاش التجربة', type: 'e_wallet', openingBalance: '300', openingDate: '2026-01-01' }), 201)).id;
  card = await ok(ctx.post('/api/credit-cards', { name: 'فيزا', creditLimit: '10000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2026-01-01' }), 201);
});
afterEach(async () => ctx.close());

describe('instruments hold no balance', () => {
  it('a debit card and InstaPay on one bank account: listed with it, and not one figure moves', async () => {
    const before = await figures();
    const debit = await instrument({ walletId: bank, kind: 'debit_card', name: 'كارت الأهلي', lastFour: '1234' });
    const instapay = await instrument({ walletId: bank, kind: 'instapay', name: 'إنستاباي' });
    expect(debit).toMatchObject({ walletId: bank, status: 'active', lastFour: '1234', usageCount: 0 });
    expect(debit).not.toHaveProperty('balance');
    expect(debit).not.toHaveProperty('openingBalance');
    const listed = await ok<{ id: number }[]>(ctx.get(`/api/instruments?walletId=${bank}`));
    expect(listed.map((i) => i.id).sort()).toEqual([debit.id, instapay.id].sort());
    // The standalone e-wallet stays a wallet of its own, its balance its own.
    expect(await balanceOf(ctx, vf)).toBe('300.00');
    expect(await figures()).toEqual(before);
  });

  it('never on a credit card (a liability of its own), an archived wallet, or another account’s wallet', async () => {
    await refused(ctx.post('/api/instruments', { walletId: card.walletId, kind: 'debit_card', name: 'x' }), 422, /بطاقة ائتمان/);
    const old = await createWallet(ctx, 'قديمة', '0.00');
    await ok(ctx.patch(`/api/wallets/${old}`, { status: 'archived' }));
    await refused(ctx.post('/api/instruments', { walletId: old, kind: 'other', name: 'x' }), 422, /مؤرشفة/);
    const b = await ctx.registerUser('b.instruments@example.com', testPhone());
    await refused(as(b).post('/api/instruments', { walletId: bank, kind: 'other', name: 'x' }), 422, /غير موجودة/);
  });

  it('keeps only the last four digits: anything else is refused; an omitted field stays, an empty one clears', async () => {
    for (const lastFour of ['12345', '4111111111111111', 'abcd']) {
      await refused(ctx.post('/api/instruments', { walletId: bank, kind: 'debit_card', name: 'x', lastFour }), 400);
    }
    await refused(ctx.post('/api/instruments', { walletId: bank, kind: 'debit_card', name: 'x', cvv: '123' }), 400);
    const i = await instrument({ walletId: bank, kind: 'debit_card', name: 'كارت', lastFour: '9876' });
    expect(await ok(ctx.patch(`/api/instruments/${i.id}`, { name: 'كارت الأهلي' }))).toMatchObject({ lastFour: '9876', name: 'كارت الأهلي' });
    expect(await ok(ctx.patch(`/api/instruments/${i.id}`, { lastFour: '' }))).toMatchObject({ lastFour: null });
  });
});

describe('names', () => {
  it('unique within a wallet among those not archived; the same name may be on another wallet', async () => {
    const a = await instrument({ walletId: bank, kind: 'banking_app', name: 'التطبيق' });
    await refused(ctx.post('/api/instruments', { walletId: bank, kind: 'other', name: '  التطبيق ' }), 409);
    await instrument({ walletId: vf, kind: 'wallet_app', name: 'التطبيق' });
    // Archiving frees the name in its wallet.
    await ok(ctx.patch(`/api/instruments/${a.id}`, { status: 'archived' }));
    await instrument({ walletId: bank, kind: 'banking_app', name: 'التطبيق' });
  });
});

describe('relinking', () => {
  it('moves only the instrument: a record made with it keeps its wallet, and every balance stays', async () => {
    const debit = await instrument({ walletId: bank, kind: 'debit_card', name: 'كارت' });
    const spent = await expenseWith(bank, debit.id, '250.00');
    const before = await figures();
    const moved = await ok<{ walletId: number; usageCount: number }>(ctx.patch(`/api/instruments/${debit.id}`, { walletId: vf }));
    expect(moved).toMatchObject({ walletId: vf, usageCount: 1 });
    const row = (await ctx.rawDb.query<{ wallet_id: number; amount: string; instrument_id: number }>('SELECT wallet_id, amount::text, instrument_id FROM expense_transactions WHERE id = $1', [spent])).rows[0];
    expect(row).toEqual({ wallet_id: bank, amount: '250.00', instrument_id: debit.id });
    expect(await figures()).toEqual(before);
    expect(await balanceOf(ctx, bank)).toBe('4750.00');
    expect(await balanceOf(ctx, vf)).toBe('300.00');
    // Audited: the relink is in the account's audit log.
    const audit = (await ctx.rawDb.query(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'payment_instruments' AND action = 'UPDATE'`)).rows[0];
    expect(audit).toEqual({ n: 1 });
  });
});

describe('removing', () => {
  it('an unused instrument is deleted; one a record was made with is archived, its history kept', async () => {
    const unused = await instrument({ walletId: bank, kind: 'other', name: 'غير مستخدمة' });
    expect(await ok(ctx.del(`/api/instruments/${unused.id}`))).toEqual({ deleted: true, instrument: null });
    await refused(ctx.get(`/api/instruments/${unused.id}`), 404);

    const used = await instrument({ walletId: bank, kind: 'instapay', name: 'إنستاباي' });
    const spent = await expenseWith(bank, used.id);
    const before = await figures();
    expect(await ok(ctx.del(`/api/instruments/${used.id}`))).toMatchObject({ deleted: false, instrument: { id: used.id, status: 'archived', usageCount: 1 } });
    expect((await ctx.rawDb.query('SELECT instrument_id FROM expense_transactions WHERE id = $1', [spent])).rows[0]).toEqual({ instrument_id: used.id });
    expect(await figures()).toEqual(before);
  });
});

describe('the wallet an instrument draws on', () => {
  it('is not archived while it has an active instrument (moved or archived first, never silently)', async () => {
    const empty = await createWallet(ctx, 'حساب فاضي', '0.00');
    const i = await instrument({ walletId: empty, kind: 'debit_card', name: 'كارت' });
    await refused(ctx.patch(`/api/wallets/${empty}`, { status: 'archived' }), 422, /وسائل الدفع النشطة/);
    expect((await ok<{ status: string }>(ctx.get(`/api/instruments/${i.id}`))).status).toBe('active');
    await ok(ctx.patch(`/api/instruments/${i.id}`, { status: 'archived' }));
    await ok(ctx.patch(`/api/wallets/${empty}`, { status: 'archived' }));
  });

  it('is not deleted while any instrument draws on it', async () => {
    const empty = await createWallet(ctx, 'حساب فاضي', '0.00');
    const i = await instrument({ walletId: empty, kind: 'other', name: 'وسيلة' });
    await refused(ctx.del(`/api/wallets/${empty}`), 422, /وسائل الدفع/);
    await ok(ctx.del(`/api/instruments/${i.id}`));
    expect((await ctx.del(`/api/wallets/${empty}`)).status).toBe(204);
  });
});

describe('accounts', () => {
  it('see only their own instruments', async () => {
    const mine = await instrument({ walletId: bank, kind: 'debit_card', name: 'كارت' });
    const b = await ctx.registerUser('b2.instruments@example.com', testPhone());
    expect(await ok(as(b).get('/api/instruments'))).toEqual([]);
    await refused(as(b).get(`/api/instruments/${mine.id}`), 404);
    await refused(as(b).patch(`/api/instruments/${mine.id}`, { name: 'لي' }), 404);
    await refused(as(b).del(`/api/instruments/${mine.id}`), 404);
  });

  it('a deleted account takes its instruments and the records made with them', async () => {
    const used = await instrument({ walletId: bank, kind: 'instapay', name: 'إنستاباي' });
    await expenseWith(bank, used.id);
    expect((await ctx.post('/api/account/delete', { password: TEST_PASSWORD, confirmation: 'حذف حسابي' })).status).toBe(200);
    const left = (await ctx.rawDb.query('SELECT count(*)::int AS n FROM payment_instruments WHERE user_id = $1', [ctx.user.id])).rows[0];
    expect(left).toEqual({ n: 0 });
  });
});
