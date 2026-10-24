/**
 * Installment loans (قرض بالتقسيط) — a debt (دين) repaid on a schedule, with
 * interest and fees kept apart from the principal. Pure calculations, exact to
 * the piastre; every schedule reconciles: its lines add up to the principal +
 * interest + fees (and to the contract's total when one is given).
 *
 * Interest (the user enters their own contract's terms; nothing is assumed):
 * - none: the principal only.
 * - fixed_amount: a known total interest, spread evenly over the installments
 *   (or the contract total − principal − fees, when only the total is known).
 * - flat_rate: interest on the ORIGINAL principal for the whole term:
 *   principal × periodic rate × N.
 * - reducing_balance: a fixed-payment amortizing schedule; each period's
 *   interest = remaining principal × periodic rate; the last installment
 *   clears what is left (and carries the balloon, when there is one).
 *
 * The periodic rate (per installment period) comes from the rate as entered:
 * - per_period: the rate per installment period as written.
 * - annual_nominal: the yearly rate ÷ installments per year (12 monthly, 52 weekly…).
 * - annual_effective: (1 + yearly rate)^(1 / installments per year) − 1 (reducing_balance only).
 * A custom interval (every N days) has no installments-per-year the contract
 * states, so its rate must be given per period — never guessed.
 *
 * Rounding (the card plans' rule): an amount spread over N lines gives each
 * line amount ÷ N rounded down to the piastre; the leftover piastres go one
 * each to the LAST lines. A contract total that differs from the calculated
 * one by at most a piastre per installment (the bank's own rounding) is
 * reconciled on the final installment's interest; a larger difference means
 * the terms entered don't describe the contract, and the user is asked.
 *
 * Paying: a payment covers installments oldest first; within an installment
 * its fees, then its interest, then its principal (as card plans do), so the
 * principal still owed is always what is left last. An installment is paid
 * only when payments cover it — never because its date passed.
 */
import { type IsoDate, addDays, addMonths } from '../dates';
import { FinancialRuleError } from '../errors';
import { FinanceDecimal, Money, type MoneyInput, type MoneyString, formatMoney } from '../money';
import { amortizedPayment, spreadEvenly } from '../credit-cards/installments';
import { t } from '../i18n';

export const DEBT_TYPES = ['simple', 'installment'] as const;
export type DebtType = (typeof DEBT_TYPES)[number];
export const DEBT_TYPE_LABELS: Record<DebtType, string> = {
  simple: t('دين عادي'),
  installment: t('قرض بالتقسيط'),
};

export const LOAN_FREQUENCIES = ['weekly', 'biweekly', 'monthly', 'quarterly', 'semiannually', 'annually', 'custom'] as const;
export type LoanFrequency = (typeof LOAN_FREQUENCIES)[number];
export const LOAN_FREQUENCY_LABELS: Record<LoanFrequency, string> = {
  weekly: t('أسبوعي'),
  biweekly: t('كل أسبوعين'),
  monthly: t('شهري'),
  quarterly: t('ربع سنوي'),
  semiannually: t('نصف سنوي'),
  annually: t('سنوي'),
  custom: t('كل عدد أيام تحدده'),
};

export const LOAN_INTEREST_METHODS = ['none', 'fixed_amount', 'flat_rate', 'reducing_balance'] as const;
export type LoanInterestMethod = (typeof LOAN_INTEREST_METHODS)[number];
export const LOAN_INTEREST_METHOD_LABELS: Record<LoanInterestMethod, string> = {
  none: t('بدون فوائد'),
  fixed_amount: t('فائدة بمبلغ ثابت معروف'),
  flat_rate: t('فائدة ثابتة (Flat) على أصل المبلغ'),
  reducing_balance: t('فائدة متناقصة (قسط ثابت)'),
};

export const LOAN_RATE_BASES = ['per_period', 'annual_nominal', 'annual_effective'] as const;
export type LoanRateBasis = (typeof LOAN_RATE_BASES)[number];
export const LOAN_RATE_BASIS_LABELS: Record<LoanRateBasis, string> = {
  per_period: t('نسبة لكل فترة قسط'),
  annual_nominal: t('نسبة سنوية اسمية'),
  annual_effective: t('نسبة سنوية فعلية'),
};

export const LOAN_FEES_TIMINGS = ['first', 'spread'] as const;
export type LoanFeesTiming = (typeof LOAN_FEES_TIMINGS)[number];

