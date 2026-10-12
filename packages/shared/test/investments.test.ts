import { describe, expect, it } from 'vitest';
import {
  type InvestmentTxInput,
  Money,
  type PricePoint,
  assertNoViolations,
  holdingFigures,
  investmentAssetSchema,
  investmentTransactionSchema,
  performanceSeries,
  portfolioFigures,
  replayInvestments,
  resolvePrice,
  tradeGross,
  transactionNet,
} from '../src';

let seq = 0;
type Partial = Omit<InvestmentTxInput, 'id' | 'grossAmount' | 'netAmount' | 'fees' | 'taxes' | 'quantity' | 'unitPrice' | 'assetId'> & {
  assetId?: number | null;
  quantity?: string;
  unitPrice?: string;
  amount?: string;
  fees?: string;
  taxes?: string;
};
/** Build a transaction the way the API stores it (gross and net computed by the shared rules). */
function tx(p: Partial): InvestmentTxInput {
  const fees = p.fees ?? '0.00';
  const taxes = p.taxes ?? '0.00';
  const gross = p.quantity && p.unitPrice ? tradeGross(p.quantity, p.unitPrice) : Money.of(p.amount!).toString();
  return {
    id: ++seq,
    type: p.type,
    tradeDate: p.tradeDate,
    tradeTime: p.tradeTime ?? null,
    assetId: p.assetId ?? null,
    quantity: p.quantity ?? null,
    unitPrice: p.unitPrice ?? null,
    grossAmount: gross,
    fees,
    taxes,
    netAmount: transactionNet(p.type, gross, fees, taxes),
    reversedAt: p.reversedAt ?? null,
  };
}
const price = (p: string, date: string, source: 'manual' | 'provider' = 'manual'): PricePoint => ({
  price: p,
  date,
  source,
  dataType: source === 'manual' ? 'manual' : 'end_of_day',
  provider: source === 'manual' ? null : 'test',
  retrievedAt: null,
});

describe('trade amounts', () => {
  it('gross = quantity × price rounded half-up to piasters; net includes fees and taxes by direction', () => {
    expect(tradeGross('333', '10.125')).toBe('3371.63'); // 3371.625 → .63
    expect(tradeGross('0.5', '0.0001')).toBe('0.00');
    expect(transactionNet('buy', '1000.00', '5.00', '1.50')).toBe('1006.50');
    expect(transactionNet('sell', '1000.00', '5.00', '1.50')).toBe('993.50');
    expect(transactionNet('dividend', '200.00', '0.00', '20.00')).toBe('180.00');
    expect(transactionNet('deposit', '50000.00', '0.00', '0.00')).toBe('50000.00');
  });
});

