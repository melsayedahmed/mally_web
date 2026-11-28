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
 * - Corporate actions (bonus shares, splits, spin-offs) apply at the start of
 *   their effective date: quantities change, total cost basis does not (a
 *   spin-off moves the confirmed share of it to the new holding, or marks
 *   both costs pending); only cash paid for a fraction of a share is realized.
 *   Prices recorded before a split / bonus are adjusted for valuation only.
 * - Subscriptions (IPOs, offerings, rights): a payment moves cash to money
 *   held for that application (not spent, not invested, not a holding); the
 *   purchase of the shares actually delivered and any charges kept are paid
 *   from it; a refund returns it to cash. Held money is part of the
 *   portfolio's value (shown on its own, never as market value) and can
 *   never go below zero per application.
 * - A sale of subscription rights received for free is realized in full on
 *   the stock it came from (no cost is allocated to rights).
 * - Savings clouds funded from the portfolio's cash: cloud_deposit moves cash
 *   into a cloud, cloud_withdrawal brings it back (recorded only by the
 *   clouds workflow, one ledger entry per cloud transaction). Cash can never
 *   go below zero for it, as for a purchase. For the stock side's own figures
 *   these are flows out / in, like a withdrawal / deposit (net invested moves
 *   with them, so moving money never reads as a gain or a loss); they are not
 *   new capital: the account-level figures (investmentAccount) count the
 *   cloud's value beside the cash, stocks and held money.
 */
import type { IsoDate } from '../dates';
import { FinancialRuleError } from '../errors';
import { FinanceDecimal, Money, type MoneyString, toPercentString } from '../money';
import { t as tl } from '../i18n';

export const INVESTMENT_TX_TYPES = ['deposit', 'withdrawal', 'buy', 'sell', 'dividend', 'fee', 'tax', 'subscription_payment', 'subscription_refund', 'rights_sale', 'cloud_deposit', 'cloud_withdrawal'] as const;
export type InvestmentTxType = (typeof INVESTMENT_TX_TYPES)[number];

export const INVESTMENT_TX_LABELS: Readonly<Record<InvestmentTxType, string>> = {
  deposit: tl('إضافة رأس مال'),
  withdrawal: tl('سحب رأس مال'),
  buy: tl('شراء أسهم'),
  sell: tl('بيع أسهم'),
  dividend: tl('توزيعات أرباح'),
  fee: tl('رسوم'),
  tax: tl('ضرائب'),
  subscription_payment: tl('دفع اكتتاب'),
  subscription_refund: tl('استرداد اكتتاب'),
  rights_sale: tl('بيع حقوق اكتتاب'),
  cloud_deposit: tl('تحويل إلى سحابة ادخار'),
  cloud_withdrawal: tl('تحويل من سحابة ادخار'),
};
/** Recorded only by the subscriptions and rights workflows (never from the general transaction form). */
export const SUBSCRIPTION_TX_TYPES: readonly InvestmentTxType[] = ['subscription_payment', 'subscription_refund', 'rights_sale'];
/** Recorded only by the savings-clouds workflow (cash ↔ cloud), each with its cloud transaction. */
export const CLOUD_TRANSFER_TX_TYPES: readonly InvestmentTxType[] = ['cloud_deposit', 'cloud_withdrawal'];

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
  real_time: tl('لحظي'),
  delayed: tl('متأخر'),
  end_of_day: tl('سعر إغلاق'),
  manual: tl('سعر يدوي'),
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
  if (type === 'sell' || type === 'dividend' || type === 'rights_sale') return g.minus(fees).minus(taxes).toString();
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
  /** The subscription application a payment, refund, delivered purchase or kept charge belongs to (buy / fee: paid from its held money). */
  subscriptionId?: number | null;
}

/** Same-day order: money in before money out, payments before the purchases they fund, purchases before sales (quantity is checked per transaction, cash and held money at the end of each day). */
const DAY_ORDER: Record<InvestmentTxType, number> = { deposit: 0, cloud_withdrawal: 0.5, dividend: 1, rights_sale: 2, subscription_payment: 3, buy: 4, sell: 5, subscription_refund: 6, fee: 7, tax: 8, cloud_deposit: 8.5, withdrawal: 9 };

