/**
 * One gold value everywhere. The owner's two purchases (1 g for 6,900 and
 * 5 g for 34,180) valued from the calculator's sell column with today's
 * price (sell 7,308.50 + cash back 28.50 = 7,337 per gram): 44,022 value,
 * 2,942 unrealized profit — the same on the gold page, the dashboard, the
 * monthly report, the export and the admin totals. Calculator changes move
 * the value, never a purchase's cost; each account sees only its own gold.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { buildExport } from '../src/import-export/export-data';
import { type TestContext, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let open: TestContext | null = null;
afterEach(async () => {
  const c = open;
  open = null;
  await c?.close();
});

type Purchase = { id: number; weightGrams: string; purchasePrice: string; saleValue: string | null; profit: string | null; valueSource: string | null };
/** The gold overview with purchases in recording order (the API lists the newest first). */
const gold = async (cookie?: string) => {
  const data = cookie ? (await ctx.request('GET', '/api/gold', undefined, cookie)).body.data : (await ctx.get('/api/gold')).body.data;
  return { ...data, transactions: [...data.transactions].sort((a: Purchase, b: Purchase) => a.id - b.id) };
};
const everywhere = async () => {
  const g = await gold();
  const overview = (await ctx.get('/api/dashboard/overview?year=2026&month=10')).body.data;
  const report = (await ctx.get('/api/reports/monthly?year=2026&month=10')).body.data.money;
  const bundle = await buildExport(ctx.db, { datasets: ['gold'], range: { from: null, to: null, label: 'كل الفترات' }, owner: { name: 'QA', email: 'user.a@example.com' }, summary: true });
  const line = bundle.summary.flatMap((s) => s.lines).find((l) => l.label === 'الذهب (القيمة الحالية)');
  return { page: g.summary.estimatedCurrentValue, dashboard: overview.investments.gold.estimatedCurrentValue, report: report.goldValue, export: line?.value, exportRows: bundle.tables[0]!.rows, g };
};

async function setup() {
  ctx = await createTestContext();
  open = ctx;
  await ctx.put('/api/gold/prices', { date: '2026-10-05', karat: 24, buyPricePerGram: '7251.50', sellPricePerGram: '7308.50', cashbackPerGram: '28.50' });
  await ctx.post('/api/gold', { date: '2026-05-07', karat: 24, weightGrams: '1', purchasePrice: '6900' });
  await ctx.post('/api/gold', { date: '2026-05-07', karat: 24, weightGrams: '5', purchasePrice: '34180' });
}

