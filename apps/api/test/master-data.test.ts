import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, count, createTestContext, createWallet, idOf, insertLegacyCardWallet } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const names = (rows: { name: string }[]) => rows.map((r) => r.name);
const dashboard = async (year = 2026, month = 3) => (await ctx.get(`/api/dashboard?year=${year}&month=${month}`)).body.data;

describe('seed data', () => {
  it('ships the initial categories, wallets and income sources', async () => {
    const categories = (await ctx.get('/api/categories')).body.data;
    expect(names(categories)).toEqual(['بنزين', 'جمعيات', 'أكل', 'شرب', 'قهوة', 'أخرى']);
    expect(categories.every((c: { status: string }) => c.status === 'active')).toBe(true);

    const wallets = (await ctx.get('/api/wallets')).body.data;
    expect(names(wallets)).toEqual(['كاش', 'إنستاباي', 'فودافون كاش', 'فوري']);
    expect(wallets.every((w: { openingBalance: string }) => w.openingBalance === '0.00')).toBe(true);

    const sources = (await ctx.get('/api/income-sources')).body.data;
    expect(names(sources)).toEqual(['مرتب', 'فريلانس', 'من الأهل', 'أخرى', 'عائد شهادات']);
  });
});

// ======================================================================= categories

describe('expense categories', () => {
  it('supports create, edit, deactivate, archive, restore and delete', async () => {
    const created = await ctx.post('/api/categories', { name: 'مواصلات', monthlyBudget: '1500' });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ name: 'مواصلات', monthlyBudget: '1500.00', status: 'active', usageCount: 0 });
    const id = created.body.data.id;

    const edited = await ctx.patch(`/api/categories/${id}`, { name: 'مواصلات عامة', monthlyBudget: '1750.50' });
    expect(edited.body.data).toMatchObject({ name: 'مواصلات عامة', monthlyBudget: '1750.50' });

    expect((await ctx.patch(`/api/categories/${id}`, { status: 'inactive' })).body.data.status).toBe('inactive');
    expect((await ctx.patch(`/api/categories/${id}`, { status: 'archived' })).body.data.status).toBe('archived');
    expect((await ctx.patch(`/api/categories/${id}`, { status: 'active' })).body.data.status).toBe('active');

    expect((await ctx.del(`/api/categories/${id}`)).status).toBe(204);
    expect((await ctx.get('/api/categories')).body.data.find((c: { id: number }) => c.id === id)).toBeUndefined();
  });

  it('filters by status', async () => {
    const { body } = await ctx.post('/api/categories', { name: 'سجاير', status: 'inactive' });
    await ctx.post('/api/categories', { name: 'قديم' }).then((r) => ctx.patch(`/api/categories/${r.body.data.id}`, { status: 'archived' }));
    expect(names((await ctx.get('/api/categories?status=inactive')).body.data)).toEqual(['سجاير']);
    expect(names((await ctx.get('/api/categories?status=archived')).body.data)).toEqual(['قديم']);
    const current = names((await ctx.get('/api/categories?status=current')).body.data);
    expect(current).toContain('سجاير');
    expect(current).not.toContain('قديم');
    expect(body.data.status).toBe('inactive');
  });

  it('rejects empty names and invalid budgets', async () => {
    for (const name of ['', '   ']) {
      const res = await ctx.post('/api/categories', { name });
      expect(res.status).toBe(400);
      expect(res.body.error.fields.name).toBeDefined();
    }
    for (const monthlyBudget of ['-1', 'abc', '10.555', '1e5']) {
      const res = await ctx.post('/api/categories', { name: 'جديد', monthlyBudget });
      expect(res.status, monthlyBudget).toBe(400);
      expect(res.body.error.fields.monthlyBudget).toBeDefined();
    }
    expect((await ctx.post('/api/categories', { name: 'بلا ميزانية', monthlyBudget: '' })).body.data.monthlyBudget).toBeNull();
    expect((await ctx.post('/api/categories', { name: 'صفر', monthlyBudget: '0' })).body.data.monthlyBudget).toBe('0.00');
  });

  it('prevents duplicate active names, ignoring spelling variants', async () => {
    for (const name of ['أكل', 'اكل', '  أكل  ', 'قهوه', 'قَهوة']) {
      const res = await ctx.post('/api/categories', { name });
      expect(res.status, name).toBe(409);
      expect(res.body.error.fields.name).toContain('بنفس الاسم');
    }
    // Inactive rows still block the name.
    const shai = await ctx.post('/api/categories', { name: 'شاي', status: 'inactive' });
    expect((await ctx.post('/api/categories', { name: 'شاي' })).status).toBe(409);
    // Renaming into an existing name is rejected too.
    expect((await ctx.patch(`/api/categories/${shai.body.data.id}`, { name: 'شرب' })).status).toBe(409);
  });

  it('allows reusing the name of an archived category, but blocks restoring the clash', async () => {
    const drinks = await idOf(ctx, 'expense_categories', 'شرب');
    await ctx.patch(`/api/categories/${drinks}`, { status: 'archived' });
    const again = await ctx.post('/api/categories', { name: 'شرب' });
    expect(again.status).toBe(201);
    const restore = await ctx.patch(`/api/categories/${drinks}`, { status: 'active' });
    expect(restore.status).toBe(409);
  });

  it('never hard-deletes a category used by transactions — archive instead', async () => {
    const w = await createWallet(ctx, 'خزنة', '100.00');
    const food = await idOf(ctx, 'expense_categories', 'أكل');
    await ctx.post('/api/expenses', { date: '2026-03-01', amount: '10', walletId: w, categoryId: food });

    const listed = (await ctx.get('/api/categories')).body.data.find((c: { id: number }) => c.id === food);
    expect(listed.usageCount).toBe(1);

    const del = await ctx.del(`/api/categories/${food}`);
    expect(del.status).toBe(422);
    expect(del.body.error.rule).toBe('IN_USE');
    expect(await count(ctx, 'expense_transactions')).toBe(1);

    expect((await ctx.patch(`/api/categories/${food}`, { status: 'archived' })).status).toBe(200);
    // History survives archiving.
    expect((await dashboard()).expensesByCategory[0]).toMatchObject({ name: 'أكل', amount: '10.00' });
  });

  it('blocks new expenses on inactive or archived categories', async () => {
    const w = await createWallet(ctx, 'خزنة', '100.00');
    const coffee = await idOf(ctx, 'expense_categories', 'قهوة');
    const post = () => ctx.post('/api/expenses', { date: '2026-03-01', amount: '10', walletId: w, categoryId: coffee });
    await ctx.patch(`/api/categories/${coffee}`, { status: 'inactive' });
    expect((await post()).body.error.rule).toBe('INACTIVE_REFERENCE');
    await ctx.patch(`/api/categories/${coffee}`, { status: 'archived' });
    expect((await post()).body.error.rule).toBe('ARCHIVED_REFERENCE');
    await ctx.patch(`/api/categories/${coffee}`, { status: 'active' });
    expect((await post()).status).toBe(201);
  });

  it('protects the system "جمعيات" category but allows setting its budget', async () => {
    const id = await idOf(ctx, 'expense_categories', 'جمعيات');
    expect((await ctx.patch(`/api/categories/${id}`, { name: 'جمعية' })).body.error.rule).toBe('PROTECTED');
    expect((await ctx.patch(`/api/categories/${id}`, { status: 'inactive' })).body.error.rule).toBe('PROTECTED');
    expect((await ctx.patch(`/api/categories/${id}`, { status: 'archived' })).body.error.rule).toBe('PROTECTED');
    expect((await ctx.del(`/api/categories/${id}`)).body.error.rule).toBe('PROTECTED');
    expect((await ctx.patch(`/api/categories/${id}`, { monthlyBudget: '2000' })).body.data.monthlyBudget).toBe('2000.00');
  });

  it('returns 404 for unknown categories', async () => {
    expect((await ctx.patch('/api/categories/9999', { name: 'x' })).status).toBe(404);
    expect((await ctx.del('/api/categories/9999')).status).toBe(404);
  });
});

