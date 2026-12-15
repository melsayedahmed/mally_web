/**
 * Zakat calculation for investment gold and bank certificates.
 *
 * Two layers, kept apart:
 * 1. Arithmetic (calculateZakatFigures): gold held on the date at a price
 *    recorded on or before it, certificate principal and returns by status
 *    and date, the nisab value, the hawl dates, bases and amounts. It never
 *    decides whether zakat is religiously due.
 * 2. Rules (evaluateZakatConditions, classifyZakat): which conditions are met,
 *    not met or unverified under the chosen settings and the user's
 *    confirmations, and the resulting status. No status claims more than the
 *    settings and confirmations support.
 *
 * Inputs are the existing records, read-only: what remains of each gold piece
 * on the date (the gold module's own sale allocation) and the certificates
 * with their returns. Nothing here writes or changes a record.
 *
 * Money: amounts are exact decimals; each value and each part's zakat is
 * rounded to the piaster (half up) — the total is the sum of the parts.
 * A price derived from the 24K price keeps 4 decimals per gram.
 */
import type Decimal from 'decimal.js';
import { type IsoDate, addDays, daysBetween } from '../dates';
import type { GoldKarat } from '../enums';
import { type GramsString, pureGoldEquivalent } from '../engine/gold';
import { FinanceDecimal, Money, type MoneyString } from '../money';
import {
  ZAKAT_DEDUCTION_PARTS,
  ZAKAT_SCENARIOS,
  ZAKAT_STATUS_LABELS,
  type ZakatCertificateScenario,
  type ZakatConfirmations,
  type ZakatExtraPart,
  type ZakatReferenceId,
  type ZakatSettings,
  type ZakatStatus,
} from './config';
import { addHijriYears, formatHijri } from './hijri';
import { t as tl } from '../i18n';

/** Bumped when the arithmetic changes, so a saved snapshot says which rules produced it. */
export const ZAKAT_ENGINE_VERSION = 2;

// ---------------------------------------------------------------- inputs

/** What remains of one gold purchase (piece) on the calculation date. */
export interface ZakatGoldPieceInput {
  purchaseId: number;
  date: IsoDate;
  karat: GoldKarat;
  remainingGrams: GramsString;
  description: string | null;
}

/** A recorded market price (per gram, EGP) of one karat on one day. */
export interface ZakatGoldPriceInput {
  date: IsoDate;
  karat: GoldKarat;
  buyPricePerGram: MoneyString;
  sellPricePerGram: MoneyString;
}

export interface ZakatCertificateReturnInput {
  id: number;
  dueDate: IsoDate;
  /** Expected amount. */
  amount: MoneyString;
  actualAmount: MoneyString | null;
  status: 'expected' | 'received';
  receivedDate: IsoDate | null;
}

export interface ZakatCertificateInput {
  id: number;
  certificateNumber: string;
  bankName: string | null;
  principal: MoneyString;
  startDate: IsoDate;
  maturityDate: IsoDate;
  redeemedDate: IsoDate | null;
  returns: ZakatCertificateReturnInput[];
}

/** One thing else the account holds (or owes), as valued today, and whether the user chose it. */
export interface ZakatOtherItem {
  /** Stable key of the choice: "wallets:12", "stocks", "assets:real_estate"… */
  key: string;
  part: ZakatExtraPart;
  label: string;
  /** Today's value in the account's currency (positive; a deduction is subtracted). */
  amount: MoneyString;
  kind: 'asset' | 'deduction';
  included: boolean;
}

/** Everything else, valued on `valuedOn` (today: there is no history of these values). */
export interface ZakatOthersInput {
  valuedOn: IsoDate;
  items: ZakatOtherItem[];
}

export interface ZakatManualPrice {
  pricePerGram: MoneyString;
  date: IsoDate;
  source: string | null;
}

export interface ZakatInput {
  date: IsoDate;
  settings: ZakatSettings;
  gold: ZakatGoldPieceInput[];
  prices: ZakatGoldPriceInput[];
  certificates: ZakatCertificateInput[];
  confirmations: ZakatConfirmations;
  /** A price per gram of the nisab karat entered for this calculation (else the recorded price). */
  nisabPrice: ZakatManualPrice | null;
  /**
   * Gold sales on or before the date recorded without the piece they came
   * from: the gold module cannot deduct them from a piece, so the grams held
   * may be overstated by up to `grams`. Disclosed, never guessed.
   */
  unallocatedGoldSales?: { count: number; grams: GramsString };
  /** Everything else the user can choose; null when the date is not today (only today's values are known). */
  others?: ZakatOthersInput | null;
}

// ---------------------------------------------------------------- results

export interface ZakatPriceUsed {
  karat: GoldKarat;
  side: ZakatSettings['priceSide'];
  /** Per gram, EGP (up to 4 decimals when derived). */
  pricePerGram: string;
  /** The day of the price used (never after the calculation date). */
  date: IsoDate;
  /** recorded: this karat's recorded price; derived_from_24: the 24K price × karat ÷ 24; manual: entered for this calculation. */
  method: 'recorded' | 'derived_from_24' | 'manual';
  source: string;
  ageDays: number;
  stale: boolean;
}

