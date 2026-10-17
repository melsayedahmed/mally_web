/**
 * Gold purchases and sales with an optional wallet, and realized profit per
 * piece: a sale's cost is its piece's cost × weight sold ÷ the piece's
 * weight. Wallet effects happen exactly once, in the same row as the gold
 * record (so they are saved, changed and deleted together); unrealized and
 * realized profit stay apart; every screen shows the same gold; each account
 * sees only its own.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { buildExport } from '../src/import-export/export-data';
import { type TestContext, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let open: TestContext | null = null;
afterEach(async () => {
  const c = open;
  open = null;
  await c?.close();
});

async function setup(options: Parameters<typeof createTestContext>[0] = {}) {
  ctx = await createTestContext(options);
  open = ctx;
  const bank = await createWallet(ctx, 'البنك', '50000.00', '2026-01-01');
  const cash = await createWallet(ctx, 'خزنة', '0.00', '2026-01-01');
  return { bank, cash };
}
const balance = async (id: number) => (await ctx.get(`/api/wallets/${id}`)).body.data.balance.balance as string;
const gold = async () => (await ctx.get('/api/gold')).body.data;
const buy = async (body: Record<string, unknown>) => {
  const res = await ctx.post('/api/gold', { date: '2026-05-07', karat: 24, ...body });
  if (res.status !== 201) throw new Error(`buy ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
};
const sell = async (body: Record<string, unknown>) => {
  const res = await ctx.post('/api/gold/sales', { date: '2026-10-01', ...body });
  if (res.status !== 201) throw new Error(`sell ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
};
const movements = async (kind: string) =>
  (await ctx.rawDb.query<{ wallet_id: number; amount: string }>('SELECT wallet_id, amount::text FROM wallet_movements WHERE kind = $1 ORDER BY source_id', [kind])).rows;

describe('purchases', () => {
  it('with a wallet: deducted exactly once, as a gold purchase (not an expense)', async () => {
    const { bank } = await setup();
    const p = await buy({ weightGrams: '5', purchasePrice: '34180', walletId: bank });
    expect(p).toMatchObject({ walletId: bank, walletName: 'البنك', soldGrams: '0.000', remainingGrams: '5.000', remainingCost: '34180.00' });
    expect(await balance(bank)).toBe('15820.00');
    expect(await movements('gold_purchase')).toEqual([{ wallet_id: bank, amount: '34180.00' }]);
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM expense_transactions')).rows[0]).toEqual({ n: 0 });
  });

  it('without a wallet: no balance changes, still part of the gold held', async () => {
    const { bank, cash } = await setup();
    await buy({ weightGrams: '5', purchasePrice: '34180' });
    expect([await balance(bank), await balance(cash)]).toEqual(['50000.00', '0.00']);
    expect(await movements('gold_purchase')).toEqual([]);
    expect((await gold()).summary).toMatchObject({ totalGrams: '5.000', totalInvested: '34180.00', transactionCount: 1 });
  });

  it('a wallet that cannot cover the price is refused and nothing is recorded', async () => {
    const { bank, cash } = await setup();
    const res = await ctx.post('/api/gold', { date: '2026-05-07', weightGrams: '10', purchasePrice: '70000', walletId: bank });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({ rule: 'INSUFFICIENT_FUNDS' });
    expect((await gold()).transactions).toEqual([]);
    expect(await balance(bank)).toBe('50000.00');
    // Raising a recorded price past the balance, or moving it to a wallet without the money, is refused too.
    const p = await buy({ weightGrams: '5', purchasePrice: '34180', walletId: bank });
    expect((await ctx.patch(`/api/gold/${p.id}`, { purchasePrice: '60000' })).status).toBe(422);
    expect((await ctx.patch(`/api/gold/${p.id}`, { walletId: cash })).status).toBe(422);
    // Within the balance (the price already taken counts as available): fine.
    expect((await ctx.patch(`/api/gold/${p.id}`, { purchasePrice: '50000' })).status).toBe(200);
    expect(await balance(bank)).toBe('0.00');
  });

  it('a retried submission (same request id) is recorded and deducted once', async () => {
    const { bank } = await setup();
    const requestId = randomUUID();
    const body = { date: '2026-05-07', weightGrams: '5', purchasePrice: '34180', walletId: bank, requestId };
    const [a, b] = await Promise.all([ctx.post('/api/gold', body), ctx.post('/api/gold', body)]);
    const again = await ctx.post('/api/gold', body);
    expect([a.status, b.status, again.status]).toEqual([201, 201, 201]);
    expect(new Set([a.body.data.id, b.body.data.id, again.body.data.id]).size).toBe(1);
    expect((await gold()).transactions).toHaveLength(1);
    expect(await balance(bank)).toBe('15820.00');
  });
});

describe('sales', () => {
  async function piece() {
    const w = await setup();
    const p = await buy({ weightGrams: '5', purchasePrice: '34180', walletId: w.bank });
    return { ...w, p };
  }

  it('into a wallet: the net proceeds (gross − fees) are deposited once, as a gold sale (not income)', async () => {
    const { cash, p } = await piece();
    const s = await sell({ sourcePurchaseId: p.id, weightGrams: '2', grossProceeds: '15000', saleFees: '400', walletId: cash });
    // 34,180 × 2 ÷ 5 = 13,672 → profit 14,600 − 13,672 = 928.
    expect(s).toMatchObject({
      karat: 24,
      weightGrams: '2.000',
      grossProceeds: '15000.00',
      saleFees: '400.00',
      netProceeds: '14600.00',
      costBasis: 'piece',
      costOfSold: '13672.00',
      realizedProfit: '928.00',
      walletName: 'خزنة',
      source: { date: '2026-05-07', weightGrams: '5.000', purchasePrice: '34180.00' },
    });
    expect(await balance(cash)).toBe('14600.00');
    expect(await movements('gold_sale')).toEqual([{ wallet_id: cash, amount: '14600.00' }]);
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM income_transactions')).rows[0]).toEqual({ n: 0 });
  });

  it('without a wallet: no balance changes, and the sale still counts in realized profit', async () => {
    const { bank, cash, p } = await piece();
    await sell({ sourcePurchaseId: p.id, weightGrams: '5', grossProceeds: '36685' });
    expect([await balance(bank), await balance(cash)]).toEqual(['15820.00', '0.00']);
    expect(await movements('gold_sale')).toEqual([]);
    expect((await gold()).realized).toMatchObject({ saleCount: 1, netProceeds: '36685.00', costOfSold: '34180.00', realizedProfit: '2505.00' });
  });

  it('a partial sale leaves the rest of the piece held at the rest of its cost, valued by its remaining weight', async () => {
    const { p } = await piece();
    await ctx.put('/api/gold/weight-prices', { karat: 24, weightGrams: '3', salePrice: '22000' });
    await sell({ sourcePurchaseId: p.id, weightGrams: '2', grossProceeds: '14600' });
    const g = await gold();
    expect(g.transactions[0]).toMatchObject({ weightGrams: '5.000', purchasePrice: '34180.00', soldGrams: '2.000', remainingGrams: '3.000', remainingCost: '20508.00', saleValue: '22000.00', valueSource: 'weight_list', profit: '1492.00' });
    expect(g.summary).toMatchObject({ totalGrams: '3.000', totalInvested: '20508.00', estimatedCurrentValue: '22000.00', totalProfit: '1492.00' });
    // Unrealized (the 3 g held) and realized (the 2 g sold) are reported apart.
    expect(g.realized).toMatchObject({ realizedProfit: '928.00', costOfSold: '13672.00' });
  });

  it('several purchases at different prices: the sale is costed from its own piece', async () => {
    const { bank } = await setup();
    const one = await buy({ weightGrams: '1', purchasePrice: '6900', walletId: bank });
    const five = await buy({ weightGrams: '5', purchasePrice: '34180', walletId: bank });
    const s = await sell({ sourcePurchaseId: five.id, weightGrams: '1', grossProceeds: '7400' });
    expect(s).toMatchObject({ costOfSold: '6836.00', realizedProfit: '564.00' }); // not the 6,846.67 average
    const g = await gold();
    const byId = Object.fromEntries(g.transactions.map((t: { id: number }) => [t.id, t]));
    expect(byId[one.id]).toMatchObject({ remainingGrams: '1.000', remainingCost: '6900.00' });
    expect(byId[five.id]).toMatchObject({ remainingGrams: '4.000', remainingCost: '27344.00' });
    expect(g.summary).toMatchObject({ totalGrams: '5.000', totalInvested: '34244.00' });
  });

  it('cannot sell more than is left of a piece, before its purchase, or from gold already sold', async () => {
    const { p } = await piece();
    const tooMuch = await ctx.post('/api/gold/sales', { date: '2026-10-01', sourcePurchaseId: p.id, weightGrams: '5.001', grossProceeds: '1' });
    expect(tooMuch.status).toBe(422);
    expect(tooMuch.body.error).toMatchObject({ rule: 'INSUFFICIENT_GOLD', fields: { weightGrams: expect.stringContaining('5') } });
    expect((await ctx.post('/api/gold/sales', { date: '2026-05-06', sourcePurchaseId: p.id, weightGrams: '1', grossProceeds: '1' })).status).toBe(422);
    const s = await sell({ sourcePurchaseId: p.id, weightGrams: '3', grossProceeds: '22000' });
    expect((await ctx.post('/api/gold/sales', { date: '2026-10-02', sourcePurchaseId: p.id, weightGrams: '2.001', grossProceeds: '1' })).status).toBe(422);
    expect((await ctx.patch(`/api/gold/sales/${s.id}`, { weightGrams: '5.5' })).status).toBe(422);
    // The piece itself: its weight covers its sales, it keeps its karat, it predates them, and it can't be deleted under them.
    expect((await ctx.patch(`/api/gold/${p.id}`, { weightGrams: '2.999' })).status).toBe(422);
    expect((await ctx.patch(`/api/gold/${p.id}`, { karat: 21 })).status).toBe(422);
    expect((await ctx.patch(`/api/gold/${p.id}`, { date: '2026-10-05' })).status).toBe(422);
    const del = await ctx.del(`/api/gold/${p.id}`);
    expect(del.status).toBe(422);
    expect(del.body.error.message).toContain('احذف البيع أولاً');
    // Fees above the gross amount, and a missing piece.
    expect((await ctx.post('/api/gold/sales', { date: '2026-10-01', sourcePurchaseId: p.id, weightGrams: '1', grossProceeds: '100', saleFees: '101' })).status).toBe(400);
    expect((await ctx.post('/api/gold/sales', { date: '2026-10-01', sourcePurchaseId: 999999, weightGrams: '1', grossProceeds: '1' })).status).toBe(422);
    // Bypassing the API: the database refuses too.
    await expect(ctx.rawDb.query('UPDATE gold_transactions SET weight_grams = 9 WHERE id = $1', [s.id])).rejects.toThrow(/exceeds the piece/);
    expect((await gold()).realized.soldGrams).toBe('3.000');
  });

  it('a retried sale (same request id) deposits once', async () => {
    const { cash, p } = await piece();
    const body = { date: '2026-10-01', sourcePurchaseId: p.id, weightGrams: '1', grossProceeds: '7400', walletId: cash, requestId: randomUUID() };
    const ids = await Promise.all([ctx.post('/api/gold/sales', body), ctx.post('/api/gold/sales', body), ctx.post('/api/gold/sales', body)]);
    expect(new Set(ids.map((r) => r.body.data.id)).size).toBe(1);
    expect(await balance(cash)).toBe('7400.00');
    expect((await gold()).sales).toHaveLength(1);
    // The same id can't create a different kind of record.
    expect((await ctx.post('/api/gold', { date: '2026-05-07', weightGrams: '1', purchasePrice: '1', requestId: body.requestId })).status).toBe(409);
  });

  it('editing and deleting move the wallet with the record: never a stale balance', async () => {
    const { bank, cash, p } = await piece();
    const s = await sell({ sourcePurchaseId: p.id, weightGrams: '2', grossProceeds: '15000', saleFees: '400', walletId: cash });
    // Fees changed: net 14,500, profit recomputed.
    expect((await ctx.patch(`/api/gold/sales/${s.id}`, { saleFees: '500' })).body.data).toMatchObject({ netProceeds: '14500.00', realizedProfit: '828.00' });
    expect(await balance(cash)).toBe('14500.00');
    // Into another wallet: out of the first, into the second.
    await ctx.patch(`/api/gold/sales/${s.id}`, { walletId: bank });
    expect([await balance(cash), await balance(bank)]).toEqual(['0.00', '30320.00']);
    // No wallet at all: the deposit disappears with it.
    await ctx.patch(`/api/gold/sales/${s.id}`, { walletId: null });
    expect(await balance(bank)).toBe('15820.00');
    await ctx.patch(`/api/gold/sales/${s.id}`, { walletId: cash });
    // A changed purchase price recomputes the sale's cost (a correction, not a new record).
    await ctx.del(`/api/gold/sales/${s.id}`);
    expect(await balance(cash)).toBe('0.00');
    expect((await gold()).transactions[0]).toMatchObject({ remainingGrams: '5.000', saleCount: 0 });
    const s2 = await sell({ sourcePurchaseId: p.id, weightGrams: '1', grossProceeds: '7400' });
    await ctx.patch(`/api/gold/${p.id}`, { purchasePrice: '35000' });
    expect((await gold()).sales.find((x: { id: number }) => x.id === s2.id)).toMatchObject({ costOfSold: '7000.00', realizedProfit: '400.00' });
    // Deleting the purchase (after its sale) returns its price to the wallet.
    await ctx.del(`/api/gold/sales/${s2.id}`);
    expect((await ctx.del(`/api/gold/${p.id}`)).status).toBe(204);
    expect(await balance(bank)).toBe('50000.00');
  });

  it('a sale recorded before sales named their piece: shown, in the wallet, with realized profit unavailable', async () => {
    const { cash, p } = await piece();
    await ctx.rawDb.query(
      `INSERT INTO gold_transactions (user_id, date, type, karat, weight_grams, purchase_price, wallet_id) VALUES ($1, '2026-06-01', 'sell', 24, 1, 7000, $2)`,
      [ctx.user.id, cash],
    );
    const g = await gold();
    expect(g.sales[0]).toMatchObject({ sourcePurchaseId: null, source: null, netProceeds: '7000.00', costBasis: 'unavailable', costOfSold: null, realizedProfit: null });
    expect(g.realized).toMatchObject({ saleCount: 1, realizedProfit: '0.00', unavailableCount: 1, unavailableNetProceeds: '7000.00' });
    // The piece is untouched and the wallet still has the old deposit, as before.
    expect(g.transactions.find((t: { id: number }) => t.id === p.id)).toMatchObject({ remainingGrams: '5.000' });
    expect(await balance(cash)).toBe('7000.00');
  });
});

describe('one gold value everywhere, and the report reconciles', () => {
  it('after a partial sale: gold page = dashboard = monthly report = export = admin totals; the report matches the overview', async () => {
    const { bank, cash } = await setup({ adminMinContributors: 1 });
    await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
    await ctx.put('/api/gold/prices', { date: '2026-10-05', karat: 24, buyPricePerGram: '7251.50', sellPricePerGram: '7308.50', cashbackPerGram: '28.50' });
    const one = await buy({ weightGrams: '1', purchasePrice: '6900', walletId: bank });
    const five = await buy({ weightGrams: '5', purchasePrice: '34180' });
    const unsoldBefore = (await gold()).transactions.find((t: { id: number }) => t.id === one.id);
    await sell({ sourcePurchaseId: five.id, weightGrams: '2.5', grossProceeds: '18500', saleFees: '150', walletId: cash });

    const g = await gold();
    // The 1 g piece is valued exactly as before the sale (calculator S, unchanged formulas).
    expect(g.transactions.find((t: { id: number }) => t.id === one.id)).toEqual(unsoldBefore);
    // 2.5 g left of the 5 g piece: the calculator's 2.5 g row prices it, (7,308.50 + 28.50) × 2.5 = 18,342.50.
    expect(g.transactions.find((t: { id: number }) => t.id === five.id)).toMatchObject({ remainingGrams: '2.500', remainingCost: '17090.00', saleValue: '18342.50', valueSource: 'calculator' });
    expect(g.summary).toMatchObject({ totalGrams: '3.500', totalInvested: '23990.00', estimatedCurrentValue: '25679.50', totalProfit: '1689.50' });
    expect(g.realized).toMatchObject({ netProceeds: '18350.00', costOfSold: '17090.00', realizedProfit: '1260.00' });

    const overview = (await ctx.get('/api/dashboard/overview?year=2026&month=10')).body.data;
    const report = (await ctx.get('/api/reports/monthly?year=2026&month=10')).body.data.money;
    const bundle = await buildExport(ctx.db, { datasets: ['gold'], range: { from: null, to: null, label: 'كل الفترات' }, owner: { name: 'QA', email: 'user.a@example.com' }, summary: true });
    const exported = bundle.summary.flatMap((s) => s.lines).find((l) => l.label === 'الذهب (القيمة الحالية)')?.value;
    const admin = (await ctx.get('/api/admin/overview')).body.data.wealth;
    expect([overview.investments.gold.estimatedCurrentValue, report.goldValue, exported, admin.gold]).toEqual(Array(4).fill('25679.50'));
    expect(admin.goldGrams).toBe('3.500');
    // The export has the sales table; the purchases table (the import format) is unchanged.
    const salesTable = bundle.tables.find((t) => t.file === 'gold-sales')!;
    expect(salesTable.rows).toEqual([expect.objectContaining({ grossProceeds: '18500.00', saleFees: '150.00', netProceeds: '18350.00', costOfSold: '17090.00', realizedProfit: '1260.00', wallet: 'خزنة' })]);
    expect(bundle.tables.find((t) => t.file === 'gold')!.rows).toHaveLength(2);
    // Wallets: the purchase out of the bank once, the net proceeds into cash once.
    expect([await balance(bank), await balance(cash)]).toEqual(['43100.00', '18350.00']);

    const r = (await ctx.get('/api/gold/report?granularity=month')).body.data;
    expect(r.totals).toMatchObject({ purchaseCount: 2, purchaseCost: '41080.00', saleCount: 1, grossProceeds: '18500.00', saleFees: '150.00', netProceeds: '18350.00', costOfSold: '17090.00', realizedProfit: '1260.00' });
    expect(r.realizedAllTime.realizedProfit).toBe(g.realized.realizedProfit);
    expect(r.holdings).toMatchObject({ totalGrams: '3.500', estimatedCurrentValue: '25679.50', totalProfit: '1689.50' });
    expect(r.combinedProfit).toBe('2949.50'); // 1,260 realized + 1,689.50 unrealized
    expect(r.periods.map((p: { key: string }) => p.key)).toEqual(['2026-05', '2026-10']);
    // Filters: sales only, purchases without a wallet, a date range.
    expect((await ctx.get('/api/gold/report?type=sell')).body.data.rows.map((x: { kind: string }) => x.kind)).toEqual(['sell']);
    expect((await ctx.get('/api/gold/report?wallet=none')).body.data.rows.map((x: { id: number }) => x.id)).toEqual([five.id]);
    expect((await ctx.get(`/api/gold/report?wallet=${cash}`)).body.data.rows).toHaveLength(1);
    expect((await ctx.get('/api/gold/report?from=2026-06-01&to=2026-12-31')).body.data.totals).toMatchObject({ purchaseCount: 0, saleCount: 1 });
    expect((await ctx.get('/api/gold/report?karat=21')).body.data.rows).toEqual([]);
    for (const bad of ['granularity=week', 'type=gift', 'karat=20', 'from=2026-10-01&to=2026-01-01', 'wallet=abc']) {
      expect((await ctx.get(`/api/gold/report?${bad}`)).status, bad).toBe(400);
    }
  });
});

describe('isolation', () => {
  it("another account can't see, sell from, edit or delete my gold, and my numbers never include theirs", async () => {
    const { bank, cash } = await setup();
    const p = await buy({ weightGrams: '5', purchasePrice: '34180', walletId: bank });
    const s = await sell({ sourcePurchaseId: p.id, weightGrams: '1', grossProceeds: '7400', walletId: cash });
    const other = await ctx.registerUser('other.sales@example.com', testPhone());
    const as = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) => ctx.request(method, url, body, other.cookie);
    const theirs = (await as('GET', '/api/gold')).body.data;
    expect([theirs.transactions, theirs.sales, theirs.realized.saleCount]).toEqual([[], [], 0]);
    expect((await as('POST', '/api/gold/sales', { date: '2026-10-01', sourcePurchaseId: p.id, weightGrams: '1', grossProceeds: '1' })).status).toBe(422);
    expect((await as('PATCH', `/api/gold/sales/${s.id}`, { grossProceeds: '1' })).status).toBe(404);
    expect((await as('DELETE', `/api/gold/sales/${s.id}`)).status).toBe(404);
    expect((await as('GET', '/api/gold/report')).body.data.rows).toEqual([]);
    // Their own sale can't point at my piece even in the database (same-account foreign key).
    await expect(
      ctx.rawDb.query(`INSERT INTO gold_transactions (user_id, date, type, karat, weight_grams, purchase_price, source_purchase_id) VALUES ($1, '2026-10-01', 'sell', 24, 1, 1, $2)`, [other.id, p.id]),
    ).rejects.toThrow(/foreign key/);
    expect((await gold()).sales).toHaveLength(1);
    expect(await balance(cash)).toBe('7400.00');
  });
});
