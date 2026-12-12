/**
 * Wallet transfer fees. Each wallet may carry its own fee rule, applied to
 * transfers made from it:
 *
 *   Variable fee   = 0 (fixed) | amount × percent ÷ 100 (percentage)
 *                    | fee per unit × units (per_unit)
 *   Units          = amount ÷ unit amount, counted in proportion, by every
 *                    started unit (CEILING) or by whole units only (FLOOR)
 *   Calculated fee = fixed fee (if any) + variable fee
 *   Final fee      = min(maximum, max(minimum, calculated fee)), to piasters (half-up)
 *
 * Example — 1 EGP per 1,000 EGP, minimum 0.50, maximum 20:
 *   100 → 0.10 → 0.50 · 1,000 → 1.00 · 5,000 → 5.00 · 30,000 → 30.00 → 20.00
 *
 * The payer decides who bears it: the source wallet pays amount + fee, or the
 * destination receives amount − fee. Either way the fee is an expense of the
 * paying wallet; the transfer itself moves exactly `amount`. One transfer can
 * be made without the fee (apply = false) without changing the wallet's rule.
 */
import type Decimal from 'decimal.js';
import { FinancialRuleError } from '../errors';
import {
  TRANSFER_FEE_METHODS,
  TRANSFER_FEE_PAYERS,
  TRANSFER_FEE_UNIT_ROUNDINGS,
  type TransferFeeMethod,
  type TransferFeePayer,
  type TransferFeeUnitRounding,
} from '../enums';
import { FinanceDecimal, Money, type MoneyInput, type MoneyString } from '../money';
import { t } from '../i18n';

export interface TransferFeeRule {
  enabled: boolean;
  method: TransferFeeMethod | null;
  /** The fee itself (fixed method), or a base added to the variable fee. */
  fixedFee: MoneyInput | null;
  /** Percent of the amount (percentage method), e.g. "0.1". */
  percent: string | null;
  /** Fee per unit and the unit (per_unit method): 1 per 1,000. */
  perUnitFee: MoneyInput | null;
  unitAmount: MoneyInput | null;
  unitRounding: TransferFeeUnitRounding;
  minFee: MoneyInput | null;
  maxFee: MoneyInput | null;
  payer: TransferFeePayer;
}

/** The fee columns of a wallet, as the API returns them. */
export interface WalletTransferFeeFields {
  transferFeeEnabled: boolean;
  transferFeeMethod: TransferFeeMethod | null;
  transferFeeFixed: MoneyString | null;
  transferFeePercent: string | null;
  transferFeePerUnit: MoneyString | null;
  transferFeeUnitAmount: MoneyString | null;
  transferFeeUnitRounding: TransferFeeUnitRounding;
  transferFeeMin: MoneyString | null;
  transferFeeMax: MoneyString | null;
  transferFeePayer: TransferFeePayer;
}

export function walletTransferFeeRule(w: WalletTransferFeeFields): TransferFeeRule {
  return {
    enabled: w.transferFeeEnabled,
    method: w.transferFeeMethod,
    fixedFee: w.transferFeeFixed,
    percent: w.transferFeePercent,
    perUnitFee: w.transferFeePerUnit,
    unitAmount: w.transferFeeUnitAmount,
    unitRounding: w.transferFeeUnitRounding,
    minFee: w.transferFeeMin,
    maxFee: w.transferFeeMax,
    payer: w.transferFeePayer,
  };
}

const isSet = (v: MoneyInput | null | undefined): v is MoneyInput => v !== null && v !== undefined && v !== '';

/**
 * The fee rule of a payment made from `wallet` with `instrument` (a card, InstaPay, a banking app…): the payment
 * method's own rule when it has one turned on («رسوم وسيلة الدفع»: InstaPay's fee on a bank account whose other
 * transfers cost nothing), otherwise the wallet's. Without an instrument: the wallet's, as always.
 */
export function paymentFeeRule(wallet: WalletTransferFeeFields, instrument?: WalletTransferFeeFields | null): TransferFeeRule {
  return instrument?.transferFeeEnabled ? walletTransferFeeRule(instrument) : walletTransferFeeRule(wallet);
}

/**
 * What is wrong with an enabled rule, with the wallet field to point at; null
 * when the rule can be applied (a disabled rule always can).
 */