export function sortInvestmentTransactions<T extends InvestmentTxInput>(txs: readonly T[]): T[] {
  return [...txs].sort(
    (a, b) =>
      a.tradeDate.localeCompare(b.tradeDate) ||
      DAY_ORDER[a.type] - DAY_ORDER[b.type] ||
      (a.tradeTime ?? '').localeCompare(b.tradeTime ?? '') ||
      a.id - b.id,
  );
}

// ---------------------------------------------------------------- corporate events

/**
 * What happens to a fraction of a share produced by a corporate action — as
 * the action's actual terms say (chosen by you; never assumed):
 * - round_down: the fraction is not delivered and nothing is paid for it (the
 *   cost basis stays on the whole shares; no loss is recognised).
 * - cash_in_lieu: the fraction is paid in cash — treated as a sale of the
 *   fraction (cash in, its share of the cost disposed, the difference realized).
 * - keep: fractional shares are delivered (up to 4 decimal places; anything
 *   finer is reported as the undelivered fraction).
 */
export const FRACTION_TREATMENTS = ['round_down', 'cash_in_lieu', 'keep'] as const;
export type FractionTreatment = (typeof FRACTION_TREATMENTS)[number];

/**
 * A corporate action applied to the holdings on its effective date (before
 * that day's trades). Ratios are exact decimals:
 * - split: every `ratioFrom` shares become `ratioTo` shares (1→5 split, 5→1 reverse split); cost basis unchanged.
 * - bonus: `ratioNew` free shares for every `ratioBase` eligible shares; cost basis unchanged, spread over more shares.
 * - spinoff: `ratioNew` shares of `targetAssetId` for every `ratioBase` eligible shares of `assetId`;
 *   `allocationPercent` of the source's cost basis moves to the new holding (null = not known yet: both costs pending).
 */
export type CorporateEvent =
  | { id: number; kind: 'split'; date: IsoDate; assetId: number; ratioFrom: string; ratioTo: string; fraction: FractionTreatment; cashInLieu: string }
  | { id: number; kind: 'bonus'; date: IsoDate; assetId: number; eligible: string; ratioNew: string; ratioBase: string; fraction: FractionTreatment; cashInLieu: string }
  | {
      id: number;
      kind: 'spinoff';
      date: IsoDate;
      assetId: number;
      targetAssetId: number;
      eligible: string;
      ratioNew: string;
      ratioBase: string;
      fraction: FractionTreatment;
      cashInLieu: string;
      allocationPercent: string | null;
    };

export interface HoldingSnapshot {
  quantity: string;
  costBasis: MoneyString;
  averageCost: string | null;
}

/** What one applied corporate action did, as replayed. */
export interface CorporateEventResult {
  eventId: number;
  kind: CorporateEvent['kind'];
  date: IsoDate;
  assetId: number;
  before: HoldingSnapshot;
  after: HoldingSnapshot;
  /** Spin-off: the holding that received the new shares. */
  target: { assetId: number; before: HoldingSnapshot; after: HoldingSnapshot } | null;
  /** Shares the terms produce before any fraction is treated (exact). */
  exactShares: string;
  /** Shares delivered (whole, or kept fractional). */
  delivered: string;
  /** The part of a share not delivered. */
  fraction: string;
  cashInLieu: MoneyString;
  /** Cash in lieu − the cost of the fraction (null when no cash was paid). */
  realized: MoneyString | null;
  /** Spin-off: cost basis moved to the new holding (null while the allocation is pending). */
  costMoved: MoneyString | null;
}

/** Cash paid for a fraction: realized like a sale of that fraction (listed with the sales). */
export interface CashInLieuResult {
  eventId: number;
  assetId: number;
  date: IsoDate;
  fraction: string;
  proceeds: MoneyString;
  costOfSold: MoneyString;
  realized: MoneyString;
  provisional: boolean;
}

