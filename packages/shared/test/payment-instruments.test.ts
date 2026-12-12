import { describe, expect, it } from 'vitest';
import {
  INSTRUMENT_KINDS,
  paymentFeeRule,
  quoteTransferFee,
  cardLastFour,
  INSTRUMENT_KIND_LABELS,
  expenseCreateSchema,
  expenseListQuerySchema,
  expenseUpdateSchema,
  incomeCreateSchema,
  incomeListQuerySchema,
  incomeUpdateSchema,
  instrumentCreateSchema,
  instrumentListQuerySchema,
  instrumentUpdateSchema,
  transferCreateSchema,
  transferListQuerySchema,
  transferUpdateSchema,
} from '../src';

describe('payment instrument validation (P1·S4)', () => {
  it('every kind has a label; InstaPay, cards and apps are instruments (a standalone e-wallet is a wallet)', () => {
    expect(INSTRUMENT_KINDS).toEqual(['debit_card', 'prepaid_card', 'instapay', 'banking_app', 'wallet_app', 'other']);
    for (const k of INSTRUMENT_KINDS) expect(INSTRUMENT_KIND_LABELS[k]).toBeTruthy();
  });

  it('creates with a wallet, a kind and a name; no balance field exists at all', () => {
    const parsed = instrumentCreateSchema.parse({ walletId: 3, kind: 'instapay', name: '  إنستاباي  الأهلي ' });
    // Its own fee rule starts off (0136): the wallet's rule applies to what is paid with it.
    expect(parsed).toMatchObject({ walletId: 3, kind: 'instapay', name: 'إنستاباي الأهلي', provider: null, lastFour: null, status: 'active', notes: null, transferFeeEnabled: false });
    expect(instrumentCreateSchema.safeParse({ walletId: 3, kind: 'instapay', name: 'x', openingBalance: '100' }).success).toBe(false);
    expect(instrumentCreateSchema.safeParse({ walletId: 3, kind: 'credit_card', name: 'x' }).success).toBe(false);
  });

  it('keeps only four digits: never a full number, CVV or PIN', () => {
    expect(instrumentCreateSchema.parse({ walletId: 1, kind: 'debit_card', name: 'x', lastFour: ' 1234 ' }).lastFour).toBe('1234');
    for (const lastFour of ['123', '12345', '4111111111111111', '12a4']) {
      expect(instrumentCreateSchema.safeParse({ walletId: 1, kind: 'debit_card', name: 'x', lastFour }).success, lastFour).toBe(false);
    }
    expect(instrumentCreateSchema.safeParse({ walletId: 1, kind: 'debit_card', name: 'x', cvv: '123' }).success).toBe(false);
  });

  it('a patch keeps what it omits and clears what it empties', () => {
    expect(instrumentUpdateSchema.parse({ name: 'جديد' })).toEqual({ name: 'جديد' });
    expect(instrumentUpdateSchema.parse({ lastFour: '' })).toEqual({ lastFour: null });
    expect(instrumentUpdateSchema.parse({ walletId: 9 })).toEqual({ walletId: 9 });
  });

  it('lists all by default, or one wallet and status', () => {
    expect(instrumentListQuerySchema.parse({})).toEqual({ status: 'all' });
    expect(instrumentListQuerySchema.parse({ walletId: '4', status: 'active' })).toEqual({ walletId: 4, status: 'active' });
  });
});

