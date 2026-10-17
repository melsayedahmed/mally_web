/** Gold sales per piece: cost of the gold sold, realized profit, what remains, and the profit and loss report. */
import { describe, expect, it } from 'vitest';
import { type GoldReportFilters, type GoldReportRow, type GoldSaleRecord, allocateGoldSales, buildGoldReport, goldPieceAvailableGrams, summarizeGoldSales } from '../src';

const piece = (id: number, weightGrams: string, purchasePrice: string, date = '2026-05-07', karat: 18 | 21 | 22 | 24 = 24) => ({ id, date, karat, weightGrams, purchasePrice });
const sale = (id: number, sourcePurchaseId: number | null, weightGrams: string, netProceeds: string, saleFees = '0.00', date = '2026-10-01'): GoldSaleRecord => ({
  id,
  date,
  karat: 24,
  weightGrams,
  sourcePurchaseId,
  netProceeds,
  saleFees,
});

describe('allocateGoldSales', () => {
  it('a whole piece sold: its full cost; profit = net proceeds − cost; nothing remains', () => {
    const a = allocateGoldSales([piece(1, '5', '34180')], [sale(10, 1, '5', '36685')]);
    expect(a.outcomes.get(10)).toEqual({
      grossProceeds: '36685.00',
      netProceeds: '36685.00',
      saleFees: '0.00',
      grossPricePerGram: '7337.00',
      costBasis: 'piece',
      costOfSold: '34180.00',
      realizedProfit: '2505.00',
      realizedPercent: '7.33',
    });
    expect(a.positions.get(1)).toEqual({ soldGrams: '5.000', remainingGrams: '0.000', costOfSold: '34180.00', remainingCost: '0.00', saleCount: 1 });
  });

  it('part of a piece: cost × weight sold ÷ weight; the rest keeps the rest of the cost', () => {
    // 34,180 × 2 ÷ 5 = 13,672; fees 400 come off the 15,000 once: net 14,600 → profit 928.
    const a = allocateGoldSales([piece(1, '5', '34180')], [sale(10, 1, '2', '14600', '400')]);
    expect(a.outcomes.get(10)).toMatchObject({ grossProceeds: '15000.00', saleFees: '400.00', netProceeds: '14600.00', grossPricePerGram: '7500.00', costOfSold: '13672.00', realizedProfit: '928.00' });
    expect(a.positions.get(1)).toMatchObject({ soldGrams: '2.000', remainingGrams: '3.000', costOfSold: '13672.00', remainingCost: '20508.00' });
  });

  it('several sales of one piece allocate exactly its cost — never a piaster more or less', () => {
    // 100 ÷ 3 per gram: 33.33, then round(66.666…) − 33.33 = 33.34, then 100 − 66.67 = 33.33.
    const a = allocateGoldSales([piece(1, '3', '100')], [sale(12, 1, '1', '40', '0', '2026-10-03'), sale(10, 1, '1', '40', '0', '2026-10-01'), sale(11, 1, '1', '40', '0', '2026-10-02')]);
    expect([10, 11, 12].map((id) => a.outcomes.get(id)!.costOfSold)).toEqual(['33.33', '33.34', '33.33']);
    expect(a.positions.get(1)).toMatchObject({ remainingGrams: '0.000', costOfSold: '100.00', remainingCost: '0.00' });
  });

  it('several purchases at different prices: a sale costs what its own piece cost, not an average', () => {
    const pieces = [piece(1, '1', '6900'), piece(2, '5', '34180')];
    const a = allocateGoldSales(pieces, [sale(10, 2, '1', '7400')]);
    expect(a.outcomes.get(10)).toMatchObject({ costOfSold: '6836.00', realizedProfit: '564.00' }); // 34,180 ÷ 5 (the average would be 6,846.67)
    expect(a.positions.get(1)).toMatchObject({ remainingGrams: '1.000', remainingCost: '6900.00', saleCount: 0 });
    expect(a.positions.get(2)).toMatchObject({ remainingGrams: '4.000', remainingCost: '27344.00' });
  });

  it('a sale with no known piece has no cost and no profit (never estimated)', () => {
    const a = allocateGoldSales([piece(1, '5', '34180')], [sale(10, null, '2', '15000'), sale(11, 99, '1', '7000')]);
    for (const id of [10, 11]) expect(a.outcomes.get(id)).toMatchObject({ costBasis: 'unavailable', costOfSold: null, realizedProfit: null, realizedPercent: null });
    expect(a.positions.get(1)).toMatchObject({ remainingGrams: '5.000', remainingCost: '34180.00' });
  });

  it('a loss is a negative realized profit; zero proceeds is allowed', () => {
    const a = allocateGoldSales([piece(1, '2', '14000')], [sale(10, 1, '1', '6500'), sale(11, 1, '1', '0')]);
    expect(a.outcomes.get(10)).toMatchObject({ realizedProfit: '-500.00', realizedPercent: '-7.14' });
    expect(a.outcomes.get(11)).toMatchObject({ costOfSold: '7000.00', realizedProfit: '-7000.00' });
  });

  it('refuses sales beyond the piece (the API and a database trigger stop them first)', () => {
    expect(() => allocateGoldSales([piece(1, '5', '34180')], [sale(10, 1, '3', '1'), sale(11, 1, '2.001', '1')])).toThrow(/أكبر من وزنها/);
  });
});