/** Split / reverse split: ratioFrom ÷ ratioTo; bonus: ratioBase ÷ (ratioBase + ratioNew) — what a price recorded before the action is multiplied by to compare with prices after it. */
export function eventPriceFactor(e: CorporateEvent): FinanceDecimal | null {
  if (e.kind === 'split') return new FinanceDecimal(e.ratioFrom).dividedBy(e.ratioTo);
  if (e.kind === 'bonus') return new FinanceDecimal(e.ratioBase).dividedBy(new FinanceDecimal(e.ratioBase).plus(e.ratioNew));
  return null;
}

/**
 * Factor for a price of `assetId` recorded on `priceDate`, used to value the
 * holding on `date`: the product of the splits / bonuses effective after the
 * price and on or before `date`. Recorded prices themselves never change.
 */
export function priceAdjustment(events: readonly CorporateEvent[], assetId: number, priceDate: IsoDate, date: IsoDate): FinanceDecimal {
  let f = new FinanceDecimal(1);
  for (const e of events) {
    if (e.assetId !== assetId || e.date <= priceDate || e.date > date) continue;
    const x = eventPriceFactor(e);
    if (x) f = f.times(x);
  }
  return f;
}

/** Whole shares delivered and the fraction left, per the treatment. */
export function treatFraction(exact: FinanceDecimal, treatment: FractionTreatment): { delivered: FinanceDecimal; fraction: FinanceDecimal } {
  const delivered = treatment === 'keep' ? exact.toDecimalPlaces(4, FinanceDecimal.ROUND_DOWN) : exact.floor();
  return { delivered, fraction: exact.minus(delivered) };
}

const qtyText = (d: FinanceDecimal) => d.toFixed(4).replace(/\.?0+$/, '') || '0';

export interface HoldingState {
  assetId: number;
  quantity: FinanceDecimal;
  costBasis: Money;
  /** Part of the cost basis is not known yet (a spin-off whose cost allocation is pending). */
  costPending: boolean;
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
  /** Each applied corporate action's result, by action id. */
  events: Map<number, CorporateEventResult>;
  /** Cash paid for fractions of shares, by action id (realized like sales). */
  cashInLieu: Map<number, CashInLieuResult>;
  /** Money paid for subscriptions and not yet turned into shares, kept as charges or refunded — by application id. */
  subscriptionFunds: Map<number, Money>;
  /** Σ subscriptionFunds. */
  subscriptionHeld: Money;
  /** Each sale of subscription rights, by transaction id (realized in full: rights carry no cost). */
  rightsSales: Map<number, RightsSaleResult>;
  /** Cash moved into savings clouds / brought back from them. */
  toClouds: Money;
  fromClouds: Money;
}

export interface RightsSaleResult {
  transactionId: number;
  assetId: number;
  quantity: string;
  /** Gross − fees − taxes = realized. */
  proceeds: MoneyString;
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
  /** The holding's cost was partly unknown (a spin-off with its cost allocation pending), so the result is provisional. */
  provisional: boolean;
}

export type InvestmentViolation =
  | { code: 'INSUFFICIENT_SHARES'; txId: number; assetId: number; date: IsoDate; held: string; requested: string }
  | { code: 'NEGATIVE_CASH'; date: IsoDate; cash: MoneyString }
  | { code: 'SUBSCRIPTION_FUNDS'; date: IsoDate; subscriptionId: number; held: MoneyString }
  | { code: 'NEGATIVE_PROCEEDS'; txId: number };

export interface ReplayOptions {
  /** Called once per date after all its transactions (state is live: copy what you keep). */
  onDayEnd?: (date: IsoDate, state: PortfolioState) => void;
  /** Stop after this date (inclusive). */
  upTo?: IsoDate;
  /** Applied corporate actions (each on its effective date, before that day's transactions). */
  events?: readonly CorporateEvent[];
}

