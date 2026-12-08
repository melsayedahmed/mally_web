/**
 * Merging a wallet into an account (P1·S8). The old wallet's history never moves; its balance is closed by the
 * user's own choice on the merge day (a transfer: net worth unchanged; an adjustment: the duplicate leaves the net
 * worth; or both); a new instrument on the account takes its place; its settings for the future move to the account.
 * The preview reads only, every blocker refuses with nothing written, a stale preview is refused, a repeated
 * confirmation returns the first merge, the merge's own records are protected, and undo restores everything.
 */
import { randomUUID } from 'node:crypto';
import { ACCOUNT_DELETE_CONFIRMATION, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WALLET_REFERENCES } from '../src/services/consolidation.service';
import { TEST_PASSWORD, type TestContext, balanceOf, createTestContext, createWallet, idOf, insertLegacyCardWallet, testPhone } from './helpers';

let ctx: TestContext;
let bank: number;
let card: number;
let food: number;
let salary: number;
const T = today();
const YEAR = Number(T.slice(0, 4));
const MONTH = Number(T.slice(5, 7));

async function ok<R = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<R> {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data as R;
}
async function refused(p: Promise<{ status: number; body: any }>, status: number, message: RegExp) {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error.message).toMatch(message);
}

const base = (over: Record<string, unknown> = {}) => ({ sourceWalletId: card, targetWalletId: bank, date: T, instrument: { kind: 'debit_card' }, ...over });
const preview = (over: Record<string, unknown> = {}) => ok<any>(ctx.post('/api/wallets/consolidations/preview', base(over)));
async function merge(over: Record<string, unknown> = {}) {
  const p = await preview(over);
  expect(p.blockers).toEqual([]);
  return ok<any>(ctx.post('/api/wallets/consolidations/confirm', { ...base(over), previewHash: p.previewHash, requestId: randomUUID() }), 201);
}

/** Every figure the account shows: balances, net worth, every month's report from March, every movement. */
async function figures() {
  const wallets = (await ok<{ id: number; balance: { balance: string } }[]>(ctx.get('/api/wallets?status=all'))).map((w) => [w.id, w.balance.balance] as const);
  const months: unknown[] = [];
  for (let m = 3; m < MONTH; m++) months.push((await ok<any>(ctx.get(`/api/reports/monthly?year=${YEAR}&month=${m}`))).summary);
  const movements = (await ctx.db.query('SELECT kind, source_id, wallet_id, date::text, amount::text FROM wallet_movements ORDER BY 1, 2, 3')).rows;
  const totals = (await ctx.db.query<{ income: string; expense: string }>('SELECT (SELECT coalesce(sum(amount), 0)::text FROM income_transactions) AS income, (SELECT coalesce(sum(amount), 0)::text FROM expense_transactions) AS expense')).rows[0];
  const netWorth = wallets.reduce((s, [, b]) => s + Number(b), 0).toFixed(2);
  return { wallets, months, movements, totals, netWorth };
}
/** Row counts of the tables a merge writes to (read as the database owner). */
async function counts() {
  const tables = ['wallets', 'wallet_transfers', 'payment_instruments', 'wallet_consolidations', 'expense_transactions', 'income_transactions', 'recurring_transactions', 'audit_log'];
  const out: Record<string, number> = {};
  for (const t of tables) out[t] = (await ctx.rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]!.n;
  return out;
}

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'حساب البنك', '10000.00');
  card = await createWallet(ctx, 'كارت البنك القديم', '0.00');
  food = await idOf(ctx, 'expense_categories', 'أكل');
  salary = await idOf(ctx, 'income_sources', 'مرتب');
  // The card wallet's history: money sent to it from the bank, spent with it, in March.
  await ok(ctx.post('/api/transfers', { date: '2026-03-01', amount: '2000.00', fromWalletId: bank, toWalletId: card, applyFee: false }), 201);
  await ok(ctx.post('/api/expenses', { date: '2026-03-05', amount: '300.00', walletId: card, categoryId: food }), 201);
  await ok(ctx.post('/api/income', { date: '2026-03-06', amount: '5000.00', walletId: bank, incomeSourceId: salary }), 201);
});
afterEach(async () => ctx.close());