describe('weighted average cost', () => {
  it('two purchases average their cost including fees; a partial sale disposes of a proportional basis', () => {
    const txs = [
      tx({ type: 'deposit', tradeDate: '2026-01-01', amount: '50000' }),
      tx({ type: 'buy', tradeDate: '2026-01-05', assetId: 1, quantity: '100', unitPrice: '50', fees: '10' }), // 5010
      tx({ type: 'buy', tradeDate: '2026-02-05', assetId: 1, quantity: '200', unitPrice: '65', fees: '20' }), // 13020
      tx({ type: 'sell', tradeDate: '2026-03-01', assetId: 1, quantity: '120', unitPrice: '70', fees: '15', taxes: '8.40' }), // 8400 − 23.40 = 8376.60
    ];
    const { state, violations } = replayInvestments(txs);
    expect(violations).toEqual([]);
    const h = state.holdings.get(1)!;
    // Basis 18030 for 300 → sold 120 → disposed 18030 × 0.4 = 7212.00.
    expect(h.quantity.toFixed()).toBe('180');
    expect(h.costBasis.toString()).toBe('10818.00');
    expect(h.realized.toString()).toBe('1164.60'); // 8376.60 − 7212.00
    expect(state.cash.toString()).toBe('40346.60'); // 50000 − 5010 − 13020 + 8376.60
    expect(state.feesPaid.toString()).toBe('45.00');
    expect(state.taxesPaid.toString()).toBe('8.40');
    const f = holdingFigures(h, resolvePrice(price('72', '2026-03-01'), '2026-03-02'));
    expect(f).toMatchObject({ quantity: '180', averageCost: '60.1000', marketValue: '12960.00', unrealized: '2142.00', unrealizedPercent: '19.80', open: true, priced: true });
  });

  it('rounding never leaves a residue: selling in thirds then closing ends at zero basis', () => {
    const txs = [
      tx({ type: 'deposit', tradeDate: '2026-01-01', amount: '1000' }),
      tx({ type: 'buy', tradeDate: '2026-01-02', assetId: 7, quantity: '3', unitPrice: '33.3333' }), // 100.00
      tx({ type: 'sell', tradeDate: '2026-01-03', assetId: 7, quantity: '1', unitPrice: '40' }),
      tx({ type: 'sell', tradeDate: '2026-01-04', assetId: 7, quantity: '1', unitPrice: '40' }),
      tx({ type: 'sell', tradeDate: '2026-01-05', assetId: 7, quantity: '1', unitPrice: '40' }),
    ];
    const { state } = replayInvestments(txs);
    const h = state.holdings.get(7)!;
    expect(h.quantity.isZero()).toBe(true);
    expect(h.costBasis.toString()).toBe('0.00');
    // 120 received − 100 paid, regardless of how the basis was split.
    expect(h.realized.toString()).toBe('20.00');
    expect(holdingFigures(h, null)).toMatchObject({ open: false, averageCost: null, unrealized: '0.00', marketValue: '0.00' });
  });

  it('fractional quantities (4 decimals) stay exact', () => {
    const { state } = replayInvestments([
      tx({ type: 'deposit', tradeDate: '2026-01-01', amount: '100' }),
      tx({ type: 'buy', tradeDate: '2026-01-02', assetId: 1, quantity: '1.2345', unitPrice: '10' }),
      tx({ type: 'sell', tradeDate: '2026-01-03', assetId: 1, quantity: '0.2345', unitPrice: '10' }),
    ]);
    expect(state.holdings.get(1)!.quantity.toFixed()).toBe('1');
  });
});

describe('rules', () => {
  it('cannot sell more than held at that date', () => {
    const txs = [
      tx({ type: 'deposit', tradeDate: '2026-01-01', amount: '10000' }),
      tx({ type: 'buy', tradeDate: '2026-01-10', assetId: 1, quantity: '10', unitPrice: '100' }),
      tx({ type: 'sell', tradeDate: '2026-01-05', assetId: 1, quantity: '5', unitPrice: '100' }), // before the purchase
    ];
    const { violations } = replayInvestments(txs);
    expect(violations[0]).toMatchObject({ code: 'INSUFFICIENT_SHARES', held: '0', requested: '5' });
    expect(() => assertNoViolations(violations, () => 'سهم أ')).toThrow(/لا يمكن بيع 5 سهم من «سهم أ»/);
  });

  it('cash may not go below zero at the end of a day; same-day order puts money in first', () => {
    const short = replayInvestments([tx({ type: 'deposit', tradeDate: '2026-01-01', amount: '100' }), tx({ type: 'buy', tradeDate: '2026-01-01', assetId: 1, quantity: '2', unitPrice: '60' })]);
    expect(short.violations[0]).toMatchObject({ code: 'NEGATIVE_CASH', cash: '-20.00' });
    // A sale funds a purchase on the same day (end-of-day check), and a deposit recorded after a buy still comes first.
    const ok = replayInvestments([
      tx({ type: 'deposit', tradeDate: '2026-01-01', amount: '1000' }),
      tx({ type: 'buy', tradeDate: '2026-01-01', assetId: 1, quantity: '10', unitPrice: '100' }),
      tx({ type: 'buy', tradeDate: '2026-01-02', assetId: 2, quantity: '5', unitPrice: '100' }),
      tx({ type: 'sell', tradeDate: '2026-01-02', assetId: 1, quantity: '5', unitPrice: '100' }),
      tx({ type: 'buy', tradeDate: '2026-01-03', assetId: 1, quantity: '1', unitPrice: '100' }),
      tx({ type: 'deposit', tradeDate: '2026-01-03', amount: '100' }),
    ]);
    expect(ok.violations).toEqual([]);
  });

  it('reversed transactions are ignored', () => {
    const { state } = replayInvestments([
      tx({ type: 'deposit', tradeDate: '2026-01-01', amount: '1000' }),
      tx({ type: 'deposit', tradeDate: '2026-01-02', amount: '500', reversedAt: '2026-01-03T10:00:00Z' }),
    ]);
    expect(state.contributions.toString()).toBe('1000.00');
  });
});