function emptyState(): PortfolioState {
  const z = Money.zero();
  return {
    cash: z,
    contributions: z,
    withdrawals: z,
    realized: z,
    dividends: z,
    feesPaid: z,
    taxesPaid: z,
    standaloneFees: z,
    standaloneTaxes: z,
    holdings: new Map(),
    sales: new Map(),
    events: new Map(),
    cashInLieu: new Map(),
    subscriptionFunds: new Map(),
    subscriptionHeld: z,
    rightsSales: new Map(),
    toClouds: z,
    fromClouds: z,
  };
}

/**
 * Net invested in the stock side: capital deposits − withdrawals − cash moved
 * to savings clouds + cash brought back from them (a move between cash and a
 * cloud is a flow of the stock side, never a gain or a loss).
 */
export function stockNetInvested(state: Pick<PortfolioState, 'contributions' | 'withdrawals' | 'toClouds' | 'fromClouds'>): Money {
  return state.contributions.minus(state.withdrawals).minus(state.toClouds).plus(state.fromClouds);
}

/** Move money into (+) or out of (−) the money held for one application. */
function hold(state: PortfolioState, subscriptionId: number, amount: Money): void {
  state.subscriptionFunds.set(subscriptionId, (state.subscriptionFunds.get(subscriptionId) ?? Money.zero()).plus(amount));
  state.subscriptionHeld = state.subscriptionHeld.plus(amount);
}

function holding(state: PortfolioState, assetId: number): HoldingState {
  let h = state.holdings.get(assetId);
  if (!h) {
    const zero = new FinanceDecimal(0);
    h = { assetId, quantity: zero, costBasis: Money.zero(), costPending: false, realized: Money.zero(), dividends: Money.zero(), fees: Money.zero(), taxes: Money.zero(), bought: zero, sold: zero };
    state.holdings.set(assetId, h);
  }
  return h;
}

const snapshot = (h: HoldingState): HoldingSnapshot => ({
  quantity: qtyText(h.quantity),
  costBasis: h.costBasis.toString(),
  averageCost: h.quantity.gt(0) ? h.costBasis.toDecimal().dividedBy(h.quantity).toDecimalPlaces(4, FinanceDecimal.ROUND_HALF_UP).toFixed(4) : null,
});

/** Cash paid for an undelivered fraction: the fraction's share of the cost is disposed and the difference realized. */
function payFraction(state: PortfolioState, e: CorporateEvent, h: HoldingState, fraction: FinanceDecimal, exact: FinanceDecimal): Money | null {
  const cash = Money.of(e.cashInLieu);
  if (cash.isZero()) return null;
  const disposed = fraction.gt(0) && exact.gt(0) ? h.costBasis.times(fraction.dividedBy(exact)) : Money.zero();
  const gain = cash.minus(disposed);
  h.costBasis = h.costBasis.minus(disposed);
  h.realized = h.realized.plus(gain);
  state.realized = state.realized.plus(gain);
  state.cash = state.cash.plus(cash);
  state.cashInLieu.set(e.id, {
    eventId: e.id,
    assetId: h.assetId,
    date: e.date,
    fraction: fraction.toFixed(),
    proceeds: cash.toString(),
    costOfSold: disposed.toString(),
    realized: gain.toString(),
    provisional: h.costPending,
  });
  return gain;
}

/**
 * Apply one corporate action. Quantities change, the total cost basis does
 * not (a spin-off moves part of it to the new holding); no income, gain or
 * cash arises — except cash paid for an undelivered fraction.
 */
