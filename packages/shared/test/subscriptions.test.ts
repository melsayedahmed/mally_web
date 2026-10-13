import { describe, expect, it } from 'vitest';
import { type InvestmentTxInput, replayInvestments } from '../src/investments/engine';
import {
  applicationFinancials,
  applicationState,
  offeringSchema,
  offeringState,
  quantityIssues,
  rightsPosition,
  subscriptionEntitlement,
} from '../src/investments/subscriptions';

let seq = 0;
const tx = (t: Partial<InvestmentTxInput> & Pick<InvestmentTxInput, 'type' | 'tradeDate' | 'netAmount'>): InvestmentTxInput => ({
  id: ++seq,
  assetId: null,
  quantity: null,
  unitPrice: null,
  grossAmount: t.netAmount,
  fees: '0.00',
  taxes: '0.00',
  ...t,
});

describe('engine: money held for a subscription', () => {
  it('a payment moves cash to held money; delivered shares and kept charges are paid from it; a refund returns it — value never jumps', () => {
    const txs = [
      tx({ type: 'deposit', tradeDate: '2026-01-01', netAmount: '20000.00' }),
      tx({ type: 'subscription_payment', tradeDate: '2026-01-05', netAmount: '10005.00', subscriptionId: 7 }),
    ];
    let { state, violations } = replayInvestments(txs);
    expect(violations).toEqual([]);
    expect(state.cash.toString()).toBe('9995.00');
    expect(state.subscriptionHeld.toString()).toBe('10005.00');
    expect(state.holdings.size).toBe(0);

    txs.push(
      tx({ type: 'buy', tradeDate: '2026-01-20', assetId: 1, quantity: '300', unitPrice: '10', grossAmount: '3000.00', fees: '3.00', netAmount: '3003.00', subscriptionId: 7 }),
      tx({ type: 'fee', tradeDate: '2026-01-21', netAmount: '2.00', subscriptionId: 7 }),
      tx({ type: 'subscription_refund', tradeDate: '2026-01-22', netAmount: '7000.00', subscriptionId: 7 }),
    );
    ({ state, violations } = replayInvestments(txs));
    expect(violations).toEqual([]);
    // The delivered purchase didn't touch cash: it came from the held money.
    expect(state.cash.toString()).toBe('16995.00');
    expect(state.subscriptionHeld.toString()).toBe('0.00');
    expect(state.holdings.get(1)!.costBasis.toString()).toBe('3003.00');
    expect(state.standaloneFees.toString()).toBe('2.00');
    // Identity (at cost): cash + held + cost basis − net invested = − stand-alone costs.
    expect(state.cash.plus(state.subscriptionHeld).plus(state.holdings.get(1)!.costBasis).minus(state.contributions).toString()).toBe('-2.00');
  });

  it('held money never goes below zero for an application (and is not shared between applications)', () => {
    const { violations } = replayInvestments([
      tx({ type: 'deposit', tradeDate: '2026-01-01', netAmount: '20000.00' }),
      tx({ type: 'subscription_payment', tradeDate: '2026-01-05', netAmount: '1000.00', subscriptionId: 1 }),
      tx({ type: 'subscription_payment', tradeDate: '2026-01-05', netAmount: '5000.00', subscriptionId: 2 }),
      tx({ type: 'buy', tradeDate: '2026-01-06', assetId: 1, quantity: '200', unitPrice: '10', grossAmount: '2000.00', netAmount: '2000.00', subscriptionId: 1 }),
    ]);
    expect(violations).toEqual([{ code: 'SUBSCRIPTION_FUNDS', date: '2026-01-06', subscriptionId: 1, held: '-1000.00' }]);
  });

  it('a rights sale is realized in full on the stock (rights carry no cost)', () => {
    const { state, violations } = replayInvestments([
      tx({ type: 'deposit', tradeDate: '2026-01-01', netAmount: '1000.00' }),
      tx({ type: 'rights_sale', tradeDate: '2026-01-02', assetId: 3, quantity: '3', unitPrice: '1.5', grossAmount: '4.50', fees: '0.50', netAmount: '4.00' }),
    ]);
    expect(violations).toEqual([]);
    expect(state.cash.toString()).toBe('1004.00');
    expect(state.realized.toString()).toBe('4.00');
    expect(state.holdings.get(3)!.quantity.toString()).toBe('0');
    expect([...state.rightsSales.values()]).toEqual([{ transactionId: expect.any(Number), assetId: 3, quantity: '3', proceeds: '4.00' }]);
  });
});

