/**
 * Wallet balances reconcile across every module that moves money.
 *
 * One account records a movement of every kind (income, expenses, transfers
 * with fees paid by the source and by the destination, loans, debts, gold,
 * certificates, association payouts, a linked investment portfolio, a savings
 * cloud, a credit card purchase and repayment, a recurring schedule), then
 * edits, deletes and reverses some of them. Every wallet's balance must equal:
 *   - an independent computation over the base tables (not the ledger view),
 *   - the per-kind breakdown the wallets page shows,
 *   - the monthly statements chained month to month.
 */
import { Money, todayIn } from '@pfm/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet, idOf } from './helpers';

let ctx: TestContext;
let bank: number;
let cash: number;
let fees: number;
let card: { id: number; walletId: number };
const TODAY = todayIn('Africa/Cairo');
const YEAR = Number(TODAY.slice(0, 4));
const MONTH = Number(TODAY.slice(5, 7));
const day = (m: number, d: number) => `${YEAR}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

const ok = async <T extends { status: number; body: any }>(p: Promise<T>): Promise<any> => {
  const res = await p;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body?.data;
};

/** Independent: straight from the base tables, signs written out by hand. */
async function independentBalances(): Promise<Map<number, string>> {
  const { rows } = await ctx.db.query<{ id: number; balance: string }>(`
    SELECT w.id, (w.opening_balance
      + COALESCE((SELECT sum(amount)    FROM income_transactions x WHERE x.wallet_id = w.id AND x.date <= current_date), 0)
      - COALESCE((SELECT sum(amount)    FROM expense_transactions x WHERE x.wallet_id = w.id AND x.date <= current_date), 0)
      + COALESCE((SELECT sum(amount)    FROM wallet_transfers x WHERE x.to_wallet_id = w.id AND x.date <= current_date), 0)
      - COALESCE((SELECT sum(amount)    FROM wallet_transfers x WHERE x.from_wallet_id = w.id AND x.date <= current_date), 0)
      - COALESCE((SELECT sum(principal) FROM loans x WHERE x.wallet_id = w.id), 0)
      + COALESCE((SELECT sum(amount)    FROM loan_repayments x WHERE x.wallet_id = w.id), 0)
      + COALESCE((SELECT sum(principal) FROM debts x WHERE x.wallet_id = w.id), 0)
      - COALESCE((SELECT sum(amount)    FROM debt_repayments x WHERE x.wallet_id = w.id), 0)
      - COALESCE((SELECT sum(CASE WHEN type = 'buy' THEN purchase_price ELSE -purchase_price END) FROM gold_transactions x WHERE x.wallet_id = w.id), 0)
      - COALESCE((SELECT sum(principal) FROM bank_certificates x WHERE x.wallet_id = w.id), 0)
      + COALESCE((SELECT sum(principal) FROM bank_certificates x WHERE x.redemption_wallet_id = w.id AND x.redeemed_date IS NOT NULL), 0)
      + COALESCE((SELECT sum(amount)    FROM association_payouts x WHERE x.wallet_id = w.id AND x.income_transaction_id IS NULL), 0)
      + COALESCE((SELECT sum(CASE WHEN type = 'withdrawal' THEN net_amount ELSE -net_amount END) FROM investment_transactions x
                   WHERE x.wallet_id = w.id AND x.reversed_at IS NULL AND x.type IN ('deposit', 'withdrawal')), 0)
      + COALESCE((SELECT sum(CASE WHEN type = 'withdrawal' THEN amount ELSE -amount END) FROM investment_cloud_transactions x
                   WHERE x.wallet_id = w.id AND x.reversed_at IS NULL AND x.type IN ('deposit', 'withdrawal')), 0)
    )::numeric(16,2)::text AS balance
    FROM wallets w ORDER BY w.id`);
  return new Map(rows.map((r) => [r.id, r.balance]));
}

beforeAll(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '100000.00', `${YEAR}-01-01`);
  cash = await createWallet(ctx, 'الكاش', '5000.00', `${YEAR}-01-01`);
  fees = await createWallet(ctx, 'محفظة برسوم', '3000.00', `${YEAR}-01-01`);
  await ok(ctx.patch(`/api/wallets/${fees}`, { transferFeeEnabled: true, transferFeeMethod: 'fixed', transferFeeFixed: '2.50' }));
  card = await ok(ctx.post('/api/credit-cards', { name: 'بطاقة', creditLimit: '20000', repaymentMode: 'statement', statementClosingDay: 20, dueRule: 'days_after_close', paymentDueDays: 15, openingDate: `${YEAR}-01-01` }));
  const salary = await idOf(ctx, 'income_sources', 'مرتب');
  const food = await idOf(ctx, 'expense_categories', 'أكل');
  const m = Math.max(1, MONTH - 2);

  // Everyday money.
  const inc = await ok(ctx.post('/api/income', { date: day(m, 1), amount: '20000', walletId: bank, incomeSourceId: salary }));
  const extra = await ok(ctx.post('/api/income', { date: day(m, 2), amount: '777.77', walletId: cash, incomeSourceId: salary }));
  const exp = await ok(ctx.post('/api/expenses', { date: day(m, 3), amount: '350.75', walletId: cash, categoryId: food }));
  await ok(ctx.post('/api/transfers', { date: day(m, 4), amount: '1000', fromWalletId: bank, toWalletId: cash }));
  await ok(ctx.post('/api/transfers', { date: day(m, 5), amount: '400', fromWalletId: fees, toWalletId: cash })); // fee paid by the source
  await ok(ctx.patch(`/api/wallets/${fees}`, { transferFeePayer: 'destination' }));
  await ok(ctx.post('/api/transfers', { date: day(m, 6), amount: '300', fromWalletId: fees, toWalletId: bank })); // fee paid by the destination
  // Edits and deletions.
  await ok(ctx.patch(`/api/expenses/${exp.id}`, { amount: '410.10' }));
  await ok(ctx.patch(`/api/income/${inc.id}`, { amount: '21000.50' }));
  expect((await ctx.del(`/api/income/${extra.id}`)).status).toBeLessThan(300);

  // Loans, debts, gold, certificates, associations.
  const loan = await ok(ctx.post('/api/loans', { date: day(m, 7), principal: '1500', walletId: cash, borrowerName: 'أحمد' }));
  await ok(ctx.post(`/api/loans/${loan.id}/repayments`, { date: day(m, 8), amount: '600.40', walletId: bank }));
  const debt = await ok(ctx.post('/api/debts', { date: day(m, 9), principal: '8000', walletId: bank, lenderName: 'سعيد' }));
  await ok(ctx.post(`/api/debts/${debt.id}/repayments`, { date: day(m, 10), amount: '2500', walletId: bank }));
  await ok(ctx.post('/api/gold', { date: day(m, 11), karat: 21, weightGrams: '5', purchasePrice: '22000', walletId: bank }));
  const cert = await ok(ctx.post('/api/certificates', { certificateNumber: 'R-1', principal: '10000', annualRatePercent: '20', maturityDate: `${YEAR + 3}-01-01`, durationYears: 3, walletId: bank }));
  expect(cert.id).toBeGreaterThan(0);
  const assoc = await ok(ctx.post('/api/associations', { name: 'جمعية', startDate: day(m, 1), installmentsCount: 10, shareAmount: '1000' }));
  await ok(ctx.post(`/api/associations/${assoc.id}/payouts`, { date: day(m, 12), amount: '10000', walletId: cash }));

  // A linked investment portfolio and a savings cloud funded from wallets; one deposit reversed.
  const pf = await ok(ctx.post('/api/investments/portfolios', { name: 'مرتبطة', fundingMode: 'linked', initialDate: day(m, 13), initialCapital: '15000', initialWalletId: bank }));
  const pid = pf.portfolio.id;
  await ok(ctx.post(`/api/investments/portfolios/${pid}/transactions`, { type: 'withdrawal', tradeDate: day(m, 14), amount: '2000', walletId: cash }));
  const dep = await ok(ctx.post(`/api/investments/portfolios/${pid}/transactions`, { type: 'deposit', tradeDate: day(m, 15), amount: '999.99', walletId: bank }));
  await ok(ctx.post(`/api/investments/transactions/${dep.transactionId}/reverse`, { reason: 'إيداع مكرر' }));
  const cloud = await ok(ctx.post('/api/investments/clouds', { portfolioId: pid, name: 'سحابة', apy: '15', startDate: day(m, 16), startingBalance: '3000', walletId: bank }));
  await ok(ctx.post(`/api/investments/clouds/${cloud.cloudId}/transactions`, { type: 'withdrawal', amount: '500', date: day(m, 17), walletId: cash }));

  // A credit card purchase and a repayment from the bank.
  await ok(ctx.post(`/api/credit-cards/${card.id}/purchases`, { date: day(m, 18), amount: '1234.56', categoryId: food, description: 'مشتريات' }));
  await ok(ctx.post(`/api/credit-cards/${card.id}/repayments`, { fromWalletId: bank, date: day(m, 19), amount: '1000' }));

  // A recurring expense that records its first occurrence today.
  await ok(ctx.post('/api/recurring-transactions', { kind: 'expense', name: 'اشتراك', amount: '99.90', walletId: cash, categoryId: food, frequency: 'monthly', startDate: TODAY }));
});
afterAll(() => ctx.close());

describe('wallet balances reconcile', () => {
  it('every wallet equals the independent computation and the per-kind breakdown', async () => {
    const sql = await independentBalances();
    const list: { id: number; name: string; openingBalance: string; balance: { balance: string; totals: Record<string, string> } }[] = await ok(ctx.get('/api/wallets?status=all'));
    expect(list.length).toBe(sql.size);
    for (const w of list) {
      expect(w.balance.balance, `${w.name} vs independent SQL`).toBe(sql.get(w.id));
      const t = w.balance.totals;
      const inflow = ['income', 'transfer_in', 'loan_repayment_received', 'debt_received', 'gold_sale', 'certificate_redemption', 'association_payout', 'investment_return', 'cloud_return'];
      const outflow = ['expense', 'transfer_out', 'loan_given', 'debt_repayment', 'gold_purchase', 'certificate_purchase', 'investment_funding', 'cloud_funding'];
      const formula = Money.of(w.openingBalance).plus(Money.sum(inflow.map((k) => t[k] ?? '0'))).minus(Money.sum(outflow.map((k) => t[k] ?? '0')));
      expect(w.balance.balance, `${w.name} breakdown`).toBe(formula.toString());
      expect((await ok(ctx.get(`/api/wallets/${w.id}`))).balance.balance).toBe(w.balance.balance);
    }
    // Fees: 2.50 from the source on the first transfer, 2.50 from the destination (the bank) on the second.
    const feeRows = await ctx.db.query<{ wallet_id: number; amount: string }>(`SELECT wallet_id, amount::text FROM expense_transactions WHERE transfer_id IS NOT NULL ORDER BY id`);
    expect(feeRows.rows).toEqual([
      { wallet_id: fees, amount: '2.50' },
      { wallet_id: bank, amount: '2.50' },
    ]);
  });

  it('monthly statements chain from January to this month and end at the current balance', async () => {
    const list: { id: number; name: string; balance: { balance: string; totals: Record<string, string> } }[] = await ok(ctx.get('/api/wallets?status=all'));
    for (const w of list) {
      let previous: string | null = null;
      const totals = new Map<string, Money>();
      for (let month = 1; month <= MONTH; month++) {
        const s = (await ok(ctx.get(`/api/wallets/${w.id}/statement?year=${YEAR}&month=${month}`))).statement;
        if (previous !== null) expect(s.carriedForward, `${w.name} ${month}: carried forward`).toBe(previous);
        expect(s.closingBalance, `${w.name} ${month}: closing`).toBe(Money.of(s.carriedForward).plus(s.inflow).minus(s.outflow).toString());
        for (const [k, v] of Object.entries(s.totals as Record<string, string>)) totals.set(k, (totals.get(k) ?? Money.zero()).plus(v));
        previous = s.closingBalance;
      }
      expect(previous, `${w.name}: last closing = balance`).toBe(w.balance.balance);
      for (const [k, v] of Object.entries(w.balance.totals)) expect((totals.get(k) ?? Money.zero()).toString(), `${w.name} ${k}`).toBe(Money.of(v).toString());
    }
  });

  it('another account sees none of these wallets and cannot read their statements', async () => {
    const other = await ctx.registerUser('other.wallets@example.com', '01099990000');
    const theirs: { id: number }[] = (await ctx.request('GET', '/api/wallets?status=all', undefined, other.cookie)).body.data;
    expect(theirs.some((w) => [bank, cash, fees, card.walletId].includes(w.id))).toBe(false);
    expect((await ctx.request('GET', `/api/wallets/${bank}/statement?year=${YEAR}&month=${MONTH}`, undefined, other.cookie)).status).toBe(404);
    expect((await ctx.request('PATCH', `/api/wallets/${bank}`, { name: 'x' }, other.cookie)).status).toBe(404);
  });
});