function applyEvent(state: PortfolioState, e: CorporateEvent): void {
  const h = holding(state, e.assetId);
  const before = snapshot(h);
  let exact: FinanceDecimal;
  let delivered: FinanceDecimal;
  let fraction: FinanceDecimal;
  let realized: Money | null = null;
  let costMoved: Money | null = null;
  let target: CorporateEventResult['target'] = null;
  if (e.kind === 'split') {
    exact = h.quantity.times(e.ratioTo).dividedBy(e.ratioFrom);
    ({ delivered, fraction } = treatFraction(exact, e.fraction));
    realized = payFraction(state, e, h, fraction, exact);
    h.quantity = delivered;
  } else if (e.kind === 'bonus') {
    exact = new FinanceDecimal(e.eligible).times(e.ratioNew).dividedBy(e.ratioBase);
    ({ delivered, fraction } = treatFraction(exact, e.fraction));
    realized = payFraction(state, e, h, fraction, h.quantity.plus(exact));
    h.quantity = h.quantity.plus(delivered);
  } else {
    const n = holding(state, e.targetAssetId);
    const nBefore = snapshot(n);
    exact = new FinanceDecimal(e.eligible).times(e.ratioNew).dividedBy(e.ratioBase);
    ({ delivered, fraction } = treatFraction(exact, e.fraction));
    if (e.allocationPercent === null) {
      // The cost split is not known: both holdings' costs are pending — never an invented value.
      h.costPending = true;
      n.costPending = true;
    } else {
      costMoved = h.costBasis.times(new FinanceDecimal(e.allocationPercent).dividedBy(100));
      h.costBasis = h.costBasis.minus(costMoved);
      n.costBasis = n.costBasis.plus(costMoved);
    }
    realized = payFraction(state, e, n, fraction, exact);
    n.quantity = n.quantity.plus(delivered);
    target = { assetId: e.targetAssetId, before: nBefore, after: snapshot(n) };
  }
  state.events.set(e.id, {
    eventId: e.id,
    kind: e.kind,
    date: e.date,
    assetId: e.assetId,
    before,
    after: snapshot(h),
    target,
    exactShares: exact.toFixed(),
    delivered: qtyText(delivered),
    fraction: fraction.toFixed(),
    cashInLieu: Money.of(e.cashInLieu).toString(),
    realized: realized?.toString() ?? null,
    costMoved: costMoved?.toString() ?? null,
  });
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
  const events = (options.events ?? []).filter((e) => !options.upTo || e.date <= options.upTo).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  // Corporate actions apply at the start of their effective date, before that day's transactions.
  const steps: ({ date: IsoDate; e: CorporateEvent; t?: undefined } | { date: IsoDate; t: InvestmentTxInput; e?: undefined })[] = [];
  let ei = 0;
  for (const t of live) {
    while (ei < events.length && events[ei]!.date <= t.tradeDate) steps.push({ date: events[ei]!.date, e: events[ei++]! });
    steps.push({ date: t.tradeDate, t });
  }
  while (ei < events.length) steps.push({ date: events[ei]!.date, e: events[ei++]! });
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    if (step.e) {
      applyEvent(state, step.e);
      const next = steps[i + 1];
      if (!next || next.date !== step.date) options.onDayEnd?.(step.date, state);
      continue;
    }
    const t = step.t;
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
      case 'cloud_deposit':
        state.cash = state.cash.minus(net);
        state.toClouds = state.toClouds.plus(net);
        break;
      case 'cloud_withdrawal':
        state.cash = state.cash.plus(net);
        state.fromClouds = state.fromClouds.plus(net);
        break;
      case 'buy': {
        const h = holding(state, t.assetId!);
        h.quantity = h.quantity.plus(t.quantity!);
        h.bought = h.bought.plus(t.quantity!);
        h.costBasis = h.costBasis.plus(net);
        h.fees = h.fees.plus(t.fees);
        h.taxes = h.taxes.plus(t.taxes);
        // Delivered subscription shares are paid from the money held for the application.
        if (t.subscriptionId) hold(state, t.subscriptionId, net.negated());
        else state.cash = state.cash.minus(net);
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
          provisional: h.costPending,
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
        // An unassigned dividend (no stock yet) counts for the portfolio — cash, dividends, fees and taxes — and
        // for its stock once you link it.
        if (t.assetId) {
          const h = holding(state, t.assetId);
          h.dividends = h.dividends.plus(net);
          h.fees = h.fees.plus(t.fees);
          h.taxes = h.taxes.plus(t.taxes);
        }
        state.dividends = state.dividends.plus(net);
        state.cash = state.cash.plus(net);
        state.feesPaid = state.feesPaid.plus(t.fees);
        state.taxesPaid = state.taxesPaid.plus(t.taxes);
        break;
      }
      case 'fee':
        // Charges an issuer / broker kept from a subscription come out of its held money.
        if (t.subscriptionId) hold(state, t.subscriptionId, net.negated());
        else state.cash = state.cash.minus(net);
        state.standaloneFees = state.standaloneFees.plus(net);
        state.feesPaid = state.feesPaid.plus(net);
        break;
      case 'tax':
        state.cash = state.cash.minus(net);
        state.standaloneTaxes = state.standaloneTaxes.plus(net);
        state.taxesPaid = state.taxesPaid.plus(net);
        break;
      case 'subscription_payment':
        state.cash = state.cash.minus(net);
        hold(state, t.subscriptionId!, net);
        break;
      case 'subscription_refund':
        hold(state, t.subscriptionId!, net.negated());
        state.cash = state.cash.plus(net);
        break;
      case 'rights_sale': {
        // Rights received for free carry no cost: the net proceeds are realized on the stock they came from.
        if (Money.of(t.grossAmount).minus(t.fees).minus(t.taxes).isNegative()) violations.push({ code: 'NEGATIVE_PROCEEDS', txId: t.id });
        const h = holding(state, t.assetId!);
        h.realized = h.realized.plus(net);
        h.fees = h.fees.plus(t.fees);
        h.taxes = h.taxes.plus(t.taxes);
        state.realized = state.realized.plus(net);
        state.cash = state.cash.plus(net);
        state.feesPaid = state.feesPaid.plus(t.fees);
        state.taxesPaid = state.taxesPaid.plus(t.taxes);
        state.rightsSales.set(t.id, { transactionId: t.id, assetId: t.assetId!, quantity: new FinanceDecimal(t.quantity!).toFixed(), proceeds: net.toString() });
        break;
      }
    }
    const next = steps[i + 1];
    if (!next || next.date !== t.tradeDate) {
      if (state.cash.isNegative()) violations.push({ code: 'NEGATIVE_CASH', date: t.tradeDate, cash: state.cash.toString() });
      for (const [id, held] of state.subscriptionFunds) if (held.isNegative()) violations.push({ code: 'SUBSCRIPTION_FUNDS', date: t.tradeDate, subscriptionId: id, held: held.toString() });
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
    throw new FinancialRuleError('INSUFFICIENT_SHARES', tl('لا يمكن بيع {0} سهم من «{1}» بتاريخ {2}: المتاح وقتها {3} سهم فقط', [v.requested, assetName(v.assetId), v.date, v.held]), {
      field: 'quantity',
      held: v.held,
    });
  }
  if (v.code === 'SUBSCRIPTION_FUNDS') {
    throw new FinancialRuleError(
      'INSUFFICIENT_CASH',
      tl('المبلغ المدفوع لهذا الاكتتاب لا يكفي (المحجوز بتاريخ {0} سيصبح {1}). سجّل الدفع أولاً، أو راجع مبلغ الاسترداد أو الرسوم.', [v.date, v.held]),
      { field: 'amount', held: v.held },
    );
  }
  if (v.code === 'NEGATIVE_CASH') {
    throw new FinancialRuleError(
      'INSUFFICIENT_CASH',
      tl('نقدية المحفظة الاستثمارية لا تكفي (الرصيد بتاريخ {0} سيصبح {1}). أضف رأس مال أولاً أو اختر «تمويل من رأس مال جديد».', [v.date, v.cash]),
      { field: 'amount', cash: v.cash },
    );
  }
  throw new FinancialRuleError('INVALID_INPUT', tl('الرسوم والضرائب أكبر من قيمة البيع'), { field: 'fees' });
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
  /** A manual reading's time of day ("HH:MM", application timezone), when one was recorded. */
  time?: string | null;
}