// ======================================================================= wallets

describe('wallets', () => {
  it('supports create, edit, deactivate, archive, restore and delete', async () => {
    const created = await ctx.post('/api/wallets', { name: 'حساب البنك', type: 'bank', openingBalance: '2500.75', openingDate: '2026-01-01' });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ status: 'active', openingBalance: '2500.75', balance: { balance: '2500.75' } });
    const id = created.body.data.id;

    const edited = await ctx.patch(`/api/wallets/${id}`, { name: 'البنك الأهلي', openingBalance: '3000' });
    expect(edited.body.data).toMatchObject({ name: 'البنك الأهلي', balance: { balance: '3000.00' } });

    expect((await ctx.patch(`/api/wallets/${id}`, { status: 'inactive' })).body.data.status).toBe('inactive');
    // Archiving requires an empty wallet (its money would otherwise leave every total).
    expect((await ctx.patch(`/api/wallets/${id}`, { status: 'archived' })).status).toBe(422);
    await ctx.patch(`/api/wallets/${id}`, { openingBalance: '0' });
    for (const status of ['archived', 'active']) {
      expect((await ctx.patch(`/api/wallets/${id}`, { status })).body.data.status).toBe(status);
    }
    expect((await ctx.del(`/api/wallets/${id}`)).status).toBe(204);
    expect((await ctx.get(`/api/wallets/${id}`)).status).toBe(404);
  });

  it('rejects empty names, duplicates (archived included) and invalid opening balances', async () => {
    expect((await ctx.post('/api/wallets', { name: ' ', type: 'cash', openingDate: '2026-01-01' })).status).toBe(400);

    for (const name of ['كاش', 'فودافون  كاش', 'فودافون كاش ']) {
      const res = await ctx.post('/api/wallets', { name, type: 'cash', openingDate: '2026-01-01' });
      expect(res.status, name).toBe(409);
    }
    const latin = await ctx.post('/api/wallets', { name: 'CIB', type: 'bank', openingDate: '2026-01-01' });
    expect((await ctx.post('/api/wallets', { name: 'cib', type: 'bank', openingDate: '2026-01-01' })).status).toBe(409);
    await ctx.patch(`/api/wallets/${latin.body.data.id}`, { status: 'archived' });
    expect((await ctx.post('/api/wallets', { name: 'CIB', type: 'bank', openingDate: '2026-01-01' })).status).toBe(409);

    for (const openingBalance of ['abc', '1.234', '1e3']) {
      const res = await ctx.post('/api/wallets', { name: 'جديدة', type: 'cash', openingBalance, openingDate: '2026-01-01' });
      expect(res.status, openingBalance).toBe(400);
    }
    const negativeCash = await ctx.post('/api/wallets', { name: 'جديدة', type: 'cash', openingBalance: '-10', openingDate: '2026-01-01' });
    expect(negativeCash.status).toBe(400);
    expect(negativeCash.body.error.fields.openingBalance).toContain('سالباً');
    // Since P1·S3 a wallet of type «بطاقة» can't start below zero either: only a credit card's own ledger does
    // (made from the cards page). A wallet kept from before the rule keeps its value; changing its type while
    // negative is rejected by the service (see opening-balance-rules.test.ts).
    const card = await ctx.post('/api/wallets', { name: 'فيزا', type: 'card', openingBalance: '-10', openingDate: '2026-01-01' });
    expect(card.status).toBe(400);
    expect(card.body.error.fields.openingBalance).toContain('سالباً');
    const legacy = await insertLegacyCardWallet(ctx, 'فيزا قديمة', '-10');
    expect((await ctx.patch(`/api/wallets/${legacy}`, { type: 'cash' })).status).toBe(422);
  });

  it('inactive wallets keep their balance but accept no new transactions', async () => {
    const w = await createWallet(ctx, 'خزنة', '500.00');
    await ctx.patch(`/api/wallets/${w}`, { status: 'inactive' });
    const salary = await idOf(ctx, 'income_sources', 'مرتب');
    const res = await ctx.post('/api/income', { date: '2026-03-01', amount: '1', walletId: w, incomeSourceId: salary });
    expect(res.body.error.rule).toBe('INACTIVE_REFERENCE');
    expect(await balanceOf(ctx, w)).toBe('500.00');
    expect((await dashboard()).position.cash).toBe('500.00');
  });

  it('never hard-deletes a wallet used by transactions', async () => {
    const a = await createWallet(ctx, 'خزنة', '100.00');
    const b = await createWallet(ctx, 'درج');
    await ctx.post('/api/transfers', { date: '2026-03-01', amount: '10', fromWalletId: a, toWalletId: b });
    for (const id of [a, b]) {
      const res = await ctx.del(`/api/wallets/${id}`);
      expect(res.body.error.rule).toBe('IN_USE');
    }
    expect(await count(ctx, 'wallet_transfers')).toBe(1);
  });
});