export interface ZakatGoldLine {
  purchaseId: number;
  purchaseDate: IsoDate;
  description: string | null;
  karat: GoldKarat;
  grossGrams: GramsString;
  /** grams × karat ÷ 24. */
  pureGrams: GramsString;
  price: ZakatPriceUsed | null;
  /** grossGrams × price per gram; null without a price. */
  value: MoneyString | null;
}

export type ZakatDue = 'yes' | 'no' | 'unknown';

export interface ZakatPartFigures {
  included: boolean;
  /** Value the rate applies to (0 when excluded). */
  base: MoneyString;
  ratePercent: string;
  /** base × rate, rounded to the piaster. */
  amount: MoneyString;
  nisab: 'met' | 'not_met' | 'unknown' | 'not_applicable';
  hawl: 'completed' | 'not_completed' | 'unknown' | 'not_applicable';
  /** By the arithmetic only: no when below the nisab / before the hawl, unknown when either is unknown. */
  due: ZakatDue;
}

export interface ZakatGoldFigures extends ZakatPartFigures {
  lines: ZakatGoldLine[];
  totals: {
    grossGrams: GramsString;
    pureGrams: GramsString;
    /** pureGrams expressed in the nisab karat (pure × 24 ÷ karat), to compare with the nisab weight. */
    nisabKaratGrams: GramsString;
    /** Σ value of the pieces that have a price. */
    valuedTotal: MoneyString;
    unvaluedGrams: GramsString;
    missingPriceCount: number;
    stalePriceCount: number;
  };
  /** Sales recorded without their piece (see ZakatInput.unallocatedGoldSales). */
  unallocatedSales: { count: number; grams: GramsString };
}

export interface ZakatCertificateLine {
  certificateId: number;
  certificateNumber: string;
  bankName: string | null;
  startDate: IsoDate;
  maturityDate: IsoDate;
  redeemedDate: IsoDate | null;
  /** Issued on or before the date and not redeemed by it. */
  held: boolean;
  /** Held and not yet matured on the date (withdrawal terms apply). */
  restricted: boolean;
  principalHeld: MoneyString;
  returnsReceivedInPeriod: MoneyString;
  returnsReceivedBeforePeriod: MoneyString;
  /** Due on or before the date but not recorded as received by it. */
  returnsDueUnconfirmed: MoneyString;
  /** Due after the date (future, not earned yet in the records). */
  returnsNotYetDue: MoneyString;
  includedPrincipal: MoneyString;
  includedReturns: MoneyString;
  /** Returns counted by the returns_tenth scenario. */
  tenthReturns: MoneyString;
  /** Return records counted in the period. */
  returnIdsInPeriod: number[];
}

export interface ZakatCertificateFigures extends ZakatPartFigures {
  scenario: ZakatCertificateScenario;
  /** Returns received within [from, to] are "in the period". */
  period: { from: IsoDate; to: IsoDate; basis: 'hawl_start' | 'one_hijri_year' };
  lines: ZakatCertificateLine[];
  totals: {
    principalHeld: MoneyString;
    returnsReceivedInPeriod: MoneyString;
    returnsReceivedBeforePeriod: MoneyString;
    returnsDueUnconfirmed: MoneyString;
    returnsNotYetDue: MoneyString;
    included: MoneyString;
  };
  /** returns_tenth only: the tenth of the returns (no nisab, no hawl, per the cited text). */
  tenth: ZakatPartFigures | null;
}

export interface ZakatOthersFigures extends ZakatPartFigures {
  /** False for another date than today: these values are known for today only, so nothing was counted. */
  available: boolean;
  valuedOn: IsoDate | null;
  items: ZakatOtherItem[];
  totals: {
    /** Σ chosen holdings. */
    assets: MoneyString;
    /** Σ chosen debts. */
    deductions: MoneyString;
    /** Chosen debts above the chosen holdings: not deducted from the gold or the certificates. */
    undeducted: MoneyString;
  };
}

export interface ZakatNisabFigures {
  grams: GramsString;
  karat: GoldKarat;
  price: ZakatPriceUsed | null;
  /** grams × price; null without a price. */
  value: MoneyString | null;
  mode: ZakatSettings['nisabMode'];
}

export interface ZakatHawlFigures {
  startDate: IsoDate | null;
  startHijri: string | null;
  /** The same Hijri day one year later (Umm al-Qura). */
  completesOn: IsoDate | null;
  completesOnHijri: string | null;
  state: 'completed' | 'not_completed' | 'unknown';
  /** Within a day of completing: the announced Hijri date may differ from Umm al-Qura. */
  nearBoundary: boolean;
  calendar: 'umm_al_qura';
}

