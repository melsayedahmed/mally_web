/**
 * Gold investments. Gold is an asset: purchases are not consumption expenses
 * and sales are not income. Holdings use the weighted-average cost method per
 * karat. Weights are grams with 3 decimal places (milligram precision).
 */
import type Decimal from 'decimal.js';
import { FinancialRuleError } from '../errors';
import { type GoldKarat, type GoldTransactionType } from '../enums';
import type { IsoDate } from '../dates';
import { FinanceDecimal, Money, type MoneyInput, type MoneyString, toPercentString } from '../money';

export const GOLD_WEIGHT_SCALE = 3;
export type GramsString = string;
const GRAMS_PATTERN = /^\d+(\.\d{1,3})?$/;

export function isValidGrams(value: unknown): value is GramsString {
  return typeof value === 'string' && GRAMS_PATTERN.test(value);
}

function grams(value: GramsString | Decimal): Decimal {
  if (typeof value === 'string' && !isValidGrams(value)) throw new RangeError(`Invalid gold weight "${value}"`);
  return new FinanceDecimal(value);
}

function gramsString(value: Decimal): GramsString {
  return value.toFixed(GOLD_WEIGHT_SCALE);
}

/** Cash value of a gold deal: weight × (price per gram + workmanship per gram), rounded to piasters. */
export function goldDealValue(
  weightGrams: GramsString,
  pricePerGram: MoneyInput,
  workmanshipPerGram: MoneyInput = '0',
): MoneyString {
  const perGram = Money.of(pricePerGram).plus(workmanshipPerGram).toDecimal();
  return Money.fromDecimal(grams(weightGrams).times(perGram)).toString();
}

/** Equivalent weight of pure (24K) gold. */
export function pureGoldEquivalent(weightGrams: GramsString, karat: GoldKarat): GramsString {
  return gramsString(
    grams(weightGrams).times(karat).dividedBy(24).toDecimalPlaces(GOLD_WEIGHT_SCALE, FinanceDecimal.ROUND_HALF_UP),
  );
}

export interface GoldTransactionInput {
  id?: number;
  date: IsoDate;
  type: GoldTransactionType;
  karat: GoldKarat;
  weightGrams: GramsString;
  /** Actual cash paid (buy) or received (sell). */
  totalAmount: MoneyInput;
}

export interface GoldHolding {
  karat: GoldKarat;
  weightGrams: GramsString;
  costBasis: MoneyString;
  /** costBasis / weight, 2 dp. Null when nothing is held. */
  averageCostPerGram: MoneyString | null;
  realizedGain: MoneyString;
}

export interface GoldHoldingsSummary {
  holdings: GoldHolding[];
  totalCostBasis: MoneyString;
  totalRealizedGain: MoneyString;
  totalPureGrams: GramsString;
}

/**
 * Replay gold transactions (date order, then id) into holdings per karat.
 * Selling reduces cost basis proportionally at the average cost; selling more
 * than is held is rejected.
 */
export function computeGoldHoldings(transactions: Iterable<GoldTransactionInput>): GoldHoldingsSummary {
  const ordered = [...transactions].sort(
    (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.id ?? 0) - (b.id ?? 0)),
  );
  const state = new Map<GoldKarat, { weight: Decimal; cost: Money; realized: Money }>();

  for (const tx of ordered) {
    const s = state.get(tx.karat) ?? {
      weight: new FinanceDecimal(0),
      cost: Money.zero(),
      realized: Money.zero(),
    };
    const w = grams(tx.weightGrams);
    if (!w.greaterThan(0)) throw new RangeError('Gold weight must be positive');
    const amount = Money.of(tx.totalAmount);

    if (tx.type === 'buy') {
      s.weight = s.weight.plus(w);
      s.cost = s.cost.plus(amount);
    } else {
      if (w.greaterThan(s.weight)) {
        throw new FinancialRuleError(
          'INSUFFICIENT_GOLD',
          `لا يمكن بيع ${gramsString(w)} جرام عيار ${tx.karat}؛ المتاح ${gramsString(s.weight)} جرام فقط`,
        );
      }
      const costRemoved = w.equals(s.weight)
        ? s.cost
        : Money.fromDecimal(s.cost.toDecimal().times(w).dividedBy(s.weight));
      s.weight = s.weight.minus(w);
      s.cost = s.cost.minus(costRemoved);
      s.realized = s.realized.plus(amount.minus(costRemoved));
    }
    state.set(tx.karat, s);
  }

  const holdings: GoldHolding[] = [...state.entries()]
    .sort(([a], [b]) => a - b)
    .map(([karat, s]) => ({
      karat,
      weightGrams: gramsString(s.weight),
      costBasis: s.cost.toString(),
      averageCostPerGram: s.weight.isZero() ? null : Money.fromDecimal(s.cost.toDecimal().dividedBy(s.weight)).toString(),
      realizedGain: s.realized.toString(),
    }));

  return {
    holdings,
    totalCostBasis: Money.sum(holdings.map((h) => h.costBasis)).toString(),
    totalRealizedGain: Money.sum(holdings.map((h) => h.realizedGain)).toString(),
    totalPureGrams: gramsString(
      holdings.reduce(
        (acc, h) => acc.plus(new FinanceDecimal(pureGoldEquivalent(h.weightGrams, h.karat))),
        new FinanceDecimal(0),
      ),
    ),
  };
}

