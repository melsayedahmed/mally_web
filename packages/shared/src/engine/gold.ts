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
import { t } from '../i18n';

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
          t('لا يمكن بيع {0} جرام عيار {1}؛ المتاح {2} جرام فقط', [gramsString(w), tx.karat, gramsString(s.weight)]),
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
  if (!w.greaterThan(0)) throw new FinancialRuleError('INVALID_INPUT', t('الوزن يجب أن يكون أكبر من صفر'), { field: 'weightGrams' });
  const price = Money.of(input.purchasePrice);
  if (price.isNegative()) throw new FinancialRuleError('INVALID_INPUT', t('سعر الشراء لا يمكن أن يكون سالباً'), { field: 'purchasePrice' });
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
  if (!w.greaterThan(0)) throw new FinancialRuleError('INVALID_INPUT', t('الوزن يجب أن يكون أكبر من صفر'), { field: 'weightGrams' });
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
  /**
   * Current value of all the gold: priced pieces at their sale value, pieces
   * without a price at what was paid (never a misleading zero). The one gold
   * value of the gold page, the dashboard, the monthly report, the export and
   * the admin totals.
   */
  estimatedCurrentValue: MoneyString;
  /** Σ sale value of the priced pieces only (the workbook's «إجمالي سعر بيع الذهب», SUM(IFERROR(D, 0))). */
  pricedValue: MoneyString;
  /** Σ purchase price of the pieces without a price (counted at cost in estimatedCurrentValue). */
  unpricedCost: MoneyString;
  /** Σ (sale value − purchase price) over valued transactions (unrealized: nothing was sold). */
  totalProfit: MoneyString;
  /** totalProfit ÷ invested capital of valued transactions × 100, 4 decimals (e.g. 7.1616). */
  profitPercent: string | null;
  valuedCount: number;
  /** Transactions without a price for their weight (at cost in the value; excluded from profit and profit %). */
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
  const unpricedCost = invested.minus(investedValued);
  return {
    transactionCount: count,
    totalGrams: gramsString(totalGrams),
    totalInvested: invested.toString(),
    averagePricePerGram: totalGrams.isZero() ? null : Money.fromDecimal(invested.toDecimal().dividedBy(totalGrams)).toString(),
    estimatedCurrentValue: value.plus(unpricedCost).toString(),
    pricedValue: value.toString(),
    unpricedCost: unpricedCost.toString(),
    totalProfit: profit.toString(),
    profitPercent: valued ? toPercentString(profit.ratioTo(investedValued), 4) : null,
    valuedCount: valued,
    unvaluedCount: count - valued,
    unvaluedGrams: gramsString(unvaluedGrams),
    currentGoldPrice: currentGoldPrice === null ? null : Money.of(currentGoldPrice).toString(),
  };
}

// =====================================================================
// Gold calculator (حاسبة الذهب) — the workbook's calculator sheet
// =====================================================================
//
//   L2 = gold buy price per gram, L3 = gold sell price per gram (24K, the
//        latest «سعر الذهب اليوم»)
//   per weight N: commission O and cash back P per gram
//   buy  R = (L2 + O) × N        sell S = (L3 + P) × N
//
// A purchase's current sale value (the workbook's column D) is S of the row
// with exactly its weight. The workbook formula INDEX($R:$R, …) points at the
// buy column; the owner's own figures (1 g → 7,337, 5 g → 36,685) are the
// sell column, so S is used. Values are exact decimals; a purchase's sale
// value is rounded half-up to the piaster.

/** At most 4 decimals for commission and cash back; grams keep 3 (milligrams). */
export const GOLD_CALCULATOR_AMOUNT_SCALE = 4;
const CALCULATOR_AMOUNT_PATTERN = /^\d{1,12}(\.\d{1,4})?$/;

export function isValidCalculatorAmount(value: unknown): value is string {
  return typeof value === 'string' && CALCULATOR_AMOUNT_PATTERN.test(value);
}

/** A decimal as written, without trailing zeros or exponent: "28.50" → "28.5", "7337.000" → "7337". */
export function exactDecimal(value: string): string {
  return new FinanceDecimal(value).toFixed();
}

/** One row of the calculator as stored: a weight of one karat with its commission and cash back per gram. */
export interface GoldCalculatorRow {
  weightGrams: string;
  commissionPerGram: string;
  cashbackPerGram: string;
  /** The karat it prices (each karat has its own rows, 0135); missing = 24 (rows read before karats). */
  karat?: GoldKarat;
}

/** L2 / L3: the gold price per gram the calculator works from (the latest «سعر الذهب اليوم» of the row's karat). */
export interface GoldCalculatorPrices {
  buyPricePerGram: MoneyInput;
  sellPricePerGram: MoneyInput;
}

/** R and S of a row, exact; null without today's price (never guessed). */
export function calculatorRowTotals(row: GoldCalculatorRow, prices: GoldCalculatorPrices | null): { buyPrice: string | null; sellPrice: string | null } {
  if (!prices) return { buyPrice: null, sellPrice: null };
  const w = grams(row.weightGrams);
  return {
    buyPrice: new FinanceDecimal(prices.buyPricePerGram.toString()).plus(row.commissionPerGram).times(w).toFixed(),
    sellPrice: new FinanceDecimal(prices.sellPricePerGram.toString()).plus(row.cashbackPerGram).times(w).toFixed(),
  };
}