describe('preview', () => {
  it('explains the balance, lists what moves and what never changes, and writes nothing', async () => {
    await ok(ctx.post('/api/recurring-transactions', { kind: 'expense', name: 'اشتراك نتفليكس', amount: '200', walletId: card, categoryId: food, frequency: 'monthly', startDate: T, autoCreate: false }), 201);
    await ctx.db.query(`INSERT INTO financial_goals (name, target_amount, currency, wallet_id) VALUES ('هدف السفر', 20000, 'EGP', $1)`, [card]);
    const before = { counts: await counts(), figures: await figures() };

    const p = await preview({ transferAmount: '1700.00', bankBalance: '18400.00' });
    expect(p.source).toMatchObject({ id: card, balance: '1700.00', movements: 2, firstDate: '2026-03-01', lastDate: '2026-03-05' });
    expect(p.target).toMatchObject({ id: bank, balance: '13000.00' });
    expect(p.breakdown).toEqual({ opening: '0.00', transfersWithTarget: '2000.00', other: '-300.00' });
    expect(p.treatment).toEqual({ transferAmount: '1700.00', adjustmentAmount: '0.00', problem: null });
    expect(p.after).toEqual({ sourceBalance: '0.00', targetBalance: '14700.00', netWorthChange: '0.00' });
    expect(p.bankCheck).toEqual({ bankBalance: '18400.00', difference: '3700.00' });
    expect(p.settings.map((s: any) => [s.key, s.name])).toEqual([
      ['recurring', 'اشتراك نتفليكس'],
      ['goal', 'هدف السفر'],
    ]);
    expect(p.goalWarning).toBe(true);
    expect(p.instrument).toEqual({ kind: 'debit_card', name: 'كارت البنك القديم', lastFour: null });
    expect(p.blockers).toEqual([]);
    expect(p.previewHash).toMatch(/^[0-9a-f]{64}$/);
    // A treatment that doesn't close the balance is shown, not refused.
    expect((await preview({ transferAmount: '100.00' })).treatment.problem).toBe('sum_mismatch');

    expect({ counts: await counts(), figures: await figures() }).toEqual(before);
  });

  it('lists same-amount records on both wallets within a day, for information only', async () => {
    await ok(ctx.post('/api/expenses', { date: '2026-03-06', amount: '300.00', walletId: bank, categoryId: food }), 201);
    const p = await preview({ transferAmount: '1700.00' });
    expect(p.possibleDuplicates).toEqual([expect.objectContaining({ kind: 'expense', date: '2026-03-05', amount: '300.00' })]);
  });

  it('refuses every blocked merge with a clear reason, and nothing is written', async () => {
    const before = await counts();
    const blockers = async (over: Record<string, unknown>) => (await preview(over)).blockers.map((b: any) => b.code);
    expect(await blockers({ targetWalletId: card })).toContain('same_wallet');
    const visa = await ok<{ walletId: number }>(ctx.post('/api/credit-cards', { name: 'فيزا', creditLimit: '10000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2026-01-01' }), 201);
    expect(await blockers({ sourceWalletId: visa.walletId, transferAmount: '0' })).toContain('credit_card');
    expect(await blockers({ targetWalletId: visa.walletId })).toContain('credit_card');
    const usd = await ok<{ id: number }>(ctx.post('/api/wallets', { name: 'دولار', type: 'cash', openingBalance: '0', openingDate: '2026-01-01', currency: 'USD' }), 201);
    expect(await blockers({ targetWalletId: usd.id })).toContain('currency');
    const off = await createWallet(ctx, 'حساب موقوف');
    await ok(ctx.patch(`/api/wallets/${off}`, { status: 'inactive' }));
    expect(await blockers({ targetWalletId: off })).toContain('target_inactive');
    const legacy = await insertLegacyCardWallet(ctx, 'بطاقة يدوية', '-500.00');
    expect(await blockers({ sourceWalletId: legacy })).toContain('negative_balance');
    expect(await blockers({ date: '2026-03-04' })).toContain('later_movements');
    expect(await blockers({ date: '2025-12-31' })).toContain('before_opening');
    expect(await blockers({ date: '2099-01-01' })).toContain('future_date');
    await ok(ctx.post('/api/instruments', { walletId: bank, kind: 'instapay', name: 'كارت البنك القديم' }), 201);
    expect(await blockers({})).toContain('instrument_name');
    expect(await blockers({ instrument: { kind: 'debit_card', name: 'كارت جديد' } })).not.toContain('instrument_name');
    await ok(ctx.post('/api/recurring-transactions', { kind: 'transfer', name: 'تحويل شهري', amount: '100', walletId: bank, toWalletId: card, frequency: 'monthly', startDate: T, autoCreate: false }), 201);
    expect(await blockers({ instrument: { kind: 'debit_card', name: 'كارت جديد' } })).toContain('self_transfer_setting');

    // The confirmation repeats the check and writes nothing.
    const p = await preview({ date: '2026-03-04' });
    await refused(ctx.post('/api/wallets/consolidations/confirm', { ...base({ date: '2026-03-04' }), previewHash: p.previewHash, requestId: randomUUID() }), 422, /بعد يوم الدمج/);
    // Only what the test itself made since: no merge, no transfer, nothing archived.
    const after = await counts();
    expect([after.wallet_consolidations, after.wallet_transfers]).toEqual([before.wallet_consolidations, before.wallet_transfers]);
    expect((await ctx.db.query(`SELECT 1 FROM wallets WHERE status = 'archived'`)).rows).toEqual([]);
  });
});