export const LOAN_INSTALLMENT_STATUSES = ['upcoming', 'due', 'partial', 'paid', 'overdue'] as const;
export type LoanInstallmentStatus = (typeof LOAN_INSTALLMENT_STATUSES)[number];
export const LOAN_INSTALLMENT_STATUS_LABELS: Record<LoanInstallmentStatus, string> = {
  upcoming: t('قادم'),
  due: t('مستحق اليوم'),
  partial: t('مدفوع جزئياً'),
  paid: t('مدفوع'),
  overdue: t('متأخر'),
};

export const MAX_LOAN_INSTALLMENTS = 360;
/** How many installments of each frequency fall in a year (custom: none stated). */
export const PERIODS_PER_YEAR: Record<LoanFrequency, number | null> = {
  weekly: 52,
  biweekly: 26,
  monthly: 12,
  quarterly: 4,
  semiannually: 2,
  annually: 1,
  custom: null,
};

export interface LoanTerms {
  principal: MoneyInput;
  /** Disbursement (receiving) date: no installment is due before it. */
  startDate: IsoDate;
  firstDueDate: IsoDate;
  frequency: LoanFrequency;
  /** custom: days between installments. */
  intervalDays?: number | null;
  /** Number of installments; or, when it is not known, the installment amount (count = what it takes). */
  count?: number | null;
  installmentAmount?: MoneyInput | null;
  interestMethod: LoanInterestMethod;
  /** Percent; flat_rate and reducing_balance. */
  rate?: MoneyInput | string | null;
  rateBasis?: LoanRateBasis | null;
  /** fixed_amount: the total interest of the contract. */
  interestAmount?: MoneyInput | null;
  fees?: MoneyInput | null;
  feesTiming?: LoanFeesTiming | null;
  /** Part of the principal paid on its own at the end, with the last installment. */
  balloon?: MoneyInput | null;
  /** The contract's total repayments (principal + interest + fees), when known. */
  contractTotal?: MoneyInput | null;
}

export interface LoanScheduleLine {
  number: number;
  dueDate: IsoDate;
  principal: MoneyString;
  interest: MoneyString;
  fees: MoneyString;
  amount: MoneyString;
}

export interface LoanSchedule {
  lines: LoanScheduleLine[];
  count: number;
  totalPrincipal: MoneyString;
  totalInterest: MoneyString;
  totalFees: MoneyString;
  /** What the installments add up to (principal + interest + fees). */
  total: MoneyString;
  /** The installment most lines have (the first can differ by fees, the last by rounding and the balloon). */
  regularAmount: MoneyString;
  /** The rate per installment period used (fraction, 8 places), when there is a rate. */
  periodicRate: string | null;
  /** The difference reconciled on the last installment to match the contract total (0.00 when none). */
  reconciled: MoneyString;
}

const ask = (message: string, field: string) => new FinancialRuleError('INVALID_INPUT', message, { field });

/** The rate per installment period (a fraction) for a rate entered in percent. */
export function periodicRate(ratePercent: MoneyInput | string, basis: LoanRateBasis, frequency: LoanFrequency): FinanceDecimal {
  const r = new FinanceDecimal(String(ratePercent)).dividedBy(100);
  if (r.isNegative()) throw ask(t('النسبة لا يمكن أن تكون سالبة'), 'rate');
  if (basis === 'per_period') return r;
  const perYear = PERIODS_PER_YEAR[frequency];
  if (perYear === null) throw ask(t('القسط كل عدد أيام تحدده: اكتب نسبة الفائدة لكل فترة قسط كما في العقد (لا يمكن تحويل نسبة سنوية بدون عدد أقساط معروف في السنة)'), 'rateBasis');
  if (basis === 'annual_nominal') return r.dividedBy(perYear);
  return r.plus(1).pow(new FinanceDecimal(1).dividedBy(perYear)).minus(1);
}

