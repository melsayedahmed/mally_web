/**
 * Assets & properties: every category and its optional fields, the valuation
 * rule (ownership share, total market value, cost and gain), the valuation
 * history, selling and archiving, net worth (counted once, beside gold and the
 * other investments, never twice), and that no wallet or transaction ever
 * changes. Another account can reach none of it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { today } from '@pfm/shared';
import { type TestContext, balanceOf, count, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const TODAY = today();
const TOMORROW = new Date(Date.parse(TODAY) + 86_400_000).toISOString().slice(0, 10);
const create = async (body: Record<string, unknown>) => {
  const res = await ctx.post('/api/assets', body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
};
const apartment = (extra: Record<string, unknown> = {}) =>
  create({ category: 'real_estate', subtype: 'apartment', name: 'شقة المعادي', purchaseDate: '2020-03-01', purchasePrice: '1000000', currentValue: '3000000', ownershipPercent: '50', details: { location: 'المعادي', area: '120', areaUnit: 'sqm' }, ...extra });
const overview = async () => (await ctx.get('/api/assets')).body.data;
const report = async () => (await ctx.get(`/api/reports/monthly?year=${TODAY.slice(0, 4)}&month=${Number(TODAY.slice(5, 7))}`)).body.data;
/** Everything adding or valuing an asset must leave as it was. */
const ledger = async (walletIds: number[]) => ({
  incomes: await count(ctx, 'income_transactions'),
  expenses: await count(ctx, 'expense_transactions'),
  transfers: await count(ctx, 'wallet_transfers'),
  gold: await count(ctx, 'gold_transactions'),
  balances: await Promise.all(walletIds.map((w) => balanceOf(ctx, w))),
});

describe('registering assets', () => {
  it('every category and kind, with only the fields that make sense for it; the kind’s own fields are kept', async () => {
    const kinds: [string, string, Record<string, unknown>][] = [
      ['real_estate', 'apartment', { location: 'التجمع', area: '150.5', areaUnit: 'sqm' }],
      ['real_estate', 'land', { area: '2', areaUnit: 'qirat' }],
      ['real_estate', 'other_real_estate', {}],
      ['vehicle', 'car', { make: 'تويوتا', model: 'كورولا', year: 2021, mileage: 45000 }],
      ['vehicle', 'other_vehicle', {}],
      ['business', 'commercial_project', { businessType: 'مطعم' }],
      ['business', 'business_share', {}],
      ['other', 'artwork', { acquisition: 'معرض القاهرة' }],
      ['other', 'watch', { brand: 'Omega', model: 'Seamaster', serialNumber: 'X1' }],
      ['other', 'equipment', {}],
      ['other', 'other_valuable', {}],
    ];
    for (const [category, subtype, details] of kinds) {
      const a = (await create({ category, subtype, name: `${subtype} أصل`, currentValue: '1000', details: { ...details, notAField: 'x' } })).asset;
      expect(a).toMatchObject({ category, subtype, status: 'owned', ownershipPercent: '100.00', valueBasis: category === 'business' ? 'share' : 'whole', includeInNetWorth: true, purchasePrice: null });
      for (const [k, v] of Object.entries(details)) expect(a.details[k], `${subtype}.${k}`).toEqual(v);
      expect(a.details.notAField).toBeUndefined();
    }
    expect((await overview()).assets).toHaveLength(11);
  });

  it('refuses what can’t be: negative values, ownership outside (0, 100], unknown kinds, bad details, future dates, rent on a car', async () => {
    const base = { category: 'vehicle', subtype: 'car', name: 'سيارة', currentValue: '100' };
    const bad: [Record<string, unknown>, string][] = [
      [{ currentValue: '-1' }, 'currentValue'],
      [{ purchasePrice: '-5' }, 'purchasePrice'],
      [{ ownershipPercent: '0' }, 'ownershipPercent'],
      [{ ownershipPercent: '100.5' }, 'ownershipPercent'],
      [{ subtype: 'apartment' }, 'subtype'],
      [{ category: 'gold', subtype: 'bar' }, 'category'],
      [{ details: { year: 1800 } }, 'details.year'],
      [{ name: '   ' }, 'name'],
      [{ incomeSourceId: 1 }, 'incomeSourceId'],
    ];
    for (const [patch, field] of bad) {
      const res = await ctx.post('/api/assets', { ...base, ...patch });
      expect(res.status, JSON.stringify(patch)).toBe(400);
      expect(Object.keys(res.body.error.fields ?? {}), JSON.stringify(res.body)).toContain(field);
    }
    const future = await ctx.post('/api/assets', { ...base, purchaseDate: TOMORROW });
    expect(future.status).toBe(422);
    expect(await count(ctx, 'assets')).toBe(0);
  });
});