describe('portfolio figures', () => {
  const txs = [
    tx({ type: 'deposit', tradeDate: '2026-01-01', amount: '50000' }),
    tx({ type: 'buy', tradeDate: '2026-01-02', assetId: 1, quantity: '1000', unitPrice: '20', fees: '30', taxes: '5' }), // 20035
    tx({ type: 'buy', tradeDate: '2026-01-02', assetId: 2, quantity: '100', unitPrice: '100' }), // 10000, never priced
    tx({ type: 'sell', tradeDate: '2026-03-01', assetId: 1, quantity: '400', unitPrice: '25', fees: '12' }), // 9988 − 8014 = 1974
    tx({ type: 'dividend', tradeDate: '2026-04-01', assetId: 1, amount: '600', taxes: '60' }), // 540
    tx({ type: 'fee', tradeDate: '2026-04-02', amount: '25' }), // custody fee
    tx({ type: 'withdrawal', tradeDate: '2026-05-01', amount: '5000' }),
  ];

  it('holdings mode: value = cash + market value, and the return identity holds', () => {
    const { state } = replayInvestments(txs);
    const prices = new Map([[1, resolvePrice(price('30', '2026-05-01'), '2026-05-02')]]);
    const holdings = [...state.holdings.values()].map((h) => holdingFigures(h, prices.get(h.assetId) ?? null));
    const f = portfolioFigures('holdings', state, holdings, [], txs, '2026-05-02');
    // cash: 50000 − 20035 − 10000 + 9988 + 540 − 25 − 5000 = 25468
    expect(f.cash).toBe('25468.00');
    // holding 1: 600 × 30 = 18000 vs basis 12021 → +5979; holding 2 at cost 10000 (no price).
    expect(f).toMatchObject({ holdingsValue: '28000.00', value: '53468.00', netInvested: '45000.00', totalReturn: '8468.00', returnPercent: '16.94', realized: '1974.00', unrealized: '5979.00', dividends: '540.00', unpricedHoldings: 1 });
    // value − net invested = realized + unrealized + dividends − stand-alone fees − stand-alone taxes
    expect(Money.of(f.realized).plus(f.unrealized!).plus(f.dividends).minus('25').toString()).toBe(f.totalReturn);
    expect(f.feesPaid).toBe('67.00');
    expect(f.taxesPaid).toBe('65.00');
  });

  it('manual mode: the latest valuation plus capital moved since — never added to holdings value', () => {
    const simple = [tx({ type: 'deposit', tradeDate: '2026-01-01', amount: '50000' }), tx({ type: 'deposit', tradeDate: '2026-07-01', amount: '5000' })];
    const { state } = replayInvestments(simple);
    const none = portfolioFigures('manual', state, [], [], simple, '2026-08-01');
    expect(none).toMatchObject({ value: null, valueSource: 'none', totalReturn: null, returnPercent: null });
    const valued = portfolioFigures('manual', state, [], [{ valuationDate: '2026-06-30', value: '70000' }, { valuationDate: '2026-03-01', value: '52000' }], simple, '2026-08-01');
    // 70000 on 30 June + 5000 deposited on 1 July.
    expect(valued).toMatchObject({ value: '75000.00', valueSource: 'manual_valuation', valuationDate: '2026-06-30', netInvested: '55000.00', totalReturn: '20000.00', returnPercent: '36.36', unrealized: null });
  });

  it('performance series uses recorded dates only and carries prices forward', () => {
    const series = performanceSeries(
      'holdings',
      [tx({ type: 'deposit', tradeDate: '2026-01-01', amount: '1000' }), tx({ type: 'buy', tradeDate: '2026-01-02', assetId: 1, quantity: '10', unitPrice: '100' })],
      new Map([[1, [price('110', '2026-01-10'), price('90', '2026-02-10')]]]),
      [],
      '2026-03-01',
    );
    expect(series).toEqual([
      { date: '2026-01-01', value: '1000.00', netInvested: '1000.00' },
      { date: '2026-01-02', value: '1000.00', netInvested: '1000.00' }, // at cost until a price exists
      { date: '2026-01-10', value: '1100.00', netInvested: '1000.00' },
      { date: '2026-02-10', value: '900.00', netInvested: '1000.00' },
    ]);
    const manual = performanceSeries('manual', [tx({ type: 'deposit', tradeDate: '2026-01-01', amount: '1000' })], new Map(), [{ valuationDate: '2026-02-01', value: '1200' }], '2026-03-01');
    expect(manual).toEqual([
      { date: '2026-01-01', value: null, netInvested: '1000.00' },
      { date: '2026-02-01', value: '1200.00', netInvested: '1000.00' },
    ]);
  });

  it('prices go stale: provider quotes after 4 days, manual prices after 30', () => {
    expect(resolvePrice(price('10', '2026-05-01', 'provider'), '2026-05-05')!.stale).toBe(false);
    expect(resolvePrice(price('10', '2026-05-01', 'provider'), '2026-05-06')!.stale).toBe(true);
    expect(resolvePrice(price('10', '2026-05-01'), '2026-05-31')!.stale).toBe(false);
    expect(resolvePrice(price('10', '2026-05-01'), '2026-06-01')).toMatchObject({ stale: true, ageDays: 31 });
  });
});

