/**
 * Zakat: everything else in the account chosen by checkbox — wallets one by one, stocks, silver, money lent, assets by
 * category — and debts chosen to be deducted. Valued today only; nothing is chosen until the user ticks it; choosing
 * never changes a record. Illustrative numbers.
 */
import { addDays, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let bank: number;
let cash: number;
beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '300000.00', '2024-01-01');
  cash = await createWallet(ctx, 'الكاش', '20000.00', '2024-01-01');
});
afterEach(() => ctx.close());

const ok = async <T = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<T> => {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body?.data as T;
};
const preview = (qs = '') => ok<any>(ctx.get(`/api/zakat/preview${qs}`));
const choose = (extra: Record<string, unknown>) => ok<any>(ctx.put('/api/zakat/settings', { extra: { parts: [], excludedWallets: [], assetCategories: [], ...extra } }));

describe('zakat: everything else, chosen by checkbox', () => {
  beforeEach(async () => {
    // A 21K price today so the nisab (85 g × 4000 = 340,000) is known; a completed hawl.
    await ok(ctx.put('/api/gold/prices', { date: today(), karat: 21, buyPricePerGram: '4000', sellPricePerGram: '4000' }));
    await ok(ctx.put('/api/zakat/settings', { hawlStartDate: addDays(today(), -400) }));
  });

  it('lists every wallet with its balance, none chosen by default: the calculation is as before', async () => {
    const r = await preview();
    expect(r.others).toMatchObject({ available: true, included: false, base: '0.00', amount: '0.00' });
    expect(r.others.items).toEqual(
      expect.arrayContaining([
        { key: `wallets:${bank}`, part: 'wallets', label: 'البنك', amount: '300000.00', kind: 'asset', included: false },
        { key: `wallets:${cash}`, part: 'wallets', label: 'الكاش', amount: '20000.00', kind: 'asset', included: false },
      ]),
    );
    expect(r.estimatedZakat).toBe('0.00');
    expect(r.engineVersion).toBe(2);
  });

  it('chosen wallets count at the rate and against the nisab; one wallet can be left out', async () => {
    await choose({ parts: ['wallets'] });
    let r = await preview();
    expect(r.others).toMatchObject({ included: true, base: '320000.00', nisab: 'not_met', due: 'no' });
    expect(r.estimatedZakat).toBe('0.00');

    await createWallet(ctx, 'محفظة', '40000.00', '2024-01-01');
    r = await preview();
    expect(r.others).toMatchObject({ base: '360000.00', amount: '9000.00', nisab: 'met', hawl: 'completed', due: 'yes' });
    expect(r.combinedBase).toBe('360000.00');
    expect(r.estimatedZakat).toBe('9000.00');

    await choose({ parts: ['wallets'], excludedWallets: [cash] });
    r = await preview();
    expect(r.others.base).toBe('340000.00');
    expect(r.others.items.find((i: any) => i.key === `wallets:${cash}`).included).toBe(false);
  });

  it('chosen debts are deducted from the chosen holdings; what is left over is disclosed, never taken from gold', async () => {
    await ok(ctx.post('/api/debts', { date: today(), lenderName: 'خالد', principal: '50000', walletId: bank }), 201);
    await choose({ parts: ['wallets', 'debts'] });
    const r = await preview();
    // The borrowed 50,000 went into the bank: 370,000 held − 50,000 owed.
    expect(r.others.totals).toMatchObject({ assets: '370000.00', deductions: '50000.00', undeducted: '0.00' });
    expect(r.others.base).toBe('320000.00');
    expect(r.conditions.find((c: any) => c.key === 'debts_and_needs').detail).toContain('اتخصمت');

    await choose({ parts: ['debts'] });
    const only = await preview();
    expect(only.others).toMatchObject({ included: true, base: '0.00' });
    expect(only.others.totals.undeducted).toBe('50000.00');
    expect(only.warnings.join(' ')).toContain('الديون المختارة أكبر');
  });

  it('another date: these values are known for today only, so nothing else is counted', async () => {
    await choose({ parts: ['wallets'] });
    const r = await preview(`?date=${addDays(today(), -1)}`);
    expect(r.others).toMatchObject({ available: false, included: false, base: '0.00', items: [] });
    expect(r.warnings.join(' ')).toContain('بقيمتها النهارده بس');
  });

  it('the choice is a rule: changing it withdraws the review; unknown parts are refused; no record changes', async () => {
    await ok(ctx.put('/api/zakat/settings', { rulesReviewed: true }));
    const before = (await ctx.get('/api/wallets')).body.data.map((w: any) => w.balance.balance);
    const s = await choose({ parts: ['wallets', 'wallets', 'silver'], excludedWallets: [cash, cash] });
    expect(s.extra).toEqual({ parts: ['wallets', 'silver'], excludedWallets: [cash], assetCategories: [] });
    expect(s.rulesReviewedAt).toBeNull();
    expect((await ctx.put('/api/zakat/settings', { extra: { parts: ['gold'], excludedWallets: [], assetCategories: [] } })).status).toBe(400);
    const saved = await ok<any>(ctx.post('/api/zakat/calculations', { label: 'اختبار' }), 201);
    expect(saved.result.others.base).toBe('300000.00');
    expect((await ctx.get('/api/wallets')).body.data.map((w: any) => w.balance.balance)).toEqual(before);
  });
});