export interface ZakatFigures {
  date: IsoDate;
  hijriDate: string;
  gold: ZakatGoldFigures;
  certificates: ZakatCertificateFigures;
  /** Absent in calculations saved before everything else could be chosen (engine version 1). */
  others?: ZakatOthersFigures;
  nisab: ZakatNisabFigures;
  hawl: ZakatHawlFigures;
  /** Σ bases compared with the nisab (gold + certificates + everything else chosen, at the rate). */
  combinedBase: MoneyString;
  /** Σ part amounts, whatever the nisab and hawl say (the arithmetic alone). */
  calculatedAmount: MoneyString;
  /** Σ amounts of the parts not ruled out by the nisab / hawl. */
  estimatedZakat: MoneyString;
  warnings: string[];
}

export type ZakatConditionKey =
  | 'nisab'
  | 'hawl'
  | 'prices'
  | 'gold_records'
  | 'nisab_maintained'
  | 'debts_and_needs'
  | 'gold_for_saving'
  | 'certificate_terms'
  | 'returns_still_owned'
  | 'rules_reviewed';

export interface ZakatCondition {
  key: ZakatConditionKey;
  label: string;
  state: 'met' | 'not_met' | 'unverified';
  /** Where the state comes from. */
  basis: 'calculation' | 'user_confirmation' | 'settings';
  detail: string;
}

export interface ZakatResult extends ZakatFigures {
  engineVersion: number;
  settings: ZakatSettings;
  confirmations: ZakatConfirmations;
  scenario: { key: ZakatCertificateScenario; label: string; illustrative: boolean };
  conditions: ZakatCondition[];
  status: ZakatStatus;
  statusLabel: string;
  statusReason: string;
  references: ZakatReferenceId[];
}

// ---------------------------------------------------------------- arithmetic

const d = (v: Decimal.Value) => new FinanceDecimal(v);
const grams3 = (v: Decimal) => v.toFixed(3);
const money = (v: Decimal) => Money.fromDecimal(v).toString();
const sumMoney = (values: Iterable<MoneyString>) => Money.sum(values).toString();
const amountAt = (base: MoneyString, ratePercent: string) => money(d(base).times(ratePercent).dividedBy(100));
const priceSourceLabel = (karat: GoldKarat) => tl('سعر عيار {0} المسجل في صفحة الذهب (سعر الذهب اليوم)', [karat]);

/** The price per gram of `karat` on `date`: its own latest recorded price on or before the date, else the 24K one × karat ÷ 24. */
export function goldPriceOn(prices: readonly ZakatGoldPriceInput[], karat: GoldKarat, date: IsoDate, side: ZakatSettings['priceSide'], staleDays: number): ZakatPriceUsed | null {
  const latest = (k: GoldKarat) =>
    prices.filter((p) => p.karat === k && p.date <= date).reduce<ZakatGoldPriceInput | null>((best, p) => (!best || p.date > best.date ? p : best), null);
  const own = latest(karat);
  const pick = own ?? latest(24);
  if (!pick) return null;
  const recorded = side === 'sell' ? pick.sellPricePerGram : pick.buyPricePerGram;
  const perGram = own ? d(recorded).toFixed(2) : d(recorded).times(karat).dividedBy(24).toDecimalPlaces(4, FinanceDecimal.ROUND_HALF_UP).toFixed();
  const ageDays = daysBetween(pick.date, date);
  return {
    karat,
    side,
    pricePerGram: perGram,
    date: pick.date,
    method: own ? 'recorded' : 'derived_from_24',
    source: own ? priceSourceLabel(karat) : tl('مشتق: {0} × {1} ÷ 24', [priceSourceLabel(24), karat]),
    ageDays,
    stale: ageDays > staleDays,
  };
}

function manualPrice(p: ZakatManualPrice, karat: GoldKarat, date: IsoDate, side: ZakatSettings['priceSide'], staleDays: number): ZakatPriceUsed {
  const ageDays = daysBetween(p.date, date);
  return { karat, side, pricePerGram: Money.of(p.pricePerGram).toString(), date: p.date, method: 'manual', source: p.source?.trim() || tl('سعر أدخلته لهذا الحساب'), ageDays, stale: ageDays > staleDays };
}

function hawlFigures(start: IsoDate | null, date: IsoDate): ZakatHawlFigures {
  if (!start) return { startDate: null, startHijri: null, completesOn: null, completesOnHijri: null, state: 'unknown', nearBoundary: false, calendar: 'umm_al_qura' };
  const completesOn = addHijriYears(start, 1);
  const state = start <= date && date >= completesOn ? 'completed' : 'not_completed';
  return {
    startDate: start,
    startHijri: formatHijri(start),
    completesOn,
    completesOnHijri: formatHijri(completesOn),
    state,
    nearBoundary: Math.abs(daysBetween(date, completesOn)) <= 1,
    calendar: 'umm_al_qura',
  };
}

