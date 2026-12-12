/**
 * The gold calculator per karat (0135): each karat has its own rows (weight, commission, cash back) priced from that
 * karat's own latest «سعر الذهب اليوم», and a piece is valued from a row of its own karat and weight. Clients that
 * don't name a karat keep the 24K calculator exactly as before.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet } from './helpers';

let ctx: TestContext;

beforeEach(async () => {
  ctx = await createTestContext();
  await createWallet(ctx, 'Cash', '1000000.00', '2026-01-01');
});
afterEach(() => ctx.close());

type Row = { id: number; karat: number; weightGrams: string; commissionPerGram: string; cashbackPerGram: string; buyPrice: string | null; sellPrice: string | null };
const view = async (karat?: number) => (await ctx.get(`/api/gold/calculator${karat ? `?karat=${karat}` : ''}`)).body.data as { karat: number; prices: { buyPricePerGram: string; sellPricePerGram: string } | null; rows: Row[]; rowCounts: Record<string, number> };
const setPrice = (karat: number, buy: string, sell: string) => ctx.put('/api/gold/prices', { date: '2026-10-17', karat, buyPricePerGram: buy, sellPricePerGram: sell });
const pieces = async () => (await ctx.get('/api/gold')).body.data.transactions as { karat: number; weightGrams: string; saleValue: string | null; valueSource: string | null }[];

describe('a calculator per karat', () => {
  it('without a karat: the 24K calculator as before (its nine rows, the 24K price); other karats start empty', async () => {
    await setPrice(24, '7251.50', '7308.50');
    await setPrice(21, '6345.00', '6395.00');
    const v = await view();
    expect(v.karat).toBe(24);
    expect(v.prices).toMatchObject({ buyPricePerGram: '7251.50', sellPricePerGram: '7308.50' });
    expect(v.rows).toHaveLength(9);
    expect(v.rows.every((r) => r.karat === 24)).toBe(true);
    expect(v.rowCounts).toEqual({ 18: 0, 21: 0, 22: 0, 24: 9 });
    const v21 = await view(21);
    expect(v21).toMatchObject({ karat: 21, rows: [], prices: { buyPricePerGram: '6345.00', sellPricePerGram: '6395.00' } });
  });

  it('a 21K row: its own commission and cash back on the 21K price; the same weight may be in 24K too, not twice in 21K', async () => {
    await setPrice(21, '6345.00', '6395.00');
    const created = await ctx.post('/api/gold/calculator', { karat: 21, weightGrams: '5', commissionPerGram: '300', cashbackPerGram: '0' });
    expect(created.status).toBe(201);
    expect(created.body.data.karat).toBe(21);
    const [row] = created.body.data.rows as Row[];
    // R = (6345 + 300) × 5 = 33225; S = (6395 + 0) × 5 = 31975.
    expect(row).toMatchObject({ karat: 21, weightGrams: '5', buyPrice: '33225', sellPrice: '31975' });
    expect((await view(24)).rows.find((r) => r.weightGrams === '5')).toBeTruthy();
    const dup = await ctx.post('/api/gold/calculator', { karat: 21, weightGrams: '5.0', commissionPerGram: '1', cashbackPerGram: '0' });
    expect(dup.status).toBe(422);
    expect(dup.body.error.fields.weightGrams).toMatch(/يوجد صف عيار 21 بوزن/);
    // An edit keeps its karat (another karat is another row); deleting returns its karat's calculator.
    const ok = await ctx.patch(`/api/gold/calculator/${row!.id}`, { commissionPerGram: '250', karat: 24 });
    expect(ok.body.data).toMatchObject({ karat: 21, rows: [{ karat: 21, buyPrice: '32975' }] });
    const removed = await ctx.del(`/api/gold/calculator/${row!.id}`);
    expect(removed.body.data).toMatchObject({ karat: 21, rows: [] });
    expect((await view(24)).rows).toHaveLength(9);
  });

  it('an unknown karat is refused', async () => {
    expect((await ctx.get('/api/gold/calculator?karat=20')).status).toBe(400);
    expect((await ctx.post('/api/gold/calculator', { karat: 20, weightGrams: '5', commissionPerGram: '1', cashbackPerGram: '0' })).status).toBe(400);
  });

  it('a 21K piece is valued from a 21K row of its weight at the 21K price — never from a 24K row', async () => {
    await setPrice(24, '7251.50', '7308.50');
    await ctx.post('/api/gold', { date: '2026-09-10', karat: 21, weightGrams: '5', purchasePrice: '32000', goldPricePerGram: '6300' });
    expect((await pieces())[0]).toMatchObject({ karat: 21, saleValue: null, valueSource: null });
    await ctx.post('/api/gold/calculator', { karat: 21, weightGrams: '5', commissionPerGram: '300', cashbackPerGram: '10' });
    // A 21K row but no 21K price yet: no value (never priced from 24K).
    expect((await pieces())[0]).toMatchObject({ saleValue: null, valueSource: null });
    await setPrice(21, '6345.00', '6395.00');
    // S = (6395 + 10) × 5 = 32025.
    expect((await pieces())[0]).toMatchObject({ saleValue: '32025.00', valueSource: 'calculator' });
    // A 24K piece of the same weight still uses the 24K row: (7308.50 + 28.5) × 5 = 36685.
    await ctx.post('/api/gold', { date: '2026-09-10', karat: 24, weightGrams: '5', purchasePrice: '36000', goldPricePerGram: '7200' });
    expect((await pieces()).find((p) => p.karat === 24)).toMatchObject({ saleValue: '36685.00', valueSource: 'calculator' });
  });
});