export interface ResolvedPrice extends PricePoint {
  stale: boolean;
  ageDays: number;
  /** The price as recorded, when a split or bonus took effect after it (`price` is then adjusted for valuation only). */
  recordedPrice?: string;
}

/** A recorded price expressed in shares after the splits / bonuses that took effect since it (the stored price is unchanged). */
export function adjustResolvedPrice(p: ResolvedPrice | null, factor: FinanceDecimal): ResolvedPrice | null {
  if (!p || factor.eq(1)) return p;
  return { ...p, recordedPrice: p.price, price: new FinanceDecimal(p.price).times(factor).toDecimalPlaces(6, FinanceDecimal.ROUND_HALF_UP).toFixed() };
}

/** Whole days between two dates (both at UTC midnight, so the division is exact). */
const dayDiff = (from: IsoDate, to: IsoDate) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;

export function resolvePrice(p: PricePoint | null, today: IsoDate): ResolvedPrice | null {
  if (!p) return null;
  const ageDays = Math.max(0, dayDiff(p.date, today));
  return { ...p, ageDays, stale: ageDays > (p.source === 'provider' ? PROVIDER_QUOTE_STALE_DAYS : MANUAL_PRICE_STALE_DAYS) };
}

/**
 * One point per date, the day's last reading (input in chronological order). Several manual readings
 * on one day are intraday prices, not separate days: daily indicators, charts, day changes and
 * performance use this, and the last point is still the latest reading.
 */