/** Due dates of N installments from the first due date. Calendar frequencies keep the day of month (clamped at month end). */
export function loanDueDates(firstDue: IsoDate, count: number, frequency: LoanFrequency, intervalDays?: number | null): IsoDate[] {
  const months: Partial<Record<LoanFrequency, number>> = { monthly: 1, quarterly: 3, semiannually: 6, annually: 12 };
  const days = frequency === 'weekly' ? 7 : frequency === 'biweekly' ? 14 : frequency === 'custom' ? intervalDays : null;
  if (frequency === 'custom' && (!days || !Number.isInteger(days) || days < 1 || days > 366)) throw ask(t('اكتب عدد الأيام بين كل قسط والتالي (من 1 إلى 366)'), 'intervalDays');
  return Array.from({ length: count }, (_, k) => (months[frequency] ? addMonths(firstDue, k * months[frequency]!) : addDays(firstDue, k * days!)));
}

/** Count of a schedule known only by its installment amount (no interest, or a reducing balance). */
function countFromAmount(terms: LoanTerms, principal: Money, i: FinanceDecimal | null): number {
  const a = Money.of(terms.installmentAmount!);
  if (!a.isPositive()) throw ask(t('قيمة القسط يجب أن تكون أكبر من صفر'), 'installmentAmount');
  if (terms.interestMethod === 'none') {
    const n = principal.toDecimal().dividedBy(a.toDecimal()).ceil().toNumber();
    if (n > MAX_LOAN_INSTALLMENTS) throw ask(t('عدد الأقساط يتجاوز {0} قسطاً — راجع قيمة القسط', [MAX_LOAN_INSTALLMENTS]), 'installmentAmount');
    return n;
  }
  if (terms.interestMethod !== 'reducing_balance' || i === null) {
    throw ask(t('مع هذه الطريقة لحساب الفائدة اكتب عدد الأقساط كما في العقد (لا يمكن حسابه من قيمة القسط وحدها)'), 'count');
  }
  let balance = principal;
  for (let n = 1; n <= MAX_LOAN_INSTALLMENTS; n++) {
    const interest = Money.fromDecimal(new FinanceDecimal(balance.toString()).times(i));
    if (n === 1 && !a.gt(interest)) throw ask(t('قيمة القسط لا تغطي فائدة الفترة الأولى ({0}) — راجع القسط أو النسبة', [formatMoney(interest.toString())]), 'installmentAmount');
    balance = balance.minus(a.minus(interest));
    if (!balance.isPositive()) return n;
  }
  throw ask(t('عدد الأقساط يتجاوز {0} قسطاً — راجع قيمة القسط', [MAX_LOAN_INSTALLMENTS]), 'installmentAmount');
}

