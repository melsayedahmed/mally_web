import { describe, expect, it } from 'vitest';
import { type ClosedTrade, type CorporateEvent, holdingDays, ifHeldVerdict, tradeStats } from '../src';

const trade = (realized: string, returnPercent: string, holding = 10): ClosedTrade => ({
  transactionId: 1,
  assetId: 1,
  name: 'x',
  symbol: null,
  date: '2026-01-01',
  quantity: '1',
  sellPrice: '1',
  averageCost: '1',
  proceeds: '1',
  realized,
  returnPercent,
  holdingDays: holding,
  setup: null,
  exitReason: null,
  notes: null,
  ifHeld: { available: false, reason: 'no_later_price' },
});

describe('trade statistics', () => {
  it('win rate, average win and loss, expectancy and profit factor', () => {
    const s = tradeStats([trade('300', '30', 20), trade('100', '10', 10), trade('-200', '-20', 30)]);
    expect(s).toMatchObject({
      trades: 3,
      wins: 2,
      losses: 1,
      winRate: '66.7',
      averageWin: '200.00',
      averageLoss: '-200.00',
      expectancy: '66.67',
      expectancyPercent: '6.67',
      profitFactor: '2.00',
      averageHoldingDays: 20,
      totalRealized: '200.00',
    });
    expect(tradeStats([])).toMatchObject({ trades: 0, winRate: null, expectancy: null, profitFactor: null });
  });

  it('if I had held: sold early, a good exit, or about the same (±5%)', () => {
    expect(ifHeldVerdict(12)).toBe('sold_early');
    expect(ifHeldVerdict(-8)).toBe('good_exit');
    expect(ifHeldVerdict(3)).toBe('about_same');
  });
});

describe('holding period (first in, first out)', () => {
  it('a sale closes the oldest shares first; days weighted by quantity', () => {
    const d = holdingDays(
      [
        { id: 1, type: 'buy', date: '2026-01-01', quantity: '100' },
        { id: 2, type: 'buy', date: '2026-02-01', quantity: '100' },
        { id: 3, type: 'sell', date: '2026-03-02', quantity: '150' },
      ],
      [],
      1,
    );
    // 100 shares held 60 days, 50 held 29 days → (6000 + 1450) ÷ 150.
    expect(d.get(3)).toBeCloseTo(49.7, 1);
  });

  it('bonus shares join the lots with their purchase date', () => {
    const bonus: CorporateEvent = { id: 1, kind: 'bonus', date: '2026-01-15', assetId: 1, eligible: '100', ratioNew: '1', ratioBase: '2', fraction: 'round_down', cashInLieu: '0' };
    const d = holdingDays(
      [
        { id: 1, type: 'buy', date: '2026-01-01', quantity: '100' },
        { id: 2, type: 'sell', date: '2026-01-31', quantity: '150' },
      ],
      [bonus],
      1,
    );
    expect(d.get(2)).toBe(30);
  });
});