export function dailyPoints<T extends { date: IsoDate }>(points: readonly T[]): T[] {
  const out: T[] = [];
  for (const p of points) {
    if (out.length && out[out.length - 1]!.date === p.date) out[out.length - 1] = p;
    else out.push(p);
  }
  return out;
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
  /** realized + unrealized + dividends (null without a price, or while the cost is pending). */
  totalReturn: MoneyString | null;
  open: boolean;
  /** Part of the cost basis is not known yet (spin-off allocation pending): no unrealized result is stated. */
  costPending: boolean;
}

export function holdingFigures(h: HoldingState, price: ResolvedPrice | null): HoldingFigures {
  const open = h.quantity.gt(0);
  const priced = open && price !== null;
  const marketValue = priced ? Money.fromDecimal(h.quantity.times(price!.price)) : h.costBasis;
  const unrealized = h.costPending ? null : priced ? marketValue.minus(h.costBasis) : open ? null : Money.zero();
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
    costPending: h.costPending,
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
  /** Money paid for subscriptions not yet delivered as shares, kept as charges or refunded (part of value; never market value). */
  subscriptionFunds: MoneyString;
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
  /** Cash moved into savings clouds − cash brought back from them (net invested already excludes it). */
  movedToClouds: MoneyString;
  /** value − net invested. */
  totalReturn: MoneyString | null;
  /** totalReturn ÷ contributions × 100 (simple return, not annualised or time-weighted). */
  returnPercent: string | null;
  /** Open positions valued at cost because they have no price yet. */
  unpricedHoldings: number;
  staleHoldings: number;
  /** Open holdings whose cost is pending (left out of unrealized). */
  pendingCostHoldings: number;
}

