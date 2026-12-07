/**
 * Records made with a payment instrument (P1·S5): income, expenses and both sides of a transfer can say which
 * instrument of their own wallet was used (a debit card, InstaPay, a banking app). The instrument only says how the
 * money was reached: the wallet is the only thing with a balance, and every balance, movement and report figure is
 * the same with or without an instrument, or when it changes. An instrument must be the account's own, active, and of
 * the record's own wallet, which is neither a credit card nor archived. A record saved again as it is keeps its
 * instrument even after that instrument was archived or relinked. Every older record (no instrument) stays valid.
 */
import { suggestMapping, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildExport } from '../src/import-export/export-data';
import { type TestContext, type TestUser, balanceOf, createTestContext, createWallet, idOf, testPhone } from './helpers';

let ctx: TestContext;
let bank: number;
let vf: number;
let card: { id: number; walletId: number };
let food: number;
let salary: number;
let debit: number;
let instapay: number;
let vfApp: number;
const T = today();
const YEAR = Number(T.slice(0, 4));
const MONTH = Number(T.slice(5, 7));

async function ok<R = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<R> {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data as R;
}
async function refused(p: Promise<{ status: number; body: any }>, status: number, message: RegExp, field?: string) {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error.message).toMatch(message);
  if (field) expect(Object.keys(res.body.error.fields ?? {})).toEqual([field]);
}
const as = (u: TestUser) => ({ post: (url: string, body: unknown) => ctx.request('POST', url, body, u.cookie) });
const instrument = async (walletId: number, kind: string, name: string) => (await ok<{ id: number }>(ctx.post('/api/instruments', { walletId, kind, name }), 201)).id;
const expense = (body: Record<string, unknown>) => ok<any>(ctx.post('/api/expenses', { date: T, amount: '100.00', walletId: bank, categoryId: food, ...body }), 201);
const income = (body: Record<string, unknown>) => ok<any>(ctx.post('/api/income', { date: T, amount: '1000.00', walletId: bank, incomeSourceId: salary, ...body }), 201);
const transfer = (body: Record<string, unknown>) => ok<any>(ctx.post('/api/transfers', { date: T, amount: '200.00', fromWalletId: bank, toWalletId: vf, applyFee: false, ...body }), 201);

/** Every money figure the account shows: wallet balances, the month's report, and every wallet movement. */
async function figures() {
  const wallets = (await ok<{ id: number; balance: { balance: string } }[]>(ctx.get('/api/wallets?status=all'))).map((w) => [w.id, w.balance.balance]);
  const report = await ok<{ money: unknown; summary: unknown }>(ctx.get(`/api/reports/monthly?year=${YEAR}&month=${MONTH}`));
  const movements = (await ctx.db.query('SELECT kind, source_id, wallet_id, date::text, amount::text FROM wallet_movements ORDER BY 1, 2, 3')).rows;
  return { wallets, money: report.money, summary: report.summary, movements };
}

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'حساب الأهلي', '5000.00');
  vf = (await ok<{ id: number }>(ctx.post('/api/wallets', { name: 'فودافون كاش التجربة', type: 'e_wallet', openingBalance: '300', openingDate: '2026-01-01' }), 201)).id;
  card = await ok(ctx.post('/api/credit-cards', { name: 'فيزا', creditLimit: '10000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2026-01-01' }), 201);
  food = await idOf(ctx, 'expense_categories', 'أكل');
  salary = await idOf(ctx, 'income_sources', 'مرتب');
  debit = await instrument(bank, 'debit_card', 'كارت الأهلي');
  instapay = await instrument(bank, 'instapay', 'إنستاباي');
  vfApp = await instrument(vf, 'wallet_app', 'تطبيق فودافون');
});
afterEach(async () => ctx.close());

