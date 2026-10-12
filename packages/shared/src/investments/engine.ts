/**
 * EGX investment portfolios: the calculation engine (shared by the API, the
 * web forms and the tests). Pure functions, exact decimals only.
 *
 * Accounting model
 * - A portfolio has its own cash. Capital deposits add to it, withdrawals take
 *   from it; buying shares turns cash into holdings, selling turns them back.
 *   Deposits and withdrawals are the only flows across the portfolio boundary
 *   (contributions / withdrawals); none of them is income or an expense.
 * - Cost basis: weighted average cost. A purchase adds gross + fees + taxes to
 *   the holding's cost basis. A sale disposes of basis × (sold ÷ held),
 *   rounded to piasters (the whole basis when the position is closed, so no
 *   rounding residue is ever left), and realizes
 *   net proceeds (gross − fees − taxes) − disposed basis.
 * - Dividends are tracked separately from price gains: net = gross − fees − taxes.
 * - Stand-alone fees and taxes reduce cash and are costs of the portfolio.
 * - Identity (holdings valuation):
 *     value − net invested = realized + unrealized + net dividends − stand-alone fees − stand-alone taxes
 *   (trade fees and taxes are already inside cost basis and sale proceeds).
 * - Quantities: up to 4 decimal places; prices: up to 4; money: 2 (piasters).
 * - Reversed transactions are kept for the audit trail and ignored here.
 */
import type { IsoDate } from '../dates';
import { FinancialRuleError } from '../errors';
import { FinanceDecimal, Money, type MoneyString, toPercentString } from '../money';

export const INVESTMENT_TX_TYPES = ['deposit', 'withdrawal', 'buy', 'sell', 'dividend', 'fee', 'tax'] as const;
export type InvestmentTxType = (typeof INVESTMENT_TX_TYPES)[number];

export const INVESTMENT_TX_LABELS: Readonly<Record<InvestmentTxType, string>> = {
  deposit: 'إضافة رأس مال',
  withdrawal: 'سحب رأس مال',
  buy: 'شراء أسهم',
  sell: 'بيع أسهم',
  dividend: 'توزيعات أرباح',
  fee: 'رسوم',
  tax: 'ضرائب',
};

/** standalone: tracking only — no wallet is ever touched. linked: deposits / withdrawals may move money from / to a chosen wallet. */
export const INVESTMENT_FUNDING_MODES = ['standalone', 'linked'] as const;
export type InvestmentFundingMode = (typeof INVESTMENT_FUNDING_MODES)[number];

/** holdings: value = cash + shares × latest price. manual: value = the latest valuation you recorded (+ capital moved since). */
export const INVESTMENT_VALUATION_MODES = ['holdings', 'manual'] as const;
export type InvestmentValuationMode = (typeof INVESTMENT_VALUATION_MODES)[number];

/** Which price values a holding: the price you enter, or the configured market-data provider's quote. */
export const INVESTMENT_PRICE_SOURCES = ['manual', 'provider'] as const;
export type InvestmentPriceSource = (typeof INVESTMENT_PRICE_SOURCES)[number];

export const QUOTE_DATA_TYPES = ['real_time', 'delayed', 'end_of_day', 'manual'] as const;
export type QuoteDataType = (typeof QUOTE_DATA_TYPES)[number];
export const QUOTE_DATA_TYPE_LABELS: Readonly<Record<QuoteDataType, string>> = {
  real_time: 'لحظي',
  delayed: 'متأخر',
  end_of_day: 'سعر إغلاق',
  manual: 'سعر يدوي',
};

/** Provider quotes older than this many calendar days are stale (EGX trades Sunday–Thursday). */
export const PROVIDER_QUOTE_STALE_DAYS = 4;
/** Manual prices older than this are flagged as old (a reminder, not an error). */
export const MANUAL_PRICE_STALE_DAYS = 30;

export const QUANTITY_PATTERN = /^\d{1,14}(\.\d{1,4})?$/;
export const PRICE_PATTERN = /^\d{1,10}(\.\d{1,4})?$/;

