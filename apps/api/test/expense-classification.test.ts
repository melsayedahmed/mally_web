/**
 * Expense classification (read only): every expense gets exactly one kind
 * from the records it is linked to — association payments, installment plans,
 * debt repayments, transfers and expense fees — with a fixed precedence when
 * links overlap; an unlinked expense in a financial system category is
 * unknown, never guessed; nothing is written.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type ClassifiedExpense, classifiedExpenses, expenseTotalsByKind, overlaps } from '../src/repositories/expense-classification.repo';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let bank: number;
let feeWallet: number;
let food: number;

const FEE_RULE = { transferFeeEnabled: true, transferFeeMethod: 'per_unit', transferFeePerUnit: '1', transferFeeUnitAmount: '1000', transferFeeMin: '0.5', transferFeeMax: '20' };
const YEAR = { start: '2026-01-01', end: '2026-12-31', endExclusive: '2027-01-01' };

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '100000.00', '2025-01-01');
  feeWallet = await createWallet(ctx, 'محفظة برسوم', '10000.00', '2025-01-01');
  expect((await ctx.patch(`/api/wallets/${feeWallet}`, FEE_RULE)).status).toBe(200);
  food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
});
afterEach(() => ctx.close());

const ok = async (res: Promise<{ status: number; body: any }>, status = 201) => {
  const r = await res;
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body.data;
};
const all = () => classifiedExpenses(ctx.db);
const kindOf = async (id: number) => (await all()).find((e) => e.id === id);
const ofKind = async (kind: ClassifiedExpense['kind']) => (await all()).filter((e) => e.kind === kind);

const association = async () => (await ok(ctx.post('/api/associations', { name: 'جمعية', installmentAmount: '1000', installmentsCount: 10, startDate: '2026-01-01' }))).id as number;
const contribute = (id: number, date: string, amount?: string) => ok(ctx.post(`/api/associations/${id}/payments`, { date, walletId: bank, ...(amount ? { amount } : {}) }));
const card = async () => ok(ctx.post('/api/credit-cards', { name: 'بطاقة', creditLimit: '80000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2025-01-01' }));
const plan = async (cardId: number, extra: Record<string, unknown> = {}) =>
  (await ok(ctx.post(`/api/credit-cards/${cardId}/installments?date=2026-10-15`, { description: 'ثلاجة', amount: '6000', date: '2026-10-10', categoryId: food, count: 3, firstDueDate: '2026-11-10', method: 'interest_free', ...extra }))).plan;
const planRow = async (id: number) =>
  (await ctx.rawDb.query<{ purchase_expense_id: number; interest_expense_id: number | null; fees_expense_id: number | null }>('SELECT * FROM credit_card_installment_plans WHERE id = $1', [id])).rows[0]!;
const loan = () =>
  ok(ctx.post('/api/debts', { date: '2026-01-01', lenderName: 'بنك', principal: '3000', walletId: bank, debtType: 'installment', loan: { firstDueDate: '2026-02-01', frequency: 'monthly', count: 3, interestMethod: 'fixed_amount', interestAmount: '300', fees: '60' } }));
/** An unlinked copy of an expense (same category, wallet, day and amount): what history without the link looks like. */
const unlinkedCopy = async (id: number) =>
  (
    await ctx.rawDb.query<{ id: number }>(
      `INSERT INTO expense_transactions (user_id, date, amount, wallet_id, category_id, description)
       SELECT user_id, date, amount, wallet_id, category_id, 'سجل قديم' FROM expense_transactions WHERE id = $1 RETURNING id`,
      [id],
    )
  ).rows[0]!.id;

/** Raw records and balances: classification must leave them exactly as they were. */
async function snapshot() {
  const { rows: wallets } = await ctx.db.query<{ id: number }>('SELECT id FROM wallets ORDER BY id');
  return {
    balances: await Promise.all(wallets.map((w) => balanceOf(ctx, w.id))),
    expenses: (await ctx.rawDb.query('SELECT id, date::text, amount::text, wallet_id, category_id, updated_at FROM expense_transactions ORDER BY id')).rows,
    income: (await ctx.rawDb.query('SELECT count(*)::int AS n, coalesce(sum(amount), 0)::text AS s FROM income_transactions')).rows,
    movements: (await ctx.rawDb.query('SELECT count(*)::int AS n, coalesce(sum(amount), 0)::text AS s FROM wallet_movements')).rows,
  };
}

