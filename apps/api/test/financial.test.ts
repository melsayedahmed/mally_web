import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, count, createTestContext, createWallet, idOf } from './helpers';

let ctx: TestContext;
let salary: number;
let food: number;
let associationsCategory: number;

beforeEach(async () => {
  ctx = await createTestContext();
  salary = await idOf(ctx, 'income_sources', 'مرتب');
  food = await idOf(ctx, 'expense_categories', 'أكل');
  associationsCategory = await idOf(ctx, 'expense_categories', 'جمعيات');
});
afterEach(() => ctx.close());

const income = (walletId: number, amount: string, date = '2026-03-10') =>
  ctx.post('/api/income', { date, amount, walletId, incomeSourceId: salary });
const expense = (walletId: number, amount: string, date = '2026-03-10', categoryId = food) =>
  ctx.post('/api/expenses', { date, amount, walletId, categoryId });
const dashboard = async (year: number, month: number) =>
  (await ctx.get(`/api/dashboard?year=${year}&month=${month}`)).body.data;

describe('income & expenses', () => {
  it('income increases the wallet and counts as income', async () => {
    const w = await createWallet(ctx, 'خزنة', '1000.00');
    expect((await income(w, '5000.50')).status).toBe(201);
    expect(await balanceOf(ctx, w)).toBe('6000.50');
    expect((await dashboard(2026, 3)).cashflow.totalIncome).toBe('5000.50');
  });

  it('expense decreases the wallet and counts as expense', async () => {
    const w = await createWallet(ctx, 'خزنة', '1000.00');
    expect((await expense(w, '250.75')).status).toBe(201);
    expect(await balanceOf(ctx, w)).toBe('749.25');
    const d = await dashboard(2026, 3);
    expect(d.cashflow.totalExpenses).toBe('250.75');
    expect(d.expensesByCategory[0]).toMatchObject({ name: 'أكل', amount: '250.75' });
  });

  it('sums money exactly end-to-end (100.10 + 200.20 = 300.30)', async () => {
    const w = await createWallet(ctx, 'خزنة');
    await income(w, '100.10');
    await income(w, '200.20');
    expect(await balanceOf(ctx, w)).toBe('300.30');
    expect((await dashboard(2026, 3)).cashflow.totalIncome).toBe('300.30');
  });

  it('rejects invalid amounts and missing fields with Arabic field errors', async () => {
    const w = await createWallet(ctx, 'خزنة');
    for (const amount of ['0', '-10', '10.555', 'abc']) {
      const res = await expense(w, amount);
      expect(res.status, amount).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    const floatNoise = await ctx.post('/api/expenses', { date: '2026-03-10', amount: 0.1 + 0.2, walletId: w, categoryId: food });
    expect(floatNoise.status).toBe(400);

    const missing = await ctx.post('/api/income', {});
    expect(missing.status).toBe(400);
    expect(missing.body.error.fields).toMatchObject({ amount: 'هذا الحقل مطلوب', walletId: 'هذا الحقل مطلوب' });
  });

  it('rejects invalid wallet, category and source references', async () => {
    const w = await createWallet(ctx, 'خزنة');
    const badWallet = await expense(9999, '10.00');
    expect(badWallet.status).toBe(422);
    expect(badWallet.body.error.rule).toBe('INVALID_REFERENCE');
    expect((await expense(w, '10.00', '2026-03-10', 9999)).body.error.rule).toBe('INVALID_REFERENCE');
    const badSource = await ctx.post('/api/income', { date: '2026-03-10', amount: '1', walletId: w, incomeSourceId: 9999 });
    expect(badSource.body.error.rule).toBe('INVALID_REFERENCE');
    expect(await count(ctx, 'expense_transactions')).toBe(0);
  });

  it('rejects archived wallets and dates before the opening balance', async () => {
    const w = await createWallet(ctx, 'خزنة', '0', '2026-03-01');
    expect((await expense(w, '1.00', '2026-02-28')).status).toBe(422);
    expect((await ctx.patch(`/api/wallets/${w}`, { status: 'archived' })).status).toBe(200); // empty wallet
    const res = await expense(w, '1.00');
    expect(res.body.error.rule).toBe('ARCHIVED_REFERENCE');
  });
});

describe('transfers', () => {
  it('move money between wallets without counting as income or expense', async () => {
    const cash = await createWallet(ctx, 'خزنة', '1000.00');
    const bank = await createWallet(ctx, 'البنك', '500.00');
    const res = await ctx.post('/api/transfers', { date: '2026-03-05', amount: '333.33', fromWalletId: cash, toWalletId: bank });
    expect(res.status).toBe(201);
    expect(await balanceOf(ctx, cash)).toBe('666.67');
    expect(await balanceOf(ctx, bank)).toBe('833.33');

    const d = await dashboard(2026, 3);
    expect(d.cashflow).toMatchObject({ totalIncome: '0.00', totalExpenses: '0.00' });
    expect(d.position.cash).toBe('1500.00');
  });

  it('reject transfers to the same wallet', async () => {
    const cash = await createWallet(ctx, 'خزنة', '1000.00');
    const res = await ctx.post('/api/transfers', { date: '2026-03-05', amount: '10', fromWalletId: cash, toWalletId: cash });
    expect(res.status).toBe(400);
    expect(res.body.error.fields.toWalletId).toBeDefined();
  });

  it('reject transfers involving a non-existent wallet without writing anything', async () => {
    const cash = await createWallet(ctx, 'خزنة', '1000.00');
    const res = await ctx.post('/api/transfers', { date: '2026-03-05', amount: '10', fromWalletId: cash, toWalletId: 777 });
    expect(res.status).toBe(422);
    expect(await count(ctx, 'wallet_transfers')).toBe(0);
    expect(await balanceOf(ctx, cash)).toBe('1000.00');
  });
});

describe('loans given', () => {
  it('giving reduces the wallet and creates a receivable — not an expense', async () => {
    const w = await createWallet(ctx, 'خزنة', '5000.00');
    const loan = await ctx.post('/api/loans', { date: '2026-03-01', borrowerName: 'أحمد', walletId: w, principal: '2000.00' });
    expect(loan.status).toBe(201);
    expect(await balanceOf(ctx, w)).toBe('3000.00');

    const d = await dashboard(2026, 3);
    expect(d.cashflow.totalExpenses).toBe('0.00');
    expect(d.position).toMatchObject({ cash: '3000.00', receivables: '2000.00', netPosition: '5000.00' });
  });

  it('repayment returns money and reduces the receivable — not income', async () => {
    const w = await createWallet(ctx, 'خزنة', '5000.00');
    const { body } = await ctx.post('/api/loans', { date: '2026-03-01', borrowerName: 'أحمد', walletId: w, principal: '2000.00' });
    const loanId = body.data.id;

    const r1 = await ctx.post(`/api/loans/${loanId}/repayments`, { date: '2026-03-15', amount: '500.00', walletId: w });
    expect(r1.status).toBe(201);
    expect(r1.body.data.status).toBe('open');
    expect(r1.body.data.remaining).toBe('1500.00');
    expect(await balanceOf(ctx, w)).toBe('3500.00');

    const d = await dashboard(2026, 3);
    expect(d.cashflow.totalIncome).toBe('0.00');
    expect(d.position.receivables).toBe('1500.00');

    const r2 = await ctx.post(`/api/loans/${loanId}/repayments`, { date: '2026-03-20', amount: '1500.00', walletId: w });
    expect(r2.body.data.status).toBe('settled');
  });

  it('rejects over-repayment and leaves no partial writes (rollback)', async () => {
    const w = await createWallet(ctx, 'خزنة', '5000.00');
    const { body } = await ctx.post('/api/loans', { date: '2026-03-01', borrowerName: 'أحمد', walletId: w, principal: '1000.00' });
    const res = await ctx.post(`/api/loans/${body.data.id}/repayments`, { date: '2026-03-02', amount: '1000.01', walletId: w });
    expect(res.status).toBe(422);
    expect(res.body.error.rule).toBe('OVERPAYMENT');
    expect(await count(ctx, 'loan_repayments')).toBe(0);
    const { rows } = await ctx.db.query<{ status: string }>('SELECT status FROM loans');
    expect(rows[0]!.status).toBe('open');
  });

  it('rejects repayment dated before the loan and unknown loans', async () => {
    const w = await createWallet(ctx, 'خزنة', '5000.00');
    const { body } = await ctx.post('/api/loans', { date: '2026-03-10', borrowerName: 'أحمد', walletId: w, principal: '100.00' });
    expect((await ctx.post(`/api/loans/${body.data.id}/repayments`, { date: '2026-03-09', amount: '1', walletId: w })).status).toBe(422);
    expect((await ctx.post('/api/loans/999/repayments', { date: '2026-03-11', amount: '1', walletId: w })).status).toBe(404);
  });
});

describe('debts received', () => {
  it('borrowing increases the wallet and creates a liability — not income', async () => {
    const w = await createWallet(ctx, 'خزنة', '100.00');
    const res = await ctx.post('/api/debts', { date: '2026-03-01', lenderName: 'محمد', walletId: w, principal: '3000.00' });
    expect(res.status).toBe(201);
    expect(await balanceOf(ctx, w)).toBe('3100.00');
    const d = await dashboard(2026, 3);
    expect(d.cashflow.totalIncome).toBe('0.00');
    expect(d.position).toMatchObject({ cash: '3100.00', liabilities: '3000.00', netPosition: '100.00' });
  });

  it('repayment decreases the wallet and the liability — not an expense', async () => {
    const w = await createWallet(ctx, 'خزنة', '100.00');
    const { body } = await ctx.post('/api/debts', { date: '2026-03-01', lenderName: 'محمد', walletId: w, principal: '3000.00' });
    const res = await ctx.post(`/api/debts/${body.data.id}/repayments`, { date: '2026-03-25', amount: '1000.00', walletId: w });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('open');
    expect(await balanceOf(ctx, w)).toBe('2100.00');
    const d = await dashboard(2026, 3);
    expect(d.cashflow.totalExpenses).toBe('0.00');
    expect(d.position.liabilities).toBe('2000.00');

    const over = await ctx.post(`/api/debts/${body.data.id}/repayments`, { date: '2026-03-26', amount: '2000.01', walletId: w });
    expect(over.body.error.rule).toBe('OVERPAYMENT');
  });
});

describe('associations', () => {
  const create = (walletId: number) =>
    ctx.post('/api/associations', {
      name: 'جمعية العمل',
      installmentsCount: 2,
      installmentAmount: '1000.00',
      startDate: '2026-03-01',
      defaultWalletId: walletId,
    });

  it('paying an installment records an expense under "جمعيات" atomically', async () => {
    const w = await createWallet(ctx, 'خزنة', '5000.00');
    const { body } = await create(w);
    const res = await ctx.post(`/api/associations/${body.data.id}/payments`, { date: '2026-03-01', walletId: w });
    expect(res.status).toBe(201);
    expect(await balanceOf(ctx, w)).toBe('4000.00');

    const { rows } = await ctx.db.query<{ category_id: number; id: number }>('SELECT id, category_id FROM expense_transactions');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.category_id).toBe(associationsCategory);
    expect(res.body.data.payments[0].expenseTransactionId).toBe(rows[0]!.id);
    expect((await dashboard(2026, 3)).expensesByCategory[0]).toMatchObject({ name: 'جمعيات', amount: '1000.00' });
  });

  it('rejects amounts above the installment and extra installments, and completes after the last installment', async () => {
    const w = await createWallet(ctx, 'خزنة', '5000.00');
    const { body } = await create(w);
    const url = `/api/associations/${body.data.id}/payments`;
    await ctx.post(url, { date: '2026-03-01', walletId: w });
    expect((await ctx.post(url, { date: '2026-04-01', amount: '1000.01', walletId: w })).status).toBe(422);
    expect(await count(ctx, 'expense_transactions')).toBe(1);

    const last = await ctx.post(url, { date: '2026-04-01', walletId: w });
    expect(last.body.data).toMatchObject({ status: 'completed', currentInstallment: 2 });
    expect((await ctx.post(url, { date: '2026-05-01', walletId: w })).body.error.rule).toBe('INVALID_STATE');
  });

  it('rolls back the expense if recording the payment fails', async () => {
    const w = await createWallet(ctx, 'خزنة', '5000.00');
    const { body } = await create(w);
    // Force a failure on the second write of the operation.
    await ctx.rawDb.exec(`
      CREATE FUNCTION fail_insert() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER trg_fail BEFORE INSERT ON association_payments FOR EACH ROW EXECUTE FUNCTION fail_insert();
    `);
    const res = await ctx.post(`/api/associations/${body.data.id}/payments`, { date: '2026-03-01', walletId: w });
    expect(res.status).toBe(500);
    expect(await count(ctx, 'expense_transactions')).toBe(0);
    expect(await balanceOf(ctx, w)).toBe('5000.00');
  });
});