describe('confirm', () => {
  it('(b) real money: one transfer closes the old wallet; net worth, income, expenses and every earlier month are unchanged', async () => {
    const before = await figures();
    const merged = await merge({ transferAmount: '1700.00', renameSource: true, instrument: { kind: 'debit_card', lastFour: '4821' } });
    expect(merged).toMatchObject({ sourceWalletId: card, targetWalletId: bank, transferAmount: '1700.00', adjustmentAmount: '0.00', renamedFrom: 'كارت البنك القديم', undoneAt: null, date: T });
    expect(merged.transferId).toEqual(expect.any(Number));

    expect(await balanceOf(ctx, card)).toBe('0.00');
    expect(await balanceOf(ctx, bank)).toBe('14700.00');
    const after = await figures();
    expect(after.netWorth).toBe(before.netWorth);
    expect(after.totals).toEqual(before.totals);
    expect(after.months).toEqual(before.months);
    // The old wallet keeps every record; it is archived under its new name.
    const old = await ok<any>(ctx.get(`/api/wallets/${card}`));
    expect(old).toMatchObject({ status: 'archived', name: 'كارت البنك القديم (سجل قديم)' });
    expect(before.movements.every((m: any) => after.movements.some((a: any) => JSON.stringify(a) === JSON.stringify(m)))).toBe(true);
    // The instrument is on the account.
    const instrument = await ok<any>(ctx.get(`/api/instruments/${merged.instrumentId}`));
    expect(instrument).toMatchObject({ walletId: bank, kind: 'debit_card', name: 'كارت البنك القديم', lastFour: '4821', status: 'active' });
    // Listed on both sides.
    expect((await ok<any[]>(ctx.get(`/api/wallets/consolidations?walletId=${bank}`))).map((c) => c.id)).toEqual([merged.id]);
    expect((await ok<any[]>(ctx.get(`/api/wallets/consolidations?walletId=${card}`))).map((c) => c.id)).toEqual([merged.id]);
    // The cash-flow report counts the transfer as internal: reconciled.
    const report = await ok<any>(ctx.get(`/api/reports/financial?year=${YEAR}&month=${MONTH}&scope=month`));
    expect(report.cashFlow.reconciliation.difference).toBe('0.00');
    // Archived and renamed through the database's own audited changes.
    const audited = await ctx.rawDb.query(`SELECT 1 FROM audit_log WHERE table_name = 'wallets' AND row_id = $1`, [card]);
    expect(audited.rows.length).toBeGreaterThan(0);
  });

  it('(c) the same money recorded twice: an adjustment closes it — net worth falls by it, income and expenses never change', async () => {
    const before = await figures();
    const merged = await merge({ adjustmentAmount: '1700.00' });
    expect(merged).toMatchObject({ transferAmount: '0.00', adjustmentAmount: '1700.00', transferId: null });
    expect(await balanceOf(ctx, card)).toBe('0.00');
    expect(await balanceOf(ctx, bank)).toBe('13000.00');
    const after = await figures();
    expect(Number(after.netWorth)).toBeCloseTo(Number(before.netWorth) - 1700, 2);
    expect(after.totals).toEqual(before.totals);
    expect(after.months).toEqual(before.months);
    const adjustment = after.movements.find((m: any) => m.kind === 'consolidation_adjustment_out');
    expect(adjustment).toMatchObject({ wallet_id: card, date: T, amount: '1700.00' });
    // Its own cash-flow line; still reconciled; never income or expense.
    const report = await ok<any>(ctx.get(`/api/reports/financial?year=${YEAR}&month=${MONTH}&scope=month`));
    expect(report.cashFlow.lines.find((l: any) => l.line === 'consolidation_adjustment')).toMatchObject({ outflow: '1700.00', count: 1, section: 'unclassified' });
    expect(report.cashFlow.reconciliation.difference).toBe('0.00');
    // The statement shows it on the merge day.
    const statement = await ok<any>(ctx.get(`/api/wallets/${card}/statement?year=${YEAR}&month=${MONTH}`));
    expect(statement.statement.entries.map((e: any) => [e.kind, e.amount, e.balanceAfter])).toEqual([['consolidation_adjustment_out', '1700.00', '0.00']]);
  });

  it('(d) part real, part duplicate: a transfer and an adjustment adding up to the balance', async () => {
    const before = await figures();
    await merge({ transferAmount: '1000.00', adjustmentAmount: '700.00' });
    expect(await balanceOf(ctx, card)).toBe('0.00');
    expect(await balanceOf(ctx, bank)).toBe('14000.00');
    expect(Number((await figures()).netWorth)).toBeCloseTo(Number(before.netWorth) - 700, 2);
  });

  it('an empty wallet merges with no money movement; a treatment that does not add up is refused', async () => {
    const empty = await createWallet(ctx, 'إنستاباي القديم');
    await refused(
      ctx.post('/api/wallets/consolidations/confirm', { ...base({ transferAmount: '100' }), previewHash: (await preview({ transferAmount: '100' })).previewHash, requestId: randomUUID() }),
      422,
      /مجموعهم يساوي رصيد/,
    );
    const movements = (await figures()).movements.length;
    const merged = await merge({ sourceWalletId: empty, instrument: { kind: 'instapay' } });
    expect(merged).toMatchObject({ transferAmount: '0.00', adjustmentAmount: '0.00', transferId: null, instrumentName: 'إنستاباي القديم' });
    expect((await figures()).movements.length).toBe(movements);
  });

  it('refuses a stale preview: a record added in between, or a different choice than previewed', async () => {
    const p = await preview({ transferAmount: '1700.00' });
    await refused(ctx.post('/api/wallets/consolidations/confirm', { ...base({ transferAmount: '1000.00', adjustmentAmount: '700.00' }), previewHash: p.previewHash, requestId: randomUUID() }), 422, /راجع المعاينة/);
    await ok(ctx.post('/api/expenses', { date: '2026-03-05', amount: '1.00', walletId: bank, categoryId: food }), 201);
    await refused(ctx.post('/api/wallets/consolidations/confirm', { ...base({ transferAmount: '1700.00' }), previewHash: p.previewHash, requestId: randomUUID() }), 422, /راجع المعاينة/);
    expect((await ctx.db.query('SELECT 1 FROM wallet_consolidations')).rows).toEqual([]);
  });

  it('a repeated confirmation (same requestId) returns the first merge', async () => {
    const p = await preview({ transferAmount: '1700.00' });
    const body = { ...base({ transferAmount: '1700.00' }), previewHash: p.previewHash, requestId: randomUUID() };
    const first = await ok<any>(ctx.post('/api/wallets/consolidations/confirm', body), 201);
    const again = await ok<any>(ctx.post('/api/wallets/consolidations/confirm', body), 201);
    expect(again.id).toBe(first.id);
    expect((await ctx.db.query('SELECT 1 FROM wallet_transfers WHERE consolidation_id IS NOT NULL')).rows).toHaveLength(1);
    expect(await balanceOf(ctx, bank)).toBe('14700.00');
  });
});

