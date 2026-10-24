/**
 * Investment goals, the realized profit / loss report and portfolio
 * concentration. Pure functions over the engine's figures — exact decimals,
 * recorded data only; nothing here moves money or changes a record.
 *
 * Goals (each type has its own measure, never a shared one):
 * - portfolio_value: one portfolio's current value (the same figure as its page).
 * - combined_value: the sum of the selected portfolios' values (none selected =
 *   every active portfolio); a portfolio without a value yet is left out and
 *   reported, never counted as zero.
 * - realized_profit: net realized result of share sales (net proceeds − the
 *   weighted-average cost of the shares sold) since the goal's start date
 *   (or all history). Dividends and unrealized gains are not part of it.
 * - dividend_income: dividends actually received (net of fees and withheld
 *   taxes) over the goal's period. Expected / announced dividends never count.
 * A goal is "completed" while its measure is at or above the target; it goes
 * back to active if the measure falls again, unless you lock it as achieved.
 *
 * Realized report: one row per completed sale from the engine's replay, so a
 * reversed sale disappears and a corrected one appears as recorded.
 *
 * Concentration: each holding's share of the portfolio's market value. Base =
 * priced holdings + portfolio cash (one base for every percentage). Holdings
 * without a price are left out of the base and disclosed with their cost;
 * stale prices are counted but flagged. Sectors are the classification you
 * entered for each stock — none is ever inferred.
 */
import { type IsoDate, addDays, addMonths, daysBetween } from '../dates';
import { FinanceDecimal, Money, type MoneyString, toPercentString } from '../money';
import { t as tl } from '../i18n';

// ---------------------------------------------------------------- goals

export const INVESTMENT_GOAL_TYPES = ['portfolio_value', 'combined_value', 'realized_profit', 'dividend_income'] as const;
export type InvestmentGoalType = (typeof INVESTMENT_GOAL_TYPES)[number];
export const INVESTMENT_GOAL_TYPE_LABELS: Readonly<Record<InvestmentGoalType, string>> = {
  portfolio_value: tl('قيمة محفظة'),
  combined_value: tl('قيمة عدة محافظ مجتمعة'),
  realized_profit: tl('أرباح محققة من البيع'),
  dividend_income: tl('دخل توزيعات'),
};
export const INVESTMENT_GOAL_TYPE_HINTS: Readonly<Record<InvestmentGoalType, string>> = {
  portfolio_value: tl('القيمة الحالية لمحفظة واحدة (الأسهم بأحدث سعر + النقدية) مقارنة بالمستهدف.'),
  combined_value: tl('مجموع قيم المحافظ المختارة، أو كل المحافظ النشطة إن لم تختر.'),
  realized_profit: tl('صافي الربح أو الخسارة من بيع الأسهم (بعد الرسوم والضرائب ومتوسط التكلفة). لا يشمل التوزيعات ولا الأرباح غير المحققة.'),
  dividend_income: tl('التوزيعات المستلمة فعلاً (بعد الرسوم والضرائب) خلال الفترة المختارة. المتوقعة والمعلنة لا تُحسب.'),
};

export const DIVIDEND_GOAL_PERIODS = ['monthly_average', 'trailing_12m', 'calendar_year', 'since_start'] as const;
export type DividendGoalPeriod = (typeof DIVIDEND_GOAL_PERIODS)[number];
export const DIVIDEND_GOAL_PERIOD_LABELS: Readonly<Record<DividendGoalPeriod, string>> = {
  monthly_average: tl('متوسط شهري (آخر 12 شهراً ÷ 12)'),
  trailing_12m: tl('إجمالي آخر 12 شهراً'),
  calendar_year: tl('إجمالي السنة الحالية'),
  since_start: tl('إجمالي منذ تاريخ البدء'),
};

