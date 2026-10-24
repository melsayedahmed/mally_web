/**
 * Income planning: expected income per YEAR/MONTH vs actual income.
 *
 *   Actual     = SUM(real income transactions in the month)   — never stored
 *   Difference = Actual − Expected
 *
 *   Status: no expected amount   → لا يوجد خطة   (no_plan)
 *           Difference = 0       → مطابق          (matched)
 *           Difference > 0       → أعلى من المتوقع (above)
 *           Difference < 0       → أقل من المتوقع  (below)
 */
import { Money, type MoneyInput, type MoneyString, toPercentString } from '../money';
import { ARABIC_MONTH_NAMES } from '../period';
import { t } from '../i18n';

export const INCOME_PLAN_STATUSES = ['no_plan', 'matched', 'above', 'below'] as const;
export type IncomePlanStatus = (typeof INCOME_PLAN_STATUSES)[number];

export const INCOME_PLAN_STATUS_LABELS: Record<IncomePlanStatus, string> = {
  no_plan: t('لا يوجد خطة'),
  matched: t('مطابق'),
  above: t('أعلى من المتوقع'),
  below: t('أقل من المتوقع'),
};

export interface IncomePlanEvaluation {
  /** null = no plan for the month. */
  expected: MoneyString | null;
  actual: MoneyString;
  /** actual − expected; null without a plan. */
  difference: MoneyString | null;
  /** actual ÷ expected × 100; null without a plan or when expected is 0. */
  achievedPercent: string | null;
  status: IncomePlanStatus;
}

export function evaluateIncomePlan(expected: MoneyInput | null, actual: MoneyInput): IncomePlanEvaluation {
  const a = Money.of(actual);
  if (expected === null) {
    return { expected: null, actual: a.toString(), difference: null, achievedPercent: null, status: 'no_plan' };
  }
  const e = Money.of(expected);
  const diff = a.minus(e);
  return {
    expected: e.toString(),
    actual: a.toString(),
    difference: diff.toString(),
    achievedPercent: toPercentString(a.ratioTo(e)),
    status: diff.isZero() ? 'matched' : diff.isPositive() ? 'above' : 'below',
  };
}

export interface IncomePlanMonthInput {
  month: number;
  expected: MoneyInput | null;
  actual: MoneyInput;
}

export interface IncomePlanMonth extends IncomePlanEvaluation {
  month: number;
  label: string;
}

export interface IncomePlanYearTotals {
  /** Σ expected over months that have a plan. */
  expectedTotal: MoneyString;
  /** Σ actual over all 12 months. */
  actualTotal: MoneyString;
  /** actualTotal − expectedTotal. */
  difference: MoneyString;
  status: IncomePlanStatus;
  plannedMonths: number;
  /** Fair comparison: actual and difference restricted to the planned months. */
  actualInPlannedMonths: MoneyString;
  differenceInPlannedMonths: MoneyString;
  achievedPercent: string | null;
}

export interface IncomePlanYear {
  year: number;
  months: IncomePlanMonth[];
  totals: IncomePlanYearTotals;
}

/** 12 months (January first) plus annual totals. Months without input count as no plan / zero actual. */
export function buildIncomePlanYear(year: number, months: Iterable<IncomePlanMonthInput>): IncomePlanYear {
  const byMonth = new Map<number, IncomePlanMonthInput>();
  for (const m of months) {
    if (!Number.isInteger(m.month) || m.month < 1 || m.month > 12) throw new RangeError(`Invalid month ${m.month}`);
    byMonth.set(m.month, m);
  }
  const rows: IncomePlanMonth[] = Array.from({ length: 12 }, (_, i) => {
    const input = byMonth.get(i + 1);
    return { month: i + 1, label: t(ARABIC_MONTH_NAMES[i]!), ...evaluateIncomePlan(input?.expected ?? null, input?.actual ?? '0') };
  });

  const planned = rows.filter((r) => r.expected !== null);
  const expectedTotal = Money.sum(planned.map((r) => r.expected!));
  const actualTotal = Money.sum(rows.map((r) => r.actual));
  const actualPlanned = Money.sum(planned.map((r) => r.actual));
  const overall = planned.length ? evaluateIncomePlan(expectedTotal, actualTotal) : null;

  return {
    year,
    months: rows,
    totals: {
      expectedTotal: expectedTotal.toString(),
      actualTotal: actualTotal.toString(),
      difference: actualTotal.minus(expectedTotal).toString(),
      status: overall?.status ?? 'no_plan',
      plannedMonths: planned.length,
      actualInPlannedMonths: actualPlanned.toString(),
      differenceInPlannedMonths: actualPlanned.minus(expectedTotal).toString(),
      achievedPercent: planned.length ? toPercentString(actualPlanned.ratioTo(expectedTotal)) : null,
    },
  };
}