// ======================================================================= income sources

describe('income sources', () => {
  it('supports create, edit, deactivate, archive, restore and delete', async () => {
    const created = await ctx.post('/api/income-sources', { name: 'إيجار الشقة', type: 'rental', expectedMonthlyAmount: '4000' });
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    expect((await ctx.patch(`/api/income-sources/${id}`, { name: 'إيجار شقة المعادي' })).body.data.name).toBe('إيجار شقة المعادي');
    for (const status of ['inactive', 'archived', 'active']) {
      expect((await ctx.patch(`/api/income-sources/${id}`, { status })).body.data.status).toBe(status);
    }
    expect((await ctx.del(`/api/income-sources/${id}`)).status).toBe(204);
  });

  it('rejects empty and duplicate names', async () => {
    expect((await ctx.post('/api/income-sources', { name: '' })).status).toBe(400);
    expect((await ctx.post('/api/income-sources', { name: 'فريلانس' })).status).toBe(409);
    expect((await ctx.post('/api/income-sources', { name: 'من الاهل' })).status).toBe(409);
  });

  it('protects the system certificate-returns source', async () => {
    const id = await idOf(ctx, 'income_sources', 'عائد شهادات');
    expect((await ctx.patch(`/api/income-sources/${id}`, { status: 'archived' })).body.error.rule).toBe('PROTECTED');
    expect((await ctx.del(`/api/income-sources/${id}`)).body.error.rule).toBe('PROTECTED');
  });

  it('never hard-deletes a used source and blocks income on inactive sources', async () => {
    const w = await createWallet(ctx, 'خزنة');
    const freelance = await idOf(ctx, 'income_sources', 'فريلانس');
    await ctx.post('/api/income', { date: '2026-03-05', amount: '700', walletId: w, incomeSourceId: freelance });
    expect((await ctx.del(`/api/income-sources/${freelance}`)).body.error.rule).toBe('IN_USE');
    await ctx.patch(`/api/income-sources/${freelance}`, { status: 'inactive' });
    const res = await ctx.post('/api/income', { date: '2026-03-06', amount: '1', walletId: w, incomeSourceId: freelance });
    expect(res.body.error.rule).toBe('INACTIVE_REFERENCE');
    expect((await dashboard()).cashflow.totalIncome).toBe('700.00');
  });
});