/** Stored status: active, locked (you confirmed it as achieved) or archived. "Completed" is shown, not stored. */
export const INVESTMENT_GOAL_STATUSES = ['active', 'locked', 'archived'] as const;
export type InvestmentGoalStoredStatus = (typeof INVESTMENT_GOAL_STATUSES)[number];
export type InvestmentGoalState = 'active' | 'completed' | 'archived';
export const INVESTMENT_GOAL_STATE_LABELS: Readonly<Record<InvestmentGoalState, string>> = { active: tl('نشط'), completed: tl('مكتمل'), archived: tl('مؤرشف') };

export const MAX_INVESTMENT_GOALS = 50;

export interface GoalProgress {
  /** Null when the measure cannot be stated (e.g. no portfolio has a value yet). */
  current: MoneyString | null;
  target: MoneyString;
  /** max(0, target − current). */
  remaining: MoneyString | null;
  /** current ÷ target × 100 (can exceed 100, can be negative for a realized loss). */
  percent: string | null;
  /** 0–100, for the progress bar. */
  bar: number;
  reached: boolean;
  /** Days from today to the target date (negative once it has passed). */
  daysLeft: number | null;
}

export function goalProgress(current: MoneyString | null, target: MoneyString, today: IsoDate, targetDate: IsoDate | null): GoalProgress {
  const daysLeft = targetDate ? daysBetween(today, targetDate) : null;
  if (current === null) return { current: null, target, remaining: null, percent: null, bar: 0, reached: false, daysLeft };
  const c = Money.of(current);
  const ratio = c.ratioTo(target);
  const percent = toPercentString(ratio);
  const reached = c.gte(target);
  return {
    current: c.toString(),
    target: Money.of(target).toString(),
    remaining: (reached ? Money.zero() : Money.of(target).minus(c)).toString(),
    percent,
    bar: percent === null ? 0 : Math.max(0, Math.min(100, Number(percent))),
    reached,
    daysLeft,
  };
}

/** The state shown: archived and locked goals keep their stored status; an active one is completed while it is reached. */
export function goalState(status: InvestmentGoalStoredStatus, reached: boolean): InvestmentGoalState {
  if (status === 'archived') return 'archived';
  if (status === 'locked') return 'completed';
  return reached ? 'completed' : 'active';
}

/** First day (inclusive) of a dividend goal's window; null = all history. */
export function dividendWindowStart(period: DividendGoalPeriod, today: IsoDate, startDate: IsoDate | null): IsoDate | null {
  if (period === 'calendar_year') return `${today.slice(0, 4)}-01-01`;
  if (period === 'since_start') return startDate;
  // The last 12 months: after the same day a year ago, up to today.
  return addDays(addMonths(today, -12), 1);
}

/** Received dividends (net) in the window, as the goal measures them (monthly average = total ÷ 12). */
export function dividendGoalAmount(received: readonly { date: IsoDate; net: MoneyString }[], period: DividendGoalPeriod, today: IsoDate, startDate: IsoDate | null): MoneyString {
  const from = dividendWindowStart(period, today, startDate);
  const total = Money.sum(received.filter((d) => d.date <= today && (from === null || d.date >= from)).map((d) => d.net));
  return (period === 'monthly_average' ? total.dividedBy(12) : total).toString();
}

// ---------------------------------------------------------------- realized report

export const REALIZED_RESULTS = ['all', 'profit', 'loss'] as const;
export type RealizedResultFilter = (typeof REALIZED_RESULTS)[number];

