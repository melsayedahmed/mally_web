/**
 * Gold sales and realized profit, per piece (the owner's decision): every sale
 * names the purchase (piece) it comes from.
 *
 *   cost of a sale       = the piece's cost × weight sold ÷ the piece's weight
 *   realized profit      = net proceeds − cost of the gold sold
 *   net proceeds         = gross proceeds − sale fees
 *
 * A piece's cost is what was paid for it (commission and making charges are
 * part of that total, so they count once). A sale's fees are deducted once,
 * from its gross proceeds. Today's gold price never enters realized profit:
 * only the recorded purchase and sale amounts do.
 *
 * Cost is allocated cumulatively in date order (then id): after each sale the
 * piece's allocated cost is round(cost × grams sold so far ÷ weight), so a
 * piece sold in full — in one sale or several — allocates exactly its cost,
 * never a piaster more or less. What remains of a piece keeps its remaining
 * cost and is valued like any piece (summarizeGoldPortfolio, by its remaining
 * weight).
 *
 * A sale without a known piece (recorded before sales named their piece) has
 * no cost basis: its realized profit is unavailable, never estimated.
 */
import type Decimal from 'decimal.js';
import type { IsoDate } from '../dates';
import type { MetalPurity } from '../enums';
import { FinancialRuleError } from '../errors';
import { FinanceDecimal, Money, type MoneyInput, type MoneyString, toPercentString } from '../money';
import { GOLD_WEIGHT_SCALE, type GramsString } from './gold';
import { t as tl } from '../i18n';

const g = (v: GramsString | Decimal) => new FinanceDecimal(v);
const gramsString = (v: Decimal): GramsString => v.toFixed(GOLD_WEIGHT_SCALE);
const byDateThenId = (a: { date: IsoDate; id: number }, b: { date: IsoDate; id: number }) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id);

export interface GoldPiece {
  id: number;
  date: IsoDate;
  karat: MetalPurity;
  weightGrams: GramsString;
  /** Total paid for the piece (its cost). */
  purchasePrice: MoneyInput;
}

export interface GoldSaleRecord {
  id: number;
  date: IsoDate;
  karat: MetalPurity;
  weightGrams: GramsString;
  /** The piece sold from; null for a sale recorded before sales named their piece. */
  sourcePurchaseId: number | null;
  /** Gross proceeds − sale fees (what reached the wallet, if one was chosen). */
  netProceeds: MoneyInput;
  saleFees: MoneyInput;
}

/** What is left of a piece after its sales. */
export interface GoldPiecePosition {
  soldGrams: GramsString;
  remainingGrams: GramsString;
  /** Cost allocated to its sales so far. */
  costOfSold: MoneyString;
  /** cost − costOfSold: the cost of what is still held. */
  remainingCost: MoneyString;
  saleCount: number;
}

export interface GoldSaleOutcome {
  grossProceeds: MoneyString;
  netProceeds: MoneyString;
  saleFees: MoneyString;
  /** Gross proceeds ÷ weight sold (display, 2 dp). */
  grossPricePerGram: MoneyString;
  /** 'piece': cost from the piece sold; 'unavailable': no piece is known, so no cost and no profit. */
  costBasis: 'piece' | 'unavailable';
  costOfSold: MoneyString | null;
  realizedProfit: MoneyString | null;
  /** realizedProfit ÷ costOfSold × 100 (2 dp); null without a cost or when it is 0. */
  realizedPercent: string | null;
}

export interface GoldSalesAllocation {
  /** Every piece, by purchase id (unsold pieces included). */
  positions: Map<number, GoldPiecePosition>;
  /** Every sale, by sale id. */
  outcomes: Map<number, GoldSaleOutcome>;
}

/** Grams of a piece still available to sell, leaving out one sale (the one being edited). */
export function goldPieceAvailableGrams(piece: Pick<GoldPiece, 'id' | 'weightGrams'>, sales: Iterable<Pick<GoldSaleRecord, 'id' | 'sourcePurchaseId' | 'weightGrams'>>, exceptSaleId: number | null = null): GramsString {
  let sold = g('0');
  for (const s of sales) if (s.sourcePurchaseId === piece.id && s.id !== exceptSaleId) sold = sold.plus(g(s.weightGrams));
  return gramsString(g(piece.weightGrams).minus(sold));
}

