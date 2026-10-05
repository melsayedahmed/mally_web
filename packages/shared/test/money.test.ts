import { describe, expect, it } from 'vitest';
import { Money, MoneyError, formatMoney, sumMoney, toPercentString, FinanceDecimal } from '../src';

describe('Money — decimal-safe arithmetic', () => {
  it('100.10 + 200.20 is exactly 300.30', () => {
    expect(Money.of('100.10').plus('200.20').toString()).toBe('300.30');
    // The float bug this guards against:
    expect(100.1 + 200.2).not.toBe(300.3);
  });

  it('0.1 + 0.2 is exactly 0.30', () => {
    expect(Money.of('0.1').plus('0.2').toString()).toBe('0.30');
  });

  it('summing many small amounts does not drift', () => {
    const tenThousandPiasters = Array.from({ length: 10_000 }, () => '0.01');
    expect(sumMoney(tenThousandPiasters)).toBe('100.00');
    const thirds = Array.from({ length: 3 }, () => '33.33');
    expect(sumMoney(thirds)).toBe('99.99');
  });

  it('subtracts exactly and can go negative', () => {
    expect(Money.of('1000.00').minus('999.99').toString()).toBe('0.01');
    expect(Money.of('5').minus('7.50').toString()).toBe('-2.50');
  });

  it('normalises to two fraction digits and removes negative zero', () => {
    expect(Money.of('5').toString()).toBe('5.00');
    expect(Money.of('5.5').toString()).toBe('5.50');
    expect(Money.of('-0.00').toString()).toBe('0.00');
    expect(Money.of('1.00').minus('1.00').toString()).toBe('0.00');
  });

  it('rounds half-up on multiplication and division', () => {
    expect(Money.of('10.00').times('0.125').toString()).toBe('1.25');
    expect(Money.of('0.05').times('0.5').toString()).toBe('0.03'); // 0.025 -> 0.03
    expect(Money.of('100.00').dividedBy(3).toString()).toBe('33.33');
    expect(Money.of('200.00').dividedBy(3).toString()).toBe('66.67');
    expect(Money.of('-0.05').times('0.5').toString()).toBe('-0.03'); // half away from zero
  });

  it('handles large values beyond float precision', () => {
    expect(Money.of('999999999999.99').plus('0.01').toString()).toBe('1000000000000.00');
    expect(Money.of('9007199254740993.01').plus('0.01').toString()).toBe('9007199254740993.02');
  });

  it('rejects floats and malformed input', () => {
    expect(() => Money.of(0.1)).toThrow(MoneyError);
    expect(() => Money.of('1.005')).toThrow(MoneyError);
    expect(() => Money.of('1e3')).toThrow(MoneyError);
    expect(() => Money.of('abc')).toThrow(MoneyError);
    expect(() => Money.of('')).toThrow(MoneyError);
    expect(Money.of(150).toString()).toBe('150.00');
  });

  it('compares values', () => {
    expect(Money.of('10.10').gt('10.09')).toBe(true);
    expect(Money.of('10.10').eq('10.1')).toBe(true);
    expect(Money.of('-1').isNegative()).toBe(true);
    expect(Money.max('1.00', '2.00').toString()).toBe('2.00');
    expect(Money.min('1.00', '2.00').toString()).toBe('1.00');
  });

  it('refuses division by zero and returns null ratio for zero base', () => {
    expect(() => Money.of('1').dividedBy(0)).toThrow(MoneyError);
    expect(Money.of('1').ratioTo('0')).toBeNull();
  });

  it('serialises to JSON as the canonical string', () => {
    expect(JSON.stringify({ a: Money.of('12.3') })).toBe('{"a":"12.30"}');
  });

  it('formats percentages exactly', () => {
    expect(toPercentString(new FinanceDecimal(1).dividedBy(8))).toBe('12.50');
    expect(toPercentString(new FinanceDecimal(2).dividedBy(3))).toBe('66.67');
    expect(toPercentString(null)).toBeNull();
  });

  it('formats Arabic EGP money without float conversion', () => {
    expect(formatMoney('1234567.89')).toBe('1,234,567.89 ج.م');
    expect(formatMoney('300.3', { withCurrency: false })).toBe('300.30');
    expect(formatMoney('12.5', { numbering: 'arab', withCurrency: false })).toBe('١٢٫٥٠');
  });
});