describe("the owner's gold, valued from the calculator", () => {
  it('44,022 value, 2,942 profit, 7.1616%, 6 g, 6,846.67 per gram — identical on every screen', async () => {
    await setup();
    const e = await everywhere();
    expect(e.g.transactions.map((t: Purchase) => [t.weightGrams, t.purchasePrice, t.saleValue, t.profit, t.valueSource])).toEqual([
      ['1.000', '6900.00', '7337.00', '437.00', 'calculator'],
      ['5.000', '34180.00', '36685.00', '2505.00', 'calculator'],
    ]);
    expect(e.g.summary).toMatchObject({ totalInvested: '41080.00', totalGrams: '6.000', averagePricePerGram: '6846.67', estimatedCurrentValue: '44022.00', pricedValue: '44022.00', totalProfit: '2942.00', profitPercent: '7.1616' });
    expect([e.page, e.dashboard, e.report, e.export]).toEqual(['44022.00', '44022.00', '44022.00', '44022.00']);
    expect(e.exportRows.map((r) => [r.saleValue, r.profit])).toEqual([
      ['7337.00', '437.00'],
      ['36685.00', '2505.00'],
    ]);
  });

  it("calculator changes move the value, never a purchase's cost; a deleted row falls back to the weight list, then to cost", async () => {
    await setup();
    const rows = (await ctx.get('/api/gold/calculator')).body.data.rows as { id: number; weightGrams: string }[];
    const five = rows.find((r) => r.weightGrams === '5')!;
    await ctx.patch(`/api/gold/calculator/${five.id}`, { cashbackPerGram: '30' }); // S = (7,308.50 + 30) × 5 = 36,692.50
    let e = await everywhere();
    expect(e.g.transactions[1]).toMatchObject({ purchasePrice: '34180.00', saleValue: '36692.50', profit: '2512.50' });
    expect([e.page, e.dashboard, e.report, e.export]).toEqual(Array(4).fill('44029.50'));

    // A new gold price recalculates the value too (cost unchanged).
    await ctx.put('/api/gold/prices', { date: '2026-10-17', karat: 24, buyPricePerGram: '7300', sellPricePerGram: '7400', cashbackPerGram: '28.50' });
    e = await everywhere();
    expect(e.g.transactions.map((t: Purchase) => [t.purchasePrice, t.saleValue])).toEqual([
      ['6900.00', '7428.50'], // (7,400 + 28.5) × 1
      ['34180.00', '37150.00'], // (7,400 + 30) × 5
    ]);

    // Deleting the 5 g row: the weight list prices it if it can, otherwise it counts at cost (no profit).
    await ctx.del(`/api/gold/calculator/${five.id}`);
    e = await everywhere();
    expect(e.g.transactions[1]).toMatchObject({ saleValue: null, profit: null, valueSource: null });
    expect(e.g.summary).toMatchObject({ estimatedCurrentValue: '41608.50', pricedValue: '7428.50', unpricedCost: '34180.00', totalProfit: '528.50', unvaluedCount: 1 });
    expect([e.page, e.dashboard, e.report, e.export]).toEqual(Array(4).fill('41608.50'));
    await ctx.put('/api/gold/weight-prices', { karat: 24, weightGrams: '5', salePrice: '36000' });
    e = await everywhere();
    expect(e.g.transactions[1]).toMatchObject({ saleValue: '36000.00', valueSource: 'weight_list' });
    const { rows: stored } = await ctx.db.query('SELECT weight_grams::text, purchase_price::text FROM gold_transactions ORDER BY id');
    expect(stored).toEqual([
      { weight_grams: '1.000', purchase_price: '6900.00' },
      { weight_grams: '5.000', purchase_price: '34180.00' },
    ]);
  });

  it('editing or deleting a purchase updates every total; a weight with no exact match (4.999 g) is never valued', async () => {
    await setup();
    const [, p5] = (await gold()).transactions as Purchase[];
    expect((await ctx.patch(`/api/gold/${p5!.id}`, { weightGrams: '4.999' })).status).toBe(200);
    let e = await everywhere();
    expect(e.g.transactions[1]).toMatchObject({ saleValue: null, valueSource: null });
    expect(e.g.summary).toMatchObject({ totalGrams: '5.999', estimatedCurrentValue: '41517.00', totalProfit: '437.00', unvaluedCount: 1 });
    expect([e.page, e.dashboard, e.report, e.export]).toEqual(Array(4).fill('41517.00'));
    expect((await ctx.del(`/api/gold/${p5!.id}`)).status).toBe(204);
    e = await everywhere();
    expect(e.g.summary).toMatchObject({ transactionCount: 1, totalInvested: '6900.00', estimatedCurrentValue: '7337.00', profitPercent: '6.3333' });
    expect([e.page, e.dashboard, e.report, e.export]).toEqual(Array(4).fill('7337.00'));
  });

  it("each account's gold, prices and calculator are its own; valuation never touches a wallet", async () => {
    await setup();
    const bank = await createWallet(ctx, 'البنك', '50000.00', '2026-01-01');
    await ctx.post('/api/gold', { date: '2026-10-01', karat: 24, weightGrams: '10', purchasePrice: '70000', walletId: bank });
    const before = (await ctx.get(`/api/wallets/${bank}`)).body.data.balance.balance;
    const other = await ctx.registerUser('other.gold@example.com', testPhone());
    await ctx.request('PUT', '/api/gold/prices', { date: '2026-10-05', karat: 24, buyPricePerGram: '1000', sellPricePerGram: '1000' }, other.cookie);
    await ctx.request('POST', '/api/gold', { date: '2026-10-01', karat: 24, weightGrams: '1', purchasePrice: '999' }, other.cookie);
    const theirs = await gold(other.cookie);
    expect(theirs.summary).toMatchObject({ transactionCount: 1, totalInvested: '999.00', estimatedCurrentValue: '1028.50' }); // (1,000 + 28.5) × 1
    const mine = await gold();
    expect(mine.summary).toMatchObject({ transactionCount: 3, totalInvested: '111080.00', estimatedCurrentValue: '117392.00' }); // 44,022 + (7,308.5 + 28.5) × 10
    // A new price for one account changes nothing for the other, and no wallet moves with a valuation.
    await ctx.request('PUT', '/api/gold/prices', { date: '2026-10-06', karat: 24, buyPricePerGram: '1', sellPricePerGram: '1' }, other.cookie);
    expect((await gold()).summary.estimatedCurrentValue).toBe('117392.00');
    expect((await ctx.get(`/api/wallets/${bank}`)).body.data.balance.balance).toBe(before);
    expect(before).toBe('-20000.00'); // 50,000 − 70,000: the purchase itself, once
  });
});