describe('expenses and income', () => {
  it('carry the instrument: listed with its name and kind, filtered and searched by it; the wallet loses exactly the amount', async () => {
    const withCard = await expense({ instrumentId: debit });
    const plain = await expense({});
    expect(withCard).toMatchObject({ instrumentId: debit, instrumentName: 'كارت الأهلي', instrumentKind: 'debit_card', walletId: bank, amount: '100.00' });
    expect(plain).toMatchObject({ instrumentId: null, instrumentName: null, instrumentKind: null });
    // Money is the wallet's: both cost it the same.
    expect(await balanceOf(ctx, bank)).toBe('4800.00');

    const byCard = await ok<{ items: { id: number }[]; total: number; totalAmount: string }>(ctx.get(`/api/expenses?instrumentId=${debit}`));
    expect(byCard.items.map((e) => e.id)).toEqual([withCard.id]);
    expect(byCard.totalAmount).toBe('100.00');
    const search = await ok<{ items: { id: number }[] }>(ctx.get(`/api/expenses?search=${encodeURIComponent('كارت الأهلي')}`));
    expect(search.items.map((e) => e.id)).toEqual([withCard.id]);

    const received = await income({ instrumentId: instapay });
    expect(received).toMatchObject({ instrumentId: instapay, instrumentName: 'إنستاباي', instrumentKind: 'instapay' });
    expect((await ok<{ items: { id: number }[] }>(ctx.get(`/api/income?instrumentId=${instapay}`))).items.map((i) => i.id)).toEqual([received.id]);
    expect(await balanceOf(ctx, bank)).toBe('5800.00');
  });

  it('changing, removing or keeping the instrument moves no money; the change is audited', async () => {
    const e = await expense({ instrumentId: debit });
    const i = await income({});
    const before = await figures();
    expect(await ok(ctx.patch(`/api/expenses/${e.id}`, { instrumentId: instapay }))).toMatchObject({ instrumentId: instapay, instrumentName: 'إنستاباي' });
    expect(await ok(ctx.patch(`/api/income/${i.id}`, { instrumentId: instapay }))).toMatchObject({ instrumentId: instapay });
    expect(await figures()).toEqual(before);
    // Omitted keeps it; null removes it.
    expect(await ok(ctx.patch(`/api/expenses/${e.id}`, { notes: 'غداء' }))).toMatchObject({ instrumentId: instapay, notes: 'غداء' });
    expect(await ok(ctx.patch(`/api/expenses/${e.id}`, { instrumentId: null }))).toMatchObject({ instrumentId: null, instrumentName: null });
    expect(await figures()).toEqual(before);
    // Every change is in the audit log, the instrument before and after each one.
    const audited = (
      await ctx.rawDb.query<{ before: string | null; after: string | null }>(
        `SELECT old_data ->> 'instrument_id' AS before, new_data ->> 'instrument_id' AS after FROM audit_log
          WHERE table_name = 'expense_transactions' AND action = 'UPDATE' AND row_id = $1 ORDER BY id`,
        [e.id],
      )
    ).rows;
    expect(audited).toEqual([
      { before: String(debit), after: String(instapay) },
      { before: String(instapay), after: String(instapay) },
      { before: String(instapay), after: null },
    ]);
  });

  it('a retried create returns the first record, instrument and all', async () => {
    const requestId = '8f0b2a4e-1c3d-4e5f-9a7b-6c5d4e3f2a1b';
    const first = await expense({ instrumentId: debit, requestId });
    const again = await expense({ instrumentId: debit, requestId });
    expect(again.id).toBe(first.id);
    expect(await balanceOf(ctx, bank)).toBe('4900.00');
  });

  it('records made before instruments (none) stay valid, listed and editable', async () => {
    const old = await expense({});
    const listed = await ok<{ items: { id: number; instrumentId: number | null }[] }>(ctx.get('/api/expenses'));
    expect(listed.items.find((x) => x.id === old.id)).toMatchObject({ instrumentId: null });
    expect(await ok(ctx.patch(`/api/expenses/${old.id}`, { amount: '120.00' }))).toMatchObject({ amount: '120.00', instrumentId: null });
    expect(await balanceOf(ctx, bank)).toBe('4880.00');
  });
});