/** Gross value of a trade: quantity × unit price, rounded half-up to piasters (the database checks the same rule). */
export function tradeGross(quantity: string, unitPrice: string): MoneyString {
  return Money.fromDecimal(new FinanceDecimal(quantity).times(unitPrice)).toString();
}

/** Cash effect magnitude of a transaction (what the database stores as net_amount). */
export function transactionNet(type: InvestmentTxType, gross: string, fees: string, taxes: string): MoneyString {
  const g = Money.of(gross);
  if (type === 'buy') return g.plus(fees).plus(taxes).toString();
  if (type === 'sell' || type === 'dividend') return g.minus(fees).minus(taxes).toString();
  return g.toString();
}

export interface InvestmentTxInput {
  id: number;
  type: InvestmentTxType;
  tradeDate: IsoDate;
  tradeTime?: string | null;
  assetId: number | null;
  quantity: string | null;
  unitPrice: string | null;
  grossAmount: string;
  fees: string;
  taxes: string;
  netAmount: string;
  reversedAt?: string | null;
}

/** Same-day order: money in before money out, purchases before sales (quantity is checked per transaction, cash at the end of each day). */
const DAY_ORDER: Record<InvestmentTxType, number> = { deposit: 0, dividend: 1, buy: 2, sell: 3, fee: 4, tax: 5, withdrawal: 6 };

export function sortInvestmentTransactions<T extends InvestmentTxInput>(txs: readonly T[]): T[] {
  return [...txs].sort(
    (a, b) =>
      a.tradeDate.localeCompare(b.tradeDate) ||
      DAY_ORDER[a.type] - DAY_ORDER[b.type] ||
      (a.tradeTime ?? '').localeCompare(b.tradeTime ?? '') ||
      a.id - b.id,
  );
}

export interface HoldingState {
  assetId: number;
  quantity: FinanceDecimal;
  costBasis: Money;
  realized: Money;
  dividends: Money;
  /** Fees and taxes paid on this holding's trades and dividends. */
  fees: Money;
  taxes: Money;
  bought: FinanceDecimal;
  sold: FinanceDecimal;
}

export interface PortfolioState {
  cash: Money;
  contributions: Money;
  withdrawals: Money;
  realized: Money;
  dividends: Money;
  /** Every fee and tax paid (trades, dividends and stand-alone). */
  feesPaid: Money;
  taxesPaid: Money;
  standaloneFees: Money;
  standaloneTaxes: Money;
  holdings: Map<number, HoldingState>;
  /** Each sale's result, by transaction id. */
  sales: Map<number, SaleResult>;
}

/** What one sale realized: net proceeds − the weighted-average cost of the shares sold (purchase fees and taxes included). */
export interface SaleResult {
  transactionId: number;
  assetId: number;
  quantity: string;
  /** Average cost per share just before the sale (4 decimals). */
  averageCost: string;
  /** Cost basis of the shares sold. */
  costOfSold: MoneyString;
  /** Gross − fees − taxes. */
  proceeds: MoneyString;
  realized: MoneyString;
}

export type InvestmentViolation =
  | { code: 'INSUFFICIENT_SHARES'; txId: number; assetId: number; date: IsoDate; held: string; requested: string }
  | { code: 'NEGATIVE_CASH'; date: IsoDate; cash: MoneyString }
  | { code: 'NEGATIVE_PROCEEDS'; txId: number };

export interface ReplayOptions {
  /** Called once per date after all its transactions (state is live: copy what you keep). */
  onDayEnd?: (date: IsoDate, state: PortfolioState) => void;
  /** Stop after this date (inclusive). */
  upTo?: IsoDate;
}

function emptyState(): PortfolioState {
  const z = Money.zero();
  return { cash: z, contributions: z, withdrawals: z, realized: z, dividends: z, feesPaid: z, taxesPaid: z, standaloneFees: z, standaloneTaxes: z, holdings: new Map(), sales: new Map() };
}