/** The period whose received returns count: the Hijri year up to the date, or since the hawl start when that is later. */
export function returnsPeriod(date: IsoDate, hawlStart: IsoDate | null): ZakatCertificateFigures['period'] {
  const yearBefore = addDays(addHijriYears(date, -1), 1);
  if (hawlStart && hawlStart <= date && hawlStart > yearBefore) return { from: hawlStart, to: date, basis: 'hawl_start' };
  return { from: yearBefore, to: date, basis: 'one_hijri_year' };
}

function certificateLine(c: ZakatCertificateInput, date: IsoDate, period: ZakatCertificateFigures['period'], scenario: ZakatCertificateScenario): ZakatCertificateLine | null {
  if (c.startDate > date) return null;
  const held = !c.redeemedDate || c.redeemedDate > date;
  const inPeriod: ZakatCertificateReturnInput[] = [];
  const before: MoneyString[] = [];
  const dueUnconfirmed: MoneyString[] = [];
  const notYetDue: MoneyString[] = [];
  for (const r of c.returns) {
    const receivedByDate = r.status === 'received' && r.receivedDate !== null && r.receivedDate <= date;
    if (receivedByDate) {
      if (r.receivedDate! >= period.from) inPeriod.push(r);
      else before.push(r.actualAmount ?? r.amount);
    } else if (r.dueDate <= date) dueUnconfirmed.push(r.amount);
    else notYetDue.push(r.amount);
  }
  const principalHeld = held ? Money.of(c.principal).toString() : '0.00';
  const returnsInPeriod = sumMoney(inPeriod.map((r) => r.actualAmount ?? r.amount));
  if (!held && Money.of(returnsInPeriod).isZero()) return null;
  return {
    certificateId: c.id,
    certificateNumber: c.certificateNumber,
    bankName: c.bankName,
    startDate: c.startDate,
    maturityDate: c.maturityDate,
    redeemedDate: c.redeemedDate,
    held,
    restricted: held && c.maturityDate > date,
    principalHeld,
    returnsReceivedInPeriod: returnsInPeriod,
    returnsReceivedBeforePeriod: sumMoney(before),
    returnsDueUnconfirmed: sumMoney(dueUnconfirmed),
    returnsNotYetDue: sumMoney(notYetDue),
    includedPrincipal: scenario === 'returns_tenth' ? '0.00' : principalHeld,
    includedReturns: scenario === 'principal_and_period_returns' ? returnsInPeriod : '0.00',
    tenthReturns: scenario === 'returns_tenth' ? returnsInPeriod : '0.00',
    returnIdsInPeriod: inPeriod.map((r) => r.id),
  };
}

function nisabState(base: MoneyString, incomplete: boolean, nisabValue: MoneyString | null): ZakatPartFigures['nisab'] {
  if (Money.of(base).isZero() && !incomplete) return 'not_met';
  if (nisabValue === null) return 'unknown';
  if (Money.of(base).gte(nisabValue)) return 'met';
  return incomplete ? 'unknown' : 'not_met';
}

function dueOf(base: MoneyString, nisab: ZakatPartFigures['nisab'], hawl: ZakatPartFigures['hawl']): ZakatDue {
  if (nisab === 'not_met' || hawl === 'not_completed') return 'no';
  if (Money.of(base).isZero() && nisab !== 'unknown') return 'no';
  if (nisab === 'unknown' || hawl === 'unknown') return 'unknown';
  return 'yes';
}

