/**
 * The opening-balance rule (P1·S3): only a credit card's ledger — a wallet linked to a credit card record, never
 * decided by its type — may start below zero. A new wallet never starts below zero, whatever its type (a credit card
 * is added from the cards page, which makes its own ledger). A wallet kept from before the rule with a negative
 * opening balance (type "card", no credit card) keeps that value exactly: its other fields may change, its opening
 * balance may become zero or more, never another negative value, and while negative its type stays "card".
 * No stored balance or transaction is ever rewritten by the rule.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, idOf, insertLegacyCardWallet } from './helpers';

let ctx: TestContext;
const NEGATIVE = 'الرصيد الافتتاحي لا يمكن أن يكون سالباً إلا لبطاقات الائتمان';
const TYPE_CHANGE = 'لا يمكن تغيير نوع محفظة رصيدها الافتتاحي سالب — اجعل الرصيد الافتتاحي صفراً أو أكثر أولاً';

beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(async () => ctx.close());

async function ok<R = any>(p: Promise<{ status: number; body: any }>): Promise<R> {
  const res = await p;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data as R;
}
const wallet = async (id: number) => (await ok<{ id: number; type: string; openingBalance: string; isCreditCard: boolean }[]>(ctx.get('/api/wallets?status=all'))).find((w) => w.id === id)!;

describe('a new wallet', () => {
  it('never starts below zero, whatever its type — «بطاقة» included', async () => {
    for (const type of ['cash', 'bank', 'e_wallet', 'card', 'other']) {
      const res = await ctx.post('/api/wallets', { name: `محفظة ${type}`, type, openingBalance: '-10', openingDate: '2026-01-01' });
      expect(res.status, type).toBe(400);
      expect(res.body.error.fields.openingBalance, type).toBe(NEGATIVE);
    }
  });

  it('starts at zero or more, «بطاقة» included (the API keeps accepting the type)', async () => {
    const zero = await ok<{ id: number }>(ctx.post('/api/wallets', { name: 'صفر', type: 'cash', openingBalance: '0', openingDate: '2026-01-01' }));
    const card = await ok<{ id: number }>(ctx.post('/api/wallets', { name: 'بطاقة مسبقة الدفع', type: 'card', openingBalance: '250', openingDate: '2026-01-01' }));
    expect(await wallet(zero.id)).toMatchObject({ openingBalance: '0.00', isCreditCard: false });
    expect(await wallet(card.id)).toMatchObject({ type: 'card', openingBalance: '250.00', isCreditCard: false });
  });
});

describe('a credit card’s ledger', () => {
  it('starts below zero (what is owed) and may be edited to another negative value', async () => {
    const card = await ok<{ id: number; walletId: number }>(
      ctx.post('/api/credit-cards', { name: 'فيزا', creditLimit: '10000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2026-01-01', initialBalance: '700' }),
    );
    expect(await wallet(card.walletId)).toMatchObject({ type: 'card', openingBalance: '-700.00', isCreditCard: true });
    await ok(ctx.patch(`/api/wallets/${card.walletId}`, { openingBalance: '-900' }));
    expect(await wallet(card.walletId)).toMatchObject({ openingBalance: '-900.00' });
    expect(await balanceOf(ctx, card.walletId)).toBe('-900.00');
  });
});

describe('a wallet kept from before the rule (type «بطاقة», no credit card, negative opening balance)', () => {
  let legacy: number;
  beforeEach(async () => {
    legacy = await insertLegacyCardWallet(ctx, 'بطاقة قديمة', '-20.00');
    const salary = await idOf(ctx, 'income_sources', 'مرتب');
    await ok(ctx.post('/api/income', { date: '2026-01-02', amount: '200.00', walletId: legacy, incomeSourceId: salary }));
  });

  it('keeps its own negative opening balance while its other fields change; the balance is untouched', async () => {
    await ok(ctx.patch(`/api/wallets/${legacy}`, { name: 'بطاقة قديمة 2', color: '#7c3aed', notes: 'ملاحظة' }));
    // A full form sends the same value back (any spelling of it): still the same, still allowed.
    await ok(ctx.patch(`/api/wallets/${legacy}`, { type: 'card', openingBalance: '-20' }));
    expect(await wallet(legacy)).toMatchObject({ type: 'card', openingBalance: '-20.00', isCreditCard: false });
    expect(await balanceOf(ctx, legacy)).toBe('180.00');
  });

  it('refuses another negative value', async () => {
    const res = await ctx.patch(`/api/wallets/${legacy}`, { openingBalance: '-30' });
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(res.body.error.message).toBe(NEGATIVE);
    expect(await wallet(legacy)).toMatchObject({ openingBalance: '-20.00' });
  });

  it('refuses another type while it is negative, with a clear message (never a database error)', async () => {
    const res = await ctx.patch(`/api/wallets/${legacy}`, { type: 'cash' });
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(res.body.error.message).toBe(TYPE_CHANGE);
    expect(await wallet(legacy)).toMatchObject({ type: 'card', openingBalance: '-20.00' });
  });

  it('may become zero or more — after which it is an ordinary wallet for good (never negative again)', async () => {
    await ok(ctx.patch(`/api/wallets/${legacy}`, { openingBalance: '0' }));
    expect(await balanceOf(ctx, legacy)).toBe('200.00');
    const back = await ctx.patch(`/api/wallets/${legacy}`, { openingBalance: '-20' });
    expect(back.status).toBe(422);
    expect(back.body.error.message).toBe(NEGATIVE);
    // Zero or more, its type may change like any wallet's.
    await ok(ctx.patch(`/api/wallets/${legacy}`, { type: 'e_wallet' }));
    expect(await wallet(legacy)).toMatchObject({ type: 'e_wallet', openingBalance: '0.00' });
  });
});