export interface RealizedSale {
  /** A sale, cash paid for a fraction of a share by a corporate action (realized like a sale of that fraction), or a sale of subscription rights (no cost: realized in full). */
  kind: 'sale' | 'cash_in_lieu' | 'rights_sale';
  /** The sale transaction's id (the corporate action's id, negated, for cash in lieu). */
  transactionId: number;
  portfolioId: number;
  portfolioName: string;
  portfolioArchived: boolean;
  assetId: number;
  assetName: string;
  /** The listed ticker when the stock is linked to the verified catalogue, else the one you typed (if any). */
  symbol: string | null;
  symbolVerified: boolean;
  date: IsoDate;
  quantity: string;
  unitPrice: string;
  /** quantity × unit price. */
  gross: MoneyString;
  fees: MoneyString;
  taxes: MoneyString;
  /** gross − fees − taxes. */
  proceeds: MoneyString;
  /** Weighted-average cost of the shares sold (purchase fees and taxes included). */
  costOfSold: MoneyString;
  averageCost: string;
  /** proceeds − costOfSold. */
  realized: MoneyString;
  /** realized ÷ costOfSold × 100 (null when the cost is zero). */
  returnPercent: string | null;
  /** Part of the cost was unknown (spin-off allocation pending): the result is provisional. */
  provisional: boolean;
}

export interface RealizedFilters {
  portfolioId?: number | null;
  assetId?: number | null;
  from?: IsoDate | null;
  to?: IsoDate | null;
  result?: RealizedResultFilter;
}

export function filterRealized(rows: readonly RealizedSale[], f: RealizedFilters): RealizedSale[] {
  return rows
    .filter(
      (r) =>
        (!f.portfolioId || r.portfolioId === f.portfolioId) &&
        (!f.assetId || r.assetId === f.assetId) &&
        (!f.from || r.date >= f.from) &&
        (!f.to || r.date <= f.to) &&
        (!f.result || f.result === 'all' || (f.result === 'profit' ? Money.of(r.realized).isPositive() : Money.of(r.realized).isNegative())),
    )
    .sort((a, b) => b.date.localeCompare(a.date) || b.transactionId - a.transactionId);
}

export interface RealizedTotals {
  sales: number;
  /** Sum of the sales that made a profit. */
  profit: MoneyString;
  /** Sum of the sales that made a loss, as a positive amount. */
  loss: MoneyString;
  /** profit − loss. */
  net: MoneyString;
  gross: MoneyString;
  fees: MoneyString;
  taxes: MoneyString;
  proceeds: MoneyString;
  costOfSold: MoneyString;
  /** net ÷ cost of the shares sold × 100. */
  returnPercent: string | null;
}

export function realizedTotals(rows: readonly RealizedSale[]): RealizedTotals {
  const profit = Money.sum(rows.filter((r) => Money.of(r.realized).isPositive()).map((r) => r.realized));
  const loss = Money.sum(rows.filter((r) => Money.of(r.realized).isNegative()).map((r) => r.realized)).abs();
  const net = profit.minus(loss);
  const cost = Money.sum(rows.map((r) => r.costOfSold));
  return {
    sales: rows.length,
    profit: profit.toString(),
    loss: loss.toString(),
    net: net.toString(),
    gross: Money.sum(rows.map((r) => r.gross)).toString(),
    fees: Money.sum(rows.map((r) => r.fees)).toString(),
    taxes: Money.sum(rows.map((r) => r.taxes)).toString(),
    proceeds: Money.sum(rows.map((r) => r.proceeds)).toString(),
    costOfSold: cost.toString(),
    returnPercent: toPercentString(net.ratioTo(cost)),
  };
}

export interface RealizedGroup extends RealizedTotals {
  key: string;
  label: string;
}

function groupRealized(rows: readonly RealizedSale[], keyOf: (r: RealizedSale) => string, labelOf: (r: RealizedSale) => string): RealizedGroup[] {
  const groups = new Map<string, RealizedSale[]>();
  for (const r of rows) groups.set(keyOf(r), [...(groups.get(keyOf(r)) ?? []), r]);
  return [...groups.entries()].map(([key, list]) => ({ key, label: labelOf(list[0]!), ...realizedTotals(list) }));
}

