/**
 * Thndr statement import (made-up statement in Thndr's layout): preview without writing, the import itself (all or
 * nothing), the checks against the statement's own cash, re-importing without duplicates, records entered by hand,
 * and a missing bonus share refusing the import.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const ok = async (p: Promise<{ status: number; body: any }>, status = 200) => {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data;
};
const tsv = (rows: string[][]) => rows.map((r) => r.join('\t')).join('\n');

const ORDERS = [
  ['التاريخ', 'الوقت', 'السهم', 'العملية', 'الكمية', 'السعر', 'القيمة', 'العمولة', 'استرداد العمولة', 'صافي العمولة', 'نوع الأمر', 'تاريخ التسوية'],
  ['12/01/2026', '11:12', 'COMI', 'شراء', '10', '80.000', '800.00', '2.00', '0.00', '2.00', 'MKT GTC', '12/01/2026'],
  ['13/01/2026', '10:47', 'ABUK', 'شراء', '3', '11.716', '35.15', '-0.01', '0.00', '-0.01', 'MKT GTC', '13/01/2026'],
  ['20/02/2026', '13:30', 'COMI', 'بيع', '4', '90.000', '360.00', '3.00', '1.00', '2.00', 'MKT GTC', '20/02/2026'],
  ['21/02/2026', '14:40', 'KORA_r1', 'شراء', '100', '0.205', '20.50', '', '', '', 'MKT GTC', ''],
];
const CASH = [
  ['التاريخ', 'الوقت', 'نوع الحركة', 'السهم', 'المبلغ'],
  ['08/01/2026', '20:23', 'إيداع', '', '1,500.00'],
  ['12/01/2026', '11:12', 'شراء', 'COMI', '802.00'],
  ['13/01/2026', '10:48', 'شراء', 'ABUK', '35.14'],
  ['20/02/2026', '13:35', 'بيع', 'COMI', '357.00'],
  ['21/02/2026', '15:17', 'استرداد عمولة', '', '1.00'],
  ['21/02/2026', '14:40', 'اشتراك', 'KORA_r1', '20.50'],
  ['02/03/2026', '15:00', 'توزيعات أرباح', '', '12.50'],
  ['05/03/2026', '15:07', 'رسوم بنكية', '', '10.00'],
  ['05/03/2026', '15:07', 'سحب', '', '100.00'],
  ['06/03/2026', '14:11', 'إلى محفظة التوفير', '', '300.00'],
  ['10/03/2026', '10:39', 'من محفظة التوفير', '', '50.00'],
];

async function setup() {
  const p = (await ok(ctx.post('/api/investments/portfolios', { name: 'ثاندر', initialDate: '2026-01-01' }), 201)).portfolio.id;
  return p;
}

describe('Thndr statement import', () => {
  it('previews without writing, imports all rows once, and matches the statement’s cash', async () => {
    const p = await setup();
    const body = { orders: tsv(ORDERS), transactions: tsv(CASH) };
    const pre = (await ok(ctx.post(`/api/investments/portfolios/${p}/thndr/paste`, body))).plan;
    expect(pre.counts).toMatchObject({ new: 10, existing: 0, imported: 0, byType: { buy: 3, sell: 1, deposit: 2, withdrawal: 2, dividend: 1, fee: 1 } });
    expect(pre.matchedCashRows).toBe(5);
    expect(pre.checks).toMatchObject({ tradeMismatches: [], refundsInOrders: '1.00', refundsInStatement: '1.00', savingsBalance: '250.00', roundingNotRecorded: '-0.01' });
    // The statement's cash 1500 − 802 − 35.14 + 357 + 1 − 20.50 + 12.50 − 10 − 100 − 300 + 50 = 652.86; imported 652.85 (one piastre of rounding).
    expect(pre.checks.statementCash).toBe('652.86');
    expect(pre.checks.importedCash).toBe('652.85');
    expect(pre.cashAfter).toBe('652.85');
    expect(pre.newStocks).toEqual([
      { symbol: 'ABUK', name: 'Abou Kir Fertilizers' },
      { symbol: 'COMI', name: expect.any(String) },
      { symbol: 'KORA_R1', name: 'KORA_R1' },
    ]);
    expect(pre.issues).toEqual([expect.objectContaining({ sheet: 'orders', row: 3, level: 'note' })]);
    expect((await ctx.db.query('SELECT count(*)::int AS n FROM investment_transactions WHERE portfolio_id = $1', [p])).rows[0]).toEqual({ n: 0 });

    const done = await ok(ctx.post(`/api/investments/portfolios/${p}/thndr/paste?commit=true`, body));
    expect(done).toMatchObject({ recorded: 10, stocksAdded: 3 });
    expect(done.plan.counts).toMatchObject({ new: 0, imported: 10 });
    const d = await ok(ctx.get(`/api/investments/portfolios/${p}`));
    expect(d.figures.cash).toBe('652.85');
    expect(d.figures.dividends).toBe('12.50');
    const comi = d.assets.find((a: { symbol: string | null }) => a.symbol === 'COMI');
    expect(d.holdings.find((h: { asset: { id: number } }) => h.asset.id === comi.id).quantity).toBe('6');
    const kora = d.assets.find((a: { name: string }) => a.name === 'KORA_R1');
    expect(kora.symbol).toBeNull();
    // The sale's fee is the net commission (3 − 1 refund); the dividend has no stock yet; notes say where it came from.
    const sale = d.transactions.find((t: { type: string }) => t.type === 'sell');
    expect(sale).toMatchObject({ fees: '2.00', netAmount: '358.00', notes: 'ثاندر: بيع' });
    expect(d.transactions.find((t: { type: string }) => t.type === 'dividend').assetId).toBeNull();

    // The same statement again: nothing new.
    const again = await ok(ctx.post(`/api/investments/portfolios/${p}/thndr/paste?commit=true`, body));
    expect(again.recorded).toBe(0);
    expect((await ctx.db.query('SELECT count(*)::int AS n FROM investment_transactions WHERE portfolio_id = $1', [p])).rows[0]).toEqual({ n: 10 });
  });

  it('a record you entered by hand is not imported again', async () => {
    const p = await setup();
    const a = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'التجاري الدولي', symbol: 'COMI' }), 201)).assetId;
    await ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'deposit', tradeDate: '2026-01-08', amount: '1500' }), 201);
    await ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: '2026-01-12', assetId: a, quantity: '10', unitPrice: '80', fees: '2' }), 201);
    const plan = (await ok(ctx.post(`/api/investments/portfolios/${p}/thndr/paste`, { orders: tsv(ORDERS), transactions: tsv(CASH) }))).plan;
    expect(plan.counts).toMatchObject({ new: 8, existing: 2 });
    expect(plan.newStocks.map((s: { symbol: string }) => s.symbol)).toEqual(['ABUK', 'KORA_R1']);
  });

  it('a sale of more shares than recorded (a bonus share missing) refuses the import and writes nothing', async () => {
    const p = await setup();
    const orders = [...ORDERS.slice(0, 2), ['20/02/2026', '13:30', 'COMI', 'بيع', '15', '90.000', '1350.00', '3.00', '0.00', '3.00', 'MKT GTC', '20/02/2026']];
    const body = { orders: tsv(orders), transactions: tsv(CASH.slice(0, 2)) };
    const plan = (await ok(ctx.post(`/api/investments/portfolios/${p}/thndr/paste`, body))).plan;
    expect(plan.violations).toEqual([expect.objectContaining({ date: '2026-02-20', message: expect.stringContaining('الأسهم المجانية') })]);
    expect(plan.cashAfter).toBeNull();
    const res = await ctx.post(`/api/investments/portfolios/${p}/thndr/paste?commit=true`, body);
    expect(res.status).toBe(422);
    expect((await ctx.db.query('SELECT count(*)::int AS n FROM investment_assets WHERE portfolio_id = $1', [p])).rows[0]).toEqual({ n: 0 });
    expect((await ctx.db.query('SELECT count(*)::int AS n FROM investment_transactions WHERE portfolio_id = $1', [p])).rows[0]).toEqual({ n: 0 });
  });

  it('reads an uploaded workbook with the two sheets; refuses text that is not a Thndr table; other users can’t import into my portfolio', async () => {
    const p = await setup();
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ORDERS), 'الأوامر');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(CASH), 'المعاملات');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const res = await ctx.inject({ method: 'POST', url: `/api/investments/portfolios/${p}/thndr/file?fileName=thndr.xlsx`, headers: { 'content-type': 'application/octet-stream' }, payload: buf });
    expect(res.statusCode, res.body).toBe(200);
    expect(JSON.parse(res.body).data.plan.counts.new).toBe(10);
    expect((await ctx.post(`/api/investments/portfolios/${p}/thndr/paste`, { orders: 'a\tb\n1\t2' })).status).toBe(422);
    const other = await ctx.registerUser('thndr-other@example.com', '01099990021');
    expect((await ctx.request('POST', `/api/investments/portfolios/${p}/thndr/paste`, { orders: tsv(ORDERS) }, other.cookie)).status).toBe(404);
  });
});

describe('Thndr import with bonus shares the statement leaves out', () => {
  it('applies them with the rows, in one go, and the oversold sale goes through', async () => {
    const p = (await ok(ctx.post('/api/investments/portfolios', { name: 'ثاندر', initialDate: '2026-01-01' }), 201)).portfolio.id;
    const orders = [...ORDERS.slice(0, 2), ['20/02/2026', '13:30', 'COMI', 'بيع', '15', '90.000', '1350.00', '3.00', '0.00', '3.00', 'MKT GTC', '20/02/2026']];
    const body = { orders: tsv(orders), transactions: tsv(CASH.slice(0, 2)), bonuses: [{ symbol: 'COMI', date: '2026-02-01', shares: '5' }] };
    const plan = (await ok(ctx.post(`/api/investments/portfolios/${p}/thndr/paste`, body))).plan;
    expect(plan.violations).toEqual([]);
    expect(plan.bonuses).toEqual([{ symbol: 'COMI', date: '2026-02-01', shares: '5', eligible: '10' }]);
    const done = await ok(ctx.post(`/api/investments/portfolios/${p}/thndr/paste?commit=true`, body));
    expect(done).toMatchObject({ recorded: 3, stocksAdded: 1, bonusesAdded: 1 });
    const d = await ok(ctx.get(`/api/investments/portfolios/${p}`));
    const comi = d.assets.find((a: { symbol: string | null }) => a.symbol === 'COMI');
    expect(d.holdings.find((h: { asset: { id: number } }) => h.asset.id === comi.id).quantity).toBe('0');
    const actions = await ctx.db.query<{ action_type: string; status: string; eligible_quantity: string; ratio_new: string }>('SELECT action_type, status, eligible_quantity::text, ratio_new::text FROM investment_corporate_actions');
    expect(actions.rows).toEqual([{ action_type: 'bonus', status: 'applied', eligible_quantity: '10.0000', ratio_new: expect.stringMatching(/^5(\.0+)?$/) }]);
    // A bonus on a day before any shares of it is refused with the reason.
    const bad = (await ok(ctx.post(`/api/investments/portfolios/${p}/thndr/paste`, { ...body, bonuses: [{ symbol: 'COMI', date: '2026-01-05', shares: '1' }] }))).plan;
    expect(bad.violations[0].message).toContain('لا أسهم مسجلة');
  });
});

describe('Thndr raw tables pasted as they are', () => {
  const RAW_ORDERS = [
    ['Order ID', 'Date', 'Symbol', 'Side', 'Status', 'Quantity', 'Executed Qty', 'Price', 'Avg. Price', 'Total', 'Settlement Fees'],
    ['T1', '12 Jan 2026, 11:12 AM', 'COMI', 'Buy', 'Filled', '10', '10', '80', '80', 'EGP 800.00', '2.00'],
    ['T2', '20 Feb 2026, 1:30 PM', 'COMI', 'Sell', 'Filled', '4', '4', '90', '90', '360.00', '3.00'],
    ['T3', '21 Feb 2026, 10:00 AM', 'COMI', 'Buy', 'Cancelled', '5', '0', '70', '', '', ''],
  ];
  const RAW_CASH = [
    ['Date', 'Description', 'Amount', 'Status'],
    ['08 Jan 2026, 8:23 PM', 'Deposit via InstaPay', '1,500.00', 'Completed'],
    ['12 Jan 2026, 11:12 AM', 'Buy COMI', '-802.00', 'Completed'],
    ['20 Feb 2026, 1:35 PM', 'Sell COMI', '357.00', 'Completed'],
    ['20 Feb 2026, 3:17 PM', 'Commission refund', '1.00', 'Completed'],
    ['02 Mar 2026, 1:40 PM', 'Thndr Gold subscription', '-245.00', 'Completed'],
    ['03 Mar 2026, 9:00 AM', 'Withdrawal', '-100.00', 'Failed'],
  ];

  it('previews with every skipped row explained, imports once (fees net of refunds, the subscription classified), and re-imports nothing', async () => {
    const p = (await ok(ctx.post('/api/investments/portfolios', { name: 'ثاندر', initialDate: '2026-01-01' }), 201)).portfolio.id;
    const body = { orders: tsv(RAW_ORDERS), transactions: tsv(RAW_CASH) };
    const pre = (await ok(ctx.post(`/api/investments/portfolios/${p}/thndr/paste`, body))).plan;
    expect(pre.counts).toMatchObject({ new: 4, byType: { buy: 1, sell: 1, deposit: 1, fee: 1 } });
    expect(pre.checks).toMatchObject({ refundSource: 'statement', refundsInOrders: '1.00', refundsInStatement: '1.00', tradeMismatches: [], notExecuted: 1 });
    expect(pre.checks.importedCash).toBe(pre.checks.statementCash);
    expect(pre.issues.filter((i: any) => i.level === 'skipped').map((i: any) => `${i.sheet}:${i.row}`)).toEqual(['orders:4', 'transactions:7']);
    const sale = pre.entries.find((e: any) => e.type === 'sell');
    expect(sale).toMatchObject({ fees: '2.00', commission: '3.00', refund: '1.00', orderId: 'T2', links: { cash: [4], refunds: [5] } });

    const done = await ok(ctx.post(`/api/investments/portfolios/${p}/thndr/paste?commit=true`, body));
    expect(done.recorded).toBe(4);
    const fees = await ctx.db.query<{ fee_category: string; net_amount: string }>("SELECT fee_category, net_amount::text FROM investment_transactions WHERE type = 'fee'");
    expect(fees.rows).toEqual([{ fee_category: 'platform_subscription', net_amount: '245.00' }]);
    const report = await ok(ctx.get(`/api/investments/annual-report?year=2026`));
    expect(report.costs).toMatchObject({ platformSubscriptions: '245.00', otherFees: '0.00', tradeFees: '4.00' });

    // The same tables again, and orders alone (partial data): nothing new.
    expect((await ok(ctx.post(`/api/investments/portfolios/${p}/thndr/paste`, body))).plan.counts).toMatchObject({ new: 0, imported: 4 });
    expect((await ok(ctx.post(`/api/investments/portfolios/${p}/thndr/paste`, { orders: tsv(RAW_ORDERS) }))).plan.counts).toMatchObject({ new: 0 });
  });
});