// ======================================================================= history

describe('historical transaction integrity', () => {
  it('renaming a wallet does not alter any transaction or balance', async () => {
    const w = await createWallet(ctx, 'خزنة', '1000.00');
    const salary = await idOf(ctx, 'income_sources', 'مرتب');
    const food = await idOf(ctx, 'expense_categories', 'أكل');
    await ctx.post('/api/income', { date: '2026-03-01', amount: '5000', walletId: w, incomeSourceId: salary });
    await ctx.post('/api/expenses', { date: '2026-03-02', amount: '120.40', walletId: w, categoryId: food });

    const snapshot = async () => ({
      income: (await ctx.db.query('SELECT * FROM income_transactions ORDER BY id')).rows,
      expenses: (await ctx.db.query('SELECT * FROM expense_transactions ORDER BY id')).rows,
    });
    const before = await snapshot();
    const balanceBefore = await balanceOf(ctx, w);
    const lastAudit = (await ctx.db.query<{ id: number }>('SELECT coalesce(max(id), 0)::int AS id FROM audit_log')).rows[0]!.id;

    expect((await ctx.patch(`/api/wallets/${w}`, { name: 'الخزنة الرئيسية' })).status).toBe(200);

    expect(await snapshot()).toEqual(before);
    expect(await balanceOf(ctx, w)).toBe(balanceBefore);
    const ledger = (await ctx.get('/api/ledger?year=2026&month=3')).body.data;
    expect(ledger.every((e: { walletName: string }) => e.walletName === 'الخزنة الرئيسية')).toBe(true);

    // The rename itself is audited; transactions were not touched.
    const audit = await ctx.db.query<{ table_name: string }>('SELECT table_name FROM audit_log WHERE id > $1', [lastAudit]);
    expect(audit.rows.map((r) => r.table_name)).toEqual(['wallets']);
  });

  it('renaming an income source keeps historical income intact', async () => {
    const w = await createWallet(ctx, 'خزنة');
    const salary = await idOf(ctx, 'income_sources', 'مرتب');
    await ctx.post('/api/income', { date: '2026-03-01', amount: '9000.50', walletId: w, incomeSourceId: salary });
    const before = (await ctx.db.query('SELECT * FROM income_transactions')).rows;

    await ctx.patch(`/api/income-sources/${salary}`, { name: 'مرتب الشركة' });

    expect((await ctx.db.query('SELECT * FROM income_transactions')).rows).toEqual(before);
    const d = await dashboard();
    expect(d.incomeBySource).toEqual([{ id: salary, name: 'مرتب الشركة', amount: '9000.50', sharePercent: '100.00' }]);
    expect(await balanceOf(ctx, w)).toBe('9000.50');
  });

  it('renaming a category keeps historical expenses under it', async () => {
    const w = await createWallet(ctx, 'خزنة', '100.00');
    const fuel = await idOf(ctx, 'expense_categories', 'بنزين');
    await ctx.post('/api/expenses', { date: '2026-03-01', amount: '40', walletId: w, categoryId: fuel });
    await ctx.patch(`/api/categories/${fuel}`, { name: 'بنزين وزيت' });
    expect((await dashboard()).expensesByCategory[0]).toMatchObject({ id: fuel, name: 'بنزين وزيت', amount: '40.00' });
  });
});