describe('settings, protection and new records', () => {
  it('moves the settings for the future; the merge transfer, the merged wallet and the instrument are protected; new card records go to the account', async () => {
    const rule = await ok<any>(ctx.post('/api/recurring-transactions', { kind: 'expense', name: 'اشتراك', amount: '200', walletId: card, categoryId: food, frequency: 'monthly', startDate: T, autoCreate: false }), 201);
    const own = await ok<any>(ctx.post('/api/instruments', { walletId: card, kind: 'instapay', name: 'إنستاباي الكارت' }), 201);
    const merged = await merge({ transferAmount: '1700.00' });
    expect(merged.settings.map((s: any) => s.key).sort()).toEqual(['instrument', 'recurring']);
    expect((await ctx.db.query('SELECT wallet_id FROM recurring_transactions WHERE id = $1', [rule.id])).rows[0]).toEqual({ wallet_id: bank });
    expect((await ok<any>(ctx.get(`/api/instruments/${own.id}`))).walletId).toBe(bank);

    await refused(ctx.patch(`/api/transfers/${merged.transferId}`, { amount: '1.00' }), 422, /بالتراجع عن الدمج/);
    await refused(ctx.del(`/api/transfers/${merged.transferId}`), 422, /بالتراجع عن الدمج/);
    await refused(ctx.patch(`/api/wallets/${card}`, { status: 'active' }), 422, /تراجع عن الدمج/);
    await refused(ctx.del(`/api/wallets/${card}`), 422, /لا يمكن حذف/);
    // The merge's instrument is archived, never deleted, even unused.
    expect((await ok<any>(ctx.del(`/api/instruments/${merged.instrumentId}`))).deleted).toBe(false);
    await ok(ctx.patch(`/api/instruments/${merged.instrumentId}`, { status: 'active' }));

    // A purchase with the card now: the account pays it.
    const e = await ok<any>(ctx.post('/api/expenses', { date: T, amount: '50.00', walletId: bank, categoryId: food, instrumentId: merged.instrumentId }), 201);
    expect(e).toMatchObject({ walletId: bank, instrumentName: 'كارت البنك القديم' });
    expect(await balanceOf(ctx, bank)).toBe('14650.00');
    // And no new record lands on the merged wallet.
    expect((await ctx.post('/api/expenses', { date: T, amount: '1.00', walletId: card, categoryId: food })).status).toBe(422);
  });

  it('classifies every column that points at a wallet (a new one fails here until it is)', async () => {
    const { rows } = await ctx.rawDb.query<{ ref: string }>(`
      SELECT DISTINCT con.conrelid::regclass::text || '.' || a.attname AS ref
        FROM pg_constraint con
        JOIN LATERAL unnest(con.conkey) k(attnum) ON true
        JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
       WHERE con.contype = 'f' AND con.confrelid = 'wallets'::regclass AND a.attname <> 'user_id'
       ORDER BY 1`);
    const classified = [...WALLET_REFERENCES.history, ...WALLET_REFERENCES.settings, ...WALLET_REFERENCES.wallet, ...WALLET_REFERENCES.merge];
    expect(rows.map((r) => r.ref).filter((r) => !classified.includes(r))).toEqual([]);
    expect(new Set(classified).size).toBe(classified.length);
  });
});