describe('an instrument is refused', () => {
  it('of another wallet, inactive, archived, unknown or another account’s', async () => {
    await refused(ctx.post('/api/expenses', { date: T, amount: '10', walletId: bank, categoryId: food, instrumentId: vfApp }), 422, /مربوطة بـ«فودافون كاش التجربة»/, 'instrumentId');
    await refused(ctx.post('/api/income', { date: T, amount: '10', walletId: vf, incomeSourceId: salary, instrumentId: debit }), 422, /مربوطة بـ«حساب الأهلي»/, 'instrumentId');

    await ok(ctx.patch(`/api/instruments/${instapay}`, { status: 'inactive' }));
    await refused(ctx.post('/api/expenses', { date: T, amount: '10', walletId: bank, categoryId: food, instrumentId: instapay }), 422, /غير نشطة/);
    await ok(ctx.patch(`/api/instruments/${instapay}`, { status: 'archived' }));
    await refused(ctx.post('/api/income', { date: T, amount: '10', walletId: bank, incomeSourceId: salary, instrumentId: instapay }), 422, /مؤرشفة/);

    await refused(ctx.post('/api/expenses', { date: T, amount: '10', walletId: bank, categoryId: food, instrumentId: 999999 }), 422, /غير موجودة/);
    const b = await ctx.registerUser('b.tx-instruments@example.com', testPhone());
    const bWallet = (await ok<{ id: number }>(as(b).post('/api/wallets', { name: 'محفظة ب', type: 'cash', openingBalance: '0', openingDate: '2026-01-01' }), 201)).id;
    const theirs = (await ok<{ id: number }>(as(b).post('/api/instruments', { walletId: bWallet, kind: 'other', name: 'وسيلة ب' }), 201)).id;
    await refused(ctx.post('/api/expenses', { date: T, amount: '10', walletId: bank, categoryId: food, instrumentId: theirs }), 422, /غير موجودة/);
    // Nothing was recorded by any refused request.
    expect(await balanceOf(ctx, bank)).toBe('5000.00');
  });

  it('on a credit card’s purchase (a liability of its own), and on a record of an archived wallet', async () => {
    await refused(ctx.post('/api/expenses', { date: T, amount: '10', walletId: card.walletId, categoryId: food, instrumentId: debit }), 422, /بطاقة ائتمان/);
    // Spent down to zero, so it can be archived.
    const old = await createWallet(ctx, 'محفظة قديمة', '10.00');
    const spent = await ok<{ id: number }>(ctx.post('/api/expenses', { date: T, amount: '10', walletId: old, categoryId: food }), 201);
    await ok(ctx.patch(`/api/wallets/${old}`, { status: 'archived' }));
    await refused(ctx.patch(`/api/expenses/${spent.id}`, { instrumentId: debit }), 422, /مؤرشفة/);
  });

  it('when the wallet changes and the instrument is not of the new one; a new one of it (or none) is taken', async () => {
    const e = await expense({ instrumentId: debit });
    await refused(ctx.patch(`/api/expenses/${e.id}`, { walletId: vf }), 422, /مربوطة بـ«حساب الأهلي»/);
    expect(await balanceOf(ctx, bank)).toBe('4900.00');
    expect(await ok(ctx.patch(`/api/expenses/${e.id}`, { walletId: vf, instrumentId: vfApp }))).toMatchObject({ walletId: vf, instrumentId: vfApp });
    expect(await balanceOf(ctx, bank)).toBe('5000.00');
    expect(await balanceOf(ctx, vf)).toBe('200.00');
  });
});

describe('history is kept', () => {
  it('a record saved again keeps an instrument archived or relinked since; choosing it anew is refused', async () => {
    const e = await expense({ instrumentId: debit });
    const i = await income({ instrumentId: instapay });
    await ok(ctx.patch(`/api/instruments/${debit}`, { status: 'archived' }));
    await ok(ctx.patch(`/api/instruments/${instapay}`, { walletId: vf }));
    expect(await ok(ctx.patch(`/api/expenses/${e.id}`, { notes: 'تعديل', instrumentId: debit }))).toMatchObject({ instrumentId: debit, notes: 'تعديل' });
    expect(await ok(ctx.patch(`/api/income/${i.id}`, { notes: 'تعديل' }))).toMatchObject({ instrumentId: instapay, walletId: bank });
    // A new record can't take the archived one.
    await refused(ctx.post('/api/expenses', { date: T, amount: '10', walletId: bank, categoryId: food, instrumentId: debit }), 422, /مؤرشفة/);
  });

  it('an instrument used through the API is archived when removed, never deleted', async () => {
    await expense({ instrumentId: debit });
    expect(await ok(ctx.del(`/api/instruments/${debit}`))).toMatchObject({ deleted: false, instrument: { status: 'archived', usageCount: 1 } });
  });
});

