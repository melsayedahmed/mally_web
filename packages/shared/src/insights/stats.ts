/**
 * Exact statistics for the insights (decimal arithmetic only — never binary
 * floating point on money): averages, medians, spread and trends of amounts.
 */
import type Decimal from 'decimal.js';
import { FinanceDecimal, Money, type MoneyInput, type MoneyString } from '../money';

export type Dec = Decimal;
export const dec = (v: MoneyInput | Decimal.Value): Decimal => (v instanceof Money ? v.toDecimal() : new FinanceDecimal(v));
export const ZERO = new FinanceDecimal(0);

export function mean(values: readonly Decimal[]): Decimal | null {
  if (!values.length) return null;
  return values.reduce((s, v) => s.plus(v), ZERO).dividedBy(values.length);
}

export function median(values: readonly Decimal[]): Decimal | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a.comparedTo(b));
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : s[mid - 1]!.plus(s[mid]!).dividedBy(2);
}

/** Median absolute deviation (robust spread: one outlier does not move it). */
export function mad(values: readonly Decimal[]): Decimal | null {
  const m = median(values);
  if (m === null) return null;
  return median(values.map((v) => v.minus(m).abs()));
}

/** Population standard deviation. */
export function stdev(values: readonly Decimal[]): Decimal | null {
  const m = mean(values);
  if (m === null) return null;
  return values.reduce((s, v) => s.plus(v.minus(m).pow(2)), ZERO).dividedBy(values.length).sqrt();
}

/** Coefficient of variation (stdev ÷ mean); null without a positive mean. */
export function cv(values: readonly Decimal[]): Decimal | null {
  const m = mean(values);
  if (m === null || !m.gt(0)) return null;
  return stdev(values)!.dividedBy(m);
}

/** Least-squares slope of the values against their position (units per step); null with fewer than 3 points. */
export function slope(values: readonly Decimal[]): Decimal | null {
  const n = values.length;
  if (n < 3) return null;
  const xs = values.map((_, i) => new FinanceDecimal(i));
  const mx = mean(xs)!;
  const my = mean(values)!;
  let num = ZERO;
  let den = ZERO;
  for (let i = 0; i < n; i++) {
    num = num.plus(xs[i]!.minus(mx).times(values[i]!.minus(my)));
    den = den.plus(xs[i]!.minus(mx).pow(2));
  }
  return den.isZero() ? null : num.dividedBy(den);
}

export const money = (v: Decimal): MoneyString => Money.fromDecimal(v).toString();

/** (now − then) ÷ then × 100, 2 decimals; null with a zero or missing base. */
export function changePercent(now: Decimal.Value, then: Decimal.Value | null): string | null {
  if (then === null) return null;
  const base = new FinanceDecimal(then);
  if (base.isZero()) return null;
  return new FinanceDecimal(now).minus(base).dividedBy(base.abs()).times(100).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP).toFixed(2);
}

/** part ÷ whole × 100, 2 decimals; null with a zero whole. */
export function percentOf(part: Decimal.Value, whole: Decimal.Value): string | null {
  const w = new FinanceDecimal(whole);
  if (w.isZero()) return null;
  return new FinanceDecimal(part).dividedBy(w).times(100).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP).toFixed(2);
}

/** A ratio as a fixed string (4 decimals) for the explanations. */
export const ratio = (v: Decimal | null): string | null => (v === null ? null : v.toDecimalPlaces(4, FinanceDecimal.ROUND_HALF_UP).toFixed(4));

/** Clamp to [0, 100] and round to a whole score. */
export const score = (v: Decimal): number => FinanceDecimal.min(100, FinanceDecimal.max(0, v)).toDecimalPlaces(0, FinanceDecimal.ROUND_HALF_UP).toNumber();

/** Linear score: `good` and beyond → 100, `bad` and beyond → 0, straight line between (either direction). */
export function linearScore(value: Decimal, bad: Decimal.Value, good: Decimal.Value): number {
  const b = new FinanceDecimal(bad);
  const g = new FinanceDecimal(good);
  if (g.equals(b)) return value.gte(g) ? 100 : 0;
  return score(value.minus(b).dividedBy(g.minus(b)).times(100));
}