describe('valuation', () => {
  it('whole value × ownership share; share entered as is; cost and gain on the same basis; no price, no gain', async () => {
    const flat = (await apartment()).asset;
    expect(flat).toMatchObject({ currentValue: '3000000.00', attributableValue: '1500000.00', totalMarketValue: '3000000.00', attributableCost: '500000.00', unrealizedGain: '1000000.00', unrealizedGainPercent: '200.00' });
    const share = (await create({ category: 'business', subtype: 'business_share', name: 'حصة في مصنع', currentValue: '250000', ownershipPercent: '25', purchasePrice: '300000' })).asset;
    expect(share).toMatchObject({ valueBasis: 'share', attributableValue: '250000.00', totalMarketValue: '1000000.00', attributableCost: '300000.00', unrealizedGain: '-50000.00', unrealizedGainPercent: '-16.67' });
    const gift = (await create({ category: 'other', subtype: 'artwork', name: 'لوحة هدية', currentValue: '8000' })).asset;
    expect(gift).toMatchObject({ attributableCost: null, unrealizedGain: null, unrealizedGainPercent: null });
  });

  it('a new estimate goes into the history (date, previous, new); a back-dated one takes its place; the current value is the latest; nothing financial moves', async () => {
    const bank = await createWallet(ctx, 'البنك', '50000.00');
    await ctx.post('/api/expenses', { date: TODAY, amount: '100', walletId: bank, categoryId: (await ctx.get('/api/categories')).body.data[0].id });
    const before = await ledger([bank]);
    const car = (await create({ category: 'vehicle', subtype: 'car', name: 'السيارة', purchasePrice: '400000', currentValue: '400000', valuedOn: '2024-01-10' })).asset;
    const revalue = (value: string, valuedOn: string, note?: string) => ctx.post(`/api/assets/${car.id}/valuations`, { value, valuedOn, note });
    expect((await revalue('350000', '2025-01-10', 'تقدير معرض')).status).toBe(200);
    const late = (await revalue('320000', '2025-06-01')).body.data;
    expect(late.asset.currentValue).toBe('320000.00');
    // Back-dated: between the two, its previous value is the one before it; the current value stays the latest.
    const back = (await revalue('360000', '2024-09-01')).body.data;
    expect(back.asset.currentValue).toBe('320000.00');
    expect(back.valuations.map((v: { valuedOn: string; previousValue: string | null; newValue: string }) => [v.valuedOn, v.previousValue, v.newValue])).toEqual([
      ['2025-06-01', '350000.00', '320000.00'],
      ['2025-01-10', '400000.00', '350000.00'],
      ['2024-09-01', '400000.00', '360000.00'],
      ['2024-01-10', null, '400000.00'],
    ]);
    expect(back.asset.unrealizedGain).toBe('-80000.00');
    expect((await revalue('-1', TODAY)).status).toBe(400);
    expect((await revalue('1', TOMORROW)).status).toBe(422);
    expect(await ledger([bank])).toEqual(before);
  });

});

