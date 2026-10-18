/**
 * The stock-market account as one whole (cash + reserved + stocks + savings
 * clouds), with clouds funded from — and paid back to — the portfolio's cash
 * like an investment wallet. Reconciliation scenarios A–F, insufficient
 * liquidity (nothing changes), duplicates, concurrency, reversals, precision,
 * the earlier cloud sources unchanged, and isolation. Illustrative amounts.
 */
import { addDays, today } from '@pfm/shared';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let open: TestContext | null = null;
afterEach(async () => {
  const c = open;
  open = null;
  await c?.close();
});

const d = (days: number) => addDays(today(), -days);
type Account = { cash: string; reserved: string; stocks: string | null; clouds: string; total: string | null; netContributed: string; performance: string | null; cloudsEstimatedReturns: string };

async function setup(capital: string) {
  ctx = await createTestContext();
  open = ctx;
  const res = await ctx.post('/api/investments/portfolios', { name: 'حساب البورصة', initialDate: d(60), initialCapital: capital });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.portfolio.id as number;
}
const account = async (p: number) => (await ctx.get(`/api/investments/portfolios/${p}`)).body.data.account as Account;
const figures = async (p: number) => (await ctx.get(`/api/investments/portfolios/${p}`)).body.data.figures;
const cloud = async (p: number, body: Record<string, unknown> = {}) => {
  const res = await ctx.post('/api/investments/clouds', { portfolioId: p, name: `سحابة ${randomUUID().slice(0, 6)}`, apy: '0', startDate: d(50), returnMode: 'recorded', ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.cloud.cloud.id as number;
};
const move = (id: number, body: Record<string, unknown>) => ctx.post(`/api/investments/clouds/${id}/transactions`, { date: d(40), ...body });
async function stock(p: number, quantity: string, unitPrice: string, fees = '0', price?: string) {
  const a = (await ctx.post(`/api/investments/portfolios/${p}/assets`, { name: `سهم ${randomUUID().slice(0, 6)}`, symbol: null })).body.data.assetId as number;
  const buy = await ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: d(45), assetId: a, quantity, unitPrice, fees });
  if (price) expect((await ctx.put(`/api/investments/assets/${a}/price`, { price, priceDate: d(1) })).status).toBe(200);
  return { a, buy };
}
const ledgerRows = async () => (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_transactions')).rows[0]!.n;
const cloudRows = async () => (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_cloud_transactions')).rows[0]!.n;

describe('reconciliation scenarios', () => {
  it('A — funding: 10,000 in cash, nothing else', async () => {
    const p = await setup('10000');
    expect(await account(p)).toMatchObject({ cash: '10000.00', reserved: '0.00', stocks: '0.00', clouds: '0.00', total: '10000.00', netContributed: '10000.00', performance: '0.00' });
  });

  it('B — a 4,000 purchase with a 100 fee: cash 5,900; cost basis 4,100 (fees are part of cost here); value 9,900 at the purchase price', async () => {
    const p = await setup('10000');
    const { buy } = await stock(p, '100', '40', '100', '40');
    expect(buy.status, JSON.stringify(buy.body)).toBe(201);
    expect(await account(p)).toMatchObject({ cash: '5900.00', stocks: '4000.00', clouds: '0.00', total: '9900.00', netContributed: '10000.00', performance: '-100.00' });
    expect((await figures(p)).costBasis).toBe('4100.00');
  });

  it('C — 3,000 into a cloud from cash: cash 7,000, cloud 3,000, total unchanged', async () => {
    const p = await setup('10000');
    const c = await cloud(p);
    expect((await move(c, { type: 'deposit', amount: '3000', fromPortfolioCash: true })).status).toBe(201);
    expect(await account(p)).toMatchObject({ cash: '7000.00', clouds: '3000.00', total: '10000.00', netContributed: '10000.00', performance: '0.00' });
    // The stock side sees a flow out, not a loss.
    expect(await figures(p)).toMatchObject({ cash: '7000.00', value: '7000.00', netInvested: '7000.00', movedToClouds: '3000.00', totalReturn: '0.00' });
  });

  it('D — 4,000 in stocks and 3,000 in clouds: cash (unallocated) 3,000, total 10,000', async () => {
    const p = await setup('10000');
    await stock(p, '100', '40', '0', '40');
    await move(await cloud(p), { type: 'deposit', amount: '3000', fromPortfolioCash: true });
    expect(await account(p)).toMatchObject({ cash: '3000.00', reserved: '0.00', stocks: '4000.00', clouds: '3000.00', total: '10000.00', netContributed: '10000.00', performance: '0.00' });
    // The combined totals on the stock market page say the same.
    expect((await ctx.get('/api/investments')).body.data.totals.account).toMatchObject({ cash: '3000.00', stocks: '4000.00', clouds: '3000.00', total: '10000.00', netContributed: '10000.00', unvalued: 0 });
  });

  it('F — stocks rise to 4,500 and the cloud earns 100: total 10,600, the 600 is performance, not missing cash', async () => {
    const p = await setup('10000');
    await stock(p, '100', '40', '0', '45');
    const c = await cloud(p);
    await move(c, { type: 'deposit', amount: '3000', fromPortfolioCash: true });
    expect((await move(c, { type: 'return', amount: '100', date: d(10) })).status).toBe(201);
    expect(await account(p)).toMatchObject({ cash: '3000.00', stocks: '4500.00', clouds: '3100.00', total: '10600.00', netContributed: '10000.00', performance: '600.00' });
  });

  it('a simulated cloud estimate is shown apart and never counted in the total', async () => {
    const p = await setup('10000');
    const c = await cloud(p, { apy: '20', returnMode: 'simulated' });
    await move(c, { type: 'deposit', amount: '3000', fromPortfolioCash: true });
    const a = await account(p);
    expect(Number(a.cloudsEstimatedReturns)).toBeGreaterThan(0);
    expect(a).toMatchObject({ cash: '7000.00', clouds: '3000.00', total: '10000.00', performance: '0.00' });
  });

  it('withdrawing from a cloud to cash brings the money (with its recorded return) back to cash', async () => {
    const p = await setup('10000');
    const c = await cloud(p);
    await move(c, { type: 'deposit', amount: '3000', fromPortfolioCash: true });
    await move(c, { type: 'return', amount: '50', date: d(20) });
    expect((await move(c, { type: 'withdrawal', amount: '3050', date: d(5), fromPortfolioCash: true })).status).toBe(201);
    expect(await account(p)).toMatchObject({ cash: '10050.00', clouds: '0.00', total: '10050.00', netContributed: '10000.00', performance: '50.00' });
    // A withdrawal above the cloud's balance is refused.
    expect((await move(c, { type: 'withdrawal', amount: '1', date: d(4), fromPortfolioCash: true })).body.error.rule).toBe('INSUFFICIENT_FUNDS');
  });
});

describe('insufficient liquidity (scenario E): refused on the server, nothing recorded', () => {
  it('a purchase or a cloud deposit above the cash, and a purchase that only the fee makes too expensive', async () => {
    const p = await setup('2000');
    const c = await cloud(p);
    const before = { account: await account(p), ledger: await ledgerRows(), clouds: await cloudRows() };
    const buy = await stock(p, '100', '21', '0');
    expect(buy.buy.status).toBe(422);
    expect(buy.buy.body.error.rule).toBe('INSUFFICIENT_CASH');
    const dep = await move(c, { type: 'deposit', amount: '2100', fromPortfolioCash: true });
    expect(dep.status).toBe(422);
    expect(dep.body.error.rule).toBe('INSUFFICIENT_CASH');
    const fee = await stock(p, '100', '19.5', '100'); // 1,950 + 100 = 2,050 > 2,000
    expect(fee.buy.body.error.rule).toBe('INSUFFICIENT_CASH');
    expect({ account: await account(p), ledger: await ledgerRows(), clouds: await cloudRows() }).toEqual(before);
    // Exactly the cash is fine.
    expect((await move(c, { type: 'deposit', amount: '2000', fromPortfolioCash: true })).status).toBe(201);
    expect(await account(p)).toMatchObject({ cash: '0.00', clouds: '2000.00', total: '2000.00' });
  });

  it('cash already in a cloud cannot also buy stocks; a back-dated deposit cannot spend cash a later purchase used', async () => {
    const p = await setup('10000');
    await move(await cloud(p), { type: 'deposit', amount: '7000', fromPortfolioCash: true });
    expect((await stock(p, '100', '31', '0')).buy.body.error.rule).toBe('INSUFFICIENT_CASH'); // 3,100 > 3,000 left
    const p2 = (await ctx.post('/api/investments/portfolios', { name: 'حساب 2', initialDate: d(60), initialCapital: '5000' })).body.data.portfolio.id;
    await stock(p2, '100', '40', '0'); // 4,000 on d(45)
    const c2 = await cloud(p2);
    // On d(50) there were 5,000, but the purchase on d(45) needs 4,000 of them: 2,000 into the cloud before it would leave −1,000.
    expect((await move(c2, { type: 'deposit', amount: '2000', date: d(50), fromPortfolioCash: true })).body.error.rule).toBe('INSUFFICIENT_CASH');
  });
});

describe('exactly once', () => {
  it('a retried request records one cloud transaction and one ledger entry', async () => {
    const p = await setup('10000');
    const c = await cloud(p);
    const body = { type: 'deposit', amount: '3000', fromPortfolioCash: true, requestId: randomUUID() };
    expect((await move(c, body)).status).toBe(201);
    expect((await move(c, body)).status).toBe(200);
    expect(await account(p)).toMatchObject({ cash: '7000.00', clouds: '3000.00' });
    expect((await ctx.rawDb.query(`SELECT count(*)::int AS n FROM investment_transactions WHERE type = 'cloud_deposit'`)).rows[0]).toEqual({ n: 1 });
  });

  it('concurrent deposits cannot spend the same cash twice', async () => {
    const p = await setup('10000');
    const [c1, c2] = [await cloud(p), await cloud(p)];
    const results = await Promise.all([move(c1, { type: 'deposit', amount: '6000', fromPortfolioCash: true }), move(c2, { type: 'deposit', amount: '6000', fromPortfolioCash: true })]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(await account(p)).toMatchObject({ cash: '4000.00', clouds: '6000.00', total: '10000.00' });
  });

  it('the database refuses a second ledger entry for the same cloud transaction', async () => {
    const p = await setup('10000');
    const c = await cloud(p);
    await move(c, { type: 'deposit', amount: '3000', fromPortfolioCash: true });
    const row = (await ctx.rawDb.query<{ portfolio_id: number; cloud_transaction_id: number; trade_date: string }>(`SELECT portfolio_id, cloud_transaction_id, trade_date::text FROM investment_transactions WHERE type = 'cloud_deposit'`)).rows[0]!;
    await expect(
      ctx.rawDb.query(
        `INSERT INTO investment_transactions (user_id, portfolio_id, type, trade_date, gross_amount, net_amount, cloud_transaction_id) VALUES ($1, $2, 'cloud_deposit', $3, 3000, 3000, $4)`,
        [ctx.user.id, row.portfolio_id, row.trade_date, row.cloud_transaction_id],
      ),
    ).rejects.toThrow();
    // A transfer without its cloud transaction is refused too.
    await expect(ctx.rawDb.query(`INSERT INTO investment_transactions (user_id, portfolio_id, type, trade_date, gross_amount, net_amount) VALUES ($1, $2, 'cloud_deposit', $3, 1, 1)`, [ctx.user.id, row.portfolio_id, row.trade_date])).rejects.toThrow();
  });
});

describe('reversals', () => {
  it('reversing a cloud deposit returns the cash; both sides are kept, reversed', async () => {
    const p = await setup('10000');
    const c = await cloud(p);
    const t = (await move(c, { type: 'deposit', amount: '3000', fromPortfolioCash: true })).body.data.transactionId;
    // The ledger side cannot be reversed or corrected on its own.
    const ledger = (await ctx.rawDb.query<{ id: number }>(`SELECT id FROM investment_transactions WHERE type = 'cloud_deposit'`)).rows[0]!.id;
    const direct = await ctx.post(`/api/investments/transactions/${ledger}/reverse`, { reason: 'تجربة' });
    expect(direct.status).toBe(422);
    expect(direct.body.error.rule).toBe('LINKED_RECORD');
    expect((await ctx.post(`/api/investments/cloud-transactions/${t}/reverse`, { reason: 'خطأ في المبلغ' })).status).toBe(200);
    expect(await account(p)).toMatchObject({ cash: '10000.00', clouds: '0.00', total: '10000.00' });
    const rows = (await ctx.rawDb.query<{ reversed: boolean }>(`SELECT reversed_at IS NOT NULL AS reversed FROM investment_transactions WHERE type = 'cloud_deposit' UNION ALL SELECT reversed_at IS NOT NULL FROM investment_cloud_transactions`)).rows;
    expect(rows).toEqual([{ reversed: true }, { reversed: true }]);
    // Twice is refused.
    expect((await ctx.post(`/api/investments/cloud-transactions/${t}/reverse`, { reason: 'مرة أخرى' })).status).toBe(422);
  });

  it('a withdrawal to cash whose money was then spent cannot be reversed; nothing changes', async () => {
    const p = await setup('1000');
    const c = await cloud(p);
    await move(c, { type: 'deposit', amount: '1000', fromPortfolioCash: true, date: d(40) });
    const w = (await move(c, { type: 'withdrawal', amount: '1000', fromPortfolioCash: true, date: d(30) })).body.data.transactionId;
    const a = (await ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'سهم', symbol: null })).body.data.assetId;
    expect((await ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: d(20), assetId: a, quantity: '10', unitPrice: '90' })).status).toBe(201);
    const before = { account: await account(p), rows: (await ctx.rawDb.query('SELECT id, reversed_at FROM investment_transactions ORDER BY id')).rows };
    const res = await ctx.post(`/api/investments/cloud-transactions/${w}/reverse`, { reason: 'تجربة' });
    expect(res.status).toBe(422);
    expect(res.body.error.rule).toBe('INSUFFICIENT_CASH');
    expect({ account: await account(p), rows: (await ctx.rawDb.query('SELECT id, reversed_at FROM investment_transactions ORDER BY id')).rows }).toEqual(before);
    expect((await ctx.rawDb.query(`SELECT count(*)::int AS n FROM investment_cloud_transactions WHERE reversed_at IS NOT NULL`)).rows[0]).toEqual({ n: 0 });
  });

  it('a cloud with transfers is archived, not deleted; deleting the whole portfolio still works', async () => {
    const p = await setup('10000');
    const c = await cloud(p);
    const t = (await move(c, { type: 'deposit', amount: '500', fromPortfolioCash: true })).body.data.transactionId;
    await ctx.post(`/api/investments/cloud-transactions/${t}/reverse`, { reason: 'تجربة' });
    expect((await ctx.del(`/api/investments/clouds/${c}`)).body.error.rule).toBe('LINKED_RECORD');
    expect((await ctx.post(`/api/investments/clouds/${c}/status`, { status: 'archived' })).status).toBe(200);
    expect((await ctx.del(`/api/investments/portfolios/${p}`)).status).toBeLessThan(300);
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM investment_cloud_transactions')).rows[0]).toEqual({ n: 0 });
  });
});