export interface RealizedSummary {
  totals: RealizedTotals;
  byPortfolio: RealizedGroup[];
  byStock: RealizedGroup[];
  /** Newest first ("YYYY-MM" / "YYYY"). */
  byMonth: RealizedGroup[];
  byYear: RealizedGroup[];
}

export function realizedSummary(rows: readonly RealizedSale[]): RealizedSummary {
  const byNet = (a: RealizedGroup, b: RealizedGroup) => Money.of(b.net).compare(a.net) || a.label.localeCompare(b.label, 'ar');
  return {
    totals: realizedTotals(rows),
    byPortfolio: groupRealized(
      rows,
      (r) => String(r.portfolioId),
      (r) => r.portfolioName,
    ).sort(byNet),
    byStock: groupRealized(
      rows,
      (r) => `${r.portfolioId}:${r.assetId}`,
      (r) => r.assetName,
    ).sort(byNet),
    byMonth: groupRealized(
      rows,
      (r) => r.date.slice(0, 7),
      (r) => r.date.slice(0, 7),
    ).sort((a, b) => b.key.localeCompare(a.key)),
    byYear: groupRealized(
      rows,
      (r) => r.date.slice(0, 4),
      (r) => r.date.slice(0, 4),
    ).sort((a, b) => b.key.localeCompare(a.key)),
  };
}

/** The report as CSV rows (header, one row per sale, then the totals of exactly those rows). */
export function realizedCsvRows(rows: readonly RealizedSale[]): string[][] {
  const t = realizedTotals(rows);
  return [
    [tl('تاريخ البيع'), tl('المحفظة'), tl('السهم'), tl('الرمز'), tl('رمز موثق'), tl('الكمية'), tl('سعر البيع للسهم'), tl('إجمالي البيع'), tl('الرسوم'), tl('الضرائب'), tl('صافي المتحصل'), tl('تكلفة الأسهم المباعة'), tl('صافي الربح/الخسارة (ج.م)'), tl('العائد %')],
    ...rows.map((r) => [
      r.date,
      r.portfolioName,
      r.kind === 'cash_in_lieu' ? tl('{0} (نقدية كسور أسهم)', [r.assetName]) : r.kind === 'rights_sale' ? tl('{0} (بيع حقوق اكتتاب)', [r.assetName]) : r.assetName,
      r.symbol ?? '',
      r.symbol ? (r.symbolVerified ? tl('نعم') : tl('لا')) : '',
      r.quantity,
      r.unitPrice,
      r.gross,
      r.fees,
      r.taxes,
      r.proceeds,
      r.costOfSold,
      r.realized,
      r.returnPercent ?? '',
    ]),
    [],
    [tl('الإجمالي'), '', '', '', '', '', '', t.gross, t.fees, t.taxes, t.proceeds, t.costOfSold, t.net, t.returnPercent ?? ''],
    [tl('إجمالي الأرباح'), t.profit],
    [tl('إجمالي الخسائر'), t.loss],
    [tl('صافي الربح/الخسارة المحققة'), t.net],
    [tl('عدد عمليات البيع'), String(t.sales)],
  ];
}

// ---------------------------------------------------------------- concentration

export const CONCENTRATION_DEFAULTS = { stockWarning: '25.00', stockHigh: '40.00', sectorWarning: '50.00' } as const;
/** An acknowledged alert reopens when the share grows by at least this many percentage points (or reaches a higher level). */
export const CONCENTRATION_MATERIAL_CHANGE = '5.00';
export const CONCENTRATION_TOP = 5;

export interface ConcentrationSettings {
  stockWarning: string;
  stockHigh: string;
  sectorWarning: string;
}

export type ConcentrationLevel = 'warning' | 'high';
export const CONCENTRATION_LEVEL_LABELS: Readonly<Record<ConcentrationLevel, string>> = { warning: tl('تنبيه'), high: tl('تركّز مرتفع') };