describe('the value over the last five years', () => {
  const Y = Number(TODAY.slice(0, 4));
  const yearsOf = async () => (await overview()).summary.history as { year: number; asOf: string; value: string | null; valued: number; missing: number }[];
  const revalue = (id: number, value: string, valuedOn: string) => ctx.post(`/api/assets/${id}/valuations`, { value, valuedOn });

  it('five calendar years, oldest first, the last one up to today (2022–2026 in 2026)', async () => {
    await create({ category: 'other', subtype: 'watch', name: 'ساعة', currentValue: '1000' });
    const years = await yearsOf();
    expect(years.map((y) => y.year)).toEqual([Y - 4, Y - 3, Y - 2, Y - 1, Y]);
    if (Y === 2026) expect(years.map((y) => y.year)).toEqual([2022, 2023, 2024, 2025, 2026]);
    expect(years.map((y) => y.asOf)).toEqual([`${Y - 4}-12-31`, `${Y - 3}-12-31`, `${Y - 2}-12-31`, `${Y - 1}-12-31`, TODAY]);
  });

  it('only estimates recorded by then: today’s value is never carried back; a year with none is "no data", not zero', async () => {
    // Bought long ago, first valued today: the earlier years are unknown.
    await create({ category: 'other', subtype: 'artwork', name: 'لوحة', purchaseDate: `${Y - 10}-01-01`, currentValue: '80000' });
    const years = await yearsOf();
    expect(years.slice(0, 4).map((y) => [y.value, y.valued, y.missing])).toEqual(Array(4).fill([null, 0, 1]));
    expect(years[4]).toMatchObject({ value: '80000.00', valued: 1, missing: 0 });
  });

  it('a back-dated estimate fills its year and the years after it, at the ownership share; a year before it stays unknown', async () => {
    // Half a flat (whole value recorded): 3,000,000 now; 2,400,000 recorded for mid-(Y−3).
    const flat = (await apartment({ purchaseDate: `${Y - 6}-03-01` })).asset;
    expect((await revalue(flat.id, '2400000', `${Y - 3}-06-30`)).status).toBe(200);
    const years = await yearsOf();
    expect(years.map((y) => y.value)).toEqual([null, '1200000.00', '1200000.00', '1200000.00', '1500000.00']);
    // A share recorded as the share (business): counted as entered, never multiplied again.
    await create({ category: 'business', subtype: 'business_share', name: 'حصة', purchaseDate: `${Y - 1}-02-01`, currentValue: '250000', ownershipPercent: '25', valuedOn: `${Y - 1}-02-01` });
    expect((await yearsOf()).slice(3).map((y) => y.value)).toEqual(['1450000.00', '1750000.00']);
  });

  it('not held is not missing: bought after a year ended, or sold by then, it simply isn’t in that year; partly valued years say so', async () => {
    const car = (await create({ category: 'vehicle', subtype: 'car', name: 'سيارة', purchaseDate: `${Y - 2}-03-01`, currentValue: '400000', valuedOn: `${Y - 2}-03-01` })).asset;
    // Held since long ago, without any estimate before today.
    await create({ category: 'other', subtype: 'equipment', name: 'معدات', purchaseDate: `${Y - 9}-01-01`, currentValue: '20000' });
    let years = await yearsOf();
    expect(years[0]).toMatchObject({ value: null, valued: 0, missing: 1 }); // only the equipment could have been held: unknown
    expect(years[2]).toMatchObject({ value: '400000.00', valued: 1, missing: 1 }); // the car, the equipment not valued yet: partial
    expect(years[4]).toMatchObject({ value: '420000.00', valued: 2, missing: 0 });
    // Sold last year: in the years before, not after.
    expect((await ctx.post(`/api/assets/${car.id}/sell`, { soldOn: `${Y - 1}-06-01`, salePrice: '380000' })).status).toBe(200);
    years = await yearsOf();
    expect(years[2]).toMatchObject({ value: '400000.00', valued: 1 });
    expect(years[3]).toMatchObject({ value: null, valued: 0, missing: 1 });
    expect(years[4]).toMatchObject({ value: '20000.00', valued: 1, missing: 0 });
  });

  it('nothing counted twice or counted at all when it shouldn’t be: left-out and archived assets, gold and investments stay out', async () => {
    const bank = await createWallet(ctx, 'البنك', '100000', '2020-01-01');
    expect((await ctx.post('/api/gold', { date: `${Y - 1}-01-05`, weightGrams: '10', purchasePrice: '40000', walletId: bank })).status).toBe(201);
    await create({ category: 'other', subtype: 'watch', name: 'ساعة', currentValue: '10000', valuedOn: `${Y - 2}-05-01` });
    await create({ category: 'other', subtype: 'artwork', name: 'لوحة مستبعدة', currentValue: '99999', valuedOn: `${Y - 2}-05-01`, includeInNetWorth: false });
    const archived = (await create({ category: 'other', subtype: 'equipment', name: 'مؤرشف', currentValue: '55555', valuedOn: `${Y - 2}-05-01` })).asset;
    expect((await ctx.put(`/api/assets/${archived.id}/status`, { status: 'archived' })).status).toBe(200);
    const years = await yearsOf();
    expect(years.slice(2).map((y) => y.value)).toEqual(['10000.00', '10000.00', '10000.00']);
    // The current year matches what net worth counts for assets.
    expect(years[4]!.value).toBe((await report()).money.assetsValue);
  });

  it('no assets: every year is zero with nothing missing', async () => {
    expect((await yearsOf()).map((y) => [y.value, y.missing])).toEqual(Array(5).fill(['0.00', 0]));
  });
});

