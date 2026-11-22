import { describe, expect, it } from 'vitest';
import {
  type CorporateEvent,
  adjustedSeries,
  barProblems,
  bulkPriceRowSchema,
  investmentPriceSchema,
  readPriceTable,
  readTableDate,
  readTableNumber,
  splitTable,
  suspectedActions,
} from '../src';

const bonus = (date: string, ratioNew: string, ratioBase: string, assetId = 1): CorporateEvent => ({
  id: 1,
  kind: 'bonus',
  date,
  assetId,
  eligible: '100',
  ratioNew,
  ratioBase,
  fraction: 'round_down',
  cashInLieu: '0',
});
const split = (date: string, ratioFrom: string, ratioTo: string): CorporateEvent => ({ id: 2, kind: 'split', date, assetId: 1, ratioFrom, ratioTo, fraction: 'round_down', cashInLieu: '0' });

describe('reading a pasted or CSV price table', () => {
  it('finds Arabic or English headers in any order; reads Arabic digits, day-first dates and thousands separators', () => {
    const text = ['التاريخ\tالرمز\tالإغلاق\tالأعلى\tالأقل\tالحجم', '٢١/١١/٢٠٢٦\tCOMI\t٨٥٫٢٠\t86.5\t84\t1,250,000', '2026-11-20\tmoed\t0.512\t\t\t'].join('\n');
    const table = readPriceTable(text);
    expect(table.hasHeader).toBe(true);
    expect(table.rows.map((r) => [r.line, r.symbol, r.date, r.close, r.high, r.low, r.volume, r.errors])).toEqual([
      [2, 'COMI', '2026-11-21', '85.20', '86.5', '84', '1250000', []],
      [3, 'MOED', '2026-11-20', '0.512', null, null, null, []],
    ]);
  });

  it('without a header: symbol, date, close, open, high, low, volume — or symbol, close… for one chosen day', () => {
    expect(readPriceTable('OFH,2026-11-19,0.61').rows[0]).toMatchObject({ symbol: 'OFH', date: '2026-11-19', close: '0.61', errors: [] });
    expect(readPriceTable('GGCC\t1.15\t1.10\t1.20\t1.08\t400', { defaultDate: '2026-11-21' }).rows[0]).toMatchObject({
      symbol: 'GGCC',
      date: '2026-11-21',
      close: '1.15',
      open: '1.10',
      high: '1.20',
      low: '1.08',
      volume: '400',
      errors: [],
    });
  });

  it('every problem is an error on its row, never a guess', () => {
    const rows = readPriceTable(['symbol,date,close,high,low', 'COMI,31/02/2026,80,,', 'COMI,2026-11-20,abc,,', 'COMI,2026-11-20,80,79,78', ',2026-11-20,80,,'].join('\n')).rows;
    expect(rows[0]!.errors.join()).toMatch(/تاريخ غير صالح/);
    expect(rows[1]!.errors.join()).toMatch(/السعر غير صالح/);
    expect(rows[2]!.errors.join()).toMatch(/الأعلى لا يقل عن الإغلاق/);
    expect(rows[3]!.errors.join()).toMatch(/حدد السهم/);
  });

  it('index values: index, date, close', () => {
    const rows = readPriceTable('EGX30,2026-11-20,41250.5\negx 30 tr,2026-11-20,15000', { kind: 'index' }).rows;
    expect(rows.map((r) => [r.benchmark, r.date, r.close, r.errors.length])).toEqual([
      ['EGX30', '2026-11-20', '41250.5', 0],
      ['EGX30TR', '2026-11-20', '15000', 0],
    ]);
  });

  it('quotes, semicolons and stray currency text', () => {
    expect(splitTable('"a,b";c\n"x ""y""";z')).toEqual([
      ['a,b', 'c'],
      ['x "y"', 'z'],
    ]);
    expect(readTableNumber('12.30 ج.م')).toBe('12.30');
    expect(readTableNumber('')).toBeNull();
    expect(readTableDate('2026/1/5')).toBe('2026-01-05');
    expect(readTableDate('29/02/2027')).toBeNull();
  });
});

describe('a day’s bar', () => {
  it('open, high and low must contain the close; a timed reading has none', () => {
    expect(barProblems({ price: '10', open: '9.5', high: '10.5', low: '9' })).toEqual([]);
    expect(barProblems({ price: '10', high: '9.9' }).map((p) => p.path)).toEqual(['high']);
    expect(barProblems({ price: '10', low: '10.1' }).map((p) => p.path)).toEqual(['low']);
    expect(barProblems({ price: '10', high: '9', low: '9.5' }).map((p) => p.path)).toContain('high');
    expect(barProblems({ price: '10', priceTime: '11:30', volume: '100' }).map((p) => p.path)).toEqual(['priceTime']);
  });

  it('the single-price form takes them as optional fields; volume is a whole number', () => {
    expect(investmentPriceSchema.parse({ price: '10', priceDate: '2026-11-20', priceTime: '' })).toMatchObject({ open: null, high: null, low: null, volume: null });
    expect(investmentPriceSchema.parse({ price: '10', priceDate: '2026-11-20', priceTime: '', high: '11', low: '9', volume: '1,500' })).toMatchObject({ high: '11.0000', low: '9.0000', volume: '1500' });
    expect(investmentPriceSchema.safeParse({ price: '10', priceDate: '2026-11-20', priceTime: '', volume: '1.5' }).success).toBe(false);
    expect(bulkPriceRowSchema.safeParse({ date: '2026-11-20', price: '1' }).success).toBe(false);
  });
});

