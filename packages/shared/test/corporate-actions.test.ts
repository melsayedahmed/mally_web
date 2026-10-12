/** Corporate actions in the engine (illustrative numbers, not official EGX data). */
import { describe, expect, it } from 'vitest';
import {
  type CorporateEvent,
  type InvestmentTxInput,
  FinanceDecimal,
  corporateActionSchema,
  corporateActionState,
  entitlementDate,
  eventPriceFactor,
  holdingFigures,
  performanceSeries,
  priceAdjustment,
  replayInvestments,
  rightsEntitlement,
  transactionNet,
  treatFraction,
} from '../src';

let id = 0;
const tx = (type: InvestmentTxInput['type'], date: string, o: Partial<InvestmentTxInput> = {}): InvestmentTxInput => {
  const gross = o.grossAmount ?? '0.00';
  return { id: ++id, type, tradeDate: date, assetId: null, quantity: null, unitPrice: null, grossAmount: gross, fees: '0.00', taxes: '0.00', netAmount: transactionNet(type, gross, o.fees ?? '0.00', o.taxes ?? '0.00'), ...o };
};
const buy = (date: string, qty: string, price: string, assetId = 1, fees = '0.00') => tx('buy', date, { assetId, quantity: qty, unitPrice: price, grossAmount: new FinanceDecimal(qty).times(price).toFixed(2), fees });
const sell = (date: string, qty: string, price: string, assetId = 1) => tx('sell', date, { assetId, quantity: qty, unitPrice: price, grossAmount: new FinanceDecimal(qty).times(price).toFixed(2) });
const base = [tx('deposit', '2026-01-01', { grossAmount: '20000.00' }), buy('2026-01-02', '100', '50', 1, '10.00')];

describe('fractions', () => {
  it('rounded down, kept to 4 decimals', () => {
    expect(treatFraction(new FinanceDecimal('20.6'), 'round_down')).toMatchObject({ delivered: new FinanceDecimal(20), fraction: new FinanceDecimal('0.6') });
    expect(treatFraction(new FinanceDecimal('20.6'), 'cash_in_lieu').delivered.toFixed()).toBe('20');
    const kept = treatFraction(new FinanceDecimal(1).dividedBy(3), 'keep');
    expect(kept.delivered.toFixed()).toBe('0.3333');
    expect(kept.fraction.gt(0)).toBe(true);
  });
});