describe('net worth', () => {
  it('owned assets count once, as the user’s share, beside wallets and gold (each counted once); left-out, sold and archived ones don’t', async () => {
    const bank = await createWallet(ctx, 'البنك', '200000.00', '2025-01-01');
    expect((await ctx.post('/api/gold', { date: '2026-01-05', weightGrams: '10', purchasePrice: '40000', walletId: bank })).status).toBe(201);
    const r0 = await report();
    const before = await ledger([bank]);

    const flat = (await apartment()).asset; // 1,500,000 share
    const car = (await create({ category: 'vehicle', subtype: 'car', name: 'السيارة', currentValue: '300000' })).asset;
    // Already counted elsewhere: left out on purpose.
    await create({ category: 'business', subtype: 'commercial_project', name: 'المحل', currentValue: '90000', includeInNetWorth: false });
    const r1 = await report();
    expect(r1.money.assetsValue).toBe('1800000.00');
    expect(r1.money.investmentValue).toBe(r0.money.investmentValue); // gold etc. unchanged, assets not inside it
    expect(r1.money.goldValue).toBe(r0.money.goldValue);
    expect(r1.money.totalWalletBalance).toBe(r0.money.totalWalletBalance);
    expect(Number(r1.money.netFinancialPosition) - Number(r0.money.netFinancialPosition)).toBe(1800000);
    const dash = (await ctx.get(`/api/dashboard/overview?year=${TODAY.slice(0, 4)}&month=${Number(TODAY.slice(5, 7))}`)).body.data;
    expect(dash.assets).toMatchObject({ count: 2, excludedCount: 1, attributableValue: '1800000.00', totalMarketValue: '3300000.00' });
    expect(dash.assets.byCategory).toEqual([
      { category: 'real_estate', count: 1, attributableValue: '1500000.00' },
      { category: 'vehicle', count: 1, attributableValue: '300000.00' },
      { category: 'business', count: 0, attributableValue: '0.00' },
      { category: 'other', count: 0, attributableValue: '0.00' },
      { category: 'time_share', count: 0, attributableValue: '0.00' },
    ]);

    // Sold: out of holdings and net worth, history kept, the realized result shown; no transaction created.
    const sold = (await ctx.post(`/api/assets/${car.id}/sell`, { soldOn: TODAY, salePrice: '310000' })).body.data;
    expect(sold.asset).toMatchObject({ status: 'sold', soldOn: TODAY, salePrice: '310000.00', unrealizedGain: null });
    expect(sold.valuations).toHaveLength(1);
    expect((await ctx.post(`/api/assets/${car.id}/valuations`, { value: '1', valuedOn: TODAY })).status).toBe(422);
    // Archived: same.
    expect((await ctx.put(`/api/assets/${flat.id}/status`, { status: 'archived' })).status).toBe(200);
    const r2 = await report();
    expect(r2.money.assetsValue).toBe('0.00');
    expect(r2.money.netFinancialPosition).toBe(r0.money.netFinancialPosition);
    expect(await ledger([bank])).toEqual(before);

    // Both undone: counted again.
    await ctx.del(`/api/assets/${car.id}/sell`);
    await ctx.put(`/api/assets/${flat.id}/status`, { status: 'owned' });
    expect((await report()).money.assetsValue).toBe('1800000.00');
    expect(await ledger([bank])).toEqual(before);
  });

  it('the export’s financial position and the assets sheet agree with the app', async () => {
    await apartment();
    const csv = await ctx.inject({ method: 'GET', url: '/api/exports?format=csv&scope=assets&range=all' });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain('شقة المعادي');
    expect(csv.body).toContain('1500000.00');
  });
});