function holding(state: PortfolioState, assetId: number): HoldingState {
  let h = state.holdings.get(assetId);
  if (!h) {
    const zero = new FinanceDecimal(0);
    h = { assetId, quantity: zero, costBasis: Money.zero(), realized: Money.zero(), dividends: Money.zero(), fees: Money.zero(), taxes: Money.zero(), bought: zero, sold: zero };
    state.holdings.set(assetId, h);
  }
  return h;
}

/**
 * Replay a portfolio's (non-reversed) transactions in order. Returns the final
 * state and every rule broken on the way (selling more than held, cash below
 * zero at the end of a day) — the API rejects any write that would leave one.
 */
export function replayInvestments(txs: readonly InvestmentTxInput[], options: ReplayOptions = {}): { state: PortfolioState; violations: InvestmentViolation[] } {
  const state = emptyState();
  const violations: InvestmentViolation[] = [];
  const live = sortInvestmentTransactions(txs.filter((t) => !t.reversedAt && (!options.upTo || t.tradeDate <= options.upTo)));
  for (let i = 0; i < live.length; i++) {
    const t = live[i]!;
    const net = Money.of(t.netAmount);
    switch (t.type) {
      case 'deposit':
        state.cash = state.cash.plus(net);
        state.contributions = state.contributions.plus(net);
        break;
      case 'withdrawal':
        state.cash = state.cash.minus(net);
        state.withdrawals = state.withdrawals.plus(net);
        break;
      case 'buy': {
        const h = holding(state, t.assetId!);
        h.quantity = h.quantity.plus(t.quantity!);
        h.bought = h.bought.plus(t.quantity!);
        h.costBasis = h.costBasis.plus(net);
        h.fees = h.fees.plus(t.fees);
        h.taxes = h.taxes.plus(t.taxes);
        state.cash = state.cash.minus(net);
        state.feesPaid = state.feesPaid.plus(t.fees);
        state.taxesPaid = state.taxesPaid.plus(t.taxes);
        break;
      }
      case 'sell': {
        const h = holding(state, t.assetId!);
        const qty = new FinanceDecimal(t.quantity!);
        if (qty.gt(h.quantity)) {
          violations.push({ code: 'INSUFFICIENT_SHARES', txId: t.id, assetId: t.assetId!, date: t.tradeDate, held: h.quantity.toFixed(), requested: qty.toFixed() });
          break;
        }
        if (Money.of(t.grossAmount).minus(t.fees).minus(t.taxes).isNegative()) violations.push({ code: 'NEGATIVE_PROCEEDS', txId: t.id });
        const disposed = qty.eq(h.quantity) ? h.costBasis : h.costBasis.times(qty.dividedBy(h.quantity));
        const gain = net.minus(disposed);
        state.sales.set(t.id, {
          transactionId: t.id,
          assetId: t.assetId!,
          quantity: qty.toFixed(),
          averageCost: h.costBasis.toDecimal().dividedBy(h.quantity).toDecimalPlaces(4, FinanceDecimal.ROUND_HALF_UP).toFixed(4),
          costOfSold: disposed.toString(),
          proceeds: net.toString(),
          realized: gain.toString(),
        });
        h.quantity = h.quantity.minus(qty);
        h.sold = h.sold.plus(qty);
        h.costBasis = h.costBasis.minus(disposed);
        h.realized = h.realized.plus(gain);
        h.fees = h.fees.plus(t.fees);
        h.taxes = h.taxes.plus(t.taxes);
        state.realized = state.realized.plus(gain);
        state.cash = state.cash.plus(net);
        state.feesPaid = state.feesPaid.plus(t.fees);
        state.taxesPaid = state.taxesPaid.plus(t.taxes);
        break;
      }
      case 'dividend': {
        const h = holding(state, t.assetId!);
        h.dividends = h.dividends.plus(net);
        h.fees = h.fees.plus(t.fees);
        h.taxes = h.taxes.plus(t.taxes);
        state.dividends = state.dividends.plus(net);
        state.cash = state.cash.plus(net);
        state.feesPaid = state.feesPaid.plus(t.fees);
        state.taxesPaid = state.taxesPaid.plus(t.taxes);
        break;
      }
      case 'fee':
        state.cash = state.cash.minus(net);
        state.standaloneFees = state.standaloneFees.plus(net);
        state.feesPaid = state.feesPaid.plus(net);
        break;
      case 'tax':
        state.cash = state.cash.minus(net);
        state.standaloneTaxes = state.standaloneTaxes.plus(net);
        state.taxesPaid = state.taxesPaid.plus(net);
        break;
    }
    const next = live[i + 1];
    if (!next || next.tradeDate !== t.tradeDate) {
      if (state.cash.isNegative()) violations.push({ code: 'NEGATIVE_CASH', date: t.tradeDate, cash: state.cash.toString() });
      options.onDayEnd?.(t.tradeDate, state);
    }
  }
  return { state, violations };
}

