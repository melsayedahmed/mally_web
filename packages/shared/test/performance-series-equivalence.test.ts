/**
 * performanceSeries is built from one replay (state kept at each day's end) and a forward-only price lookup.
 * These tests hold it to the previous implementation — a full replay up to every date and a scan of each
 * stock's prices per date — kept here verbatim as the reference, on generated portfolios with every
 * transaction type, corporate actions, reversals, same-day and timed entries, missing and unsorted prices,
 * future records and both valuation modes. Every point must be identical (same dates, same strings).
 */
import { describe, expect, it } from 'vitest';
import {
  type CorporateEvent,
  type InvestmentTxInput,
  type InvestmentTxType,
  type IsoDate,
  Money,
  type PerformancePoint,
  type PricePoint,
  addDays,
  performanceSeries,
  priceAdjustment,
  replayInvestments,
  sortInvestmentTransactions,
  stockNetInvested,
} from '../src';

type Valuation = { valuationDate: IsoDate; value: string };

// ---------------------------------------------------------------- the previous implementation (reference)

function capitalFlowSinceRef(txs: readonly InvestmentTxInput[], from: IsoDate, to: IsoDate): Money {
  let flow = Money.zero();
  for (const t of txs) {
    if (t.reversedAt || t.tradeDate <= from || t.tradeDate > to) continue;
    if (t.type === 'deposit' || t.type === 'cloud_withdrawal') flow = flow.plus(t.netAmount);
    if (t.type === 'withdrawal' || t.type === 'cloud_deposit') flow = flow.minus(t.netAmount);
  }
  return flow;
}

function priceOnRef(list: readonly PricePoint[] | undefined, date: IsoDate): PricePoint | null {
  if (!list) return null;
  let found: PricePoint | null = null;
  for (const p of list) {
    if (p.date > date) break;
    found = p;
  }
  return found;
}

function performanceSeriesRef(
  mode: 'holdings' | 'manual',
  txs: readonly InvestmentTxInput[],
  pricesByAsset: ReadonlyMap<number, readonly PricePoint[]>,
  valuations: readonly Valuation[],
  asOf: IsoDate,
  maxPoints = 240,
  events: readonly CorporateEvent[] = [],
): PerformancePoint[] {
  const dates = new Set<IsoDate>();
  for (const t of txs) {
    if (!t.reversedAt && t.tradeDate <= asOf) dates.add(t.tradeDate);
  }
  for (const e of events) if (e.date <= asOf) dates.add(e.date);
  if (mode === 'holdings') {
    for (const list of pricesByAsset.values()) {
      for (const p of list) if (p.date <= asOf) dates.add(p.date);
    }
  } else {
    for (const v of valuations) if (v.valuationDate <= asOf) dates.add(v.valuationDate);
  }
  const firstTx = sortInvestmentTransactions(txs.filter((t) => !t.reversedAt))[0]?.tradeDate;
  if (!firstTx) return [];
  const sorted = [...dates].filter((d) => d >= firstTx).sort().slice(-maxPoints);
  const points: PerformancePoint[] = [];
  for (const date of sorted) {
    const { state } = replayInvestments(txs, { upTo: date, events });
    const netInvested = stockNetInvested(state).toString();
    let value: Money | null = null;
    if (mode === 'holdings') {
      value = state.cash.plus(state.subscriptionHeld);
      for (const h of state.holdings.values()) {
        if (!h.quantity.gt(0)) continue;
        const p = priceOnRef(pricesByAsset.get(h.assetId), date);
        value = value.plus(p ? Money.fromDecimal(h.quantity.times(p.price).times(priceAdjustment(events, h.assetId, p.date, date))) : h.costBasis);
      }
    } else {
      const latest = [...valuations].filter((v) => v.valuationDate <= date).sort((a, b) => b.valuationDate.localeCompare(a.valuationDate))[0];
      if (latest) value = Money.of(latest.value).plus(capitalFlowSinceRef(txs, latest.valuationDate, date));
    }
    points.push({ date, value: value?.toString() ?? null, netInvested });
  }
  return points;
}

// ---------------------------------------------------------------- generated portfolios