describe('rights entitlement', () => {
  const terms = { ratioNew: '1', ratioBase: '4', entitlementRounding: 'round_down' as const, quantityStep: null, minQuantity: null, offerPrice: '5' };
  it('held × ratio with the fraction rule, the quantity multiple and the minimum of the actual terms', () => {
    expect(subscriptionEntitlement('103', terms)).toMatchObject({ held: '103', exact: '25.75', entitled: '25', fraction: '0.75', maxAmount: '125.00', belowMinimum: false });
    expect(subscriptionEntitlement('103', { ...terms, entitlementRounding: 'keep' })).toMatchObject({ entitled: '25.75', fraction: '0', maxAmount: '128.75' });
    expect(subscriptionEntitlement('103', { ...terms, quantityStep: '10' })).toMatchObject({ entitled: '20', fraction: '5.75' });
    expect(subscriptionEntitlement('103', { ...terms, minQuantity: '30' })!.belowMinimum).toBe(true);
    // Unknown rounding: assumed round down, and said so.
    expect(subscriptionEntitlement('103', { ...terms, entitlementRounding: null })!.assumptions.join(' ')).toContain('افتراض');
    expect(subscriptionEntitlement('100', { ...terms, ratioNew: null, ratioBase: null })).toBeNull();
  });

  it('position: entitled + adjustments − exercised − sold − expired; voided movements ignored', () => {
    const p = rightsPosition(
      '25',
      '5.0000',
      [
        { kind: 'exercise', quantity: '10', voidedAt: null, net: null, applicationCost: '50.00' },
        { kind: 'exercise', quantity: '4', voidedAt: null, net: null },
        { kind: 'sale', quantity: '3', voidedAt: null, net: '4.00' },
        { kind: 'sale', quantity: '5', voidedAt: '2026-01-01T00:00:00Z', net: null },
        { kind: 'adjustment', quantity: '2', voidedAt: null, net: null },
        { kind: 'expiry', quantity: '1', voidedAt: null, net: null },
      ],
      { quantity: '5', net: '25.00' },
    );
    expect(p).toMatchObject({ entitled: '25', adjustments: '2', exercised: '19', sold: '3', expired: '1', remaining: '4', estimatedCost: '135.00', actualCost: '75.00', pendingExercise: '4', saleProceeds: '4.00' });
  });
});