describe('goldPieceAvailableGrams', () => {
  it('is the piece weight minus its other sales (the edited sale left out)', () => {
    const sales = [sale(10, 1, '2', '1'), sale(11, 1, '0.5', '1'), sale(12, 2, '4', '1')];
    expect(goldPieceAvailableGrams({ id: 1, weightGrams: '5' }, sales)).toBe('2.500');
    expect(goldPieceAvailableGrams({ id: 1, weightGrams: '5' }, sales, 10)).toBe('4.500');
  });
});

describe('summarizeGoldSales', () => {
  it('totals proceeds over every sale; cost and profit only over sales with a known piece', () => {
    const a = allocateGoldSales([piece(1, '5', '34180')], [sale(10, 1, '2', '14600', '400'), sale(11, null, '1', '7000', '100')]);
    const s = summarizeGoldSales([
      { weightGrams: '2', ...a.outcomes.get(10)! },
      { weightGrams: '1', ...a.outcomes.get(11)! },
    ]);
    expect(s).toEqual({
      saleCount: 2,
      soldGrams: '3.000',
      grossProceeds: '22100.00',
      saleFees: '500.00',
      netProceeds: '21600.00',
      costOfSold: '13672.00',
      realizedProfit: '928.00',
      realizedPercent: '6.79',
      unavailableCount: 1,
      unavailableNetProceeds: '7000.00',
    });
    expect(summarizeGoldSales([])).toMatchObject({ saleCount: 0, realizedProfit: '0.00', realizedPercent: null });
  });
});

describe('buildGoldReport', () => {
  const row = (kind: 'buy' | 'sell', id: number, date: string, over: Partial<GoldReportRow> = {}): GoldReportRow => ({
    kind,
    id,
    date,
    karat: 24,
    weightGrams: '1.000',
    unitPrice: '7000.00',
    fees: kind === 'sell' ? '100.00' : null,
    grossAmount: kind === 'sell' ? '7500.00' : null,
    total: kind === 'sell' ? '7400.00' : '7000.00',
    walletId: 1,
    walletName: 'بنك',
    description: null,
    sourcePurchaseId: kind === 'sell' ? 1 : null,
    costOfSold: kind === 'sell' ? '7000.00' : null,
    realizedProfit: kind === 'sell' ? '400.00' : null,
    costBasis: kind === 'sell' ? 'piece' : null,
    ...over,
  });
  const rows = [
    row('buy', 1, '2026-01-10'),
    row('buy', 2, '2026-03-05', { karat: 21, walletId: null, walletName: null }),
    row('sell', 3, '2026-03-20'),
    row('sell', 4, '2026-03-21', { walletId: null, walletName: null, costOfSold: null, realizedProfit: null, costBasis: 'unavailable' }),
  ];
  const all: GoldReportFilters = { from: null, to: null, type: 'all', karat: null, wallet: 'all', granularity: 'month' };

  it('totals and periods reconcile with the rows; gross, fees, net and profit stay apart', () => {
    const r = buildGoldReport(rows, all);
    expect(r.rows.map((x) => x.id)).toEqual([4, 3, 2, 1]);
    expect(r.totals).toEqual({
      purchaseCount: 2,
      purchaseGrams: '2.000',
      purchaseCost: '14000.00',
      saleCount: 2,
      saleGrams: '2.000',
      grossProceeds: '15000.00',
      saleFees: '200.00',
      netProceeds: '14800.00',
      costOfSold: '7000.00',
      realizedProfit: '400.00',
      unavailableCount: 1,
    });
    expect(r.periods.map((p) => [p.key, p.purchaseCost, p.netProceeds, p.realizedProfit])).toEqual([
      ['2026-01', '7000.00', '0.00', '0.00'],
      ['2026-03', '7000.00', '14800.00', '400.00'],
    ]);
    expect(buildGoldReport(rows, { ...all, granularity: 'year' }).periods.map((p) => p.key)).toEqual(['2026']);
    expect(buildGoldReport(rows, { ...all, granularity: 'day' }).periods.map((p) => p.key)).toEqual(['2026-01-10', '2026-03-05', '2026-03-20', '2026-03-21']);
  });

  it('filters by date range, type, karat and wallet (including no wallet)', () => {
    const ids = (f: Partial<GoldReportFilters>) => buildGoldReport(rows, { ...all, ...f }).rows.map((x) => x.id);
    expect(ids({ from: '2026-03-01', to: '2026-03-20' })).toEqual([3, 2]);
    expect(ids({ type: 'sell' })).toEqual([4, 3]);
    expect(ids({ type: 'buy' })).toEqual([2, 1]);
    expect(ids({ karat: 21 })).toEqual([2]);
    expect(ids({ wallet: 'none' })).toEqual([4, 2]);
    expect(ids({ wallet: 1 })).toEqual([3, 1]);
    expect(ids({ wallet: 7 })).toEqual([]);
    expect(buildGoldReport([], all)).toMatchObject({ rows: [], periods: [], totals: { purchaseCount: 0, realizedProfit: '0.00' } });
  });
});