export interface GoldValuationLine extends GoldHolding {
  /** Price per gram the market would pay you (sell price). Null when unknown. */
  marketPricePerGram: MoneyString | null;
  marketValue: MoneyString | null;
  unrealizedGain: MoneyString | null;
}

export interface GoldValuation {
  lines: GoldValuationLine[];
  /** Sum over karats with a known price. */
  totalMarketValue: MoneyString;
  totalUnrealizedGain: MoneyString;
  /** True when every held karat had a price. */
  complete: boolean;
}

/** Value holdings at current market sell prices per gram. */
export function valueGoldHoldings(
  holdings: Iterable<GoldHolding>,
  sellPricePerGram: Partial<Record<GoldKarat, MoneyInput>>,
): GoldValuation {
  let complete = true;
  const lines = [...holdings].map((h): GoldValuationLine => {
    const price = sellPricePerGram[h.karat];
    if (price === undefined) {
      if (!new FinanceDecimal(h.weightGrams).isZero()) complete = false;
      return { ...h, marketPricePerGram: null, marketValue: null, unrealizedGain: null };
    }
    const value = goldDealValue(h.weightGrams, price);
    return {
      ...h,
      marketPricePerGram: Money.of(price).toString(),
      marketValue: value,
      unrealizedGain: Money.of(value).minus(h.costBasis).toString(),
    };
  });
  return {
    lines,
    totalMarketValue: Money.sum(lines.flatMap((l) => (l.marketValue ? [l.marketValue] : []))).toString(),
    totalUnrealizedGain: Money.sum(lines.flatMap((l) => (l.unrealizedGain ? [l.unrealizedGain] : []))).toString(),
    complete,
  };
}

// =====================================================================
// Purchase analysis, calculator, weight-price lookup and portfolio summary
// =====================================================================

export interface GoldPurchaseInput {
  weightGrams: GramsString;
  /** Total amount paid. */
  purchasePrice: MoneyInput;
  /** Market gold price per gram at the time of purchase; null when not recorded. */
  goldPricePerGram: MoneyInput | null;
}

export interface GoldPurchaseAnalysis {
  /** Purchase Price ÷ Weight (display, 2 dp). */
  pricePerGram: MoneyString;
  /** Price per gram − gold price at purchase (display, 2 dp); null without a gold price. */
  commissionPerGram: MoneyString | null;
  /**
   * Commission per gram × weight, computed from the unrounded per-gram values,
   * i.e. exactly Purchase Price − Gold Price × Weight (rounded once, half-up).
   * Null when the gold price at purchase was not recorded (never guessed).
   */
  commission: MoneyString | null;
  /** Current sale value from the weight-price table; null when no weight matches. */
  saleValue: MoneyString | null;
  /** Sale value − purchase price; null without a sale value. */
  profit: MoneyString | null;
  /** profit ÷ purchase price × 100; null without a sale value or when the price is 0. */
  profitPercent: string | null;
}

export function analyzeGoldPurchase(input: GoldPurchaseInput, saleValue: MoneyInput | null): GoldPurchaseAnalysis {
  const w = grams(input.weightGrams);
  if (!w.greaterThan(0)) throw new FinancialRuleError('INVALID_INPUT', 'الوزن يجب أن يكون أكبر من صفر', { field: 'weightGrams' });
  const price = Money.of(input.purchasePrice);
  if (price.isNegative()) throw new FinancialRuleError('INVALID_INPUT', 'سعر الشراء لا يمكن أن يكون سالباً', { field: 'purchasePrice' });
  const goldPrice = input.goldPricePerGram === null || input.goldPricePerGram === '' ? null : Money.of(input.goldPricePerGram).toDecimal();

  const ppgExact = price.toDecimal().dividedBy(w);
  const cpgExact = goldPrice === null ? null : ppgExact.minus(goldPrice);
  const sale = saleValue === null ? null : Money.of(saleValue);
  const profit = sale === null ? null : sale.minus(price);
  return {
    pricePerGram: Money.fromDecimal(ppgExact).toString(),
    commissionPerGram: cpgExact === null ? null : Money.fromDecimal(cpgExact).toString(),
    commission: cpgExact === null ? null : Money.fromDecimal(cpgExact.times(w)).toString(),
    saleValue: sale?.toString() ?? null,
    profit: profit?.toString() ?? null,
    profitPercent: profit === null ? null : toPercentString(profit.ratioTo(price)),
  };
}