/**
 * Value a portfolio. Holdings mode: cash + money held for subscriptions + Σ quantity × latest price (an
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
  const netInvested = stockNetInvested(state);
  let value: Money | null = null;
  let valueSource: PortfolioFigures['valueSource'] = 'none';
  let valuationDate: IsoDate | null = null;
  if (mode === 'holdings') {
    value = state.cash.plus(state.subscriptionHeld).plus(holdingsValue);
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
    subscriptionFunds: state.subscriptionHeld.toString(),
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
    movedToClouds: state.toClouds.minus(state.fromClouds).toString(),
    totalReturn: totalReturn?.toString() ?? null,
    returnPercent: totalReturn ? toPercentString(totalReturn.ratioTo(state.contributions)) : null,
    unpricedHoldings: open.filter((h) => !h.price).length,
    staleHoldings: open.filter((h) => h.price?.stale).length,
    pendingCostHoldings: open.filter((h) => h.costPending).length,
  };
}

/** Deposits − withdrawals (cash brought back from / moved to savings clouds included) dated after `from` up to `to` (inclusive). */
function capitalFlowSince(txs: readonly InvestmentTxInput[], from: IsoDate, to: IsoDate): Money {
  let flow = Money.zero();
  for (const t of txs) {
    if (t.reversedAt || t.tradeDate <= from || t.tradeDate > to) continue;
    if (t.type === 'deposit' || t.type === 'cloud_withdrawal') flow = flow.plus(t.netAmount);
    if (t.type === 'withdrawal' || t.type === 'cloud_deposit') flow = flow.minus(t.netAmount);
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

/** What a series point reads from the replay at the end of a day: net invested, cash + held subscription money, open holdings. */
interface DayEnd {
  date: IsoDate;
  netInvested: MoneyString;
  base: Money;
  holdings: { assetId: number; quantity: FinanceDecimal; costBasis: Money }[];
}

/**
 * Latest price on or before a date from a list sorted by date ascending — the list read up to its first price
 * after the date, the one before it is the answer. Asked for dates in ascending order (as a series is built), so
 * each list is read once in all: the first price after a date never moves back for a later date.
 */
function priceLookup(pricesByAsset: ReadonlyMap<number, readonly PricePoint[]>): (assetId: number, date: IsoDate) => PricePoint | null {
  const read = new Map<number, number>();
  return (assetId, date) => {
    const list = pricesByAsset.get(assetId);
    if (!list) return null;
    let i = read.get(assetId) ?? 0;
    while (i < list.length && list[i]!.date <= date) i++;
    read.set(assetId, i);
    return i > 0 ? list[i - 1]! : null;
  };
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
  // One replay instead of one per date: the state a replay up to a date reaches is the state at the end of the
  // last day with a transaction or corporate action on or before it (the steps are ordered by date first, so a
  // replay up to a date runs exactly the first steps of the whole one). Kept per such day: what a point reads.
  const days: DayEnd[] = [];
  replayInvestments(txs, {
    events,
    onDayEnd: (date, state) => {
      const holdings: DayEnd['holdings'] = [];
      // Same holdings in the same order as the state's own (quantities and costs are immutable values).
      for (const h of state.holdings.values()) if (h.quantity.gt(0)) holdings.push({ assetId: h.assetId, quantity: h.quantity, costBasis: h.costBasis });
      days.push({ date, netInvested: stockNetInvested(state).toString(), base: state.cash.plus(state.subscriptionHeld), holdings });
    },
  });
  // Before the first such day: the empty state (as a replay up to that date gives).
  const empty = emptyState();
  const NO_DAY: DayEnd = { date: firstTx, netInvested: stockNetInvested(empty).toString(), base: empty.cash.plus(empty.subscriptionHeld), holdings: [] };
  const lookup = priceLookup(pricesByAsset);
  let di = -1;
  for (const date of sorted) {
    while (di + 1 < days.length && days[di + 1]!.date <= date) di++;
    const day = di >= 0 ? days[di]! : NO_DAY;
    const netInvested = day.netInvested;
    let value: Money | null = null;
    if (mode === 'holdings') {
      value = day.base;
      for (const h of day.holdings) {
        const p = lookup(h.assetId, date);
        value = value.plus(p ? Money.fromDecimal(h.quantity.times(p.price).times(priceAdjustment(events, h.assetId, p.date, date))) : h.costBasis);
      }
    } else {
      const latest = [...valuations].filter((v) => v.valuationDate <= date).sort((a, b) => b.valuationDate.localeCompare(a.valuationDate))[0];
      if (latest) value = Money.of(latest.value).plus(capitalFlowSince(txs, latest.valuationDate, date));
    }
    points.push({ date, value: value?.toString() ?? null, netInvested });
  }
  return points;
}