export interface GoldCalculatorRowQuote {
  weightGrams: string;
  /** (L2 + commission) × weight, exact. At the row's own weight: R. */
  purchasePrice: string;
  /** (L3 + cash back) × weight, exact. At the row's own weight: S. */
  salePrice: string;
  /** salePrice − purchasePrice, exact. */
  difference: string;
  /** L2 */
  buyGoldPricePerGram: MoneyString;
  /** L3 */
  sellGoldPricePerGram: MoneyString;
  /** purchasePrice in piasters (half-up): what a purchase records. */
  purchaseAmount: MoneyString;
  /** salePrice in piasters (half-up). */
  saleAmount: MoneyString;
}

/** A row's buy and sell amounts for its weight or another one (its per-gram commission and cash back apply). */
export function quoteFromCalculatorRow(row: GoldCalculatorRow, prices: GoldCalculatorPrices, weightGrams: string = row.weightGrams): GoldCalculatorRowQuote {
  const w = grams(weightGrams);
  if (!w.greaterThan(0)) throw new FinancialRuleError('INVALID_INPUT', t('الوزن يجب أن يكون أكبر من صفر'), { field: 'weightGrams' });
  const totals = calculatorRowTotals({ ...row, weightGrams: gramsString(w) }, prices);
  const purchase = new FinanceDecimal(totals.buyPrice!);
  const sale = new FinanceDecimal(totals.sellPrice!);
  return {
    weightGrams: gramsString(w),
    purchasePrice: purchase.toFixed(),
    salePrice: sale.toFixed(),
    difference: sale.minus(purchase).toFixed(),
    buyGoldPricePerGram: Money.of(prices.buyPricePerGram).toString(),
    sellGoldPricePerGram: Money.of(prices.sellPricePerGram).toString(),
    purchaseAmount: Money.fromDecimal(purchase).toString(),
    saleAmount: Money.fromDecimal(sale).toString(),
  };
}

/** Where a piece's current value comes from: gold's calculator or weight list, or silver's latest price per gram. */
export type GoldValueSource = 'calculator' | 'weight_list' | 'market_price';

/**
 * A purchase's current sale value (the workbook's column D): S of the
 * calculator row of its karat with exactly its weight (with that karat's
 * latest price), otherwise the weight-price list (karat + exact weight),
 * otherwise none — never an estimate. Weights compare as exact decimals
 * ("5" = "5.000"; 4.999 matches nothing).
 *
 * `prices` is the 24K price (the calculator before karats); `pricesByKarat`,
 * when given, holds each karat's own latest price and is used instead.
 */
export function goldPurchaseSaleValue(
  purchase: { karat: GoldKarat; weightGrams: GramsString },
  sources: {
    calculator: Iterable<GoldCalculatorRow>;
    prices: GoldCalculatorPrices | null;
    pricesByKarat?: Partial<Record<GoldKarat, GoldCalculatorPrices | null>>;
    weightPrices: Iterable<GoldWeightPrice>;
  },
): { saleValue: MoneyString | null; valueSource: GoldValueSource | null } {
  const prices = sources.pricesByKarat ? (sources.pricesByKarat[purchase.karat] ?? null) : purchase.karat === 24 ? sources.prices : null;
  if (prices) {
    const w = grams(purchase.weightGrams);
    for (const row of sources.calculator) {
      if ((row.karat ?? 24) === purchase.karat && grams(row.weightGrams).equals(w)) {
        return { saleValue: Money.fromDecimal(calculatorRowTotals(row, prices).sellPrice!).toString(), valueSource: 'calculator' };
      }
    }
  }
  const listed = lookupWeightPrice(purchase.karat, purchase.weightGrams, sources.weightPrices);
  return listed === null ? { saleValue: null, valueSource: null } : { saleValue: listed, valueSource: 'weight_list' };
}

/** The calculator's starting rows (seeded per account by migration 0052, exactly once). */
export const GOLD_CALCULATOR_SEED: readonly GoldCalculatorRow[] = [
  { weightGrams: '1', commissionPerGram: '185', cashbackPerGram: '28.5' },
  { weightGrams: '2.5', commissionPerGram: '110', cashbackPerGram: '28.5' },
  { weightGrams: '5', commissionPerGram: '85', cashbackPerGram: '28.5' },
  { weightGrams: '10', commissionPerGram: '82', cashbackPerGram: '28.5' },
  { weightGrams: '20', commissionPerGram: '80', cashbackPerGram: '28.5' },
  { weightGrams: '31.1', commissionPerGram: '79', cashbackPerGram: '28.5' },
  { weightGrams: '50', commissionPerGram: '77', cashbackPerGram: '28.5' },
  { weightGrams: '100', commissionPerGram: '75', cashbackPerGram: '28.5' },
  { weightGrams: '116.65', commissionPerGram: '65', cashbackPerGram: '17' },
];

// =====================================================================
// Silver — valued by weight at the latest price of its own fineness
// =====================================================================

/**
 * A silver piece's current value: its weight × the latest sell price per gram
 * recorded for exactly its fineness (999, 925, …). Silver is never valued
 * from a gold price, another fineness's price or a karat ratio; without a
 * price for its fineness there is no value (the piece counts at cost) —
 * never an estimate.
 */
export function silverPieceSaleValue(
  piece: { karat: number; weightGrams: GramsString },
  latestSilverPrices: Iterable<{ karat: number; sellPricePerGram: MoneyInput }>,
): { saleValue: MoneyString | null; valueSource: GoldValueSource | null } {
  for (const p of latestSilverPrices) {
    if (p.karat === piece.karat) return { saleValue: goldDealValue(piece.weightGrams, p.sellPricePerGram), valueSource: 'market_price' };
  }
  return { saleValue: null, valueSource: null };
}