describe('transfers', () => {
  it('take an instrument for each side, each of its own wallet; neither moves money; filtered by either side', async () => {
    const before = await figures();
    const t = await transfer({ fromInstrumentId: instapay, toInstrumentId: vfApp });
    expect(t).toMatchObject({ fromInstrumentId: instapay, toInstrumentId: vfApp, fromInstrumentName: 'إنستاباي', toInstrumentName: 'تطبيق فودافون' });
    expect(await balanceOf(ctx, bank)).toBe('4800.00');
    expect(await balanceOf(ctx, vf)).toBe('500.00');
    const plain = await transfer({});
    expect(plain).toMatchObject({ fromInstrumentId: null, toInstrumentId: null, fromInstrumentName: null, toInstrumentName: null });

    expect((await ok<{ items: { id: number }[] }>(ctx.get(`/api/transfers?instrumentId=${vfApp}`))).items.map((x) => x.id)).toEqual([t.id]);
    expect((await ok<{ items: { id: number }[] }>(ctx.get(`/api/transfers?instrumentId=${instapay}`))).items.map((x) => x.id)).toEqual([t.id]);

    // Changing either side's instrument moves nothing.
    const after = await figures();
    await ok(ctx.patch(`/api/transfers/${t.id}`, { fromInstrumentId: debit, toInstrumentId: null }));
    expect(await figures()).toEqual(after);
    expect(after.wallets).not.toEqual(before.wallets);
  });

  it('refuse a side’s instrument of the other wallet, and check each side on its own', async () => {
    await refused(ctx.post('/api/transfers', { date: T, amount: '50', fromWalletId: bank, toWalletId: vf, fromInstrumentId: vfApp }), 422, /مربوطة/, 'fromInstrumentId');
    await refused(ctx.post('/api/transfers', { date: T, amount: '50', fromWalletId: bank, toWalletId: vf, toInstrumentId: debit }), 422, /مربوطة/, 'toInstrumentId');
    await refused(ctx.post('/api/transfers', { date: T, amount: '50', fromWalletId: card.walletId, toWalletId: bank, fromInstrumentId: debit }), 422, /بطاقة ائتمان/, 'fromInstrumentId');
    const t = await transfer({ fromInstrumentId: debit, toInstrumentId: vfApp });
    // The wallets swapped while the instruments stay: each side is refused on its own.
    await refused(ctx.patch(`/api/transfers/${t.id}`, { fromWalletId: vf, toWalletId: bank }), 422, /مربوطة/, 'fromInstrumentId');
    await refused(ctx.patch(`/api/transfers/${t.id}`, { fromWalletId: vf, toWalletId: bank, fromInstrumentId: vfApp }), 422, /مربوطة/, 'toInstrumentId');
    expect(await ok(ctx.patch(`/api/transfers/${t.id}`, { fromWalletId: vf, toWalletId: bank, fromInstrumentId: vfApp, toInstrumentId: debit }))).toMatchObject({ fromWalletId: vf, fromInstrumentId: vfApp, toInstrumentId: debit });
  });
});

describe('the account statement', () => {
  it('names each line’s instrument (a transfer’s own side in each wallet); its figures are the same as without', async () => {
    const spent = await expense({ instrumentId: debit });
    const got = await income({});
    const moved = await transfer({ fromInstrumentId: instapay, toInstrumentId: vfApp });
    const statement = async (w: number) => ok<{ statement: { entries: any[]; closingBalance: string } }>(ctx.get(`/api/wallets/${w}/statement?year=${YEAR}&month=${MONTH}`));
    const bankLines = (await statement(bank)).statement;
    const line = (kind: string, id: number) => bankLines.entries.find((x) => x.kind === kind && x.sourceId === id);
    expect(line('expense', spent.id)).toMatchObject({ instrumentId: debit, instrumentName: 'كارت الأهلي', amount: '100.00' });
    expect(line('income', got.id)).toMatchObject({ instrumentId: null, instrumentName: null });
    expect(line('transfer_out', moved.id)).toMatchObject({ instrumentId: instapay, instrumentName: 'إنستاباي' });
    expect(bankLines.closingBalance).toBe('5700.00');
    const vfLine = (await statement(vf)).statement.entries.find((x) => x.kind === 'transfer_in' && x.sourceId === moved.id);
    expect(vfLine).toMatchObject({ instrumentId: vfApp, instrumentName: 'تطبيق فودافون' });

    // Removing every instrument leaves the statement's figures as they were.
    const withInstruments = bankLines.entries.map(({ instrumentId: _i, instrumentName: _n, ...rest }) => rest);
    await ok(ctx.patch(`/api/expenses/${spent.id}`, { instrumentId: null }));
    await ok(ctx.patch(`/api/transfers/${moved.id}`, { fromInstrumentId: null, toInstrumentId: null }));
    const without = (await statement(bank)).statement;
    expect(without.entries.map(({ instrumentId: _i, instrumentName: _n, ...rest }) => rest)).toEqual(withInstruments);
    expect(without.closingBalance).toBe('5700.00');
  });
});

