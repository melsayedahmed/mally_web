/** Cash ↔ cloud transfers in the engine and the account formulas (illustrative amounts). */
import { describe, expect, it } from 'vitest';
import { type InvestmentTxInput, investmentAccount, performanceSeries, portfolioFigures, replayInvestments, sumAccounts } from '../src';

const tx = (id: number, type: InvestmentTxInput['type'], date: string, amount: string, extra: Partial<InvestmentTxInput> = {}): InvestmentTxInput => ({
  id,
  type,
  tradeDate: date,
  assetId: null,
  quantity: null,
  unitPrice: null,
  grossAmount: amount,
  fees: '0.00',
  taxes: '0.00',
  netAmount: amount,
  ...extra,
});
const buy = (id: number, date: string, qty: string, price: string, fees = '0.00') => {
  const gross = (Number(qty) * Number(price)).toFixed(2);
  return tx(id, 'buy', date, gross, { assetId: 1, quantity: qty, unitPrice: price, fees, netAmount: (Number(gross) + Number(fees)).toFixed(2) });
};

describe('cash ↔ cloud transfers in the replay', () => {
  it('move cash out and back; a flow of the stock side, never a gain, loss or new capital', () => {
    const txs = [tx(1, 'deposit', '2026-01-01', '10000'), tx(2, 'cloud_deposit', '2026-01-02', '3000'), tx(3, 'cloud_withdrawal', '2026-02-01', '1000')];
    const { state, violations } = replayInvestments(txs);
    expect(violations).toEqual([]);
    expect([state.cash.toString(), state.toClouds.toString(), state.fromClouds.toString(), state.contributions.toString()]).toEqual(['8000.00', '3000.00', '1000.00', '10000.00']);
    const f = portfolioFigures('holdings', state, [], [], txs, '2026-03-01');
    expect(f).toMatchObject({ value: '8000.00', netInvested: '8000.00', movedToClouds: '2000.00', totalReturn: '0.00', contributions: '10000.00' });
    // The series sees the move as a flow: value and net invested move together.
    expect(performanceSeries('holdings', txs, new Map(), [], '2026-03-01').map((p) => [p.date, p.value, p.netInvested])).toEqual([
      ['2026-01-01', '10000.00', '10000.00'],
      ['2026-01-02', '7000.00', '7000.00'],
      ['2026-02-01', '8000.00', '8000.00'],
    ]);
  });

  it('cash moved to a cloud is not available for a purchase (cash checked at the end of each day)', () => {
    expect(replayInvestments([tx(1, 'deposit', '2026-01-01', '10000'), tx(2, 'cloud_deposit', '2026-01-02', '7000'), buy(3, '2026-01-03', '100', '31')]).violations).toEqual([
      { code: 'NEGATIVE_CASH', date: '2026-01-03', cash: '-100.00' },
    ]);
    // Money back from a cloud the same day is there before that day's purchase.
    expect(replayInvestments([tx(1, 'deposit', '2026-01-01', '1000'), tx(2, 'cloud_deposit', '2026-01-01', '1000'), buy(3, '2026-01-05', '10', '50'), tx(4, 'cloud_withdrawal', '2026-01-05', '500')]).violations).toEqual([]);
  });

  it('manual valuation mode carries the transfers forward like capital flows', () => {
    const txs = [tx(1, 'deposit', '2026-01-01', '10000'), tx(2, 'cloud_deposit', '2026-02-01', '3000')];
    const { state } = replayInvestments(txs);
    const f = portfolioFigures('manual', state, [], [{ valuationDate: '2026-01-15', value: '10500.00' }], txs, '2026-03-01');
    expect(f).toMatchObject({ value: '7500.00', netInvested: '7000.00', totalReturn: '500.00' });
  });
});

describe('investmentAccount', () => {
  const figures = (txs: InvestmentTxInput[], holdingsValue = '0.00') => {
    const { state } = replayInvestments(txs);
    const f = portfolioFigures('holdings', state, [], [], txs, '2026-03-01');
    return { ...f, value: (Number(f.value) + Number(holdingsValue)).toFixed(2), holdingsValue };
  };

  it('D / F: cash 3,000 + stocks 4,000 (→ 4,500) + clouds 3,000 (→ 3,100) against 10,000 contributed', () => {
    const txs = [tx(1, 'deposit', '2026-01-01', '10000'), buy(2, '2026-01-02', '100', '40'), tx(3, 'cloud_deposit', '2026-01-03', '3000')];
    const parts = { count: 1, value: '3000.00', estimatedReturns: '0.00', externalNet: '0.00' };
    expect(investmentAccount(figures(txs, '4000.00'), parts)).toMatchObject({ cash: '3000.00', stocks: '4000.00', clouds: '3000.00', total: '10000.00', netContributed: '10000.00', performance: '0.00' });
    expect(investmentAccount(figures(txs, '4500.00'), { ...parts, value: '3100.00' })).toMatchObject({ total: '10600.00', netContributed: '10000.00', performance: '600.00', performancePercent: '6.00' });
  });

  it('a cloud funded from outside is capital; a simulated estimate is never counted; no value means no total', () => {
    const f = figures([tx(1, 'deposit', '2026-01-01', '10000')]);
    expect(investmentAccount(f, { count: 1, value: '2000.00', estimatedReturns: '40.00', externalNet: '2000.00' })).toMatchObject({ total: '12000.00', netContributed: '12000.00', performance: '0.00', cloudsEstimatedReturns: '40.00' });
    expect(investmentAccount({ ...f, value: null })).toMatchObject({ total: null, stocks: null, performance: null, netContributed: '10000.00' });
  });

  it('sums accounts, leaving unvalued portfolios out of value-based figures', () => {
    const a = investmentAccount(figures([tx(1, 'deposit', '2026-01-01', '1000')]));
    const b = investmentAccount({ ...figures([tx(1, 'deposit', '2026-01-01', '500')]), value: null });
    expect(sumAccounts([a, b])).toMatchObject({ cash: '1500.00', total: '1000.00', netContributed: '1500.00', performance: '0.00', unvalued: 1 });
    expect(sumAccounts([])).toMatchObject({ total: '0.00', performance: null, unvalued: 0 });
  });
});