export interface ConcentrationHolding {
  assetId: number;
  name: string;
  symbol: string | null;
  /** Your own classification (null = not classified). */
  sector: string | null;
  marketValue: MoneyString;
  costBasis: MoneyString;
  /** False: no price — left out of the base, disclosed with its cost. */
  priced: boolean;
  stale: boolean;
  priceDate: IsoDate | null;
  priceSource: 'manual' | 'provider' | null;
}

export interface ConcentrationItem {
  assetId: number;
  name: string;
  symbol: string | null;
  sector: string | null;
  value: MoneyString;
  weight: string;
  level: ConcentrationLevel | null;
  stale: boolean;
  priceDate: IsoDate | null;
  priceSource: 'manual' | 'provider' | null;
}

export interface SectorItem {
  /** Normalized name (case and spacing ignored). */
  key: string;
  label: string;
  value: MoneyString;
  weight: string;
  holdings: number;
  level: ConcentrationLevel | null;
}

export interface ConcentrationBreach {
  scope: 'stock' | 'sector';
  /** Asset id, or the normalized sector name. */
  key: string;
  label: string;
  weight: string;
  threshold: string;
  level: ConcentrationLevel;
  /** Oldest price date among the holdings involved, and whether any of them is stale. */
  priceDate: IsoDate | null;
  stale: boolean;
}

export interface ConcentrationReport {
  /** What the percentages are of. */
  base: 'priced_holdings_and_cash';
  settings: ConcentrationSettings;
  total: MoneyString;
  stocksValue: MoneyString;
  cash: MoneyString;
  items: ConcentrationItem[];
  largest: ConcentrationItem | null;
  /** Combined share of the five largest holdings. */
  top5Weight: string | null;
  sectors: SectorItem[];
  largestSector: SectorItem | null;
  /** Share of the base held in stocks you have not classified. */
  unclassified: { holdings: number; value: MoneyString; weight: string | null };
  unpriced: { holdings: number; cost: MoneyString; names: string[] };
  stale: { holdings: number; value: MoneyString };
  /**
   * Share of the portfolio without a reliable current price: (stale holdings'
   * value + unpriced holdings at cost) ÷ (base + unpriced cost). Unpriced
   * holdings are counted at cost here only, as an approximation.
   */
  unreliableWeight: string | null;
  /** Every holding priced with a current price (and classified, for sectors). */
  complete: boolean;
  sectorsComplete: boolean;
  breaches: ConcentrationBreach[];
  /** Oldest price date among the priced holdings. */
  oldestPriceDate: IsoDate | null;
}

export const normalizeSector = (s: string) => s.trim().replace(/\s+/g, ' ').toLocaleLowerCase('ar');

function levelOf(weight: FinanceDecimal, warning: string, high: string | null): ConcentrationLevel | null {
  if (high !== null && weight.gt(high) && weight.gt(warning)) return 'high';
  return weight.gt(warning) ? 'warning' : null;
}