/** Build the whole schedule from the loan's terms, or say which term is missing. */
export function buildLoanSchedule(terms: LoanTerms): LoanSchedule {
  const principal = Money.of(terms.principal);
  if (!principal.isPositive()) throw ask(t('أصل القرض يجب أن يكون أكبر من صفر'), 'principal');
  if (terms.firstDueDate < terms.startDate) throw ask(t('تاريخ أول قسط لا يمكن أن يسبق تاريخ استلام القرض'), 'firstDueDate');
  const fees = Money.of(terms.fees ?? '0');
  if (fees.isNegative()) throw ask(t('الرسوم لا يمكن أن تكون سالبة'), 'fees');
  const balloon = Money.of(terms.balloon ?? '0');
  if (balloon.isNegative() || balloon.gte(principal)) throw ask(t('الدفعة الأخيرة الكبيرة يجب أن تكون أقل من أصل القرض'), 'balloon');
  const method = terms.interestMethod;
  const rated = method === 'flat_rate' || method === 'reducing_balance';
  if (rated && (terms.rate === null || terms.rate === undefined || terms.rate === '')) throw ask(t('اكتب نسبة الفائدة كما في العقد'), 'rate');
  if (rated && !terms.rateBasis) throw ask(t('حدد أساس النسبة: لكل فترة قسط، أو سنوية اسمية، أو سنوية فعلية'), 'rateBasis');
  if (method === 'flat_rate' && terms.rateBasis === 'annual_effective') throw ask(t('النسبة السنوية الفعلية تُستخدم مع الفائدة المتناقصة فقط'), 'rateBasis');
  const i = rated ? periodicRate(terms.rate!, terms.rateBasis!, terms.frequency) : null;

  const hasCount = terms.count !== null && terms.count !== undefined;
  if (!hasCount && !terms.installmentAmount) throw ask(t('اكتب عدد الأقساط أو قيمة القسط'), 'count');
  if (!hasCount && balloon.isPositive()) throw ask(t('مع دفعة أخيرة كبيرة اكتب عدد الأقساط'), 'count');
  const n = hasCount ? terms.count! : countFromAmount(terms, principal, i);
  if (!Number.isInteger(n) || n < 1 || n > MAX_LOAN_INSTALLMENTS) throw ask(t('عدد الأقساط من 1 إلى {0}', [MAX_LOAN_INSTALLMENTS]), 'count');
  if (balloon.isPositive() && n < 2) throw ask(t('الدفعة الأخيرة الكبيرة تحتاج قسطين على الأقل'), 'balloon');

  const contract = terms.contractTotal === null || terms.contractTotal === undefined || terms.contractTotal === '' ? null : Money.of(terms.contractTotal);
  let interestTotal: Money | null = null;
  if (method === 'fixed_amount') {
    if (terms.interestAmount !== null && terms.interestAmount !== undefined && terms.interestAmount !== '') interestTotal = Money.of(terms.interestAmount);
    else if (contract) interestTotal = contract.minus(principal).minus(fees);
    else throw ask(t('اكتب مبلغ الفائدة الإجمالي أو إجمالي السداد في العقد'), 'interestAmount');
    if (interestTotal.isNegative()) throw ask(t('إجمالي السداد في العقد أقل من أصل القرض والرسوم — راجع الأرقام'), 'contractTotal');
  }

  // Principal of each line: the part paid with the installments, the balloon on the last one.
  const regularPrincipal = principal.minus(balloon);
  let principalParts: Money[];
  let interestParts: Money[];
  if (method === 'reducing_balance') {
    const rate = i!;
    // Fixed payment: from the installment amount when that is what the contract states, else the annuity on (P − B·v^n).
    const v = rate.plus(1).pow(-n);
    const payment = !hasCount
      ? Money.of(terms.installmentAmount!)
      : rate.isZero()
        ? Money.fromDecimal(new FinanceDecimal(regularPrincipal.toString()).dividedBy(n))
        : amortizedPayment(Money.fromDecimal(new FinanceDecimal(principal.toString()).minus(new FinanceDecimal(balloon.toString()).times(v))), rate, n);
    principalParts = [];
    interestParts = [];
    let balance = principal;
    for (let k = 0; k < n; k++) {
      const interest = Money.fromDecimal(new FinanceDecimal(balance.toString()).times(rate));
      const part = k === n - 1 ? balance : Money.min(Money.max(payment.minus(interest), '0'), balance);
      principalParts.push(part);
      interestParts.push(interest);
      balance = balance.minus(part);
    }
  } else {
    if (!hasCount) {
      // No interest, known installment amount: every line that amount, the last what is left.
      const a = Money.of(terms.installmentAmount!);
      principalParts = Array.from({ length: n }, (_, k) => (k === n - 1 ? principal.minus(a.times(n - 1)) : a));
    } else {
      principalParts = spreadEvenly(regularPrincipal, n);
      principalParts[n - 1] = principalParts[n - 1]!.plus(balloon);
    }
    if (method === 'none') interestParts = principalParts.map(() => Money.zero());
    else if (method === 'fixed_amount') interestParts = spreadEvenly(interestTotal!, n);
    else interestParts = spreadEvenly(Money.fromDecimal(new FinanceDecimal(principal.toString()).times(i!).times(n)), n);
  }
  const feeParts = (terms.feesTiming ?? 'first') === 'spread' ? spreadEvenly(fees, n) : Array.from({ length: n }, (_, k) => (k === 0 ? fees : Money.zero()));

  // The contract's own total: reconciled on the last installment when it differs only by rounding.
  let reconciled = Money.zero();
  const calculated = principal.plus(Money.sum(interestParts)).plus(fees);
  if (contract && !contract.eq(calculated)) {
    const diff = contract.minus(calculated);
    const tolerance = Money.of('0.01').times(n);
    const lastInterest = interestParts[n - 1]!.plus(diff);
    if (method === 'none' || diff.abs().gt(tolerance) || lastInterest.isNegative()) {
      throw new FinancialRuleError(
        'INVALID_INPUT',
        t('إجمالي السداد في العقد ({0}) لا يطابق ما تحسبه هذه الشروط ({1}). راجع نسبة الفائدة وطريقتها وعدد الأقساط، أو اختر «فائدة بمبلغ ثابت معروف» واكتب الفائدة كما في العقد.', [
          formatMoney(contract.toString()),
          formatMoney(calculated.toString()),
        ]),
        { field: 'contractTotal', contractTotal: contract.toString(), calculated: calculated.toString() },
      );
    }
    interestParts[n - 1] = lastInterest;
    reconciled = diff;
  }

  const dates = loanDueDates(terms.firstDueDate, n, terms.frequency, terms.intervalDays);
  const lines = principalParts.map((p, k) => {
    const amount = p.plus(interestParts[k]!).plus(feeParts[k]!);
    return { number: k + 1, dueDate: dates[k]!, principal: p.toString(), interest: interestParts[k]!.toString(), fees: feeParts[k]!.toString(), amount: amount.toString() };
  });
  if (lines.some((l) => !Money.of(l.amount).isPositive())) throw ask(t('بعض الأقساط تساوي صفراً بهذه الشروط — راجع قيمة القسط أو عدد الأقساط'), 'count');
  const totalInterest = Money.sum(interestParts);
  return {
    lines,
    count: n,
    totalPrincipal: principal.toString(),
    totalInterest: totalInterest.toString(),
    totalFees: fees.toString(),
    total: principal.plus(totalInterest).plus(fees).toString(),
    regularAmount: lines[Math.min(1, n - 1)]!.amount,
    periodicRate: i === null ? null : i.toDecimalPlaces(8).toString(),
    reconciled: reconciled.toString(),
  };
}