/** Deterministic generator (mulberry32), so a failure names its seed. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)), pick: <T,>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]! };
}

const START: IsoDate = '2023-01-01';
const ALL_TYPES: InvestmentTxType[] = ['deposit', 'withdrawal', 'cloud_deposit', 'cloud_withdrawal', 'buy', 'sell', 'dividend', 'fee', 'tax', 'subscription_payment', 'subscription_refund', 'rights_sale'];

interface Case {
  mode: 'holdings' | 'manual';
  txs: InvestmentTxInput[];
  prices: Map<number, PricePoint[]>;
  valuations: Valuation[];
  events: CorporateEvent[];
  asOf: IsoDate;
}

function generate(seed: number): Case {
  const r = rng(seed);
  const span = r.int(20, 400);
  const day = () => addDays(START, r.int(0, span));
  const assets = Array.from({ length: r.int(1, 6) }, (_, i) => i + 1);
  const money = (lo: number, hi: number) => (r.int(lo * 100, hi * 100) / 100).toFixed(2);
  const txs: InvestmentTxInput[] = [];
  let id = 1;
  const add = (type: InvestmentTxType, tradeDate: IsoDate, extra: Partial<InvestmentTxInput> = {}) => {
    const gross = extra.grossAmount ?? money(10, 5000);
    const fees = r.next() < 0.3 ? money(0, 20) : '0';
    const taxes = r.next() < 0.2 ? money(0, 10) : '0';
    txs.push({
      id: id++,
      type,
      tradeDate,
      tradeTime: r.next() < 0.3 ? `${String(r.int(9, 15)).padStart(2, '0')}:${String(r.int(0, 59)).padStart(2, '0')}` : null,
      assetId: null,
      quantity: null,
      unitPrice: null,
      grossAmount: gross,
      fees,
      taxes,
      netAmount: gross,
      reversedAt: r.next() < 0.08 ? '2024-01-01T00:00:00Z' : null,
      ...extra,
    });
  };
  // Capital first (sometimes on a later day than other records, so early days can be cash-negative).
  add('deposit', r.next() < 0.8 ? START : day(), { grossAmount: money(20000, 100000), netAmount: undefined as never });
  txs[0]!.netAmount = txs[0]!.grossAmount;
  txs[0]!.reversedAt = null;
  const n = r.int(3, 60);
  for (let i = 0; i < n; i++) {
    const type = r.pick(ALL_TYPES);
    const date = day();
    const asset = r.pick(assets);
    const qty = (r.int(1, 4000) / (r.next() < 0.3 ? 100 : 1)).toString();
    const unit = money(1, 200);
    const gross = Money.fromDecimal(Money.of(unit).toDecimal().times(qty)).toString();
    if (type === 'buy' || type === 'sell') add(type, date, { assetId: asset, quantity: qty, unitPrice: unit, grossAmount: gross, netAmount: gross, subscriptionId: type === 'buy' && r.next() < 0.15 ? r.int(1, 2) : null });
    else if (type === 'dividend') add(type, date, { assetId: r.next() < 0.2 ? null : asset });
    else if (type === 'rights_sale') add(type, date, { assetId: asset, quantity: String(r.int(1, 50)) });
    else if (type === 'subscription_payment' || type === 'subscription_refund') add(type, date, { subscriptionId: r.int(1, 2) });
    else if (type === 'fee') add(type, date, { subscriptionId: r.next() < 0.2 ? r.int(1, 2) : null });
    else add(type, date);
    const last = txs[txs.length - 1]!;
    last.netAmount = last.grossAmount;
  }
  // A record after asOf (never part of the series).
  if (r.next() < 0.3) add('buy', addDays(START, span + r.int(5, 40)), { assetId: assets[0]!, quantity: '5', unitPrice: '10.00', grossAmount: '50.00', netAmount: '50.00' });

  const events: CorporateEvent[] = [];
  const ne = r.int(0, 4);
  for (let i = 0; i < ne; i++) {
    const kind = r.pick(['split', 'bonus', 'spinoff'] as const);
    const assetId = r.pick(assets);
    // Some before the first transaction, some on a transaction's day.
    const date = r.next() < 0.15 ? addDays(START, -r.int(1, 30)) : r.next() < 0.3 ? r.pick(txs).tradeDate : day();
    const fraction = r.pick(['round_down', 'cash_in_lieu', 'keep'] as const);
    if (kind === 'split') events.push({ id: i + 1, kind, date, assetId, ratioFrom: String(r.int(1, 3)), ratioTo: String(r.int(1, 4)), fraction, cashInLieu: fraction === 'cash_in_lieu' ? money(0, 30) : '0' });
    else if (kind === 'bonus') events.push({ id: i + 1, kind, date, assetId, eligible: String(r.int(10, 500)), ratioNew: String(r.int(1, 3)), ratioBase: String(r.int(2, 10)), fraction, cashInLieu: fraction === 'cash_in_lieu' ? money(0, 30) : '0' });
    else
      events.push({
        id: i + 1,
        kind,
        date,
        assetId,
        targetAssetId: assets.length > 1 ? r.pick(assets.filter((a) => a !== assetId)) : assetId + 100,
        eligible: String(r.int(10, 500)),
        ratioNew: String(r.int(1, 3)),
        ratioBase: String(r.int(2, 10)),
        fraction,
        cashInLieu: fraction === 'cash_in_lieu' ? money(0, 30) : '0',
        allocationPercent: r.next() < 0.3 ? null : String(r.int(1, 60)),
      });
  }

  const prices = new Map<number, PricePoint[]>();
  for (const a of [...assets, ...assets.map((x) => x + 100)]) {
    if (r.next() < 0.2) continue; // a stock never priced: valued at cost
    const dates = [...new Set(Array.from({ length: r.int(0, 120) }, () => (r.next() < 0.1 ? addDays(START, -r.int(1, 60)) : day())))].sort();
    let list: PricePoint[] = dates.map((date) => ({ price: (r.int(100, 50000) / 100).toFixed(r.next() < 0.5 ? 2 : 4), date, source: 'manual', dataType: 'manual', provider: null, retrievedAt: null, time: null }));
    // A few lists out of order (the lookup must answer exactly as the scan did, whatever the order).
    if (r.next() < 0.1 && list.length > 3) list = [...list.slice(2), list[0]!, list[1]!];
    prices.set(a, list);
  }
  const valuations: Valuation[] = Array.from({ length: r.int(0, 8) }, () => ({ valuationDate: day(), value: money(1000, 90000) }));
  return { mode: r.next() < 0.75 ? 'holdings' : 'manual', txs, prices, valuations, events, asOf: addDays(START, span - r.int(0, 10)) };
}

describe('performanceSeries — identical to a full replay per date', () => {
  it('matches on 300 generated portfolios, every maxPoints', () => {
    let points = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const c = generate(seed);
      for (const max of [1, 7, 240, 100_000]) {
        const want = performanceSeriesRef(c.mode, c.txs, c.prices, c.valuations, c.asOf, max, c.events);
        const got = performanceSeries(c.mode, c.txs, c.prices, c.valuations, c.asOf, max, c.events);
        expect(got, `seed ${seed}, maxPoints ${max}`).toEqual(want);
        points += want.length;
      }
    }
    expect(points).toBeGreaterThan(10_000);
  }, 180_000);

  it('every transaction type and corporate action kind is exercised', () => {
    const types = new Set<string>();
    const kinds = new Set<string>();
    for (let seed = 1; seed <= 600; seed++) {
      const c = generate(seed);
      for (const t of c.txs) types.add(t.type);
      for (const e of c.events) kinds.add(e.kind);
    }
    expect([...types].sort()).toEqual([...ALL_TYPES].sort());
    expect([...kinds].sort()).toEqual(['bonus', 'spinoff', 'split']);
  });

  it('edge cases: empty, only reversed, nothing up to asOf, prices before the first transaction', () => {
    const p = (date: IsoDate, price: string): PricePoint => ({ price, date, source: 'manual', dataType: 'manual', provider: null, retrievedAt: null });
    const buy = (id: number, tradeDate: IsoDate, reversedAt: string | null = null): InvestmentTxInput => ({ id, type: 'buy', tradeDate, assetId: 1, quantity: '10', unitPrice: '5.00', grossAmount: '50.00', fees: '0', taxes: '0', netAmount: '50.00', reversedAt });
    const prices = new Map([[1, [p('2023-12-01', '4.00'), p('2024-01-05', '6.00'), p('2024-02-01', '7.00')]]]);
    const bonus: CorporateEvent = { id: 1, kind: 'bonus', date: '2024-01-20', assetId: 1, eligible: '10', ratioNew: '1', ratioBase: '4', fraction: 'round_down', cashInLieu: '0' };
    const cases: [InvestmentTxInput[], IsoDate, CorporateEvent[]][] = [
      [[], '2024-03-01', []],
      [[buy(1, '2024-01-01', '2024-01-02T00:00:00Z')], '2024-03-01', []],
      [[buy(1, '2024-05-01')], '2024-03-01', []],
      [[buy(1, '2024-01-01')], '2024-03-01', [bonus]],
      [[buy(1, '2024-01-01'), buy(2, '2024-01-20')], '2024-01-20', [bonus]],
      [[buy(1, '2024-01-10')], '2024-03-01', [{ ...bonus, date: '2023-12-15' }]],
    ];
    for (const [txs, asOf, events] of cases)
      for (const mode of ['holdings', 'manual'] as const)
        expect(performanceSeries(mode, txs, prices, [{ valuationDate: '2024-01-15', value: '100.00' }], asOf, 240, events)).toEqual(
          performanceSeriesRef(mode, txs, prices, [{ valuationDate: '2024-01-15', value: '100.00' }], asOf, 240, events),
        );
  });
});

describe('volatilityAndDrawdown — riskFromSteps\' own two figures', () => {
  it('equal on generated price paths (rises, falls, recoveries, flat, too few, irregular gaps)', async () => {
    const { priceSteps, riskFromSteps, volatilityAndDrawdown } = await import('../src');
    for (let seed = 1; seed <= 300; seed++) {
      const r = rng(seed * 7919);
      const n = r.int(0, 300);
      let price = r.int(500, 5000) / 100;
      let date: IsoDate = START;
      const points: { date: IsoDate; price: string }[] = [];
      for (let i = 0; i < n; i++) {
        date = addDays(date, r.next() < 0.1 ? r.int(2, 9) : 1);
        price = Math.max(0.01, price * (1 + (r.next() - (seed % 3 === 0 ? 0.55 : 0.48)) * 0.06));
        points.push({ date, price: (r.next() < 0.05 ? price : Math.round(price * 100) / 100).toFixed(r.next() < 0.5 ? 2 : 4) });
      }
      const from = n ? points[r.int(0, n - 1)]!.date : null;
      const s = priceSteps(points, r.next() < 0.2 ? null : from, date);
      const full = riskFromSteps(s.steps, s.baselineDate, from, date);
      expect(volatilityAndDrawdown(s.steps, s.baselineDate), `seed ${seed}`).toEqual({ volatility: full.volatility, maxDrawdown: full.maxDrawdown });
    }
  });
});