describe('records made with an instrument (P1·S5)', () => {
  const expense = { date: '2026-12-01', amount: '100', walletId: 1, categoryId: 2 };
  const income = { date: '2026-12-01', amount: '100', walletId: 1, incomeSourceId: 2 };
  const transfer = { date: '2026-12-01', amount: '100', fromWalletId: 1, toWalletId: 2 };

  it('is optional: a record without one parses exactly as before', () => {
    expect(expenseCreateSchema.parse(expense)).not.toHaveProperty('instrumentId');
    expect(incomeCreateSchema.parse(income)).not.toHaveProperty('instrumentId');
    const t = transferCreateSchema.parse(transfer);
    expect(t).not.toHaveProperty('fromInstrumentId');
    expect(t).not.toHaveProperty('toInstrumentId');
  });

  it('takes an id, or null for none; each side of a transfer on its own', () => {
    expect(expenseCreateSchema.parse({ ...expense, instrumentId: 7 }).instrumentId).toBe(7);
    expect(incomeCreateSchema.parse({ ...income, instrumentId: null }).instrumentId).toBeNull();
    expect(transferCreateSchema.parse({ ...transfer, fromInstrumentId: 3, toInstrumentId: null })).toMatchObject({ fromInstrumentId: 3, toInstrumentId: null });
    for (const bad of [0, -1, 'x', 1.5]) {
      expect(expenseCreateSchema.safeParse({ ...expense, instrumentId: bad }).success, String(bad)).toBe(false);
      expect(transferCreateSchema.safeParse({ ...transfer, toInstrumentId: bad }).success, String(bad)).toBe(false);
    }
  });

  it('an edit keeps it when omitted and removes it with null', () => {
    expect(expenseUpdateSchema.parse({ notes: 'x' })).not.toHaveProperty('instrumentId');
    expect(incomeUpdateSchema.parse({ instrumentId: null })).toEqual({ instrumentId: null });
    expect(transferUpdateSchema.parse({ toInstrumentId: 4 })).toEqual({ toInstrumentId: 4 });
  });

  it('lists filter by it (a transfer by either side)', () => {
    expect(expenseListQuerySchema.parse({ instrumentId: '5' }).instrumentId).toBe(5);
    expect(incomeListQuerySchema.parse({ instrumentId: '5' }).instrumentId).toBe(5);
    expect(transferListQuerySchema.parse({ instrumentId: '5' }).instrumentId).toBe(5);
    expect(expenseListQuerySchema.parse({})).not.toHaveProperty('instrumentId');
  });
});

describe('cardLastFour (a new bank account’s card: only the last 4 digits leave the form)', () => {
  it('reads the last 4 digits, or the whole number with spaces, dashes or Arabic digits', () => {
    expect(cardLastFour('')).toBe('');
    expect(cardLastFour('4821')).toBe('4821');
    expect(cardLastFour('4111 1111 1111 1234')).toBe('1234');
    expect(cardLastFour('5078-0300-1234-5678')).toBe('5678');
    expect(cardLastFour('٤٨٢١')).toBe('4821');
    for (const bad of ['482', '12345', '48a1', '1'.repeat(20)]) expect(cardLastFour(bad), bad).toBeNull();
  });
});

describe('a payment method’s own fee (0136)', () => {
  const off = { transferFeeEnabled: false, transferFeeMethod: null, transferFeeFixed: null, transferFeePercent: null, transferFeePerUnit: null, transferFeeUnitAmount: null, transferFeeUnitRounding: 'proportional', transferFeeMin: null, transferFeeMax: null, transferFeePayer: 'source' } as const;
  const instapay = { ...off, transferFeeEnabled: true, transferFeeMethod: 'percentage', transferFeePercent: '0.1', transferFeeMin: '0.50', transferFeeMax: '20.00' } as const;
  const wallet5 = { ...off, transferFeeEnabled: true, transferFeeMethod: 'fixed', transferFeeFixed: '5.00' } as const;

  it('turned on, it replaces the wallet’s rule; off or absent, the wallet’s rule applies', () => {
    expect(quoteTransferFee(paymentFeeRule(off, instapay), '2000').fee).toBe('2.00');
    expect(quoteTransferFee(paymentFeeRule(wallet5, instapay), '2000').fee).toBe('2.00');
    expect(quoteTransferFee(paymentFeeRule(wallet5, off), '2000').fee).toBe('5.00');
    expect(quoteTransferFee(paymentFeeRule(wallet5, null), '2000').fee).toBe('5.00');
    expect(quoteTransferFee(paymentFeeRule(off), '2000').fee).toBe('0.00');
  });

  it('an incomplete rule is refused when turned on', () => {
    expect(instrumentCreateSchema.safeParse({ walletId: 1, kind: 'instapay', name: 'x', transferFeeEnabled: true, transferFeeMethod: 'percentage' }).success).toBe(false);
    expect(instrumentCreateSchema.safeParse({ walletId: 1, kind: 'instapay', name: 'x', ...instapay }).success).toBe(true);
  });
});
