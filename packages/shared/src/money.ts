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
import { type AppLanguage, currencyInfo } from './currency/catalog';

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

/** The currency and language amounts are shown in. */
export interface MoneyDisplay {
  /** The account's ledger currency (ISO 4217). */
  currency: string;
  lang: AppLanguage;
}

const DEFAULT_DISPLAY: MoneyDisplay = { currency: 'EGP', lang: 'ar' };
let resolveDisplay: () => MoneyDisplay = () => DEFAULT_DISPLAY;

/**
 * Where formatMoney() takes its default currency and language from: the web
 * app sets the signed-in account's; the API sets a per-request lookup (each
 * request its own account, never shared between concurrent requests).
 * Arabic and EGP when nothing is set — exactly the app's original output.
 */
export function setMoneyDisplayResolver(resolver: () => MoneyDisplay): void {
  resolveDisplay = resolver;
}
export function moneyDisplay(): MoneyDisplay {
  return resolveDisplay();
}

const formatters = new Map<string, Intl.NumberFormat>();
const cachedFormat = (locale: string, opts: Intl.NumberFormatOptions) => {
  const key = `${locale}|${JSON.stringify(opts)}`;
  let f = formatters.get(key);
  if (!f) formatters.set(key, (f = new Intl.NumberFormat(locale, opts)));
  return f;
};

/**
 * The label shown next to an amount of `currency`: the pound keeps the one
 * the app has always shown («ج.م», "EGP"); every other currency is written
 * with its ISO code ("USD"), in both languages — with several currencies on
 * one screen, a code is never ambiguous ("$" is not only the US dollar).
 */
export function currencyLabel(currency: string, lang: AppLanguage): string {
  if (currency === 'EGP') return lang === 'ar' ? 'ج.م' : 'EGP';
  return currencyInfo(currency)?.code ?? currency;
}

/**
 * Format money for display. Intl receives the exact decimal string (ES2023
 * behaviour), so no float conversion happens; the ledger keeps two decimals,
 * so two are shown. Arabic: "1,234.50 ج.م", "500.00 USD" (the label after
 * the number, as the app has always shown it); English: Intl's currency
 * format with the code ("EGP 1,234.50", "USD 500.00"). Currency and language
 * default to moneyDisplay().
 */
export function formatMoney(
  amount: MoneyInput,
  options: { numbering?: NumberingSystem; withCurrency?: boolean; currency?: string; lang?: AppLanguage } = {},
): string {
  const display = resolveDisplay();
  const { numbering = 'latn', withCurrency = true, currency = display.currency, lang = display.lang } = options;
  const value = Money.of(amount).toString() as Intl.StringNumericLiteral;
  if (lang === 'en') {
    const opts: Intl.NumberFormatOptions = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
    return withCurrency ? cachedFormat('en-US', { ...opts, style: 'currency', currency, currencyDisplay: 'code' }).format(value) : cachedFormat('en-US', opts).format(value);
  }
  const formatted = cachedFormat(`ar-EG-u-nu-${numbering}`, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
  return withCurrency ? `${formatted} ${currencyLabel(currency, 'ar')}` : formatted;
}

/** The label shown next to amounts of the display currency (e.g. "ج.م", "EGP", "USD"). */
export function currencySymbol(options: { currency?: string; lang?: AppLanguage } = {}): string {
  const display = resolveDisplay();
  return currencyLabel(options.currency ?? display.currency, options.lang ?? display.lang);
}