export function allocateGoldSales(pieces: Iterable<GoldPiece>, sales: Iterable<GoldSaleRecord>): GoldSalesAllocation {
  const pieceList = [...pieces];
  const known = new Set(pieceList.map((p) => p.id));
  const byPiece = new Map<number, GoldSaleRecord[]>();
  const outcomes = new Map<number, GoldSaleOutcome>();

  for (const s of sales) {
    const net = Money.of(s.netProceeds);
    const fees = Money.of(s.saleFees);
    const gross = net.plus(fees);
    // Until its piece is known to be on record, a sale has no cost and no profit.
    outcomes.set(s.id, {
      grossProceeds: gross.toString(),
      netProceeds: net.toString(),
      saleFees: fees.toString(),
      grossPricePerGram: Money.fromDecimal(gross.toDecimal().dividedBy(g(s.weightGrams))).toString(),
      costBasis: 'unavailable',
      costOfSold: null,
      realizedProfit: null,
      realizedPercent: null,
    });
    if (s.sourcePurchaseId !== null && known.has(s.sourcePurchaseId)) byPiece.set(s.sourcePurchaseId, [...(byPiece.get(s.sourcePurchaseId) ?? []), s]);
  }

  const positions = new Map<number, GoldPiecePosition>();
  for (const piece of pieceList) {
    const weight = g(piece.weightGrams);
    const cost = Money.of(piece.purchasePrice);
    let sold = g('0');
    let allocated = Money.zero();
    const own = (byPiece.get(piece.id) ?? []).sort(byDateThenId);
    for (const s of own) {
      sold = sold.plus(g(s.weightGrams));
      if (sold.greaterThan(weight)) {
        throw new FinancialRuleError('INSUFFICIENT_GOLD', tl('مبيعات القطعة ({0} جم) أكبر من وزنها ({1} جم)', [gramsString(sold), gramsString(weight)]), { purchaseId: piece.id });
      }
      // Cumulative: the piece's cost × grams sold so far ÷ its weight, rounded once (all of it when fully sold).
      const allocatedAfter = sold.equals(weight) ? cost : Money.fromDecimal(cost.toDecimal().times(sold).dividedBy(weight));
      const costOfSold = allocatedAfter.minus(allocated);
      allocated = allocatedAfter;
      const outcome = outcomes.get(s.id)!;
      const profit = Money.of(outcome.netProceeds).minus(costOfSold);
      outcomes.set(s.id, {
        ...outcome,
        costBasis: 'piece',
        costOfSold: costOfSold.toString(),
        realizedProfit: profit.toString(),
        realizedPercent: costOfSold.isZero() ? null : toPercentString(profit.ratioTo(costOfSold)),
      });
    }
    positions.set(piece.id, {
      soldGrams: gramsString(sold),
      remainingGrams: gramsString(weight.minus(sold)),
      costOfSold: allocated.toString(),
      remainingCost: cost.minus(allocated).toString(),
      saleCount: own.length,
    });
  }
  return { positions, outcomes };
}

export interface GoldRealizedSummary {
  saleCount: number;
  soldGrams: GramsString;
  grossProceeds: MoneyString;
  saleFees: MoneyString;
  netProceeds: MoneyString;
  /** Σ cost of the gold sold, over sales with a known piece. */
  costOfSold: MoneyString;
  /** Σ realized profit over sales with a known piece. */
  realizedProfit: MoneyString;
  /** realizedProfit ÷ costOfSold × 100 (2 dp). */
  realizedPercent: string | null;
  /** Sales with no known piece: in the proceeds, not in cost or profit. */
  unavailableCount: number;
  unavailableNetProceeds: MoneyString;
}

export function summarizeGoldSales(sales: Iterable<{ weightGrams: GramsString } & GoldSaleOutcome>): GoldRealizedSummary {
  let count = 0;
  let grams = g('0');
  let gross = Money.zero();
  let fees = Money.zero();
  let net = Money.zero();
  let cost = Money.zero();
  let profit = Money.zero();
  let unavailable = 0;
  let unavailableNet = Money.zero();
  for (const s of sales) {
    count++;
    grams = grams.plus(g(s.weightGrams));
    gross = gross.plus(s.grossProceeds);
    fees = fees.plus(s.saleFees);
    net = net.plus(s.netProceeds);
    if (s.costBasis === 'piece') {
      cost = cost.plus(s.costOfSold!);
      profit = profit.plus(s.realizedProfit!);
    } else {
      unavailable++;
      unavailableNet = unavailableNet.plus(s.netProceeds);
    }
  }
  return {
    saleCount: count,
    soldGrams: gramsString(grams),
    grossProceeds: gross.toString(),
    saleFees: fees.toString(),
    netProceeds: net.toString(),
    costOfSold: cost.toString(),
    realizedProfit: profit.toString(),
    realizedPercent: cost.isZero() ? null : toPercentString(profit.ratioTo(cost)),
    unavailableCount: unavailable,
    unavailableNetProceeds: unavailableNet.toString(),
  };
}

// =====================================================================
// Gold profit and loss report
// =====================================================================

export type GoldReportGranularity = 'day' | 'month' | 'year';

export interface GoldReportFilters {
  from: IsoDate | null;
  to: IsoDate | null;
  type: 'all' | 'buy' | 'sell';
  karat: MetalPurity | null;
  /** 'all', 'none' (no wallet involved) or one wallet id. */
  wallet: 'all' | 'none' | number;
  granularity: GoldReportGranularity;
}