// ======================================================================= budgets

describe('budget integration', () => {
  const foodLine = async (food: number, month = 3) =>
    (await dashboard(2026, month)).budget.lines.find((l: { categoryId: number }) => l.categoryId === food);

  it('a category monthly budget applies immediately when changed', async () => {
    const w = await createWallet(ctx, 'خزنة', '5000.00');
    const food = await idOf(ctx, 'expense_categories', 'أكل');
    await ctx.post('/api/expenses', { date: '2026-03-10', amount: '900', walletId: w, categoryId: food });

    expect((await foodLine(food)).status).toBe('unbudgeted');

    await ctx.patch(`/api/categories/${food}`, { monthlyBudget: '1000' });
    expect(await foodLine(food)).toMatchObject({ budget: '1000.00', actual: '900.00', remaining: '100.00', status: 'near_limit' });

    await ctx.patch(`/api/categories/${food}`, { monthlyBudget: '2000' });
    expect(await foodLine(food)).toMatchObject({ budget: '2000.00', status: 'normal', usagePercent: '45.00' });

    await ctx.patch(`/api/categories/${food}`, { monthlyBudget: '500' });
    expect(await foodLine(food)).toMatchObject({ status: 'over_budget', remaining: '-400.00' });

    await ctx.patch(`/api/categories/${food}`, { monthlyBudget: null });
    expect((await foodLine(food)).status).toBe('unbudgeted');
  });

  it('applies the default budget to every month and totals across categories', async () => {
    const food = await idOf(ctx, 'expense_categories', 'أكل');
    const fuel = await idOf(ctx, 'expense_categories', 'بنزين');
    await ctx.patch(`/api/categories/${food}`, { monthlyBudget: '3000' });
    await ctx.patch(`/api/categories/${fuel}`, { monthlyBudget: '1200.50' });
    for (const month of [1, 6, 12]) {
      expect((await dashboard(2026, month)).budget.totals.totalBudget).toBe('4200.50');
    }
  });

  it('a per-month budget overrides the category default for that month only', async () => {
    const food = await idOf(ctx, 'expense_categories', 'أكل');
    await ctx.patch(`/api/categories/${food}`, { monthlyBudget: '1000' });
    await ctx.db.query('INSERT INTO budgets (year, month, category_id, amount) VALUES (2026, 3, $1, 2500)', [food]);
    expect((await foodLine(food, 3)).budget).toBe('2500.00');
    expect((await foodLine(food, 4)).budget).toBe('1000.00');
  });

  it('inactive and archived categories contribute no default budget', async () => {
    const food = await idOf(ctx, 'expense_categories', 'أكل');
    await ctx.patch(`/api/categories/${food}`, { monthlyBudget: '1000' });
    await ctx.patch(`/api/categories/${food}`, { status: 'inactive' });
    expect(await foodLine(food)).toBeUndefined();
    await ctx.patch(`/api/categories/${food}`, { status: 'active' });
    expect((await foodLine(food)).budget).toBe('1000.00');
  });

  it('deleting an unused category removes its budgets with it', async () => {
    const created = await ctx.post('/api/categories', { name: 'هدايا', monthlyBudget: '300' });
    const id = created.body.data.id;
    await ctx.db.query('INSERT INTO budgets (year, month, category_id, amount) VALUES (2026, 3, $1, 50)', [id]);
    expect((await ctx.del(`/api/categories/${id}`)).status).toBe(204);
    expect(await count(ctx, 'budgets')).toBe(0);
  });
});

