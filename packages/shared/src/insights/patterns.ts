/**
 * Patterns in the recorded transactions: what repeats (a candidate for a
 * recurring transaction — only suggested, never recorded on its own),
 * unusual expenses, sudden changes in a category's spending and possible
 * duplicates — each with the reason it was raised.
 *
 * False alarms are kept down by: robust statistics (median and median
 * absolute deviation, so one large purchase does not make the next look
 * normal), a minimum history before judging, minimum amounts, ignoring what
 * a schedule the app already knows created (recurring rules, association
 * installments, asset costs, salary deductions, loan costs), and the keys the
 * user dismissed.
 */
import { type IsoDate, addDays, daysBetween } from '../dates';
import { Money, type MoneyString } from '../money';
import { type Dec, ZERO, cv, dec, mad, median, money, percentOf } from './stats';

export interface InsightTransaction {
  id: number;
  kind: 'expense' | 'income';
  date: IsoDate;
  /** In the account's currency (the analysis never mixes currencies). */
  amount: MoneyString;
  categoryId: number | null;
  categoryName: string | null;
  walletId: number;
  walletName: string;
  description: string | null;
  /** Created by a schedule the app already knows: never a pattern, an anomaly or variable spending. */
  scheduled: boolean;
}

// ---------------------------------------------------------------- recurring

export type DetectedFrequency = 'weekly' | 'biweekly' | 'monthly';
const FREQUENCY_DAYS: Record<DetectedFrequency, { min: number; max: number; days: number }> = {
  weekly: { min: 6, max: 8, days: 7 },
  biweekly: { min: 13, max: 16, days: 14 },
  monthly: { min: 27, max: 34, days: 30 },
};

export interface RecurringCandidate {
  /** Stable while the pattern lasts (for dismissing it). */
  key: string;
  kind: 'expense' | 'income';
  name: string;
  categoryId: number | null;
  categoryName: string | null;
  walletId: number;
  walletName: string;
  frequency: DetectedFrequency;
  /** The usual amount (median); `amountVaries`: it differs by more than 10% between times. */
  amount: MoneyString;
  amountVaries: boolean;
  occurrences: number;
  firstDate: IsoDate;
  lastDate: IsoDate;
  /** Last date + the usual gap. */
  nextDate: IsoDate;
  /** high: every gap fits the frequency and the amount is steady; medium: one gap off or the amount varies. */
  confidence: 'high' | 'medium';
  transactionIds: number[];
}

export interface ExistingRule {
  kind: 'income' | 'expense' | 'transfer';
  name: string;
  amount: MoneyString;
  categoryId: number | null;
  walletId: number;
  status: string;
}