/** The arithmetic: values, bases, nisab, hawl and amounts — no religious conclusion. */
export function calculateZakatFigures(input: ZakatInput): ZakatFigures {
  const { date, settings: s } = input;
  const warnings: string[] = [];

  // Gold held on the date.
  const lines: ZakatGoldLine[] = input.gold
    .filter((p) => p.date <= date && !d(p.remainingGrams).isZero())
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.purchaseId - b.purchaseId))
    .map((p) => {
      const price = goldPriceOn(input.prices, p.karat, date, s.priceSide, s.stalePriceDays);
      return {
        purchaseId: p.purchaseId,
        purchaseDate: p.date,
        description: p.description,
        karat: p.karat,
        grossGrams: d(p.remainingGrams).toFixed(3),
        pureGrams: pureGoldEquivalent(d(p.remainingGrams).toFixed(3), p.karat),
        price,
        value: price ? money(d(p.remainingGrams).times(price.pricePerGram)) : null,
      };
    });
  const pure = lines.reduce((t, l) => t.plus(l.pureGrams), d(0));
  const unvalued = lines.filter((l) => l.value === null);
  const goldTotals: ZakatGoldFigures['totals'] = {
    grossGrams: grams3(lines.reduce((t, l) => t.plus(l.grossGrams), d(0))),
    pureGrams: grams3(pure),
    nisabKaratGrams: grams3(pure.times(24).dividedBy(s.nisabKarat).toDecimalPlaces(3, FinanceDecimal.ROUND_HALF_UP)),
    valuedTotal: sumMoney(lines.flatMap((l) => (l.value ? [l.value] : []))),
    unvaluedGrams: grams3(unvalued.reduce((t, l) => t.plus(l.grossGrams), d(0))),
    missingPriceCount: unvalued.length,
    stalePriceCount: lines.filter((l) => l.price?.stale).length,
  };
  for (const k of new Set(unvalued.map((l) => l.karat))) warnings.push(tl('لا يوجد سعر مسجل لعيار {0} ولا لعيار 24 في {1} أو قبله؛ قطع هذا العيار بدون قيمة ولم تُحتسب.', [k, date]));
  for (const l of lines.filter((x) => x.price?.stale)) warnings.push(tl('سعر عيار {0} المستخدم بتاريخ {1} (قبل {2} يوماً من تاريخ الحساب) — أقدم من {3} أيام.', [l.karat, l.price!.date, l.price!.ageDays, s.stalePriceDays]));
  if (lines.some((l) => l.price?.method === 'derived_from_24')) warnings.push(tl('بعض الأعيرة ليس لها سعر مسجل، فقُدّر سعرها من سعر عيار 24 × العيار ÷ 24.'));
  const unallocatedSales = { count: input.unallocatedGoldSales?.count ?? 0, grams: d(input.unallocatedGoldSales?.grams ?? '0').toFixed(3) };
  if (s.includeGold && unallocatedSales.count > 0) {
    warnings.push(tl('{0} عملية بيع ذهب ({1} جم) مسجلة بدون القطعة المباعة منها، فلم تُخصم من قطعة محددة — قد يكون الوزن المحتفظ به أقل مما يظهر هنا.', [unallocatedSales.count, unallocatedSales.grams]));
  }
  const goldIncomplete = s.includeGold && unvalued.length > 0;
  const goldBase = s.includeGold ? goldTotals.valuedTotal : '0.00';

  // Certificates on the date.
  const scenario = s.certificateScenario;
  const period = returnsPeriod(date, s.hawlStartDate);
  const certLines = input.certificates.flatMap((c) => certificateLine(c, date, period, scenario) ?? []);
  const certTotals: ZakatCertificateFigures['totals'] = {
    principalHeld: sumMoney(certLines.map((l) => l.principalHeld)),
    returnsReceivedInPeriod: sumMoney(certLines.map((l) => l.returnsReceivedInPeriod)),
    returnsReceivedBeforePeriod: sumMoney(certLines.map((l) => l.returnsReceivedBeforePeriod)),
    returnsDueUnconfirmed: sumMoney(certLines.map((l) => l.returnsDueUnconfirmed)),
    returnsNotYetDue: sumMoney(certLines.map((l) => l.returnsNotYetDue)),
    included: sumMoney(certLines.map((l) => Money.of(l.includedPrincipal).plus(l.includedReturns).toString())),
  };
  const certBase = s.includeCertificates ? certTotals.included : '0.00';
  if (s.includeCertificates && !Money.of(certTotals.returnsDueUnconfirmed).isZero()) {
    warnings.push(tl('عوائد شهادات مستحقة حتى {0} لم يُسجل استلامها ({1} ج.م) — لم تُحتسب حتى يُسجل استلامها.', [date, certTotals.returnsDueUnconfirmed]));
  }
  if (s.includeCertificates && certLines.some((l) => l.restricted)) warnings.push(tl('بعض الشهادات لم تبلغ تاريخ استحقاقها بعد (قيود السحب المبكر قد تنطبق) — راجع شروطها.'));

  // Everything else chosen (today's values only).
  const othersIn = input.others ?? null;
  const items = othersIn?.items ?? [];
  const chosen = items.filter((i) => i.included);
  const otherAssets = Money.sum(chosen.filter((i) => i.kind === 'asset').map((i) => i.amount));
  const otherDeductions = Money.sum(chosen.filter((i) => i.kind === 'deduction').map((i) => i.amount));
  const othersIncluded = othersIn !== null && chosen.length > 0;
  const othersBase = othersIncluded && otherAssets.gt(otherDeductions) ? otherAssets.minus(otherDeductions).toString() : '0.00';
  const undeducted = otherDeductions.gt(otherAssets) ? otherDeductions.minus(otherAssets).toString() : '0.00';
  const anyChosen = s.extra.parts.length > 0 || s.extra.assetCategories.length > 0;
  if (othersIn === null && anyChosen) warnings.push(tl('الأموال الأخرى اللي اخترتها (المحافظ، الأسهم…) معروفة بقيمتها النهارده بس، فما اتحسبتش في حساب بتاريخ {0}.', [date]));
  if (othersIncluded && !Money.of(undeducted).isZero()) warnings.push(tl('الديون المختارة أكبر من الأموال الأخرى المختارة؛ الفرق ({0}) ما اتخصمش من الذهب ولا الشهادات.', [undeducted]));

  // Nisab.
  const nisabPrice = input.nisabPrice ? manualPrice(input.nisabPrice, s.nisabKarat, date, s.priceSide, s.stalePriceDays) : goldPriceOn(input.prices, s.nisabKarat, date, s.priceSide, s.stalePriceDays);
  const nisabValue = nisabPrice ? money(d(s.nisabGrams).times(nisabPrice.pricePerGram)) : null;
  if (!nisabPrice) warnings.push(tl('لا يوجد سعر لعيار {0} (ولا لعيار 24) في {1} أو قبله لتقدير قيمة النصاب — أدخل سعراً للحساب أو سجّل سعر الذهب.', [s.nisabKarat, date]));
  else if (nisabPrice.stale) warnings.push(tl('سعر النصاب بتاريخ {0} أقدم من {1} أيام من تاريخ الحساب.', [nisabPrice.date, s.stalePriceDays]));

  // Hawl.
  const hawl = hawlFigures(s.hawlStartDate, date);
  if (hawl.state === 'unknown') warnings.push(tl('تاريخ بداية الحول غير محدد — لا يمكن معرفة اكتمال الحول.'));
  if (hawl.nearBoundary) warnings.push(tl('تاريخ الحساب في حدود يوم من اكتمال الحول؛ التقويم المستخدم (أم القرى) قد يختلف بيوم عن التاريخ الهجري المعلن في مصر.'));

  // Nisab and hawl per part.
  const rate = s.ratePercent;
  const tenthScenario = scenario === 'returns_tenth';
  const combinedBase = sumMoney([goldBase, tenthScenario ? '0.00' : certBase, othersBase]);
  let goldNisab: ZakatPartFigures['nisab'];
  let certNisab: ZakatPartFigures['nisab'];
  let othersNisab: ZakatPartFigures['nisab'];
  if (s.nisabMode === 'combined') {
    goldNisab = certNisab = othersNisab = nisabState(combinedBase, goldIncomplete, nisabValue);
  } else {
    goldNisab = nisabState(goldBase, goldIncomplete, nisabValue);
    certNisab = nisabState(tenthScenario ? '0.00' : certBase, false, nisabValue);
    othersNisab = nisabState(othersBase, false, nisabValue);
  }
  const goldPart: ZakatPartFigures = {
    included: s.includeGold,
    base: goldBase,
    ratePercent: rate,
    amount: amountAt(goldBase, rate),
    nisab: s.includeGold ? goldNisab : 'not_applicable',
    hawl: s.includeGold ? hawl.state : 'not_applicable',
    due: s.includeGold ? dueOf(goldBase, goldNisab, hawl.state) : 'no',
  };
  const certMainBase = tenthScenario ? '0.00' : certBase;
  const certPart: ZakatPartFigures = {
    included: s.includeCertificates && !tenthScenario,
    base: certMainBase,
    ratePercent: rate,
    amount: amountAt(certMainBase, rate),
    nisab: s.includeCertificates && !tenthScenario ? certNisab : 'not_applicable',
    hawl: s.includeCertificates && !tenthScenario ? hawl.state : 'not_applicable',
    due: s.includeCertificates && !tenthScenario ? dueOf(certMainBase, certNisab, hawl.state) : 'no',
  };
  const tenthBase = s.includeCertificates && tenthScenario ? certTotals.returnsReceivedInPeriod : '0.00';
  const tenth: ZakatPartFigures | null = tenthScenario
    ? {
        included: s.includeCertificates,
        base: tenthBase,
        ratePercent: s.returnsTenthRatePercent,
        amount: amountAt(tenthBase, s.returnsTenthRatePercent),
        nisab: 'not_applicable',
        hawl: 'not_applicable',
        due: s.includeCertificates && !Money.of(tenthBase).isZero() ? 'yes' : 'no',
      }
    : null;

  const othersPart: ZakatPartFigures = {
    included: othersIncluded,
    base: othersBase,
    ratePercent: rate,
    amount: amountAt(othersBase, rate),
    nisab: othersIncluded ? othersNisab : 'not_applicable',
    hawl: othersIncluded ? hawl.state : 'not_applicable',
    due: othersIncluded ? dueOf(othersBase, othersNisab, hawl.state) : 'no',
  };

  const parts = [goldPart, certPart, othersPart, ...(tenth ? [tenth] : [])];
  if (lines.length === 0 && certLines.length === 0 && !othersIncluded) warnings.push(tl('لا يوجد ذهب ولا شهادات مسجلة في {0}.', [date]));
  return {
    date,
    hijriDate: formatHijri(date),
    gold: { ...goldPart, lines, totals: goldTotals, unallocatedSales },
    certificates: { ...certPart, scenario, period, lines: certLines, totals: certTotals, tenth },
    others: {
      ...othersPart,
      available: othersIn !== null,
      valuedOn: othersIn?.valuedOn ?? null,
      items,
      totals: { assets: otherAssets.toString(), deductions: otherDeductions.toString(), undeducted },
    },
    nisab: { grams: d(s.nisabGrams).toFixed(3), karat: s.nisabKarat, price: nisabPrice, value: nisabValue, mode: s.nisabMode },
    hawl,
    combinedBase,
    calculatedAmount: sumMoney(parts.map((p) => p.amount)),
    estimatedZakat: sumMoney(parts.filter((p) => p.due !== 'no').map((p) => p.amount)),
    warnings,
  };
}