// ---------------------------------------------------------------- paying

/** An installment with what payments already covered of each part. */
export interface LoanLineState {
  id: number;
  number: number;
  dueDate: IsoDate;
  principal: MoneyInput;
  interest: MoneyInput;
  fees: MoneyInput;
  principalPaid: MoneyInput;
  interestPaid: MoneyInput;
  feesPaid: MoneyInput;
}

export interface LoanAllocation {
  installmentId: number;
  number: number;
  principal: MoneyString;
  interest: MoneyString;
  fees: MoneyString;
}

export interface LoanPaymentSplit {
  allocations: LoanAllocation[];
  principal: MoneyString;
  interest: MoneyString;
  fees: MoneyString;
}

export const lineRemaining = (l: LoanLineState): Money =>
  Money.of(l.principal).minus(l.principalPaid).plus(Money.of(l.interest).minus(l.interestPaid)).plus(Money.of(l.fees).minus(l.feesPaid));

/** Everything still owed on the schedule. */
export function scheduleRemaining(lines: readonly LoanLineState[]): Money {
  return Money.sum(lines.map(lineRemaining));
}

/**
 * Split a payment over the installments: oldest first; in each one its fees,
 * its interest, then its principal. More than what is still owed is refused.
 */
export function allocateLoanPayment(lines: readonly LoanLineState[], amount: MoneyInput): LoanPaymentSplit {
  let left = Money.of(amount);
  if (!left.isPositive()) throw new FinancialRuleError('INVALID_INPUT', t('المبلغ يجب أن يكون أكبر من صفر'));
  const owed = scheduleRemaining(lines);
  if (!owed.isPositive()) throw new FinancialRuleError('INVALID_STATE', t('تم سداد هذا القرض بالكامل بالفعل'));
  if (left.gt(owed)) {
    throw new FinancialRuleError('OVERPAYMENT', t('مبلغ السداد أكبر من المتبقي على القرض ({0})', [formatMoney(owed.toString())]), { remaining: owed.toString(), payment: left.toString() });
  }
  const allocations: LoanAllocation[] = [];
  const totals = { principal: Money.zero(), interest: Money.zero(), fees: Money.zero() };
  for (const l of [...lines].sort((a, b) => a.number - b.number)) {
    if (!left.isPositive()) break;
    const take = (due: Money) => {
      const part = Money.min(Money.max(due, '0'), left);
      left = left.minus(part);
      return part;
    };
    const fees = take(Money.of(l.fees).minus(l.feesPaid));
    const interest = take(Money.of(l.interest).minus(l.interestPaid));
    const principal = take(Money.of(l.principal).minus(l.principalPaid));
    if (fees.isZero() && interest.isZero() && principal.isZero()) continue;
    allocations.push({ installmentId: l.id, number: l.number, principal: principal.toString(), interest: interest.toString(), fees: fees.toString() });
    totals.principal = totals.principal.plus(principal);
    totals.interest = totals.interest.plus(interest);
    totals.fees = totals.fees.plus(fees);
  }
  return { allocations, principal: totals.principal.toString(), interest: totals.interest.toString(), fees: totals.fees.toString() };
}