/** Throw the first violation as a clear Arabic financial-rule error. */
export function assertNoViolations(violations: readonly InvestmentViolation[], assetName: (id: number) => string = (id) => `#${id}`): void {
  const v = violations[0];
  if (!v) return;
  if (v.code === 'INSUFFICIENT_SHARES') {
    throw new FinancialRuleError('INSUFFICIENT_SHARES', `لا يمكن بيع ${v.requested} سهم من «${assetName(v.assetId)}» بتاريخ ${v.date}: المتاح وقتها ${v.held} سهم فقط`, {
      field: 'quantity',
      held: v.held,
    });
  }
  if (v.code === 'NEGATIVE_CASH') {
    throw new FinancialRuleError(
      'INSUFFICIENT_CASH',
      `نقدية المحفظة الاستثمارية لا تكفي (الرصيد بتاريخ ${v.date} سيصبح ${v.cash}). أضف رأس مال أولاً أو اختر «تمويل من رأس مال جديد».`,
      { field: 'amount', cash: v.cash },
    );
  }
  throw new FinancialRuleError('INVALID_INPUT', 'الرسوم والضرائب أكبر من قيمة البيع', { field: 'fees' });
}

// ---------------------------------------------------------------- prices and valuation

export interface PricePoint {
  price: string;
  date: IsoDate;
  source: 'manual' | 'provider';
  dataType: QuoteDataType;
  provider: string | null;
  /** When the provider quote was fetched (provider prices only). */
  retrievedAt: string | null;
}

export interface ResolvedPrice extends PricePoint {
  stale: boolean;
  ageDays: number;
}

/** Whole days between two dates (both at UTC midnight, so the division is exact). */
const dayDiff = (from: IsoDate, to: IsoDate) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;

export function resolvePrice(p: PricePoint | null, today: IsoDate): ResolvedPrice | null {
  if (!p) return null;
  const ageDays = Math.max(0, dayDiff(p.date, today));
  return { ...p, ageDays, stale: ageDays > (p.source === 'provider' ? PROVIDER_QUOTE_STALE_DAYS : MANUAL_PRICE_STALE_DAYS) };
}

export interface HoldingFigures {
  assetId: number;
  quantity: string;
  /** Cost basis ÷ quantity (4 decimals), null for a closed position. */
  averageCost: string | null;
  costBasis: MoneyString;
  price: ResolvedPrice | null;
  /** quantity × price; the cost basis when there is no price (priced = false). */
  marketValue: MoneyString;
  priced: boolean;
  unrealized: MoneyString | null;
  unrealizedPercent: string | null;
  realized: MoneyString;
  dividends: MoneyString;
  fees: MoneyString;
  taxes: MoneyString;
  /** realized + unrealized + dividends (null without a price). */
  totalReturn: MoneyString | null;
  open: boolean;
}