describe('undo', () => {
  it('restores every balance, the settings still pointing at the account, the name and status; the instrument is archived; records made with it stay', async () => {
    await ok(ctx.post('/api/recurring-transactions', { kind: 'expense', name: 'اشتراك', amount: '200', walletId: card, categoryId: food, frequency: 'monthly', startDate: T, autoCreate: false }), 201);
    await ctx.db.query(`INSERT INTO financial_goals (name, target_amount, currency, wallet_id) VALUES ('هدف', 1000, 'EGP', $1)`, [card]);
    const before = await figures();
    const merged = await merge({ transferAmount: '1000.00', adjustmentAmount: '700.00', renameSource: true });
    // After the merge: the user points the goal elsewhere, and buys with the card.
    const other = await createWallet(ctx, 'محفظة تانية');
    await ctx.db.query(`UPDATE financial_goals SET wallet_id = $1`, [other]);
    await ok(ctx.post('/api/expenses', { date: T, amount: '50.00', walletId: bank, categoryId: food, instrumentId: merged.instrumentId }), 201);

    const undone = await ok<any>(ctx.post(`/api/wallets/consolidations/${merged.id}/undo`, {}));
    expect(undone.consolidation.undoneAt).not.toBeNull();
    expect(undone.kept.map((k: any) => k.key)).toEqual(['goal']);
    expect(undone.nameKept).toBe(false);

    expect(await balanceOf(ctx, card)).toBe('1700.00');
    // The account: as before, less the purchase made with the card after the merge (that money really left it).
    expect(await balanceOf(ctx, bank)).toBe('12950.00');
    expect(await ok<any>(ctx.get(`/api/wallets/${card}`))).toMatchObject({ status: 'active', name: 'كارت البنك القديم' });
    expect((await ctx.db.query(`SELECT wallet_id FROM recurring_transactions`)).rows).toEqual([{ wallet_id: card }]);
    expect((await ok<any>(ctx.get(`/api/instruments/${merged.instrumentId}`))).status).toBe('archived');
    expect((await ctx.db.query('SELECT 1 FROM wallet_transfers WHERE consolidation_id IS NOT NULL')).rows).toEqual([]);
    const after = await figures();
    expect(after.months).toEqual(before.months);
    expect(after.movements.filter((m: any) => m.kind === 'consolidation_adjustment_out')).toEqual([]);

    await refused(ctx.post(`/api/wallets/consolidations/${merged.id}/undo`, {}), 422, /بالفعل/);
    // It can be merged again afterwards.
    await merge({ transferAmount: '1700.00', instrument: { kind: 'debit_card', name: 'كارت تاني' } });
  });

  it('an account merged afterwards is undone first', async () => {
    const first = await merge({ transferAmount: '1700.00' });
    const main = await createWallet(ctx, 'الحساب الرئيسي');
    await merge({ sourceWalletId: bank, targetWalletId: main, transferAmount: '14700.00', instrument: { kind: 'banking_app' } });
    await refused(ctx.post(`/api/wallets/consolidations/${first.id}/undo`, {}), 422, /تراجع عن الدمج ده الأول/);
  });
});

