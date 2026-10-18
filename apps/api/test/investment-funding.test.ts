/**
 * Funding chosen on each deposit / withdrawal of an investment portfolio (not
 * fixed when the portfolio is created): independent or with a wallet chosen
 * for that transaction, each move recorded once, atomically, on the user's own
 * wallets only. Illustrative amounts.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined as unknown as TestContext;
});

async function setup() {
  ctx = await createTestContext();
  const bank = await createWallet(ctx, 'البنك', '20000', '2026-01-01');
  const cash = await createWallet(ctx, 'الكاش', '1000', '2026-01-01');
  return { bank, cash };
}
const create = async (body: Record<string, unknown> = {}) => {
  const res = await ctx.post('/api/investments/portfolios', { name: 'البورصة', initialDate: '2026-02-01', ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.portfolio.id as number;
};
const record = (p: number, body: Record<string, unknown>) => ctx.post(`/api/investments/portfolios/${p}/transactions`, { tradeDate: '2026-03-01', ...body });
const cashOf = async (p: number) => (await ctx.get(`/api/investments/portfolios/${p}`)).body.data.figures.cash as string;

describe('portfolio creation', () => {
  it('needs no funding choice; the starting capital chooses its own (independent or from a wallet)', async () => {
    const { bank } = await setup();
    const a = await create({ initialCapital: '5000' });
    expect(await cashOf(a)).toBe('5000.00');
    expect(await balanceOf(ctx, bank)).toBe('20000.00');
    const b = await create({ name: 'البورصة 2', initialCapital: '3000', initialWalletId: bank });
    expect(await cashOf(b)).toBe('3000.00');
    expect(await balanceOf(ctx, bank)).toBe('17000.00');
    // A wallet without an amount is refused, as before.
    expect((await ctx.post('/api/investments/portfolios', { name: 'خطأ', initialDate: '2026-02-01', initialWalletId: bank })).status).toBe(400);
  });
});

describe('each deposit and withdrawal chooses its funding', () => {
  it('independent deposit / withdrawal: only the portfolio cash moves', async () => {
    const { bank } = await setup();
    const p = await create();
    expect((await record(p, { type: 'deposit', amount: '4000' })).status).toBe(201);
    expect((await record(p, { type: 'withdrawal', amount: '1500', tradeDate: '2026-03-02' })).status).toBe(201);
    expect(await cashOf(p)).toBe('2500.00');
    expect(await balanceOf(ctx, bank)).toBe('20000.00');
  });

  it('linked deposit from one wallet, withdrawals to another wallet and independently — each chosen on its own', async () => {
    const { bank, cash } = await setup();
    const p = await create();
    expect((await record(p, { type: 'deposit', amount: '6000', walletId: bank })).status).toBe(201);
    expect((await record(p, { type: 'withdrawal', amount: '2000', walletId: cash, tradeDate: '2026-03-02' })).status).toBe(201);
    expect((await record(p, { type: 'withdrawal', amount: '500', tradeDate: '2026-03-03' })).status).toBe(201);
    expect(await cashOf(p)).toBe('3500.00');
    expect([await balanceOf(ctx, bank), await balanceOf(ctx, cash)]).toEqual(['14000.00', '3000.00']);
    // Each transaction keeps its own source / destination.
    const rows = (await ctx.rawDb.query<{ type: string; wallet_id: number | null }>('SELECT type, wallet_id FROM investment_transactions ORDER BY id')).rows;
    expect(rows).toEqual([
      { type: 'deposit', wallet_id: bank },
      { type: 'withdrawal', wallet_id: cash },
      { type: 'withdrawal', wallet_id: null },
    ]);
  });

  it('insufficient funds: a deposit above the wallet balance, a withdrawal above the portfolio cash — nothing recorded', async () => {
    const { bank, cash } = await setup();
    const p = await create({ initialCapital: '1000' });
    const before = { cash: await cashOf(p), bank: await balanceOf(ctx, bank), small: await balanceOf(ctx, cash), rows: (await ctx.rawDb.query('SELECT count(*)::int AS n FROM investment_transactions')).rows[0] };
    const big = await record(p, { type: 'deposit', amount: '1500', walletId: cash });
    expect(big.status).toBe(422);
    const over = await record(p, { type: 'withdrawal', amount: '1000.01', walletId: bank });
    expect(over.status).toBe(422);
    expect(over.body.error.rule).toBe('INSUFFICIENT_CASH');
    expect({ cash: await cashOf(p), bank: await balanceOf(ctx, bank), small: await balanceOf(ctx, cash), rows: (await ctx.rawDb.query('SELECT count(*)::int AS n FROM investment_transactions')).rows[0] }).toEqual(before);
    // Exactly the cash can go out.
    expect((await record(p, { type: 'withdrawal', amount: '1000', walletId: bank })).status).toBe(201);
    expect([await cashOf(p), await balanceOf(ctx, bank)]).toEqual(['0.00', '21000.00']);
  });

  it('a retried request moves the money once', async () => {
    const { bank } = await setup();
    const p = await create();
    const body = { type: 'deposit', amount: '2500', walletId: bank, requestId: randomUUID() };
    expect((await record(p, body)).status).toBe(201);
    expect((await record(p, body)).status).toBe(200);
    expect([await cashOf(p), await balanceOf(ctx, bank)]).toEqual(['2500.00', '17500.00']);
  });

  it('a failed transaction changes nothing: a purchase funded the same day with a later failure rolls back as a whole', async () => {
    const { bank } = await setup();
    const p = await create();
    const a = (await ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'سهم', symbol: null })).body.data.assetId;
    // A correction that would leave cash negative is refused and the original deposit (with its wallet move) stays.
    const dep = await record(p, { type: 'deposit', amount: '3000', walletId: bank });
    expect((await record(p, { type: 'buy', assetId: a, quantity: '10', unitPrice: '250', tradeDate: '2026-03-05' })).status).toBe(201);
    const fix = await ctx.post(`/api/investments/transactions/${dep.body.data.transactionId}/correct`, { reason: 'تجربة', transaction: { type: 'deposit', tradeDate: '2026-03-01', amount: '1000', walletId: bank } });
    expect(fix.status).toBe(422);
    expect([await cashOf(p), await balanceOf(ctx, bank)]).toEqual(['500.00', '17000.00']);
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM investment_transactions WHERE reversed_at IS NOT NULL')).rows[0]).toEqual({ n: 0 });
  });

  it('only the user’s own non-card wallets; a missing wallet is not silently independent', async () => {
    const { bank } = await setup();
    const p = await create();
    const card = (await ctx.post('/api/wallets', { name: 'بطاقة', type: 'card', creditLimit: '10000', openingBalance: '0', openingDate: '2026-01-01' })).body.data?.id;
    if (card) expect((await record(p, { type: 'deposit', amount: '100', walletId: card })).status).toBe(422);
    const other = await ctx.registerUser('funding.b@example.com', '01055500005');
    const theirs = (await ctx.request('POST', '/api/wallets', { name: 'محفظتهم', type: 'cash', openingBalance: '5000', openingDate: '2026-01-01' }, other.cookie)).body.data.id;
    const res = await record(p, { type: 'deposit', amount: '100', walletId: theirs });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await ctx.request('GET', `/api/wallets/${theirs}`, undefined, other.cookie)).body.data.balance.balance).toBe('5000.00');
    expect((await record(p, { type: 'deposit', amount: '100', walletId: 'missing' })).status).toBe(400);
    expect(await cashOf(p)).toBe('0.00');
    expect(await balanceOf(ctx, bank)).toBe('20000.00');
  });
});