// ---------------------------------------------------------------- rules

const confirmation = (key: ZakatConditionKey, label: string, confirmed: boolean, detail: string): ZakatCondition => ({
  key,
  label,
  state: confirmed ? 'met' : 'unverified',
  basis: 'user_confirmation',
  detail: confirmed ? tl('أكدته في هذا الحساب. {0}', [detail]) : tl('لم يُؤكَّد بعد — البرنامج لا يستطيع معرفته من السجلات. {0}', [detail]),
});

/** Conditions under the chosen settings: computed ones (nisab, hawl, prices), the user's confirmations, and the settings review. */
export function evaluateZakatConditions(f: ZakatFigures, s: ZakatSettings, c: ZakatConfirmations): ZakatCondition[] {
  const conditions: ZakatCondition[] = [];
  const parts = [f.gold, f.certificates, ...(f.others ? [f.others] : [])].filter((p) => p.nisab !== 'not_applicable');
  const nisabStates = parts.map((p) => p.nisab);
  const nisabState = nisabStates.length === 0 ? 'not_met' : nisabStates.includes('met') ? 'met' : nisabStates.includes('unknown') ? 'unverified' : 'not_met';
  conditions.push({
    key: 'nisab',
    label: tl('بلوغ النصاب'),
    state: nisabState,
    basis: 'calculation',
    detail:
      f.nisab.value === null
        ? tl('قيمة النصاب غير معروفة (لا يوجد سعر لعيار {0}).', [f.nisab.karat])
        : s.nisabMode === 'combined'
          ? tl('الوعاء {0} ج.م مقابل نصاب {1} ج.م ({2} جم عيار {3}).', [f.combinedBase, f.nisab.value, f.nisab.grams, f.nisab.karat])
          : f.others?.included
            ? tl('الذهب {0} ج.م والشهادات {1} ج.م والأموال الأخرى {2} ج.م، كلٌّ مقابل نصاب {3} ج.م.', [f.gold.base, f.certificates.base, f.others.base, f.nisab.value])
            : tl('الذهب {0} ج.م والشهادات {1} ج.م، كلٌّ مقابل نصاب {2} ج.م.', [f.gold.base, f.certificates.base, f.nisab.value]),
  });
  if (parts.length) {
    conditions.push({
      key: 'hawl',
      label: tl('مرور الحول (سنة هجرية)'),
      state: f.hawl.state === 'completed' ? 'met' : f.hawl.state === 'not_completed' ? 'not_met' : 'unverified',
      basis: 'calculation',
      detail:
        f.hawl.state === 'unknown'
          ? tl('حدد تاريخ بداية الحول في الإعدادات. البرنامج لا يفترض اكتمال الحول لمجرد بلوغ النصاب.')
          : tl('بدأ {0} ({1}) ويكتمل {2} ({3}) حسب تقويم أم القرى.', [f.hawl.startDate, f.hawl.startHijri, f.hawl.completesOn, f.hawl.completesOnHijri]),
    });
  }
  const goldPriced = !s.includeGold || f.gold.totals.missingPriceCount === 0;
  const anyStale = (s.includeGold && f.gold.totals.stalePriceCount > 0) || !!f.nisab.price?.stale;
  conditions.push({
    key: 'prices',
    label: tl('أسعار ذهب معروفة وحديثة'),
    state: goldPriced && f.nisab.price && !anyStale ? 'met' : 'unverified',
    basis: 'calculation',
    detail: !goldPriced || !f.nisab.price ? tl('بعض الأسعار غير متاحة في تاريخ الحساب أو قبله.') : anyStale ? tl('بعض الأسعار قديمة بالنسبة لتاريخ الحساب.') : tl('كل الأسعار المستخدمة مسجلة في تاريخ الحساب أو قبله بمدة مقبولة.'),
  });
  if (s.includeGold && f.gold.unallocatedSales.count > 0) {
    conditions.push({
      key: 'gold_records',
      label: tl('سجلات بيع الذهب مرتبطة بقطعها'),
      state: 'unverified',
      basis: 'calculation',
      detail: tl('{0} عملية بيع ({1} جم) بدون القطعة المباعة منها — حدد القطعة في صفحة الذهب ليصبح الوزن المحتفظ به دقيقاً.', [f.gold.unallocatedSales.count, f.gold.unallocatedSales.grams]),
    });
  }
  if (parts.length) {
    conditions.push(confirmation('nisab_maintained', tl('بقاء النصاب طوال الحول'), c.nisabMaintained, tl('البرنامج لا يعيد بدء الحول تلقائياً عند تغير الأرصدة.')));
    const deducted = f.others?.items.some((i) => i.included && ZAKAT_DEDUCTION_PARTS.includes(i.part));
    conditions.push(
      confirmation(
        'debts_and_needs',
        tl('الخلو من الدين والزيادة عن الحاجات الأصلية'),
        c.debtsAndNeedsConsidered,
        deducted ? tl('الديون اللي اخترتها اتخصمت من الأموال الأخرى؛ الحاجات الأصلية لا تُخصم تلقائياً.') : tl('الديون والحاجات الأصلية لا تُخصم تلقائياً هنا.'),
      ),
    );
  }
  if (s.includeGold && f.gold.lines.length) conditions.push(confirmation('gold_for_saving', tl('الذهب للادخار أو الاستثمار وليس للزينة'), c.goldForSaving, tl('ذهب الزينة له حكم مختلف.')));
  const certInvolved = s.includeCertificates && f.certificates.lines.length > 0;
  if (certInvolved) conditions.push(confirmation('certificate_terms', tl('مراجعة نوع الشهادات وملكيتها وقيود السحب'), c.certificateTermsReviewed, tl('الحكم قد يختلف بحسب نوع الشهادة وشروطها.')));
  if (certInvolved && s.certificateScenario !== 'principal_only' && !Money.of(f.certificates.totals.returnsReceivedInPeriod).isZero()) {
    conditions.push(confirmation('returns_still_owned', tl('العوائد المستلمة ما زالت في ملكك'), c.returnsStillOwned, tl('العائد يدخل المحافظ ولا يمكن تتبع إنفاقه من السجلات.')));
  }
  conditions.push({
    key: 'rules_reviewed',
    label: tl('مراجعة الإعدادات الشرعية'),
    state: s.rulesReviewedAt ? 'met' : 'unverified',
    basis: 'settings',
    detail: s.rulesReviewedAt ? tl('أكدت مراجعة الإعدادات في {0}{1}.', [s.rulesReviewedAt.slice(0, 10), s.rulesReviewNote ? ` — ${s.rulesReviewNote}` : '']) : tl('لم تؤكد بعد مراجعة النصاب والنسبة والسيناريو مع جهة معتمدة.'),
  });
  return conditions;
}