export function holdingFigures(h: HoldingState, price: ResolvedPrice | null): HoldingFigures {
  const open = h.quantity.gt(0);
  const priced = open && price !== null;
  const marketValue = priced ? Money.fromDecimal(h.quantity.times(price!.price)) : h.costBasis;
  const unrealized = priced ? marketValue.minus(h.costBasis) : open ? null : Money.zero();
  return {
    assetId: h.assetId,
    quantity: h.quantity.toFixed(4).replace(/\.?0+$/, '') || '0',
    averageCost: open ? h.costBasis.toDecimal().dividedBy(h.quantity).toDecimalPlaces(4, FinanceDecimal.ROUND_HALF_UP).toFixed(4) : null,
    costBasis: h.costBasis.toString(),
    price,
    marketValue: marketValue.toString(),
    priced: priced || !open,
    unrealized: unrealized?.toString() ?? null,
    unrealizedPercent: unrealized && open ? toPercentString(unrealized.ratioTo(h.costBasis)) : null,
    realized: h.realized.toString(),
    dividends: h.dividends.toString(),
    fees: h.fees.toString(),
    taxes: h.taxes.toString(),
    totalReturn: unrealized ? h.realized.plus(unrealized).plus(h.dividends).toString() : null,
    open,
  };
}

export interface ManualValuationInput {
  valuationDate: IsoDate;
  value: string;
}

export interface PortfolioFigures {
  valuationMode: InvestmentValuationMode;
  /** Current value (null in manual mode before any valuation is recorded). */
  value: MoneyString | null;
  /** Where `value` comes from. */
  valueSource: 'holdings' | 'manual_valuation' | 'none';
  /** Manual mode: the valuation the value starts from. */
  valuationDate: IsoDate | null;
  cash: MoneyString;
  holdingsValue: MoneyString;
  costBasis: MoneyString;
  contributions: MoneyString;
  withdrawals: MoneyString;
  netInvested: MoneyString;
  realized: MoneyString;
  /** Holdings mode only (null in manual mode: no per-share prices are implied). */
  unrealized: MoneyString | null;
  dividends: MoneyString;
  feesPaid: MoneyString;
  taxesPaid: MoneyString;
  /** Fees and taxes recorded on their own (not part of a trade or dividend). */
  standaloneCosts: MoneyString;
  /** Market value of the open holdings that have a price (unpriced ones are not in it). */
  pricedHoldingsValue: MoneyString;
  /** Cost basis of the open holdings without any price (they count at cost in holdingsValue and value). */
  unpricedCost: MoneyString;
  /** value − net invested. */
  totalReturn: MoneyString | null;
  /** totalReturn ÷ contributions × 100 (simple return, not annualised or time-weighted). */
  returnPercent: string | null;
  /** Open positions valued at cost because they have no price yet. */
  unpricedHoldings: number;
  staleHoldings: number;
}

/**
 * Value a portfolio. Holdings mode: cash + Σ quantity × latest price (an
 * unpriced position counts at cost and is reported). Manual mode: the latest
 * valuation on or before `asOf` plus capital deposited − withdrawn after it
 * (buys, sales and income inside the portfolio are part of the next valuation);
 * the two methods are never added together.
 */
export function portfolioFigures(
  mode: InvestmentValuationMode,
  state: PortfolioState,
  holdings: readonly HoldingFigures[],
  valuations: readonly ManualValuationInput[],
  txs: readonly InvestmentTxInput[],
  asOf: IsoDate,
): PortfolioFigures {
  const open = holdings.filter((h) => h.open);
  const holdingsValue = Money.sum(open.map((h) => h.marketValue));
  const costBasis = Money.sum(open.map((h) => h.costBasis));
  const netInvested = state.contributions.minus(state.withdrawals);
  let value: Money | null = null;
  let valueSource: PortfolioFigures['valueSource'] = 'none';
  let valuationDate: IsoDate | null = null;
  if (mode === 'holdings') {
    value = state.cash.plus(holdingsValue);
    valueSource = 'holdings';
  } else {
    const latest = [...valuations].filter((v) => v.valuationDate <= asOf).sort((a, b) => b.valuationDate.localeCompare(a.valuationDate))[0];
    if (latest) {
      valuationDate = latest.valuationDate;
      value = Money.of(latest.value).plus(capitalFlowSince(txs, latest.valuationDate, asOf));
      valueSource = 'manual_valuation';
    }
  }
  const unrealized = mode === 'holdings' ? Money.sum(open.filter((h) => h.unrealized !== null).map((h) => h.unrealized!)) : null;
  const totalReturn = value ? value.minus(netInvested) : null;
  return {
    valuationMode: mode,
    value: value?.toString() ?? null,
    valueSource,
    valuationDate,
    cash: state.cash.toString(),
    holdingsValue: holdingsValue.toString(),
    costBasis: costBasis.toString(),
    contributions: state.contributions.toString(),
    withdrawals: state.withdrawals.toString(),
    netInvested: netInvested.toString(),
    realized: state.realized.toString(),
    unrealized: unrealized?.toString() ?? null,
    dividends: state.dividends.toString(),
    feesPaid: state.feesPaid.toString(),
    taxesPaid: state.taxesPaid.toString(),
    standaloneCosts: state.standaloneFees.plus(state.standaloneTaxes).toString(),
    pricedHoldingsValue: Money.sum(open.filter((h) => h.priced).map((h) => h.marketValue)).toString(),
    unpricedCost: Money.sum(open.filter((h) => !h.priced).map((h) => h.costBasis)).toString(),
    totalReturn: totalReturn?.toString() ?? null,
    returnPercent: totalReturn ? toPercentString(totalReturn.ratioTo(state.contributions)) : null,
    unpricedHoldings: open.filter((h) => !h.price).length,
    staleHoldings: open.filter((h) => h.price?.stale).length,
  };
}