describe('precision, earlier sources, isolation', () => {
  it('piasters add up exactly; one piaster too many is refused', async () => {
    const p = await setup('10000');
    const c = await cloud(p);
    for (let i = 0; i < 3; i++) expect((await move(c, { type: 'deposit', amount: '3333.33', fromPortfolioCash: true })).status).toBe(201);
    expect(await account(p)).toMatchObject({ cash: '0.01', clouds: '9999.99', total: '10000.00' });
    expect((await move(c, { type: 'deposit', amount: '0.02', fromPortfolioCash: true })).body.error.rule).toBe('INSUFFICIENT_CASH');
  });

  it('a deposit from outside the account (as before) is new capital and leaves cash alone; a personal wallet pays its own', async () => {
    const p = await setup('10000');
    const c = await cloud(p);
    expect((await move(c, { type: 'deposit', amount: '2000' })).status).toBe(201);
    expect(await account(p)).toMatchObject({ cash: '10000.00', clouds: '2000.00', total: '12000.00', netContributed: '12000.00', performance: '0.00' });
    // Linked portfolio: the wallet pays, the investment cash does not move.
    const bank = await createWallet(ctx, 'البنك', '5000', '2025-01-01');
    const lp = (await ctx.post('/api/investments/portfolios', { name: 'مرتبطة', initialDate: d(60), initialCapital: '1000', fundingMode: 'linked' })).body.data.portfolio.id;
    const lc = await cloud(lp);
    expect((await move(lc, { type: 'deposit', amount: '1500', walletId: bank })).status).toBe(201);
    expect(await balanceOf(ctx, bank)).toBe('3500.00');
    expect(await account(lp)).toMatchObject({ cash: '1000.00', clouds: '1500.00', netContributed: '2500.00' });
    // One source only.
    expect((await move(lc, { type: 'deposit', amount: '1', walletId: bank, fromPortfolioCash: true })).status).toBe(400);
    expect((await move(lc, { type: 'return', amount: '1', fromPortfolioCash: true })).status).toBe(400);
  });

  it('a starting balance can come from the cash, checked the same way', async () => {
    const p = await setup('1000');
    const bad = await ctx.post('/api/investments/clouds', { portfolioId: p, name: 'كبيرة', apy: '0', startDate: d(50), startingBalance: '1500', fromPortfolioCash: true });
    expect(bad.body.error.rule).toBe('INSUFFICIENT_CASH');
    expect((await ctx.get('/api/investments/clouds')).body.data.clouds).toEqual([]);
    const ok = await ctx.post('/api/investments/clouds', { portfolioId: p, name: 'صغيرة', apy: '0', startDate: d(50), startingBalance: '600', fromPortfolioCash: true });
    expect(ok.status).toBe(201);
    expect(await account(p)).toMatchObject({ cash: '400.00', clouds: '600.00', total: '1000.00' });
  });

  it("another account cannot move this portfolio's cash or see its account", async () => {
    const p = await setup('10000');
    const c = await cloud(p);
    const other = await ctx.registerUser('account.b@example.com', '01055500004');
    const res = await ctx.request('POST', `/api/investments/clouds/${c}/transactions`, { type: 'deposit', amount: '100', date: d(40), fromPortfolioCash: true }, other.cookie);
    expect(res.status).toBe(404);
    expect((await ctx.request('GET', `/api/investments/portfolios/${p}`, undefined, other.cookie)).status).toBe(404);
    expect(await account(p)).toMatchObject({ cash: '10000.00', clouds: '0.00' });
  });
});