/**
 * A payment on one chosen installment: its fees, then interest, then principal
 * — or the split the user gives (each part at most what that installment still
 * owes of it; the parts add up to the payment).
 */
export function allocateToInstallment(line: LoanLineState, amount: MoneyInput, split?: { principal: MoneyInput; interest: MoneyInput; fees: MoneyInput } | null): LoanPaymentSplit {
  const pay = Money.of(amount);
  if (!pay.isPositive()) throw new FinancialRuleError('INVALID_INPUT', t('المبلغ يجب أن يكون أكبر من صفر'));
  const left = {
    principal: Money.of(line.principal).minus(line.principalPaid),
    interest: Money.of(line.interest).minus(line.interestPaid),
    fees: Money.of(line.fees).minus(line.feesPaid),
  };
  const owed = left.principal.plus(left.interest).plus(left.fees);
  if (!owed.isPositive()) throw new FinancialRuleError('INVALID_STATE', t('هذا القسط مدفوع بالكامل بالفعل'));
  let parts: { principal: Money; interest: Money; fees: Money };
  if (split) {
    parts = { principal: Money.of(split.principal), interest: Money.of(split.interest), fees: Money.of(split.fees) };
    if (!parts.principal.plus(parts.interest).plus(parts.fees).eq(pay)) {
      throw new FinancialRuleError('INVALID_INPUT', t('توزيع الدفعة (أصل + فائدة + رسوم) يجب أن يساوي المبلغ'), { field: 'split' });
    }
    for (const k of ['principal', 'interest', 'fees'] as const) {
      if (parts[k].isNegative() || parts[k].gt(left[k])) {
        const label = { principal: t('الأصل'), interest: t('الفائدة'), fees: t('الرسوم') }[k];
        throw new FinancialRuleError('OVERPAYMENT', t('{0} في الدفعة أكبر من المتبقي منه في القسط ({1})', [label, formatMoney(left[k].toString())]), { field: 'split' });
      }
    }
  } else {
    if (pay.gt(owed)) throw new FinancialRuleError('OVERPAYMENT', t('مبلغ الدفعة أكبر من المتبقي على القسط ({0})', [formatMoney(owed.toString())]), { field: 'amount' });
    let rest = pay;
    const take = (due: Money) => {
      const part = Money.min(due, rest);
      rest = rest.minus(part);
      return part;
    };
    const fees = take(left.fees);
    const interest = take(left.interest);
    parts = { fees, interest, principal: take(left.principal) };
  }
  return {
    allocations: [{ installmentId: line.id, number: line.number, principal: parts.principal.toString(), interest: parts.interest.toString(), fees: parts.fees.toString() }],
    principal: parts.principal.toString(),
    interest: parts.interest.toString(),
    fees: parts.fees.toString(),
  };
}

/** An installment's state on `today`: paid only when payments cover it, overdue once its date passed unpaid. */
export function loanInstallmentStatus(l: LoanLineState, today: IsoDate): LoanInstallmentStatus {
  const remaining = lineRemaining(l);
  if (!remaining.isPositive()) return 'paid';
  if (l.dueDate < today) return 'overdue';
  const paid = Money.of(l.principalPaid).plus(l.interestPaid).plus(l.feesPaid);
  if (paid.isPositive()) return 'partial';
  return l.dueDate === today ? 'due' : 'upcoming';
}

/**
 * Early settlement: what clears the loan on `date` — everything still owed,
 * or, when the contract waives the interest of installments not due yet,
 * everything except that interest (fees stay owed).
 */
export function loanSettlementQuote(lines: readonly LoanLineState[], date: IsoDate, waiveFutureInterest: boolean): { total: MoneyString; waivedInterest: MoneyString } {
  let total = Money.zero();
  let waived = Money.zero();
  for (const l of lines) {
    const interestLeft = Money.of(l.interest).minus(l.interestPaid);
    const future = l.dueDate > date;
    total = total.plus(lineRemaining(l));
    if (waiveFutureInterest && future) {
      total = total.minus(interestLeft);
      waived = waived.plus(interestLeft);
    }
  }
  return { total: total.toString(), waivedInterest: waived.toString() };
}