describe('the record of an asset', () => {
  it('edits keep the value and history; a possible duplicate is flagged; a rented property shows its rent from the linked income source', async () => {
    const bank = await createWallet(ctx, 'البنك', '0.00', '2023-01-01');
    const source = (await ctx.post('/api/income-sources', { name: 'إيجار الشقة', type: 'rental' })).body.data;
    const flat = (await apartment({ incomeSourceId: source.id })).asset;
    await ctx.post('/api/income', { date: TODAY, amount: '6000', walletId: bank, incomeSourceId: source.id });
    await ctx.post('/api/income', { date: '2024-01-05', amount: '5000', walletId: bank, incomeSourceId: source.id });
    const detail = (await ctx.get(`/api/assets/${flat.id}`)).body.data;
    expect(detail.rental).toMatchObject({ incomeSourceId: source.id, incomeSourceName: 'إيجار الشقة', total: '11000.00', last12Months: '6000.00', count: 2 });

    const edited = (await ctx.put(`/api/assets/${flat.id}`, { category: 'real_estate', subtype: 'apartment', name: 'شقة المعادي الجديدة', valueBasis: 'whole', ownershipPercent: '100', purchasePrice: '1000000', purchaseDate: '2020-03-01', includeInNetWorth: true, incomeSourceId: source.id, details: { area: '125' }, notes: 'تشطيب جديد' })).body.data;
    expect(edited.asset).toMatchObject({ name: 'شقة المعادي الجديدة', currentValue: '3000000.00', attributableValue: '3000000.00', details: { area: '125', location: null }, notes: 'تشطيب جديد' });
    expect(edited.valuations).toHaveLength(1);

    const twin = (await create({ category: 'real_estate', subtype: 'apartment', name: '  شقة المعادي   الجديدة ', currentValue: '1' })).asset;
    expect(twin.duplicateOf).toBe(flat.id);
    expect((await overview()).assets.find((a: { id: number }) => a.id === flat.id).duplicateOf).toBeNull();

    const missing = await ctx.post('/api/assets', { category: 'real_estate', subtype: 'land', name: 'أرض', currentValue: '1', incomeSourceId: 99999 });
    expect(missing.status).toBe(422);
  });

  it('another account can’t see, change, value, sell or archive it', async () => {
    const mine = (await apartment()).asset;
    const other = await ctx.registerUser('neighbour@example.com', testPhone());
    const as = (m: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => ctx.request(m, url, body, other.cookie);
    expect((await as('GET', '/api/assets')).body.data.assets).toEqual([]);
    expect((await as('GET', `/api/assets/${mine.id}`)).status).toBe(404);
    expect((await as('PUT', `/api/assets/${mine.id}`, { category: 'real_estate', subtype: 'apartment', name: 'x', valueBasis: 'whole' })).status).toBe(404);
    expect((await as('POST', `/api/assets/${mine.id}/valuations`, { value: '1', valuedOn: TODAY })).status).toBe(404);
    expect((await as('POST', `/api/assets/${mine.id}/sell`, { soldOn: TODAY })).status).toBe(404);
    expect((await as('PUT', `/api/assets/${mine.id}/status`, { status: 'archived' })).status).toBe(404);
    expect((await ctx.request('GET', '/api/assets')).status).toBe(401);
    expect((await ctx.get(`/api/assets/${mine.id}`)).body.data.asset).toMatchObject({ name: 'شقة المعادي', status: 'owned', currentValue: '3000000.00' });
  });
});