describe('validation', () => {
  it('quantities and prices: positive, at most 4 decimals', () => {
    const ok = investmentTransactionSchema.safeParse({ type: 'buy', tradeDate: '2026-01-01', assetId: 1, quantity: '10.5', unitPrice: '1.2345' });
    expect(ok.success && ok.data).toMatchObject({ quantity: '10.5000', unitPrice: '1.2345', fees: '0.00', taxes: '0.00', fundFromNewCapital: false });
    for (const bad of [{ quantity: '0' }, { quantity: '1.23456' }, { unitPrice: '-1' }, { unitPrice: 'abc' }]) {
      expect(investmentTransactionSchema.safeParse({ type: 'sell', tradeDate: '2026-01-01', assetId: 1, quantity: '1', unitPrice: '1', ...bad }).success).toBe(false);
    }
  });

  it('a symbol is optional and upper-cased; provider prices need a catalogue security', () => {
    expect(investmentAssetSchema.parse({ name: 'البنك التجاري الدولي', symbol: ' comi ' })).toMatchObject({ symbol: 'COMI', priceSource: 'manual', securityId: null });
    expect(investmentAssetSchema.parse({ name: 'سهم غير مدرج في القائمة', symbol: '' }).symbol).toBeNull();
    expect(investmentAssetSchema.safeParse({ name: 'x', symbol: 'كوم' }).success).toBe(false);
    expect(investmentAssetSchema.safeParse({ name: 'x', priceSource: 'provider' }).success).toBe(false);
  });
});