// ======================================================================= statuses

describe('business statuses', () => {
  it('exposes the status catalogue with live counts', async () => {
    const w = await createWallet(ctx, 'خزنة', '1000.00');
    const loan = await ctx.post('/api/loans', { date: '2026-03-01', borrowerName: 'أحمد', walletId: w, principal: '300' });
    await ctx.post('/api/loans', { date: '2026-03-01', borrowerName: 'سارة', walletId: w, principal: '100' });
    await ctx.post(`/api/loans/${loan.body.data.id}/repayments`, { date: '2026-03-02', amount: '300', walletId: w });

    const { body } = await ctx.get('/api/settings/statuses');
    expect(body.data.catalog.loan.statuses.map((s: { label: string }) => s.label)).toEqual(['لم تُرد', 'تم ردها']);
    expect(body.data.catalog.debt.statuses.map((s: { label: string }) => s.label)).toEqual(['لسه عليا', 'اتسددت']);
    expect(body.data.catalog.association.statuses.map((s: { label: string }) => s.label)).toEqual(['نشطة', 'منتهية']);

    const countOf = (domain: string, status: string) =>
      body.data.counts.find((c: { domain: string; status: string }) => c.domain === domain && c.status === status)?.count ?? 0;
    expect(countOf('loan', 'open')).toBe(1);
    expect(countOf('loan', 'settled')).toBe(1);
    expect(countOf('wallet', 'active')).toBe(5);
  });

  it('a partially repaid debt stays "لسه عليا" until fully repaid', async () => {
    const w = await createWallet(ctx, 'خزنة');
    const debt = await ctx.post('/api/debts', { date: '2026-03-01', lenderName: 'خالد', walletId: w, principal: '1000' });
    const partial = await ctx.post(`/api/debts/${debt.body.data.id}/repayments`, { date: '2026-03-02', amount: '400', walletId: w });
    expect(partial.body.data.status).toBe('open');
    expect(partial.body.data.remaining).toBe('600.00');
    const full = await ctx.post(`/api/debts/${debt.body.data.id}/repayments`, { date: '2026-03-03', amount: '600', walletId: w });
    expect(full.body.data.status).toBe('settled');
  });

  it('the database only accepts the defined business statuses', async () => {
    const w = await createWallet(ctx, 'خزنة', '1000.00');
    const loan = await ctx.post('/api/loans', { date: '2026-03-01', borrowerName: 'أحمد', walletId: w, principal: '10' });
    await expect(ctx.db.query(`UPDATE loans SET status = 'partially_settled' WHERE id = $1`, [loan.body.data.id])).rejects.toMatchObject({
      code: '23514',
    });
  });
});