describe('applications', () => {
  const app = { grossAmount: '10000.00', expectedFees: '5.00', requestedQuantity: '1000', status: 'submitted' as const, allocationFinalOn: null };
  const pay = (amount: string) => ({ type: 'subscription_payment' as const, netAmount: amount, quantity: null, reversedAt: null });

  it('limits: minimum, maximum, multiple, minimum amount', () => {
    const limits = { minQuantity: '100', maxQuantity: '5000', quantityStep: '100', minAmount: '2000.00' };
    expect(quantityIssues(limits, '1000', '10')).toEqual([]);
    expect(quantityIssues(limits, '150', '10').map((i) => i.message)).toEqual(['الكمية من مضاعفات 100 سهم', 'الحد الأدنى لقيمة الاكتتاب 2000.00 ج.م']);
    expect(quantityIssues(limits, '6000', '10')[0]!.message).toContain('5000');
  });

  it('partial allocation: the refund due is what was paid minus the actual cost — not the unallocated quantity × price', () => {
    const alloc = { quantity: '300', grossAmount: '3000.00', fees: '3.00', taxes: '0.00', transactionId: null, linkedExisting: false, voidedAt: null };
    let f = applicationFinancials(app, [pay('10005.00')], [alloc]);
    expect(f).toMatchObject({ paymentStatus: 'paid', allocationStatus: 'in_progress', expectedRefund: null, held: '10005.00' });
    f = applicationFinancials({ ...app, allocationFinalOn: '2026-01-10' }, [pay('10005.00')], [alloc]);
    expect(f).toMatchObject({ allocationStatus: 'partial', unallocatedQuantity: '700', expectedRefund: '7002.00', refundStatus: 'pending', undeliveredCost: '3003.00' });
    expect(applicationState('submitted', f, 'awaiting_allocation')).toBe('partially_allocated');
    // Reversed payments don't count.
    expect(applicationFinancials(app, [{ ...pay('10005.00'), reversedAt: '2026-01-02' }], []).paymentStatus).toBe('unpaid');
  });

  it('zero allocation and closed applications: everything held is due back; a shortfall is shown, never hidden', () => {
    const zero = applicationFinancials({ ...app, allocationFinalOn: '2026-01-10' }, [pay('5000.00')], []);
    expect(zero).toMatchObject({ allocationStatus: 'none', expectedRefund: '5000.00', unallocatedQuantity: '1000' });
    expect(applicationState('submitted', zero, 'allocation_announced')).toBe('zero_allocated');
    const rejected = applicationFinancials({ ...app, status: 'rejected' }, [pay('1000.00')], []);
    expect(rejected).toMatchObject({ expectedRefund: '1000.00', refundStatus: 'pending' });
    const short = applicationFinancials({ ...app, allocationFinalOn: '2026-01-10' }, [pay('1000.00')], [{ quantity: '300', grossAmount: '3000.00', fees: '0.00', taxes: '0.00', transactionId: null, linkedExisting: false, voidedAt: null }]);
    expect(short).toMatchObject({ expectedRefund: '0.00', shortfall: '2000.00' });
  });
});

describe('offerings', () => {
  it('state from the phase and the dates', () => {
    const base = { phase: 'scheduled' as const, subscriptionStart: '2026-02-01', subscriptionEnd: '2026-02-10' };
    expect(offeringState(base, '2026-01-31')).toBe('upcoming');
    expect(offeringState(base, '2026-02-01')).toBe('open');
    expect(offeringState(base, '2026-02-11')).toBe('awaiting_allocation');
    expect(offeringState({ ...base, subscriptionStart: null, subscriptionEnd: null }, '2026-02-11')).toBe('unscheduled');
    expect(offeringState({ ...base, phase: 'allocation_announced' }, '2026-02-11')).toBe('allocation_announced');
    expect(offeringState({ ...base, phase: 'cancelled' }, '2026-02-05')).toBe('cancelled');
  });

  it('terms: ordered dates and limits; rights terms only on rights issues', () => {
    expect(offeringSchema.safeParse({ offeringType: 'ipo', companyName: 'x', subscriptionStart: '2026-02-10', subscriptionEnd: '2026-02-01' }).success).toBe(false);
    expect(offeringSchema.safeParse({ offeringType: 'ipo', companyName: 'x', minQuantity: '100', maxQuantity: '50' }).success).toBe(false);
    const ipo = offeringSchema.parse({ offeringType: 'ipo', companyName: 'x', ratioNew: '1', ratioBase: '4', rightsTradable: true });
    expect(ipo).toMatchObject({ ratioNew: null, ratioBase: null, rightsTradable: null, verification: 'unverified' });
    expect(offeringSchema.safeParse({ offeringType: 'rights', companyName: 'x', ratioNew: '1' }).success).toBe(false);
    expect(offeringSchema.safeParse({ offeringType: 'ipo', companyName: 'x', prospectusUrl: 'javascript:alert(1)' }).success).toBe(false);
  });
});