const normalize = (s: string | null) =>
  (s ?? '')
    .trim()
    .toLowerCase()
    .replace(/[0-9٠-٩]+/g, '#')
    .replace(/[ًٌٍَُِّْـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ');

/** Same group: same kind, category and wallet, and the same description (digits ignored) — or, without one, an amount within 10%. */
function groupKey(t: InsightTransaction): string {
  const d = normalize(t.description);
  return `${t.kind}:${t.categoryId ?? 0}:${t.walletId}:${d}`;
}

/**
 * Repeating transactions not covered by a recurring rule: at least 3 times, at a steady weekly, two-weekly or
 * monthly gap, the latest within one gap and a half of today. Rules already in the app (active or paused) cover a
 * group with the same kind, category or wallet and an amount within 10%.
 */
export function detectRecurring(transactions: readonly InsightTransaction[], rules: readonly ExistingRule[], today: IsoDate, dismissed: ReadonlySet<string> = new Set()): RecurringCandidate[] {
  const groups = new Map<string, InsightTransaction[]>();
  for (const t of transactions) {
    if (t.scheduled) continue;
    const k = groupKey(t);
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  const out: RecurringCandidate[] = [];
  for (const [k, raw] of groups) {
    // Without a description, the amount defines the habit: split the group into amount bands (within 10% of the first).
    const bands: InsightTransaction[][] = [];
    if (k.endsWith(':')) {
      for (const t of [...raw].sort((a, b) => dec(a.amount).comparedTo(dec(b.amount)))) {
        const band = bands.find((b) => dec(t.amount).lte(dec(b[0]!.amount).times('1.1')));
        if (band) band.push(t);
        else bands.push([t]);
      }
    } else bands.push(raw);
    for (const list of bands) {
      if (list.length < 3) continue;
      const sorted = [...list].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
      // One per day (a split payment the same day is one occurrence).
      const days: InsightTransaction[] = [];
      for (const t of sorted) if (days.at(-1)?.date !== t.date) days.push(t);
      if (days.length < 3) continue;
      const gaps = days.slice(1).map((t, i) => daysBetween(days[i]!.date, t.date));
      const gapMedian = median(gaps.map((g) => dec(g)))!.toNumber();
      const frequency = (Object.keys(FREQUENCY_DAYS) as DetectedFrequency[]).find((f) => gapMedian >= FREQUENCY_DAYS[f].min && gapMedian <= FREQUENCY_DAYS[f].max);
      if (!frequency) continue;
      const band = FREQUENCY_DAYS[frequency];
      const off = gaps.filter((g) => g < band.min || g > band.max).length;
      if (off > 1 || (off === 1 && gaps.length < 3)) continue;
      const last = days.at(-1)!;
      if (daysBetween(last.date, today) > Math.ceil(band.days * 1.5)) continue; // it stopped
      const amounts = list.map((t) => dec(t.amount));
      const usual = median(amounts)!;
      const spread = cv(amounts);
      const varies = spread !== null && spread.gt('0.1');
      const key = `recurring:${k}:${money(usual)}`;
      if (dismissed.has(key)) continue;
      const covered = rules.some(
        (r) =>
          r.kind === last.kind &&
          r.status !== 'ended' &&
          (r.categoryId === last.categoryId || r.walletId === last.walletId) &&
          dec(r.amount).minus(usual).abs().lte(usual.times('0.1')),
      );
      if (covered) continue;
      out.push({
        key,
        kind: last.kind,
        name: last.description?.trim() || last.categoryName || '',
        categoryId: last.categoryId,
        categoryName: last.categoryName,
        walletId: last.walletId,
        walletName: last.walletName,
        frequency,
        amount: money(usual),
        amountVaries: varies,
        occurrences: days.length,
        firstDate: days[0]!.date,
        lastDate: last.date,
        nextDate: frequency === 'monthly' ? sameDayNextMonth(last.date) : addDays(last.date, band.days),
        confidence: off === 0 && !varies ? 'high' : 'medium',
        transactionIds: list.map((t) => t.id),
      });
    }
  }
  return out.sort((a, b) => dec(b.amount).comparedTo(dec(a.amount)) || a.key.localeCompare(b.key));
}

function sameDayNextMonth(date: IsoDate): IsoDate {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

// ---------------------------------------------------------------- anomalies

export type AnomalyKind = 'unusual_expense' | 'category_spike' | 'possible_duplicate';

export interface Anomaly {
  key: string;
  kind: AnomalyKind;
  severity: 'warning' | 'info';
  date: IsoDate;
  amount: MoneyString;
  categoryId: number | null;
  categoryName: string | null;
  walletName: string | null;
  transactionIds: number[];
  /** Why it was raised — the figures behind it. */
  reason:
    | { code: 'unusual_expense'; typical: MoneyString; times: string; history: number; threshold: MoneyString }
    | { code: 'category_spike'; baseline: MoneyString; increasePercent: string; months: number; day: number }
    | { code: 'possible_duplicate'; days: number; description: string | null };
}

export interface AnomalySettings {
  /** A category's month-to-date spending at least this much above its usual (percent). */
  spikePercent: number;
  /** Ignore anything smaller than this (account currency). */
  minAmount: MoneyString;
}

export const DEFAULT_ANOMALY_SETTINGS: AnomalySettings = { spikePercent: 30, minAmount: '100.00' };

/** How many earlier expenses of a category are needed before one can be called unusual. */
export const ANOMALY_MIN_HISTORY = 5;
/** How far back an anomaly is reported (days). */
export const ANOMALY_WINDOW_DAYS = 30;

/**
 * `transactions`: the account's expenses (≈ 6 months, account currency). Reports:
 * - unusual_expense: an expense in the last 30 days above max(2 × the category's median, median + 3 × 1.4826 × MAD)
 *   of its earlier expenses (5 at least);
 * - category_spike: this month so far ≥ (1 + spikePercent) × the average of the same days of the 3 months before
 *   (2 of them with spending at least), and at least minAmount more;
 * - possible_duplicate: two expenses of the same amount, category and wallet within a day of each other, with the
 *   same description or none.
 */
export function detectAnomalies(transactions: readonly InsightTransaction[], today: IsoDate, settings: AnomalySettings = DEFAULT_ANOMALY_SETTINGS, dismissed: ReadonlySet<string> = new Set()): Anomaly[] {
  const expenses = transactions.filter((t) => t.kind === 'expense' && !t.scheduled).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
  const since = addDays(today, -ANOMALY_WINDOW_DAYS + 1);
  const minAmount = dec(settings.minAmount);
  const out: Anomaly[] = [];

  // Unusual expenses.
  for (const e of expenses) {
    if (e.date < since || e.date > today) continue;
    const amount = dec(e.amount);
    if (amount.lt(minAmount)) continue;
    const history = expenses.filter((x) => x.categoryId === e.categoryId && x.id !== e.id && (x.date < e.date || (x.date === e.date && x.id < e.id))).map((x) => dec(x.amount));
    if (history.length < ANOMALY_MIN_HISTORY) continue;
    const m = median(history)!;
    const spread = mad(history)!.times('1.4826');
    const threshold = Money.max(Money.fromDecimal(m.times(2)), Money.fromDecimal(m.plus(spread.times(3)))).toDecimal();
    if (!amount.gt(threshold) || !m.gt(0)) continue;
    out.push({
      key: `unusual:${e.id}`,
      kind: 'unusual_expense',
      severity: amount.gt(m.times(4)) ? 'warning' : 'info',
      date: e.date,
      amount: e.amount,
      categoryId: e.categoryId,
      categoryName: e.categoryName,
      walletName: e.walletName,
      transactionIds: [e.id],
      reason: { code: 'unusual_expense', typical: money(m), times: amount.dividedBy(m).toDecimalPlaces(1).toFixed(1), history: history.length, threshold: money(threshold) },
    });
  }

  // Sudden change in a category this month (against the same days of the three months before).
  const day = Number(today.slice(8, 10));
  const monthStart = `${today.slice(0, 7)}-01`;
  const priorMonths = [1, 2, 3].map((n) => {
    const [y, mo] = today.split('-').map(Number) as [number, number];
    const total = (y * 12 + (mo - 1) - n);
    const py = Math.floor(total / 12);
    const pm = (total % 12) + 1;
    const last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
    const start = `${py}-${String(pm).padStart(2, '0')}-01`;
    return { start, end: `${py}-${String(pm).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}` };
  });
  const categories = new Map<number | null, string | null>();
  for (const e of expenses) categories.set(e.categoryId, e.categoryName);
  for (const [categoryId, categoryName] of categories) {
    const inCat = expenses.filter((e) => e.categoryId === categoryId);
    const mtd = inCat.filter((e) => e.date >= monthStart && e.date <= today).reduce((s, e) => s.plus(e.amount), ZERO);
    if (!mtd.gt(0)) continue;
    const sums = priorMonths.map((p) => inCat.filter((e) => e.date >= p.start && e.date <= p.end).reduce((s, e) => s.plus(e.amount), ZERO));
    if (sums.filter((s) => s.gt(0)).length < 2) continue;
    const baseline = sums.reduce((s, v) => s.plus(v), ZERO).dividedBy(sums.length);
    const limit = baseline.times(1 + settings.spikePercent / 100);
    if (!mtd.gte(limit) || mtd.minus(baseline).lt(minAmount)) continue;
    const key = `spike:${categoryId ?? 0}:${today.slice(0, 7)}`;
    out.push({
      key,
      kind: 'category_spike',
      severity: mtd.gte(baseline.times(2)) ? 'warning' : 'info',
      date: today,
      amount: money(mtd),
      categoryId,
      categoryName,
      walletName: null,
      transactionIds: inCat.filter((e) => e.date >= monthStart && e.date <= today).map((e) => e.id),
      reason: { code: 'category_spike', baseline: money(baseline), increasePercent: percentOf(mtd.minus(baseline), baseline)!, months: 3, day },
    });
  }

  // Possible duplicates.
  const recent = expenses.filter((e) => e.date >= since && e.date <= today);
  for (let i = 0; i < recent.length; i++) {
    for (let j = i + 1; j < recent.length; j++) {
      const a = recent[i]!;
      const b = recent[j]!;
      const gap = daysBetween(a.date, b.date);
      if (gap > 1) break;
      const sameText = normalize(a.description) === normalize(b.description) || !a.description?.trim() || !b.description?.trim();
      if (a.amount !== b.amount || a.categoryId !== b.categoryId || a.walletId !== b.walletId || !sameText) continue;
      if (dec(a.amount).lt(minAmount.dividedBy(2))) continue;
      out.push({
        key: `duplicate:${a.id}:${b.id}`,
        kind: 'possible_duplicate',
        severity: 'warning',
        date: b.date,
        amount: b.amount,
        categoryId: b.categoryId,
        categoryName: b.categoryName,
        walletName: b.walletName,
        transactionIds: [a.id, b.id],
        reason: { code: 'possible_duplicate', days: gap, description: b.description?.trim() || null },
      });
    }
  }
  return out.filter((a) => !dismissed.has(a.key)).sort((a, b) => (a.date > b.date ? -1 : a.date < b.date ? 1 : a.key.localeCompare(b.key)));
}

// ---------------------------------------------------------------- spending habits

export interface SpendingPatterns {
  /** Average spending per weekday (0 = Sunday … 6 = Saturday) over the weeks analysed, variable spending only. */
  weekdays: { weekday: number; average: MoneyString }[];
  /** The weekday with the most spending on average (null: not enough data). */
  busiestWeekday: number | null;
  /** Share of a month's variable spending in its first 10 days, averaged over the complete months analysed. */
  firstTenDaysPercent: string | null;
  weeks: number;
}

/** Habits over the last `weeks` complete weeks (from the day before today, backwards). */
export function spendingPatterns(transactions: readonly InsightTransaction[], today: IsoDate, weeks = 12): SpendingPatterns {
  const end = addDays(today, -1);
  const start = addDays(end, -(weeks * 7) + 1);
  const variable = transactions.filter((t) => t.kind === 'expense' && !t.scheduled && t.date >= start && t.date <= end);
  const totals = Array.from({ length: 7 }, () => ZERO as Dec);
  for (const t of variable) {
    const wd = new Date(`${t.date}T00:00:00Z`).getUTCDay();
    totals[wd] = totals[wd]!.plus(t.amount);
  }
  const weekdays = totals.map((s, wd) => ({ weekday: wd, average: money(s.dividedBy(weeks)) }));
  const best = variable.length >= 10 ? weekdays.reduce((b, w) => (dec(w.average).gt(dec(b.average)) ? w : b)).weekday : null;
  // Complete months fully inside the window.
  const months = new Map<string, { first: Dec; all: Dec }>();
  for (const t of variable) {
    const k = t.date.slice(0, 7);
    if (`${k}-01` < start || k === today.slice(0, 7)) continue;
    const m = months.get(k) ?? { first: ZERO, all: ZERO };
    months.set(k, { first: Number(t.date.slice(8, 10)) <= 10 ? m.first.plus(t.amount) : m.first, all: m.all.plus(t.amount) });
  }
  const shares = [...months.values()].filter((m) => m.all.gt(0)).map((m) => m.first.dividedBy(m.all));
  return {
    weekdays,
    busiestWeekday: best,
    firstTenDaysPercent: shares.length >= 2 ? percentOf(shares.reduce((s, v) => s.plus(v), ZERO), shares.length) : null,
    weeks,
  };
}
