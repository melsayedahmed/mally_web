/**
 * Stock-market period reports. The annual one is the year in one page across your portfolios — realized results
 * (the realized report's own rows), dividends, fees and taxes, capital in and out. The monthly one is one portfolio's
 * month: its time-weighted return against EGX30 and T-bills (the performance report over the month), the best and
 * worst stock, fees, the change in sector weights and the trades. Read-only.
 */
import {
  type AnnualInvestmentReport,
  type AnnualStockLine,
  FinanceDecimal,
  type IsoDate,
  Money,
  type MonthlyInvestmentReport,
  type MonthlyStockMove,
  type MonthlyTrade,
  addDays,
  monthBounds,
  sectorWeights,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import type { MarketData } from '../market-data/provider';
import { loadComputed, overviewWith, requirePortfolio } from './investments.service';
import { dividendsOf, salesOf } from './investment-planning.service';
import { performanceReport } from './performance-report.service';

const money = (d: Money | FinanceDecimal) => Money.of(d.toString()).toString();

export async function annualReport(q: Queryable, market: MarketData, year: number, today: IsoDate): Promise<AnnualInvestmentReport> {
  const from = `${year}-01-01` as IsoDate;
  const yearEnd = `${year}-12-31` as IsoDate;
  const to = yearEnd < today ? yearEnd : today;
  const inYear = (d: IsoDate) => d >= from && d <= to;
  const { items } = await overviewWith(q, market, today, 'latest');

  const sales = salesOf(items).filter((s) => inYear(s.date));
  const divs = dividendsOf(items).filter((d) => inYear(d.date));
  const tx = items.flatMap(({ l }) => l.transactions.filter((t) => !t.reversedAt && inYear(t.tradeDate)).map((t) => ({ ...t, portfolioId: l.portfolio.id })));
  const sum = (list: readonly { toString(): string }[] | string[]) => Money.sum(list.map(String));
  const trade = tx.filter((t) => t.type === 'buy' || t.type === 'sell' || t.type === 'rights_sale');
  const costs = {
    tradeFees: sum(trade.map((t) => t.fees)),
    tradeTaxes: sum(trade.map((t) => t.taxes)),
    otherFees: sum(tx.filter((t) => t.type === 'fee' && t.feeCategory !== 'platform_subscription').map((t) => t.netAmount)),
    platformSubscriptions: sum(tx.filter((t) => t.type === 'fee' && t.feeCategory === 'platform_subscription').map((t) => t.netAmount)),
    otherTaxes: sum(tx.filter((t) => t.type === 'tax').map((t) => t.netAmount)),
  };
  const realizedNet = sum(sales.map((s) => s.realized));
  const dividendsNet = sum(divs.map((d) => d.net));

  // Per stock: its sales and its dividends (linked dividends only).
  const names = new Map(items.flatMap(({ l }) => l.assets.map((a) => [a.id, { name: a.name, symbol: a.symbol, portfolioId: l.portfolio.id }] as const)));
  const lines = new Map<number, AnnualStockLine>();
  const line = (assetId: number) => {
    const n = names.get(assetId);
    const e = lines.get(assetId) ?? { assetId, portfolioId: n?.portfolioId ?? 0, name: n?.name ?? `#${assetId}`, symbol: n?.symbol ?? null, sales: 0, proceeds: '0.00', costOfSold: '0.00', realized: '0.00', dividendsNet: '0.00' };
    lines.set(assetId, e);
    return e;
  };
  for (const s of sales) {
    const e = line(s.assetId);
    e.sales += s.kind === 'sale' ? 1 : 0;
    e.proceeds = Money.of(e.proceeds).plus(s.proceeds).toString();
    e.costOfSold = Money.of(e.costOfSold).plus(s.costOfSold).toString();
    e.realized = Money.of(e.realized).plus(s.realized).toString();
  }
  for (const d of divs) if (d.assetId !== null) line(d.assetId).dividendsNet = Money.of(line(d.assetId).dividendsNet).plus(d.net).toString();

  const months = new Map<string, { realized: Money; dividends: Money; costs: Money }>();
  const month = (d: IsoDate) => {
    const k = d.slice(0, 7);
    const e = months.get(k) ?? { realized: Money.zero(), dividends: Money.zero(), costs: Money.zero() };
    months.set(k, e);
    return e;
  };
  for (const s of sales) month(s.date).realized = month(s.date).realized.plus(s.realized);
  for (const d of divs) month(d.date).dividends = month(d.date).dividends.plus(d.net);
  for (const t of tx) {
    const c = t.type === 'fee' || t.type === 'tax' ? Money.of(t.netAmount) : t.type === 'buy' || t.type === 'sell' || t.type === 'rights_sale' ? Money.of(t.fees).plus(t.taxes) : t.type === 'dividend' ? Money.of(t.fees).plus(t.taxes) : Money.zero();
    if (!c.isZero()) month(t.tradeDate).costs = month(t.tradeDate).costs.plus(c);
  }
  const deposits = sum(tx.filter((t) => t.type === 'deposit').map((t) => t.netAmount));
  const withdrawals = sum(tx.filter((t) => t.type === 'withdrawal').map((t) => t.netAmount));
  return {
    year,
    from,
    to,
    partial: to < yearEnd,
    portfolios: items.map(({ l }) => ({ id: l.portfolio.id, name: l.portfolio.name })),
    realized: {
      sales: sales.filter((s) => s.kind === 'sale').length,
      proceeds: money(sum(sales.map((s) => s.proceeds))),
      costOfSold: money(sum(sales.map((s) => s.costOfSold))),
      gains: money(sum(sales.filter((s) => Money.of(s.realized).isPositive()).map((s) => s.realized))),
      losses: money(sum(sales.filter((s) => Money.of(s.realized).isNegative()).map((s) => s.realized))),
      net: money(realizedNet),
      provisional: sales.filter((s) => s.provisional).length,
    },
    dividends: {
      count: divs.length,
      gross: money(sum(divs.map((d) => d.gross))),
      fees: money(sum(divs.map((d) => d.fees))),
      taxes: money(sum(divs.map((d) => d.taxes))),
      net: money(dividendsNet),
      unassigned: divs.filter((d) => d.assetId === null).length,
    },
    costs: {
      tradeFees: money(costs.tradeFees),
      tradeTaxes: money(costs.tradeTaxes),
      otherFees: money(costs.otherFees),
      otherTaxes: money(costs.otherTaxes),
      platformSubscriptions: money(costs.platformSubscriptions),
      total: money(costs.tradeFees.plus(costs.tradeTaxes).plus(costs.otherFees).plus(costs.otherTaxes).plus(costs.platformSubscriptions)),
    },
    capital: { deposits: money(deposits), withdrawals: money(withdrawals), net: money(deposits.minus(withdrawals)) },
    // Trade fees are already inside the realized results and the cost of shares; only stand-alone costs come off here.
    netResult: money(realizedNet.plus(dividendsNet).minus(costs.otherFees).minus(costs.otherTaxes).minus(costs.platformSubscriptions)),
    stocks: [...lines.values()].sort((a, b) => Money.of(b.realized).plus(b.dividendsNet).compare(Money.of(a.realized).plus(a.dividendsNet)) || a.name.localeCompare(b.name, 'ar')),
    byMonth: [...months]
      .map(([k, v]) => ({ month: k, realized: money(v.realized), dividends: money(v.dividends), costs: money(v.costs) }))
      .sort((a, b) => a.month.localeCompare(b.month)),
  };
}

/** The last complete month before `today` ("YYYY-MM"). */
export const lastCompleteMonth = (today: IsoDate) => addDays(`${today.slice(0, 7)}-01` as IsoDate, -1).slice(0, 7);

export async function monthlyReport(q: Queryable, market: MarketData, portfolioId: number, month: string, today: IsoDate): Promise<MonthlyInvestmentReport> {
  const portfolio = await requirePortfolio(q, portfolioId);
  const { first, last } = monthBounds(month);
  const to = last < today ? last : today;
  const from = addDays(first, -1);
  const perf = await performanceReport(q, market, portfolioId, today, { from, to });
  const { l, c } = await loadComputed(q, market, portfolio, today, 'latest');

  const moves: MonthlyStockMove[] = perf.contributions
    .filter((x) => !(Money.of(x.startValue).isZero() && Money.of(x.bought).isZero() && Money.of(x.endValue).isZero()))
    .map((x) => {
      const base = Money.of(x.startValue).plus(x.bought);
      return { assetId: x.assetId, name: x.name, symbol: x.symbol, gain: x.gain, percent: base.isPositive() ? new FinanceDecimal(x.gain).dividedBy(base.toString()).times(100).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP).toFixed(2) : null };
    });
  const byGain = [...moves].sort((a, b) => Number(b.gain) - Number(a.gain));

  const sectorOf = new Map(l.assets.map((a) => [a.id, a.sector ?? null]));
  const weights = (key: 'startValue' | 'endValue') => {
    const total = perf.contributions.reduce((s, x) => s + Number(x[key]), 0);
    return total > 0 ? sectorWeights(perf.contributions.filter((x) => Number(x[key]) > 0).map((x) => ({ sector: sectorOf.get(x.assetId) ?? null, weight: (Number(x[key]) / total) * 100 }))) : [];
  };

  const names = new Map(l.assets.map((a) => [a.id, a.name]));
  const trades: MonthlyTrade[] = l.transactions
    .filter((t) => !t.reversedAt && (t.type === 'buy' || t.type === 'sell') && t.tradeDate >= first && t.tradeDate <= to)
    .map((t) => ({
      transactionId: t.id,
      date: t.tradeDate,
      type: t.type as 'buy' | 'sell',
      name: names.get(t.assetId!) ?? '',
      quantity: t.quantity ?? '0',
      price: t.unitPrice ?? '0',
      net: t.netAmount,
      realized: t.type === 'sell' ? (c.state.sales.get(t.id)?.realized ?? null) : null,
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.transactionId - b.transactionId);
  const dividendsNet = Money.sum(l.transactions.filter((t) => !t.reversedAt && t.type === 'dividend' && t.tradeDate >= first && t.tradeDate <= to).map((t) => t.netAmount)).toString();

  return {
    portfolioId,
    portfolioName: portfolio.name,
    month,
    from: first,
    to,
    partial: to < last,
    twr: perf.twr.percent,
    gain: perf.twr.gain,
    startValue: perf.twr.startValue,
    endValue: perf.twr.endValue,
    benchmarks: perf.benchmarks.filter((b) => b.id === 'EGX30' || b.id === 'EGX30TR' || b.id === 'tbill_91'),
    best: byGain.length && Number(byGain[0]!.gain) > 0 ? byGain[0]! : null,
    worst: byGain.length && Number(byGain.at(-1)!.gain) < 0 ? byGain.at(-1)! : null,
    fees: perf.fees,
    sectors: { start: weights('startValue'), end: weights('endValue') },
    trades,
    dividendsNet,
  };
}