export function transferFeeRuleProblem(rule: TransferFeeRule): { field: keyof WalletTransferFeeFields; message: string } | null {
  if (!rule.enabled) return null;
  if (!rule.method || !TRANSFER_FEE_METHODS.includes(rule.method)) return { field: 'transferFeeMethod', message: t('اختر طريقة حساب الرسوم') };
  if (!TRANSFER_FEE_UNIT_ROUNDINGS.includes(rule.unitRounding)) return { field: 'transferFeeUnitRounding', message: t('طريقة عدّ الشرائح غير صالحة') };
  if (!TRANSFER_FEE_PAYERS.includes(rule.payer)) return { field: 'transferFeePayer', message: t('اختر من يتحمل الرسوم') };
  if (rule.method === 'fixed' && !(isSet(rule.fixedFee) && Money.of(rule.fixedFee).isPositive())) {
    return { field: 'transferFeeFixed', message: t('أدخل قيمة الرسوم الثابتة') };
  }
  if (rule.method === 'percentage' && !(rule.percent && new FinanceDecimal(rule.percent).gt(0))) {
    return { field: 'transferFeePercent', message: t('أدخل نسبة الرسوم') };
  }
  if (rule.method === 'per_unit') {
    if (!(isSet(rule.perUnitFee) && Money.of(rule.perUnitFee).isPositive())) return { field: 'transferFeePerUnit', message: t('أدخل الرسوم لكل شريحة') };
    if (!(isSet(rule.unitAmount) && Money.of(rule.unitAmount).isPositive())) return { field: 'transferFeeUnitAmount', message: t('أدخل قيمة الشريحة (مثل 1000)') };
  }
  if (isSet(rule.minFee) && isSet(rule.maxFee) && Money.of(rule.minFee).compare(rule.maxFee) > 0) {
    return { field: 'transferFeeMax', message: t('الحد الأقصى للرسوم لا يقل عن الحد الأدنى') };
  }
  return null;
}

export interface TransferFeeQuote {
  amount: MoneyString;
  /** False when no fee is charged: the wallet has none, or this operation skips it. */
  enabled: boolean;
  /** True when the wallet has a fee but this one operation was made without it. */
  waived: boolean;
  method: TransferFeeMethod | null;
  /** Units counted by a per-unit fee (after rounding), else null. */
  units: string | null;
  /** Fixed fee + variable fee, before the minimum/maximum (to piasters). */
  calculatedFee: MoneyString;
  /** The fee charged. */
  fee: MoneyString;
  /** Which limit set the fee, if any. */
  limit: 'min' | 'max' | null;
  payer: TransferFeePayer;
  /** Leaves the source wallet: amount (+ fee when the source pays). */
  sourceDebit: MoneyString;
  /** Reaches the destination wallet: amount (− fee when the destination pays). */
  destinationCredit: MoneyString;
}

function unitsOf(amount: Decimal, rule: TransferFeeRule): Decimal {
  const units = amount.dividedBy(Money.of(rule.unitAmount!).toDecimal());
  if (rule.unitRounding === 'ceiling') return units.ceil();
  if (rule.unitRounding === 'floor') return units.floor();
  return units;
}

/**
 * The fee for one transfer of `amount` under `rule` (none when the rule is
 * missing or disabled). `apply: false` skips the fee for this operation only:
 * the rule itself is not looked at, and nothing is charged.
 */
export function quoteTransferFee(rule: TransferFeeRule | null, amount: MoneyInput, apply = true): TransferFeeQuote {
  const value = Money.of(amount);
  if (!value.isPositive()) throw new FinancialRuleError('INVALID_INPUT', t('مبلغ التحويل يجب أن يكون أكبر من صفر'), { field: 'amount' });
  const none: TransferFeeQuote = {
    amount: value.toString(),
    enabled: false,
    waived: false,
    method: null,
    units: null,
    calculatedFee: '0.00',
    fee: '0.00',
    limit: null,
    payer: rule?.payer ?? 'source',
    sourceDebit: value.toString(),
    destinationCredit: value.toString(),
  };
  if (!rule?.enabled) return none;
  if (!apply) return { ...none, waived: true };
  const problem = transferFeeRuleProblem(rule);
  if (problem) throw new FinancialRuleError('INVALID_INPUT', t('إعداد رسوم التحويل غير مكتمل: {0}', [problem.message]), { field: problem.field });

  const exact = value.toDecimal();
  let units: Decimal | null = null;
  let variable = new FinanceDecimal(0);
  if (rule.method === 'percentage') variable = exact.times(rule.percent!).dividedBy(100);
  if (rule.method === 'per_unit') {
    units = unitsOf(exact, rule);
    variable = units.times(Money.of(rule.perUnitFee!).toDecimal());
  }
  const calculated = variable.plus(isSet(rule.fixedFee) ? Money.of(rule.fixedFee).toDecimal() : 0);
  let final = calculated;
  let limit: TransferFeeQuote['limit'] = null;
  if (isSet(rule.minFee) && final.lt(Money.of(rule.minFee).toDecimal())) {
    final = Money.of(rule.minFee).toDecimal();
    limit = 'min';
  }
  if (isSet(rule.maxFee) && final.gt(Money.of(rule.maxFee).toDecimal())) {
    final = Money.of(rule.maxFee).toDecimal();
    limit = 'max';
  }
  const fee = Money.fromDecimal(final);
  if (rule.payer === 'destination' && fee.compare(value) >= 0) {
    throw new FinancialRuleError('INVALID_INPUT', t('الرسوم ({0}) لا تقل عن مبلغ التحويل؛ لا يمكن أن تتحملها المحفظة المستلمة', [fee.toString()]), { field: 'amount' });
  }
  return {
    ...none,
    enabled: true,
    method: rule.method,
    units: units === null ? null : units.toDecimalPlaces(4).toFixed(),
    calculatedFee: Money.fromDecimal(calculated).toString(),
    fee: fee.toString(),
    limit,
    payer: rule.payer,
    sourceDebit: rule.payer === 'source' ? value.plus(fee).toString() : value.toString(),
    destinationCredit: rule.payer === 'destination' ? value.minus(fee).toString() : value.toString(),
  };
}