describe('monthly calculations & date boundaries', () => {
  it('assigns transactions by YEAR/MONTH at month edges', async () => {
    const w = await createWallet(ctx, 'خزنة', '0', '2025-12-01');
    await income(w, '100.00', '2025-12-31');
    await income(w, '200.00', '2026-01-01');
    await income(w, '300.00', '2026-01-31');
    await income(w, '400.00', '2026-02-01');
    await expense(w, '50.00', '2026-02-28');
    await expense(w, '60.00', '2026-03-01');

    expect((await dashboard(2025, 12)).cashflow.totalIncome).toBe('100.00');
    expect((await dashboard(2026, 1)).cashflow.totalIncome).toBe('500.00');
    const feb = await dashboard(2026, 2);
    expect(feb.cashflow).toMatchObject({ totalIncome: '400.00', totalExpenses: '50.00', net: '350.00' });
    expect((await dashboard(2026, 3)).cashflow.totalExpenses).toBe('60.00');
  });

  it('computes wallet balances as of the end of the selected month', async () => {
    const w = await createWallet(ctx, 'خزنة', '1000.00');
    await income(w, '500.00', '2026-01-31');
    await expense(w, '200.00', '2026-02-01');
    expect(await balanceOf(ctx, w, '2026-01-31')).toBe('1500.00');
    expect(await balanceOf(ctx, w)).toBe('1300.00');
    expect((await dashboard(2026, 1)).position.cash).toBe('1500.00');
    expect((await dashboard(2026, 2)).position.cash).toBe('1300.00');
  });

  it('applies budgets for the same YEAR/MONTH only', async () => {
    const w = await createWallet(ctx, 'خزنة', '5000.00');
    await ctx.db.query('INSERT INTO budgets (year, month, category_id, amount) VALUES (2026, 3, $1, 1000)', [food]);
    await expense(w, '900.00', '2026-03-31');
    await expense(w, '900.00', '2026-04-01');
    const march = await dashboard(2026, 3);
    expect(march.budget.lines.find((l: { categoryId: number }) => l.categoryId === food)).toMatchObject({
      budget: '1000.00',
      actual: '900.00',
      status: 'near_limit',
    });
    const april = await dashboard(2026, 4);
    expect(april.budget.lines[0]).toMatchObject({ categoryId: food, status: 'unbudgeted' });
  });

  it('builds the annual report grouped by month', async () => {
    const w = await createWallet(ctx, 'خزنة', '0', '2025-01-01');
    await income(w, '1000.00', '2026-01-15');
    await expense(w, '400.00', '2026-01-20');
    await income(w, '1000.00', '2026-12-31');
    await income(w, '999.00', '2025-12-31');
    const { body } = await ctx.get('/api/reports/annual?year=2026');
    const report = body.data;
    expect(report.months[0]).toMatchObject({ month: 1, totalIncome: '1000.00', totalExpenses: '400.00', net: '600.00' });
    expect(report.months[11]).toMatchObject({ month: 12, totalIncome: '1000.00' });
    expect(report.totals).toMatchObject({ totalIncome: '2000.00', totalExpenses: '400.00' });
    expect(report.activeMonths).toBe(2);
  });

  it('lists every wallet movement of the month in the ledger', async () => {
    const a = await createWallet(ctx, 'خزنة', '1000.00');
    const b = await createWallet(ctx, 'البنك');
    await income(a, '10.00', '2026-03-01');
    await ctx.post('/api/transfers', { date: '2026-03-02', amount: '5.00', fromWalletId: a, toWalletId: b });
    await expense(a, '1.00', '2026-04-01');
    const { body } = await ctx.get('/api/ledger?year=2026&month=3');
    expect(body.data.map((e: { kind: string }) => e.kind).sort()).toEqual(['income', 'transfer_in', 'transfer_out']);
  });

  it('validates the period query', async () => {
    expect((await ctx.get('/api/dashboard?year=2026&month=13')).status).toBe(400);
    expect((await ctx.get('/api/dashboard')).status).toBe(400);
  });
});