describe('association contributions', () => {
  it('full and partial payments are contributions; a reversed payment counts nowhere', async () => {
    const a = await association();
    await contribute(a, '2026-01-05');
    await contribute(a, '2026-02-05', '400');
    await contribute(a, '2026-02-20', '600');
    const rows = await ofKind('association_contribution');
    expect(rows.map((r) => r.amount)).toEqual(['1000.00', '400.00', '600.00']);
    expect(rows.every((r) => r.sourceType === 'association_payments' && r.links === 1)).toBe(true);

    const paymentId = (await ctx.rawDb.query<{ id: number }>('SELECT id FROM association_payments WHERE expense_transaction_id IS NOT NULL ORDER BY id DESC LIMIT 1')).rows[0]!.id;
    expect((await ctx.post(`/api/associations/${a}/payments/${paymentId}/reverse`, { reason: 'خطأ' })).status).toBe(200);
    expect((await ofKind('association_contribution')).map((r) => r.amount)).toEqual(['1000.00', '400.00']);
  });
});

describe('installment plans', () => {
  it('purchase, interest and fees are each their own kind; the purchase keeps its plan status, cancelled too', async () => {
    const c = await card();
    const p = await plan(c.id, { amount: '12000', downPayment: '2000', count: 12, method: 'reducing_balance', rate: '24', rateBasis: 'annual_nominal', fees: '150' });
    const r = await planRow(p.id);
    expect(await kindOf(r.purchase_expense_id)).toMatchObject({ kind: 'installment_purchase', planStatus: 'active', sourceId: p.id });
    expect(await kindOf(r.interest_expense_id!)).toMatchObject({ kind: 'installment_interest', sourceId: p.id });
    expect(await kindOf(r.fees_expense_id!)).toMatchObject({ kind: 'installment_fees', sourceId: p.id });

    const q = await plan(c.id);
    expect((await ctx.post(`/api/credit-cards/installments/${q.id}/cancel?date=2026-10-15`, { reason: 'إرجاع' })).status).toBe(200);
    const purchase = (await planRow(q.id)).purchase_expense_id;
    if (purchase !== null) expect(await kindOf(purchase)).toMatchObject({ kind: 'installment_purchase', planStatus: 'cancelled' });
  });
});

describe('debt costs', () => {
  it('a repayment with interest and fees (0069 on) is a debt cost; principal never becomes an expense', async () => {
    const d = await loan();
    await ok(ctx.post(`/api/debts/${d.id}/repayments`, { date: '2026-02-01', amount: '1160', walletId: bank }));
    expect((await ofKind('debt_cost')).map((r) => [r.amount, r.sourceType])).toEqual([['160.00', 'debt_repayments']]);
    expect((await all()).some((r) => r.amount === '1000.00')).toBe(false);
  });

  it('a repayment with no cost record (as before 0069) adds no expense at all', async () => {
    const d = await ok(ctx.post('/api/debts', { date: '2026-01-05', lenderName: 'خالد', principal: '1000', walletId: bank }));
    await ok(ctx.post(`/api/debts/${d.id}/repayments`, { date: '2026-02-01', amount: '500', walletId: bank }));
    expect(await all()).toEqual([]);
  });
});

describe('fees', () => {
  it('a transfer fee and an expense fee are fees; the expense that carries a fee stays consumption', async () => {
    await ok(ctx.post('/api/transfers', { date: '2026-10-05', amount: '2000', fromWalletId: feeWallet, toWalletId: bank }));
    expect((await ofKind('transfer_fee')).map((r) => [r.amount, r.sourceType])).toEqual([['2.00', 'wallet_transfers']]);
    const spent = await ok(ctx.post('/api/expenses', { date: '2026-10-05', amount: '3000', walletId: feeWallet, categoryId: food, description: 'مشتريات', applyFee: true }));
    expect(await kindOf(spent.id)).toMatchObject({ kind: 'consumption', links: 0 });
    expect(await kindOf(spent.feeExpenseId)).toMatchObject({ kind: 'expense_fee', sourceType: 'expense_transactions', sourceId: spent.id, amount: '3.00' });
  });
});