/** The status, from the arithmetic's due-ness and the conditions — never more certain than they allow. */
export function classifyZakat(f: ZakatFigures, conditions: readonly ZakatCondition[], illustrative: boolean): { status: ZakatStatus; reason: string } {
  const parts = [f.gold, f.certificates, ...(f.others ? [f.others] : []), ...(f.certificates.tenth ? [f.certificates.tenth] : [])].filter((p) => p.included);
  if (parts.every((p) => p.due === 'no')) {
    const why = f.hawl.state === 'not_completed' ? tl('الحول لم يكتمل') : conditions.find((c) => c.key === 'nisab')?.state === 'not_met' ? tl('الوعاء أقل من النصاب') : tl('لا يوجد وعاء محتسب');
    return { status: 'not_due', reason: tl('{0} حسب الإعدادات المختارة.', [why]) };
  }
  const open = conditions.filter((c) => c.key !== 'rules_reviewed' && c.state === 'unverified');
  if (parts.some((p) => p.due === 'unknown') || open.length) {
    return { status: 'needs_review', reason: tl('شروط تحتاج مراجعة: {0}.', [open.map((c) => c.label).join(tl('، ')) || tl('بيانات غير مكتملة')]) };
  }
  if (illustrative) return { status: 'estimate', reason: tl('السيناريو المختار للشهادات توضيحي، فالنتيجة تقدير حسابي وليست حكماً نهائياً.') };
  if (conditions.find((c) => c.key === 'rules_reviewed')?.state !== 'met') return { status: 'estimate', reason: tl('الحساب مكتمل لكن الإعدادات الشرعية لم تُراجع بعد.') };
  return { status: 'conditions_met', reason: tl('كل الشروط متحققة أو مؤكدة حسب الإعدادات التي راجعتها.') };
}

/** Figures + conditions + status, with everything needed to read it later on its own. */
export function calculateZakat(input: ZakatInput): ZakatResult {
  const figures = calculateZakatFigures(input);
  const info = ZAKAT_SCENARIOS[input.settings.certificateScenario];
  const conditions = evaluateZakatConditions(figures, input.settings, input.confirmations);
  const illustrative = info.illustrative && input.settings.includeCertificates && figures.certificates.lines.length > 0;
  const { status, reason } = classifyZakat(figures, conditions, illustrative);
  const references = new Set<ZakatReferenceId>(['dar-alifta-6203']);
  if (input.settings.includeGold) references.add('dar-alifta-8343');
  if (input.settings.includeCertificates) for (const r of info.references) references.add(r);
  return {
    ...figures,
    engineVersion: ZAKAT_ENGINE_VERSION,
    settings: input.settings,
    confirmations: input.confirmations,
    scenario: { key: input.settings.certificateScenario, label: info.label, illustrative: info.illustrative },
    conditions,
    status,
    statusLabel: ZAKAT_STATUS_LABELS[status],
    statusReason: reason,
    references: [...references],
  };
}