export function concentrationReport(holdings: readonly ConcentrationHolding[], cash: MoneyString, settings: ConcentrationSettings): ConcentrationReport {
  const priced = holdings.filter((h) => h.priced && Money.of(h.marketValue).isPositive());
  const unpriced = holdings.filter((h) => !h.priced);
  const stocksValue = Money.sum(priced.map((h) => h.marketValue));
  const cashMoney = Money.of(cash).isNegative() ? Money.zero() : Money.of(cash);
  const total = stocksValue.plus(cashMoney);
  const share = (v: Money) => {
    const r = v.ratioTo(total);
    return r ? r.times(100) : new FinanceDecimal(0);
  };
  const pctOf = (v: Money) => toPercentString(v.ratioTo(total));

  const items: ConcentrationItem[] = priced
    .map((h) => {
      const v = Money.of(h.marketValue);
      return {
        assetId: h.assetId,
        name: h.name,
        symbol: h.symbol,
        sector: h.sector,
        value: v.toString(),
        weight: pctOf(v) ?? '0.00',
        level: levelOf(share(v), settings.stockWarning, settings.stockHigh),
        stale: h.stale,
        priceDate: h.priceDate,
        priceSource: h.priceSource,
      };
    })
    .sort((a, b) => Money.of(b.value).compare(a.value) || a.name.localeCompare(b.name, 'ar'));

  const bySector = new Map<string, { label: string; members: ConcentrationHolding[] }>();
  for (const h of priced) {
    if (!h.sector?.trim()) continue;
    const key = normalizeSector(h.sector);
    const g = bySector.get(key) ?? { label: h.sector.trim().replace(/\s+/g, ' '), members: [] };
    g.members.push(h);
    bySector.set(key, g);
  }
  const sectorMembers = new Map<string, ConcentrationHolding[]>();
  const sectors: SectorItem[] = [...bySector.entries()]
    .map(([key, g]) => {
      sectorMembers.set(key, g.members);
      const v = Money.sum(g.members.map((m) => m.marketValue));
      return { key, label: g.label, value: v.toString(), weight: pctOf(v) ?? '0.00', holdings: g.members.length, level: levelOf(share(v), settings.sectorWarning, null) };
    })
    .sort((a, b) => Money.of(b.value).compare(a.value) || a.label.localeCompare(b.label, 'ar'));

  const unclassified = priced.filter((h) => !h.sector?.trim());
  const unclassifiedValue = Money.sum(unclassified.map((h) => h.marketValue));
  const staleList = priced.filter((h) => h.stale);
  const staleValue = Money.sum(staleList.map((h) => h.marketValue));
  const unpricedCost = Money.sum(unpriced.map((h) => h.costBasis));
  const known = total.plus(unpricedCost);

  const oldest = (list: readonly { priceDate: IsoDate | null }[]) =>
    list
      .map((x) => x.priceDate)
      .filter((d): d is IsoDate => d !== null)
      .sort()[0] ?? null;
  const breaches: ConcentrationBreach[] = [
    ...items
      .filter((i) => i.level)
      .map((i) => ({
        scope: 'stock' as const,
        key: String(i.assetId),
        label: i.name,
        weight: i.weight,
        threshold: i.level === 'high' ? settings.stockHigh : settings.stockWarning,
        level: i.level!,
        priceDate: i.priceDate,
        stale: i.stale,
      })),
    ...sectors
      .filter((s) => s.level)
      .map((s) => {
        const members = sectorMembers.get(s.key)!;
        return { scope: 'sector' as const, key: s.key, label: s.label, weight: s.weight, threshold: settings.sectorWarning, level: s.level!, priceDate: oldest(members), stale: members.some((m) => m.stale) };
      }),
  ];

  return {
    base: 'priced_holdings_and_cash',
    settings,
    total: total.toString(),
    stocksValue: stocksValue.toString(),
    cash: cashMoney.toString(),
    items,
    largest: items[0] ?? null,
    top5Weight: items.length ? pctOf(Money.sum(items.slice(0, CONCENTRATION_TOP).map((i) => i.value))) : null,
    sectors,
    largestSector: sectors[0] ?? null,
    unclassified: { holdings: unclassified.length, value: unclassifiedValue.toString(), weight: items.length ? pctOf(unclassifiedValue) : null },
    unpriced: { holdings: unpriced.length, cost: unpricedCost.toString(), names: unpriced.map((h) => h.name) },
    stale: { holdings: staleList.length, value: staleValue.toString() },
    unreliableWeight: known.isZero() ? null : toPercentString(staleValue.plus(unpricedCost).ratioTo(known)),
    complete: unpriced.length === 0 && staleList.length === 0,
    sectorsComplete: unclassified.length === 0,
    breaches,
    oldestPriceDate: oldest(items),
  };
}

// ---------------------------------------------------------------- concentration alert lifecycle