describe('isolation', () => {
  it("another account's wallets and merges are never found", async () => {
    const merged = await merge({ transferAmount: '1700.00' });
    const other = await ctx.registerUser('other-merge@example.com', testPhone());
    const as = (method: 'GET' | 'POST', url: string, body?: unknown) => ctx.request(method, url, body, other.cookie);
    expect((await as('POST', '/api/wallets/consolidations/preview', base())).status).toBe(404);
    expect((await as('POST', `/api/wallets/consolidations/${merged.id}/undo`, {})).status).toBe(404);
    expect((await as('GET', '/api/wallets/consolidations')).body.data).toEqual([]);
  });

  it('deleting the account removes its merges with everything else', async () => {
    await merge({ transferAmount: '1000.00', adjustmentAmount: '700.00' });
    expect((await ctx.post('/api/account/delete', { password: TEST_PASSWORD, confirmation: ACCOUNT_DELETE_CONFIRMATION })).status).toBe(200);
    const left = await ctx.rawDb.query<{ n: number }>('SELECT (SELECT count(*) FROM wallet_consolidations WHERE user_id = $1) + (SELECT count(*) FROM wallets WHERE user_id = $1) AS n', [ctx.user.id]);
    expect(Number(left.rows[0]!.n)).toBe(0);
  });
});