export interface GoldCalculatorInput {
  weightGrams: GramsString;
  /** Gold price per gram when buying. */
  purchaseGoldPrice?: MoneyInput | null;
  /** Commission per gram added when buying. */
  commissionPerGram?: MoneyInput | null;
  /** Gold price per gram when selling. */
  saleGoldPrice?: MoneyInput | null;
  /** Cashback per gram added when selling. */
  cashbackPerGram?: MoneyInput | null;
}

export interface GoldCalculatorResult {
  /** (Purchase Gold Price + Commission) × Weight; null without a purchase gold price. */
  purchasePrice: MoneyString | null;
  /** (Sale Gold Price + Cashback) × Weight; null without a sale gold price. */
  salePrice: MoneyString | null;
  /** salePrice − purchasePrice when both are known. */
  difference: MoneyString | null;
}

export function goldCalculator(input: GoldCalculatorInput): GoldCalculatorResult {
  const w = grams(input.weightGrams);
  if (!w.greaterThan(0)) throw new FinancialRuleError('INVALID_INPUT', 'الوزن يجب أن يكون أكبر من صفر', { field: 'weightGrams' });
  const side = (price: MoneyInput | null | undefined, extra: MoneyInput | null | undefined) =>
    price === null || price === undefined ? null : Money.fromDecimal(Money.of(price).plus(extra ?? '0').toDecimal().times(w));
  const purchase = side(input.purchaseGoldPrice, input.commissionPerGram);
  const sale = side(input.saleGoldPrice, input.cashbackPerGram);
  return {
    purchasePrice: purchase?.toString() ?? null,
    salePrice: sale?.toString() ?? null,
    difference: purchase && sale ? sale.minus(purchase).toString() : null,
  };
}

export interface GoldWeightPrice {
  karat: GoldKarat;
  weightGrams: GramsString;
  salePrice: MoneyInput;
}

/**
 * Sale price for a piece of exactly this karat and weight. Weights compare as
 * exact decimals ("8" = "8.000"). No match → null: a price is never invented.
 */
export function lookupWeightPrice(
  karat: GoldKarat,
  weightGrams: GramsString,
  table: Iterable<GoldWeightPrice>,
): MoneyString | null {
  const w = grams(weightGrams);
  for (const row of table) {
    if (row.karat === karat && grams(row.weightGrams).equals(w)) return Money.of(row.salePrice).toString();
  }
  return null;
}

export interface GoldPortfolioRow extends GoldPurchaseInput {
  saleValue: MoneyInput | null;
}

export interface GoldPortfolioSummary {
  transactionCount: number;
  totalGrams: GramsString;
  /** Σ purchase price (all transactions). */
  totalInvested: MoneyString;
  /** totalInvested ÷ totalGrams; null when there is no gold. */
  averagePricePerGram: MoneyString | null;
  /** Σ sale value of transactions whose weight has a price. */
  estimatedCurrentValue: MoneyString;
  /** Σ (sale value − purchase price) over valued transactions. */
  totalProfit: MoneyString;
  /** totalProfit ÷ invested capital of valued transactions × 100, 4 decimals (e.g. 7.1616). */
  profitPercent: string | null;
  valuedCount: number;
  /** Transactions without a matching weight price (excluded from value and profit). */
  unvaluedCount: number;
  unvaluedGrams: GramsString;
  /** Latest market price per gram, when one is recorded. */
  currentGoldPrice: MoneyString | null;
}

export function summarizeGoldPortfolio(rows: Iterable<GoldPortfolioRow>, currentGoldPrice: MoneyInput | null): GoldPortfolioSummary {
  let count = 0;
  let totalGrams = new FinanceDecimal(0);
  let invested = Money.zero();
  let value = Money.zero();
  let investedValued = Money.zero();
  let valued = 0;
  let unvaluedGrams = new FinanceDecimal(0);
  for (const r of rows) {
    count++;
    const w = grams(r.weightGrams);
    totalGrams = totalGrams.plus(w);
    invested = invested.plus(r.purchasePrice);
    if (r.saleValue === null) {
      unvaluedGrams = unvaluedGrams.plus(w);
      continue;
    }
    valued++;
    value = value.plus(r.saleValue);
    investedValued = investedValued.plus(r.purchasePrice);
  }
  const profit = value.minus(investedValued);
  return {
    transactionCount: count,
    totalGrams: gramsString(totalGrams),
    totalInvested: invested.toString(),
    averagePricePerGram: totalGrams.isZero() ? null : Money.fromDecimal(invested.toDecimal().dividedBy(totalGrams)).toString(),
    estimatedCurrentValue: value.toString(),
    totalProfit: profit.toString(),
    profitPercent: valued ? toPercentString(profit.ratioTo(investedValued), 4) : null,
    valuedCount: valued,
    unvaluedCount: count - valued,
    unvaluedGrams: gramsString(unvaluedGrams),
    currentGoldPrice: currentGoldPrice === null ? null : Money.of(currentGoldPrice).toString(),
  };
}