describe('adjusted series (recorded prices never change)', () => {
  const prices = [
    { date: '2026-03-01', price: '30' },
    { date: '2026-03-02', price: '30' },
    { date: '2026-03-10', price: '20' },
    { date: '2026-03-20', price: '21' },
  ];

  it('a bonus of 1 share per 2 restates earlier prices ×2/3 — the ×1.5 adjustment done by the system', () => {
    const { points } = adjustedSeries(prices, [bonus('2026-03-10', '1', '2')], [], 1, '2026-11-21');
    expect(points.map((p) => [p.date, p.raw, p.split])).toEqual([
      ['2026-03-01', '30', '20'],
      ['2026-03-02', '30', '20'],
      ['2026-03-10', '20', '20'],
      ['2026-03-20', '21', '21'],
    ]);
  });

  it('a cash dividend restates earlier prices by (1 − D ÷ P) for the total-return series only', () => {
    const { points, notes } = adjustedSeries(prices, [], [{ assetId: 1, exDate: '2026-03-20', perShare: '2' }], 1, '2026-11-21');
    // P = 20 (the last price before the ex-date): factor 0.9.
    expect(points.map((p) => [p.split, p.totalReturn])).toEqual([
      ['30', '27'],
      ['30', '27'],
      ['20', '18'],
      ['21', '21'],
    ]);
    expect(notes).toEqual([]);
  });

  it('a dividend after a split is restated to today’s share count; one with no earlier price is reported, not guessed', () => {
    const { points, notes } = adjustedSeries(
      [
        { date: '2026-01-01', price: '100' },
        { date: '2026-02-01', price: '50' },
      ],
      [split('2026-03-01', '1', '2')],
      [
        { assetId: 1, exDate: '2026-02-01', perShare: '10' },
        { assetId: 1, exDate: '2025-12-01', perShare: '5', approximate: true },
      ],
      1,
      '2026-11-21',
    );
    // Split-adjusted prices 50 and 25; the dividend 10 → 5 per today's share; factor 1 − 5/50 = 0.9.
    expect(points.map((p) => [p.split, p.totalReturn])).toEqual([
      ['50', '45'],
      ['25', '25'],
    ]);
    expect(notes).toEqual([{ kind: 'dividend_without_prior_price', date: '2025-12-01', perShare: '5' }]);
  });
});

describe('jumps that look like unrecorded corporate actions', () => {
  it('a drop to 2/3 between sessions reads as a bonus of 1 per 2 (×1.5); recording it clears the warning', () => {
    const prices = [
      { date: '2026-03-08', price: '30' },
      { date: '2026-03-09', price: '20' },
      { date: '2026-03-10', price: '21' },
    ];
    const s = suspectedActions(prices, [], 1, '2026-11-21');
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ date: '2026-03-09', previousDate: '2026-03-08', reading: { kind: 'bonus', newShares: '1', perShares: '2', multiplier: '1.5' } });
    expect(suspectedActions(prices, [bonus('2026-03-09', '1', '2')], 1, '2026-11-21')).toEqual([]);
  });

  it('a ×3.22 restatement is reported with its exact multiplier; ordinary moves and long gaps are not', () => {
    const s = suspectedActions(
      [
        { date: '2026-05-01', price: '32.2' },
        { date: '2026-05-03', price: '10' },
      ],
      [],
      1,
      '2026-11-21',
    );
    expect(s[0]!.reading).toEqual({ kind: 'bonus', newShares: '2.22', perShares: '1', multiplier: '3.22' });
    expect(
      suspectedActions(
        [
          { date: '2026-05-01', price: '10' },
          { date: '2026-05-02', price: '11.5' },
          { date: '2026-06-20', price: '5' },
        ],
        [],
        1,
        '2026-11-21',
      ),
    ).toEqual([]);
  });

  it('a jump up reads as a reverse split', () => {
    const s = suspectedActions(
      [
        { date: '2026-05-01', price: '1' },
        { date: '2026-05-02', price: '10' },
      ],
      [],
      1,
      '2026-11-21',
    );
    expect(s[0]!.reading).toEqual({ kind: 'reverse_split', multiplier: '10' });
  });
});