describe('reference data rules', () => {
  it('protects the system "جمعيات" category', async () => {
    const res = await ctx.patch(`/api/categories/${associationsCategory}`, { status: 'archived' });
    expect(res.status).toBe(422);
  });

  it('prevents moving a wallet opening date past existing history', async () => {
    const w = await createWallet(ctx, 'خزنة', '0', '2026-01-01');
    await income(w, '10.00', '2026-02-01');
    expect((await ctx.patch(`/api/wallets/${w}`, { openingDate: '2026-02-02' })).status).toBe(422);
    expect((await ctx.patch(`/api/wallets/${w}`, { openingDate: '2026-02-01' })).status).toBe(200);
  });

  it('PATCH only changes the fields sent', async () => {
    const res = await ctx.post('/api/wallets', {
      name: 'البنك',
      type: 'bank',
      openingBalance: '10.00',
      openingDate: '2026-01-01',
      color: '#2563eb',
      notes: 'حساب الراتب',
    });
    const updated = await ctx.patch(`/api/wallets/${res.body.data.id}`, { name: 'البنك الأهلي' });
    expect(updated.body.data).toMatchObject({ name: 'البنك الأهلي', notes: 'حساب الراتب', color: '#2563eb', type: 'bank' });

    const cat = await ctx.patch(`/api/categories/${food}`, { name: 'طعام' });
    expect(cat.body.data).toMatchObject({ name: 'طعام', kind: 'essential', color: '#16a34a', sortOrder: 30 });
  });

  it('rejects duplicate wallet names', async () => {
    await createWallet(ctx, 'خزنة');
    const res = await ctx.post('/api/wallets', { name: 'خزنة', type: 'cash', openingDate: '2026-01-01' });
    expect(res.status).toBe(409);
  });
});