describe('engine events', () => {
  const ev = (e: Partial<CorporateEvent> & Pick<CorporateEvent, 'kind'>): CorporateEvent => ({ id: 1, date: '2026-03-01', assetId: 1, fraction: 'round_down', cashInLieu: '0.00', ...e }) as CorporateEvent;

  it('bonus: +20 for 100 at 1:5, cost unchanged, no cash or income', () => {
    const { state, violations } = replayInvestments(base, { events: [ev({ kind: 'bonus', eligible: '100', ratioNew: '1', ratioBase: '5' })] });
    expect(violations).toEqual([]);
    const h = state.holdings.get(1)!;
    expect(h.quantity.toFixed()).toBe('120');
    expect(h.costBasis.toString()).toBe('5010.00');
    expect(state.cash.toString()).toBe('14990.00');
    expect(state.realized.toString()).toBe('0.00');
    expect(state.dividends.toString()).toBe('0.00');
    expect(state.events.get(1)).toMatchObject({ delivered: '20', before: { quantity: '100' }, after: { quantity: '120', averageCost: '41.7500' } });
  });

  it('applies at the start of its date: a same-day sale may use the new shares; a later sale beyond the new quantity is a violation', () => {
    const e = ev({ kind: 'split', ratioFrom: '1', ratioTo: '2' });
    expect(replayInvestments([...base, sell('2026-03-01', '150', '30')], { events: [e] }).violations).toEqual([]);
    expect(replayInvestments([...base, sell('2026-03-01', '150', '30')]).violations[0]?.code).toBe('INSUFFICIENT_SHARES');
    const rev = ev({ kind: 'split', ratioFrom: '4', ratioTo: '1' });
    expect(replayInvestments([...base, sell('2026-03-02', '30', '200')], { events: [rev] }).violations[0]).toMatchObject({ code: 'INSUFFICIENT_SHARES', held: '25' });
  });

  it('split cost basis unchanged; reverse split with cash in lieu realizes the fraction', () => {
    const r = replayInvestments([tx('deposit', '2026-01-01', { grossAmount: '10000.00' }), buy('2026-01-02', '103', '50')], {
      events: [ev({ kind: 'split', ratioFrom: '5', ratioTo: '1', fraction: 'cash_in_lieu', cashInLieu: '160.00' })],
    }).state;
    const h = r.holdings.get(1)!;
    expect(h.quantity.toFixed()).toBe('20');
    expect(h.costBasis.toString()).toBe('5000.00');
    expect(r.cashInLieu.get(1)).toMatchObject({ fraction: '0.6', proceeds: '160.00', costOfSold: '150.00', realized: '10.00' });
    expect(r.realized.toString()).toBe('10.00');
  });

  it('spin-off: pending cost marks both holdings; a known allocation moves cost; nothing is invented', () => {
    const txs = [tx('deposit', '2026-01-01', { grossAmount: '10000.00' }), buy('2026-01-02', '100', '100')];
    const pending = replayInvestments(txs, { events: [ev({ kind: 'spinoff', targetAssetId: 2, eligible: '100', ratioNew: '1', ratioBase: '2', allocationPercent: null })] }).state;
    expect(pending.holdings.get(1)).toMatchObject({ costPending: true });
    expect(pending.holdings.get(2)!.quantity.toFixed()).toBe('50');
    expect(pending.holdings.get(2)!.costBasis.toString()).toBe('0.00');
    const f = holdingFigures(pending.holdings.get(2)!, { price: '40', date: '2026-03-02', source: 'manual', dataType: 'manual', provider: null, retrievedAt: null, stale: false, ageDays: 0 });
    expect(f).toMatchObject({ costPending: true, unrealized: null, totalReturn: null, marketValue: '2000.00' });
    const known = replayInvestments(txs, { events: [ev({ kind: 'spinoff', targetAssetId: 2, eligible: '100', ratioNew: '1', ratioBase: '2', allocationPercent: '25.0000' })] }).state;
    expect(known.holdings.get(1)!.costBasis.toString()).toBe('7500.00');
    expect(known.holdings.get(2)!.costBasis.toString()).toBe('2500.00');
    expect(known.holdings.get(2)!.costPending).toBe(false);
  });

  it('price factors: split 1→5 = 0.2, bonus 1:5 = 5/6; only actions between the price and the valuation date count', () => {
    const split = ev({ kind: 'split', ratioFrom: '1', ratioTo: '5' });
    const bonus = ev({ id: 2, kind: 'bonus', date: '2026-04-01', eligible: '500', ratioNew: '1', ratioBase: '5' });
    expect(eventPriceFactor(split)!.toFixed()).toBe('0.2');
    expect(eventPriceFactor(bonus)!.toDecimalPlaces(6).toFixed()).toBe('0.833333');
    expect(priceAdjustment([split, bonus], 1, '2026-02-01', '2026-03-15').toFixed()).toBe('0.2');
    expect(priceAdjustment([split, bonus], 1, '2026-03-01', '2026-03-15').toFixed()).toBe('1');
    expect(priceAdjustment([split, bonus], 2, '2026-02-01', '2026-05-01').toFixed()).toBe('1');
  });

  it('the value history has no artificial jump on a split day when prices were recorded before it', () => {
    const prices = new Map([[1, [{ price: '50', date: '2026-01-02', source: 'manual' as const, dataType: 'manual' as const, provider: null, retrievedAt: null }]]]);
    const s = performanceSeries('holdings', base, prices, [], '2026-03-05', 240, [ev({ kind: 'split', ratioFrom: '1', ratioTo: '5' })]);
    expect(s.map((p) => p.value)).toEqual(['20000.00', '19990.00', '19990.00']);
  });
});

