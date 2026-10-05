/**
 * Decimal-safe money model.
 *
 * All monetary arithmetic in the system goes through `Money`. Amounts are held as
 * arbitrary-precision decimals and always normalised to 2 fractional digits
 * (piasters). JavaScript floating point is never used for money.
 *
 * Wire/storage format: a plain decimal string with exactly two fraction digits,
 * e.g. "300.30" — this is what PostgreSQL NUMERIC(14,2) returns and what the API
 * sends/accepts.
 */
import Decimal from 'decimal.js';

/** Decimal constructor configured for financial work (half-up rounding, high precision). */
export const FinanceDecimal = Decimal.clone({
  precision: 60,
  rounding: Decimal.ROUND_HALF_UP,
  toExpNeg: -40,
  toExpPos: 40,
});
export type FinanceDecimal = Decimal;
export type DecimalValue = Decimal.Value;

export const MONEY_SCALE = 2;
/** Max integer digits allowed by NUMERIC(14,2). */
export const MONEY_MAX_INTEGER_DIGITS = 12;
/** Wire format for money values. */
export type MoneyString = string;

const MONEY_INPUT_PATTERN = /^-?\d+(\.\d{1,2})?$/;

export class MoneyError extends Error {
  override readonly name = 'MoneyError';
}

export type MoneyInput = Money | string | number;

export class Money {
  private readonly value: Decimal;

  private constructor(value: Decimal) {
    // Normalise -0 to 0 so it never leaks into output.
    this.value = value.isZero() ? new FinanceDecimal(0) : value;
  }

  /**
   * Strictly parse an exact money value.
   * - strings must be plain decimals with at most 2 fraction digits
   * - numbers are accepted only when they are safe integers (never floats)
   */
  static of(input: MoneyInput): Money {
    if (input instanceof Money) return input;
    if (typeof input === 'number') {
      if (!Number.isSafeInteger(input)) {
        throw new MoneyError(
          `Refusing non-integer numeric money input (${input}); pass a decimal string instead`,
        );
      }
      return new Money(new FinanceDecimal(input));
    }
    if (typeof input !== 'string') {
      throw new MoneyError(`Invalid money input type: ${typeof input}`);
    }
    const trimmed = input.trim();
    if (!MONEY_INPUT_PATTERN.test(trimmed)) {
      throw new MoneyError(`Invalid money value: "${input}"`);
    }
    return new Money(new FinanceDecimal(trimmed));
  }

  /** Round an arbitrary computed decimal to money precision (half-up). */
  static fromDecimal(value: Decimal.Value): Money {
    return new Money(
      new FinanceDecimal(value).toDecimalPlaces(MONEY_SCALE, FinanceDecimal.ROUND_HALF_UP),
    );
  }

  static isValid(input: unknown): boolean {
    if (typeof input === 'number') return Number.isSafeInteger(input);
    return typeof input === 'string' && MONEY_INPUT_PATTERN.test(input.trim());
  }

  static zero(): Money {
    return new Money(new FinanceDecimal(0));
  }

  static sum(values: Iterable<MoneyInput>): Money {
    let total = new FinanceDecimal(0);
    for (const v of values) total = total.plus(Money.of(v).value);
    return new Money(total);
  }

  static max(a: MoneyInput, b: MoneyInput): Money {
    const ma = Money.of(a);
    const mb = Money.of(b);
    return ma.gte(mb) ? ma : mb;
  }

  static min(a: MoneyInput, b: MoneyInput): Money {
    const ma = Money.of(a);
    const mb = Money.of(b);
    return ma.lte(mb) ? ma : mb;
  }

  plus(other: MoneyInput): Money {
    return new Money(this.value.plus(Money.of(other).value));
  }

  minus(other: MoneyInput): Money {
    return new Money(this.value.minus(Money.of(other).value));
  }

  /** Multiply by a factor (rate, quantity…) and round half-up to piasters. */
  times(factor: Decimal.Value): Money {
    return Money.fromDecimal(this.value.times(new FinanceDecimal(factor)));
  }

  /** Divide by a divisor and round half-up to piasters. */
  dividedBy(divisor: Decimal.Value): Money {
    const d = new FinanceDecimal(divisor);
    if (d.isZero()) throw new MoneyError('Division by zero');
    return Money.fromDecimal(this.value.dividedBy(d));
  }

  /** Unrounded ratio this / other — e.g. for percentages. Null when other is zero. */
  ratioTo(other: MoneyInput): Decimal | null {
    const o = Money.of(other).value;
    if (o.isZero()) return null;
    return this.value.dividedBy(o);
  }

  negated(): Money {
    return new Money(this.value.negated());
  }

  abs(): Money {
    return new Money(this.value.abs());
  }

  isZero(): boolean {
    return this.value.isZero();
  }

  isPositive(): boolean {
    return this.value.greaterThan(0);
  }

  isNegative(): boolean {
    return this.value.lessThan(0);
  }

  compare(other: MoneyInput): -1 | 0 | 1 {
    return this.value.comparedTo(Money.of(other).value) as -1 | 0 | 1;
  }

  eq(other: MoneyInput): boolean {
    return this.compare(other) === 0;
  }

  gt(other: MoneyInput): boolean {
    return this.compare(other) > 0;
  }

  gte(other: MoneyInput): boolean {
    return this.compare(other) >= 0;
  }

  lt(other: MoneyInput): boolean {
    return this.compare(other) < 0;
  }

  lte(other: MoneyInput): boolean {
    return this.compare(other) <= 0;
  }

  toDecimal(): Decimal {
    return this.value;
  }

  /** Canonical string with exactly two fraction digits, e.g. "300.30". */
  toString(): MoneyString {
    return this.value.toFixed(MONEY_SCALE);
  }

  toJSON(): MoneyString {
    return this.toString();
  }
}

/** Sum money values and return the canonical string. */
export function sumMoney(values: Iterable<MoneyInput>): MoneyString {
  return Money.sum(values).toString();
}

/** Turn an unrounded ratio into a 2-dp percentage string, e.g. 0.125 -> "12.50". */
export function toPercentString(ratio: Decimal | null, decimals = 2): string | null {
  if (ratio === null) return null;
  return new FinanceDecimal(ratio)
    .times(100)
    .toDecimalPlaces(decimals, FinanceDecimal.ROUND_HALF_UP)
    .toFixed(decimals);
}

export type NumberingSystem = 'latn' | 'arab';

/**
 * Format money for display (Arabic, EGP). Intl receives the exact decimal
 * string (ES2023 behaviour), so no float conversion happens.
 */
export function formatMoney(
  amount: MoneyInput,
  options: { numbering?: NumberingSystem; withCurrency?: boolean } = {},
): string {
  const { numbering = 'latn', withCurrency = true } = options;
  const formatter = new Intl.NumberFormat(`ar-EG-u-nu-${numbering}`, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const formatted = formatter.format(Money.of(amount).toString() as Intl.StringNumericLiteral);
  return withCurrency ? `${formatted} ج.م` : formatted;
}