describe('export', () => {
  const ALL = { from: null, to: null, label: 'كل الفترات' };
  const exportOf = () => buildExport(ctx.db, { datasets: ['transactions', 'income', 'expenses', 'transfers'], range: ALL, owner: { name: 'QA', email: 'qa@example.com' }, summary: false });

  it('an account without instruments gets its files exactly as before', async () => {
    const fresh = await createTestContext();
    try {
      const w = await createWallet(fresh, 'محفظة التجربة', '100.00');
      const cat = await idOf(fresh, 'expense_categories', 'أكل');
      await fresh.post('/api/expenses', { date: T, amount: '10', walletId: w, categoryId: cat });
      const bundle = await buildExport(fresh.db, { datasets: ['transactions', 'income', 'expenses', 'transfers'], range: ALL, owner: { name: 'QA', email: 'qa@example.com' }, summary: false });
      for (const table of bundle.tables) {
        expect(table.columns.map((c) => c.key).filter((k) => /instrument/i.test(k)), table.key).toEqual([]);
        for (const row of table.rows) expect(Object.keys(row).filter((k) => /instrument/i.test(k))).toEqual([]);
      }
    } finally {
      await fresh.close();
    }
  });

  it('names each record’s instrument (each side of a transfer); a re-import still reads the wallet column', async () => {
    await expense({ instrumentId: debit, description: 'بالكارت' });
    await expense({ description: 'كاش' });
    await income({ instrumentId: instapay });
    await transfer({ fromInstrumentId: instapay, toInstrumentId: vfApp });
    const bundle = await exportOf();
    const table = (key: string) => bundle.tables.find((t) => t.key === key)!;
    expect(table('expenses').rows.map((r) => [r.description, r.instrument])).toEqual(expect.arrayContaining([['بالكارت', 'كارت الأهلي'], ['كاش', null]]));
    expect(table('income').rows.map((r) => r.instrument)).toEqual(['إنستاباي']);
    expect(table('transactions').rows.map((r) => r.instrument)).toEqual(expect.arrayContaining(['كارت الأهلي', 'إنستاباي', null]));
    expect(table('transfers').rows.map((r) => [r.fromInstrument, r.toInstrument])).toEqual([['إنستاباي', 'تطبيق فودافون']]);
    // Amounts are unchanged by the new column.
    expect(table('expenses').rows.map((r) => r.amount).sort()).toEqual(['100.00', '100.00']);

    // The instrument column ("وسيلة الدفع") is never read as the wallet on import: the wallet column keeps it.
    for (const key of ['expenses', 'income', 'transactions'] as const) {
      const headers = table(key).columns.map((c) => c.label);
      const mapping = suggestMapping(key, headers);
      expect(headers[mapping.wallet!], key).toBe('المحفظة');
      expect(Object.values(mapping)).not.toContain(headers.indexOf('وسيلة الدفع'));
    }
    const transferHeaders = table('transfers').columns.map((c) => c.label);
    const transferMapping = suggestMapping('transfers', transferHeaders);
    for (const label of ['وسيلة الدفع (من)', 'وسيلة الدفع (إلى)']) expect(Object.values(transferMapping)).not.toContain(transferHeaders.indexOf(label));
  });
});