/** Deposits − withdrawals dated after `from` up to `to` (inclusive). */
function capitalFlowSince(txs: readonly InvestmentTxInput[], from: IsoDate, to: IsoDate): Money {
  let flow = Money.zero();
  for (const t of txs) {
    if (t.reversedAt || t.tradeDate <= from || t.tradeDate > to) continue;
    if (t.type === 'deposit') flow = flow.plus(t.netAmount);
    if (t.type === 'withdrawal') flow = flow.minus(t.netAmount);
  }
  return flow;
}

// ---------------------------------------------------------------- history

export interface PerformancePoint {
  date: IsoDate;
  /** Null where no value can be stated (manual mode before the first valuation). */
  value: MoneyString | null;
  netInvested: MoneyString;
}

/** Latest price on or before `date` from a list sorted by date ascending. */
function priceOn(list: readonly PricePoint[] | undefined, date: IsoDate): PricePoint | null {
  if (!list) return null;
  let found: PricePoint | null = null;
  for (const p of list) {
    if (p.date > date) break;
    found = p;
  }
  return found;
}

/**
 * Value and net invested on every date something was recorded (transactions,
 * prices of held assets, manual valuations) — recorded data only, nothing
 * interpolated. Prices carry forward to later dates; a holding without any
 * price yet counts at cost, as in the current figures.
 */
export function performanceSeries(
  mode: InvestmentValuationMode,
  txs: readonly InvestmentTxInput[],
  pricesByAsset: ReadonlyMap<number, readonly PricePoint[]>,
  valuations: readonly ManualValuationInput[],
  asOf: IsoDate,
  maxPoints = 240,
): PerformancePoint[] {
  const dates = new Set<IsoDate>();
  for (const t of txs) {
    if (!t.reversedAt && t.tradeDate <= asOf) dates.add(t.tradeDate);
  }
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
    const { state } = replayInvestments(txs, { upTo: date });
    const netInvested = state.contributions.minus(state.withdrawals).toString();
    let value: Money | null = null;
    if (mode === 'holdings') {
      value = state.cash;
      for (const h of state.holdings.values()) {
        if (!h.quantity.gt(0)) continue;
        const p = priceOn(pricesByAsset.get(h.assetId), date);
        value = value.plus(p ? Money.fromDecimal(h.quantity.times(p.price)) : h.costBasis);
      }
    } else {
      const latest = [...valuations].filter((v) => v.valuationDate <= date).sort((a, b) => b.valuationDate.localeCompare(a.valuationDate))[0];
      if (latest) value = Money.of(latest.value).plus(capitalFlowSince(txs, latest.valuationDate, date));
    }
    points.push({ date, value: value?.toString() ?? null, netInvested });
  }
  return points;
}
