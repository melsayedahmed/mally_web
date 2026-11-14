/**
 * Wallets (assets) and credit cards (liabilities) apart: a credit card's ledger — a wallet a credit card
 * record is linked to (isCreditCard), never decided by the wallet type — has its negative balance owed (a
 * positive debt), never negative cash; an overpaid card is a credit owed back. A wallet of type "card"
 * without a linked credit card is an ordinary wallet. The dashboard's KPIs and the monthly report's net
 * position follow it, each amount once.
 */
import { describe, expect, it } from 'vitest';
import { buildDashboardOverview, buildMonthlyReport, isCardWallet, walletPosition } from '../src';

describe('walletPosition', () => {
  it('the Cleaver example: a card at −4,928.05 is a debt of 4,928.05, not negative cash', () => {
    expect(walletPosition([{ balance: '20000' }, { balance: '1500.50' }, { isCreditCard: true, balance: '-4928.05' }])).toEqual({
      walletBalance: '21500.50',
      cardDebt: '4928.05',
      cardCredit: '0.00',
      net: '16572.45',
      wallets: 2,
      cards: 1,
    });
  });

  it('several cards: each counted on its own — owed, overpaid or settled', () => {
    const p = walletPosition([
      { isCreditCard: true, balance: '-1000' },
      { isCreditCard: true, balance: '-250.75' },
      { isCreditCard: true, balance: '300' }, // overpaid: a credit, never netted against another card's debt
      { isCreditCard: true, balance: '0' },
      { isCreditCard: false, balance: '-50' }, // a wallet in overdraft stays in the wallets
      { balance: '400' },
    ]);
    expect(p).toMatchObject({ walletBalance: '350.00', cardDebt: '1250.75', cardCredit: '300.00', cards: 4, wallets: 2 });
    expect(p.net).toBe('-600.75'); // the same total as every balance added once
  });

  it('regression: a wallet of type "card" without a linked credit card is an ordinary wallet (the Fawry case)', () => {
    // The type is not an input at all: only the linked credit card decides. Fawry (type "card", no credit card) at 151.
    const fawry = { type: 'card', isCreditCard: false, balance: '151' };
    expect(isCardWallet(fawry)).toBe(false);
    expect(walletPosition([{ balance: '430' }, { balance: '11' }, { balance: '0' }, fawry])).toMatchObject({ walletBalance: '592.00', cardDebt: '0.00', cardCredit: '0.00', cards: 0, wallets: 4 });
    // Negative too: still the wallet's own money (an overdraft), not a card debt.
    const overdrawn = { type: 'card', isCreditCard: false, balance: '-14' };
    expect(walletPosition([overdrawn])).toMatchObject({ walletBalance: '-14.00', cardDebt: '0.00', cards: 0 });
    // The flag missing (an older shape): never a card.
    expect(isCardWallet({ type: 'card' } as { isCreditCard?: boolean })).toBe(false);
  });

  it('no cards, no wallets', () => {
    expect(walletPosition([])).toMatchObject({ walletBalance: '0.00', cardDebt: '0.00', cardCredit: '0.00', net: '0.00' });
    expect(isCardWallet({ isCreditCard: true })).toBe(true);
  });
});

describe('the dashboard and the monthly report', () => {
  const overview = (rows: { walletId: number; name: string; isCreditCard?: boolean; balance: string }[], debts = '0') =>
    buildDashboardOverview({
      period: { year: 2026, month: 11 },
      current: { income: '0', expenses: '0' },
      previous: { income: '0', expenses: '0' },
      activeWallets: rows,
      outstandingLoans: '1000',
      outstandingDebts: debts,
      activeAssociationsRemaining: [],
      topExpenses: [],
      daily: [],
      expensesByCategory: [],
      budgetLines: [],
      budgetTotals: { totalBudget: '0.00', totalActual: '0.00', remaining: '0.00', usagePercent: null, overallStatus: 'no_budget', budgetedCount: 0, overBudgetCount: 0, nearLimitCount: 0 } as never,
      averageDailySpending: '0',
      incomeCount: 0,
      expenseCount: 0,
      gold: { estimatedCurrentValue: '0.00' } as never,
      silver: { estimatedCurrentValue: '0.00' } as never,
      certificates: { heldPrincipal: '0.00' } as never,
      stocks: { value: '0.00', clouds: { value: '0.00' } } as never,
    });

  it('wallets total without the cards, the card debt apart, the net position = assets − liabilities', () => {
    const o = overview(
      [
        { walletId: 1, name: 'البنك', balance: '20000' },
        { walletId: 2, name: 'Cleaver', isCreditCard: true, balance: '-4928.05' },
        { walletId: 3, name: 'بطاقة ب', isCreditCard: true, balance: '150' },
        { walletId: 4, name: 'Fawry', isCreditCard: false, balance: '151' }, // type "card", no credit card
      ],
      '2000',
    );
    expect(o.kpis).toMatchObject({ totalWalletBalance: '20151.00', creditCardDebt: '4928.05', creditCardCredit: '150.00' });
    expect(o.topWallet?.walletId).toBe(1); // a credit card is never the "highest balance" wallet
    expect(o.wallets.map((w) => [w.walletId, w.isCard ?? false])).toEqual([[1, false], [2, true], [3, true], [4, false]]);
    const m = buildMonthlyReport(o).money;
    expect(m).toMatchObject({
      totalWalletBalance: '20151.00',
      creditCardDebt: '4928.05',
      creditCardCredit: '150.00',
      totalAssets: '21301.00', // 20,151 + 150 card credit + 1,000 loans owed to you
      totalLiabilities: '6928.05', // 2,000 debts + 4,928.05 card debt
      netFinancialPosition: '14372.95',
      availableLiquidity: '13372.95', // 20,151 + 150 − 4,928.05 − 2,000
    });
  });
});