describe('missing and overlapping links', () => {
  it('an unlinked expense in a financial category is unknown, never guessed; ordinary spending is consumption', async () => {
    const a = await association();
    await contribute(a, '2026-01-05');
    const d = await loan();
    await ok(ctx.post(`/api/debts/${d.id}/repayments`, { date: '2026-02-01', amount: '1160', walletId: bank }));
    await ok(ctx.post('/api/transfers', { date: '2026-10-05', amount: '2000', fromWalletId: feeWallet, toWalletId: bank }));
    const [assoc, cost, fee] = [(await ofKind('association_contribution'))[0]!, (await ofKind('debt_cost'))[0]!, (await ofKind('transfer_fee'))[0]!];
    const copies = [await unlinkedCopy(assoc.id), await unlinkedCopy(cost.id), await unlinkedCopy(fee.id)];
    for (const id of copies) expect(await kindOf(id)).toMatchObject({ kind: 'unknown', sourceType: null, sourceId: null, links: 0 });
    const food1 = await ok(ctx.post('/api/expenses', { date: '2026-03-01', amount: '50', walletId: bank, categoryId: food, description: 'غداء' }));
    expect(await kindOf(food1.id)).toMatchObject({ kind: 'consumption' });
  });

  it('an expense linked twice gets one kind by precedence and is listed for review', async () => {
    const a = await association();
    await contribute(a, '2026-01-05');
    const c = await card();
    const p = await plan(c.id, { fees: '50' });
    const assoc = (await ofKind('association_contribution'))[0]!;
    await ctx.rawDb.query('UPDATE credit_card_installment_plans SET interest_expense_id = $2 WHERE id = $1', [p.id, assoc.id]);
    const rows = (await all()).filter((r) => r.id === assoc.id);
    expect(rows).toEqual([expect.objectContaining({ kind: 'installment_interest', links: 2 })]);
    expect((await overlaps(ctx.db)).map((r) => r.id)).toEqual([assoc.id]);
  });
});

describe('integrity', () => {
  it('every expense is classified exactly once; totals by kind add up to the raw total; nothing changes', async () => {
    const a = await association();
    await contribute(a, '2026-01-05');
    await contribute(a, '2026-02-05', '300');
    const c = await card();
    await plan(c.id, { amount: '12000', count: 6, method: 'flat_rate', rate: '1', rateBasis: 'monthly', fees: '40' });
    const d = await loan();
    await ok(ctx.post(`/api/debts/${d.id}/repayments`, { date: '2026-02-01', amount: '1160', walletId: bank }));
    await ok(ctx.post('/api/transfers', { date: '2026-10-05', amount: '2000', fromWalletId: feeWallet, toWalletId: bank }));
    await ok(ctx.post('/api/expenses', { date: '2026-10-05', amount: '3000', walletId: feeWallet, categoryId: food, description: 'x', applyFee: true }));
    await ok(ctx.post('/api/expenses', { date: '2026-04-01', amount: '75.25', walletId: bank, categoryId: food, description: 'y' }));

    const before = await snapshot();
    const rows = await all();
    const raw = (await ctx.db.query<{ n: number; s: string }>(`SELECT count(*)::int AS n, coalesce(sum(amount), 0)::numeric(20,2)::text AS s FROM expense_transactions`)).rows[0]!;
    expect(rows).toHaveLength(raw.n);
    expect(new Set(rows.map((r) => r.id)).size).toBe(raw.n);
    const totals = await expenseTotalsByKind(ctx.db, YEAR);
    expect(totals.reduce((s, t) => s + t.count, 0)).toBe(raw.n);
    expect(totals.reduce((s, t) => s + Math.round(Number(t.amount) * 100), 0)).toBe(Math.round(Number(raw.s) * 100));
    expect(new Set(totals.map((t) => t.kind))).toEqual(
      new Set(['consumption', 'association_contribution', 'installment_purchase', 'installment_interest', 'installment_fees', 'debt_cost', 'transfer_fee', 'expense_fee']),
    );
    expect(await overlaps(ctx.db)).toEqual([]);
    expect(await snapshot()).toEqual(before);
  });

  it('each account sees only its own expenses', async () => {
    await ok(ctx.post('/api/expenses', { date: '2026-04-01', amount: '10', walletId: bank, categoryId: food, description: 'y' }));
    const other = await ctx.registerUser('class.b@example.com', '01055500771');
    const { databaseForUser } = await import('../src/db/tenant');
    expect(await classifiedExpenses(databaseForUser(ctx.rawDb, other.id))).toEqual([]);
  });
});