export type ConcentrationAlertState = 'open' | 'acknowledged' | 'resolved';
export const CONCENTRATION_ALERT_STATE_LABELS: Readonly<Record<ConcentrationAlertState, string>> = { open: tl('نشط'), acknowledged: tl('تم الاطلاع'), resolved: tl('انتهى') };

export interface StoredConcentrationAlert {
  id: number;
  scope: 'stock' | 'sector';
  key: string;
  state: ConcentrationAlertState;
  level: ConcentrationLevel;
  weight: string;
  acknowledgedWeight: string | null;
  acknowledgedLevel: ConcentrationLevel | null;
}

export type ConcentrationAlertChange =
  /** First time over a threshold: a new alert and one notification. */
  | { kind: 'create'; breach: ConcentrationBreach }
  /** Over again after it had ended, or materially worse since you acknowledged it, or a higher level: reopened, notified once. */
  | { kind: 'reopen'; id: number; breach: ConcentrationBreach }
  /** Still over: the current figures are updated silently (no new notification). */
  | { kind: 'update'; id: number; breach: ConcentrationBreach }
  /** Back under its threshold: ended. */
  | { kind: 'resolve'; id: number };

const RANK: Record<ConcentrationLevel, number> = { warning: 1, high: 2 };

/**
 * What to change so the stored alerts match the current breaches. Calling it
 * again with the same figures changes nothing that notifies — so refreshing
 * a page never repeats an alert.
 */
export function planConcentrationAlerts(stored: readonly StoredConcentrationAlert[], breaches: readonly ConcentrationBreach[]): ConcentrationAlertChange[] {
  const out: ConcentrationAlertChange[] = [];
  const byKey = new Map(stored.map((s) => [`${s.scope}:${s.key}`, s]));
  const seen = new Set<string>();
  for (const b of breaches) {
    const k = `${b.scope}:${b.key}`;
    seen.add(k);
    const s = byKey.get(k);
    if (!s) {
      out.push({ kind: 'create', breach: b });
      continue;
    }
    if (s.state === 'resolved') {
      out.push({ kind: 'reopen', id: s.id, breach: b });
      continue;
    }
    if (s.state === 'open') {
      out.push(RANK[b.level] > RANK[s.level] ? { kind: 'reopen', id: s.id, breach: b } : { kind: 'update', id: s.id, breach: b });
      continue;
    }
    // Acknowledged: reopen only on a higher level or a material increase since you acknowledged it.
    const ackLevel = s.acknowledgedLevel ?? s.level;
    const ackWeight = new FinanceDecimal(s.acknowledgedWeight ?? s.weight);
    const worse = RANK[b.level] > RANK[ackLevel] || new FinanceDecimal(b.weight).minus(ackWeight).gte(CONCENTRATION_MATERIAL_CHANGE);
    out.push(worse ? { kind: 'reopen', id: s.id, breach: b } : { kind: 'update', id: s.id, breach: b });
  }
  for (const s of stored) {
    if (s.state !== 'resolved' && !seen.has(`${s.scope}:${s.key}`)) out.push({ kind: 'resolve', id: s.id });
  }
  return out;
}

/** "One holding represents 32% of this portfolio, exceeding your configured 25% concentration threshold." */
export function concentrationMessage(b: Pick<ConcentrationBreach, 'scope' | 'label' | 'weight' | 'threshold'>, portfolioName: string): string {
  const w = `${Number(b.weight).toFixed(2)}%`;
  const t = `${Number(b.threshold).toFixed(2)}%`;
  return b.scope === 'stock'
    ? tl('سهم «{0}» يمثل {1} من محفظة «{2}»، متجاوزاً حد التركّز الذي حددته ({3}).', [b.label, w, portfolioName, t])
    : tl('قطاع «{0}» (حسب تصنيفك) يمثل {1} من محفظة «{2}»، متجاوزاً حد تركّز القطاع الذي حددته ({3}).', [b.label, w, portfolioName, t]);
}