describe('actions: validation, entitlement, state', () => {
  it('rights entitlement rounded down (or kept), entitlement date', () => {
    expect(rightsEntitlement('103', '1', '4', 'round_down')).toEqual({ exact: '25.75', entitled: '25', fraction: '0.75' });
    expect(rightsEntitlement('103', '1', '4', 'keep').entitled).toBe('25.75');
    expect(entitlementDate({ exDate: '2026-03-10', recordDate: '2026-03-11', effectiveDate: null })).toBe('2026-03-09');
    expect(entitlementDate({ exDate: null, recordDate: '2026-03-11', effectiveDate: null })).toBe('2026-03-11');
    expect(entitlementDate({ exDate: null, recordDate: null, effectiveDate: '2026-03-12' })).toBe('2026-03-11');
  });

  it('schema: explicit ratios and dates; cash only with cash in lieu; no cash-in-lieu valuation with a pending cost', () => {
    const ok = corporateActionSchema.safeParse({ actionType: 'split', assetId: 1, effectiveDate: '2026-03-01', ratioBase: '1', ratioNew: '5' });
    expect(ok.success).toBe(true);
    expect(corporateActionSchema.safeParse({ actionType: 'split', assetId: 1, effectiveDate: '2026-03-01', ratioBase: '0', ratioNew: '5' }).success).toBe(false);
    expect(corporateActionSchema.safeParse({ actionType: 'bonus', assetId: 1, effectiveDate: '2026-03-01', exDate: '2026-03-05', ratioNew: '1', ratioBase: '5', eligibleQuantity: '10' }).success).toBe(false);
    expect(corporateActionSchema.safeParse({ actionType: 'bonus', assetId: 1, effectiveDate: '2026-03-01', ratioNew: '1', ratioBase: '5', eligibleQuantity: '10', cashInLieu: '5' }).success).toBe(false);
    expect(corporateActionSchema.safeParse({ actionType: 'rights', assetId: 1, ratioNew: '1', ratioBase: '4', eligibleQuantity: '10', subscriptionPrice: '10', subscriptionStart: '2026-03-10', subscriptionEnd: '2026-03-01' }).success).toBe(false);
    expect(corporateActionSchema.safeParse({ actionType: 'rights', assetId: 1, ratioNew: '1', ratioBase: '4', eligibleQuantity: '10', subscriptionPrice: '10', fractionTreatment: 'cash_in_lieu' }).success).toBe(false);
    expect(corporateActionSchema.safeParse({ actionType: 'spinoff', assetId: 1, targetAssetId: 2, effectiveDate: '2026-03-01', ratioNew: '1', ratioBase: '2', eligibleQuantity: '10', fractionTreatment: 'cash_in_lieu', cashInLieu: '3' }).success).toBe(false);
    expect(corporateActionSchema.safeParse({ actionType: 'spinoff', assetId: 1, targetAssetId: 2, effectiveDate: '2026-03-01', ratioNew: '1', ratioBase: '2', eligibleQuantity: '10', allocationPercent: '100' }).success).toBe(false);
  });

  it('state per type and dates', () => {
    const r = { actionType: 'rights' as const, status: 'announced' as const, allocationPercent: null, exercisedQuantity: null, subscriptionEnd: '2026-03-10', eligibleQuantity: '100', ratioNew: '1', ratioBase: '4', fractionTreatment: 'round_down' as const };
    expect(corporateActionState(r, '2026-03-01')).toBe('available');
    expect(corporateActionState(r, '2026-03-11')).toBe('expired');
    expect(corporateActionState({ ...r, exercisedQuantity: '10' }, '2026-03-11')).toBe('partially_subscribed');
    expect(corporateActionState({ ...r, exercisedQuantity: '25' }, '2026-03-11')).toBe('subscribed');
    expect(corporateActionState({ ...r, status: 'cancelled' }, '2026-03-01')).toBe('cancelled');
    const s = { ...r, actionType: 'spinoff' as const, status: 'applied' as const };
    expect(corporateActionState(s, '2026-03-01')).toBe('cost_pending');
    expect(corporateActionState({ ...s, allocationPercent: '20.0000' }, '2026-03-01')).toBe('applied');
  });
});