/** One purchase or sale as the report lists it. */
export interface GoldReportRow {
  kind: 'buy' | 'sell';
  id: number;
  date: IsoDate;
  karat: MetalPurity;
  weightGrams: GramsString;
  /** Buy: price paid per gram. Sell: gross proceeds per gram. */
  unitPrice: MoneyString;
  /** Buy: commission over the gold price (null when the gold price was not recorded). Sell: sale fees. */
  fees: MoneyString | null;
  /** Sell only: before fees. */
  grossAmount: MoneyString | null;
  /** Buy: total paid. Sell: net proceeds. This is what moved the wallet, when there is one. */
  total: MoneyString;
  walletId: number | null;
  walletName: string | null;
  description: string | null;
  /** Sell only: the piece sold from. */
  sourcePurchaseId: number | null;
  costOfSold: MoneyString | null;
  realizedProfit: MoneyString | null;
  costBasis: 'piece' | 'unavailable' | null;
}

export interface GoldReportPeriod {
  /** YYYY-MM-DD, YYYY-MM or YYYY. */
  key: string;
  purchaseCount: number;
  purchaseGrams: GramsString;
  purchaseCost: MoneyString;
  saleCount: number;
  saleGrams: GramsString;
  grossProceeds: MoneyString;
  netProceeds: MoneyString;
  costOfSold: MoneyString;
  realizedProfit: MoneyString;
}

export interface GoldReportTotals extends Omit<GoldReportPeriod, 'key'> {
  saleFees: MoneyString;
  unavailableCount: number;
}

const periodKey = (date: IsoDate, granularity: GoldReportGranularity) => (granularity === 'year' ? date.slice(0, 4) : granularity === 'month' ? date.slice(0, 7) : date);

function emptyTotals(): GoldReportTotals {
  return {
    purchaseCount: 0,
    purchaseGrams: '0.000',
    purchaseCost: '0.00',
    saleCount: 0,
    saleGrams: '0.000',
    grossProceeds: '0.00',
    saleFees: '0.00',
    netProceeds: '0.00',
    costOfSold: '0.00',
    realizedProfit: '0.00',
    unavailableCount: 0,
  };
}

function add(t: GoldReportTotals, r: GoldReportRow): GoldReportTotals {
  const plus = (a: MoneyString, b: MoneyInput | null) => Money.of(a).plus(b ?? '0').toString();
  const grams = (a: GramsString) => gramsString(g(a).plus(g(r.weightGrams)));
  if (r.kind === 'buy') return { ...t, purchaseCount: t.purchaseCount + 1, purchaseGrams: grams(t.purchaseGrams), purchaseCost: plus(t.purchaseCost, r.total) };
  return {
    ...t,
    saleCount: t.saleCount + 1,
    saleGrams: grams(t.saleGrams),
    grossProceeds: plus(t.grossProceeds, r.grossAmount),
    saleFees: plus(t.saleFees, r.fees),
    netProceeds: plus(t.netProceeds, r.total),
    costOfSold: plus(t.costOfSold, r.costOfSold),
    realizedProfit: plus(t.realizedProfit, r.realizedProfit),
    unavailableCount: t.unavailableCount + (r.costBasis === 'unavailable' ? 1 : 0),
  };
}

export function matchesGoldReportFilters(r: GoldReportRow, f: GoldReportFilters): boolean {
  if (f.from && r.date < f.from) return false;
  if (f.to && r.date > f.to) return false;
  if (f.type !== 'all' && r.kind !== f.type) return false;
  if (f.karat !== null && r.karat !== f.karat) return false;
  if (f.wallet === 'none' && r.walletId !== null) return false;
  if (typeof f.wallet === 'number' && r.walletId !== f.wallet) return false;
  return true;
}

/** Filtered rows (newest first), their totals, and the totals per day / month / year (oldest first). */
export function buildGoldReport(rows: Iterable<GoldReportRow>, filters: GoldReportFilters): { rows: GoldReportRow[]; totals: GoldReportTotals; periods: GoldReportPeriod[] } {
  const selected = [...rows].filter((r) => matchesGoldReportFilters(r, filters)).sort((a, b) => -byDateThenId(a, b) || (a.kind === b.kind ? 0 : a.kind === 'sell' ? -1 : 1));
  const periods = new Map<string, GoldReportTotals>();
  let totals = emptyTotals();
  for (const r of selected) {
    totals = add(totals, r);
    const key = periodKey(r.date, filters.granularity);
    periods.set(key, add(periods.get(key) ?? emptyTotals(), r));
  }
  return {
    rows: selected,
    totals,
    periods: [...periods.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, t]) => ({
        key,
        purchaseCount: t.purchaseCount,
        purchaseGrams: t.purchaseGrams,
        purchaseCost: t.purchaseCost,
        saleCount: t.saleCount,
        saleGrams: t.saleGrams,
        grossProceeds: t.grossProceeds,
        netProceeds: t.netProceeds,
        costOfSold: t.costOfSold,
        realizedProfit: t.realizedProfit,
      })),
  };
}
