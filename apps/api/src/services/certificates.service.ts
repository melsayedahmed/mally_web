/**
 * Bank certificates. The principal is an asset (an optional funding wallet
 * pays it; redemption returns it to a wallet). Returns follow the schedule of
 * the certificate's payout frequency (monthly … at maturity); a return becomes income under "عائد شهادات" only when it is
 * actually received — the income and the return record change together.
 * All figures, status and days remaining come from engine/certificate.ts,
 * with "today" in the application timezone.
 *
 * Rate types: a fixed certificate has one rate; a declining one has preset
 * rates per year (terms, like the rate); a variable or floating one records
 * rate changes as the bank announces them — each change re-prices only the
 * returns not yet received, and is refused if it would alter a received one.
 */
import {
  CERTIFICATE_RECORDED_RATE_TYPES,
  CERTIFICATE_RETURNS_SOURCE_NAME,
  type CertificateCreate,
  type CertificateDetail,
  type CertificateListItem,
  type CertificatePlanTerms,
  type CertificateRateChange,
  type CertificateRateChangeCreate,
  type CertificateRedeem,
  type CertificateReturnItem,
  type CertificateReturnReceive,
  type CertificateUpdate,
  type CertificatesOverview,
  FinancialRuleError,
  type IsoDate,
  FinanceDecimal,
  Money,
  daysBetween,
  certificateDaysRemaining,
  certificateFigures,
  certificateStatus,
  certificateReturnSchedule,
  decliningRateChanges,
  floatingRate,
  returnDifference,
  summarizeCertificates,
  today,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import * as repo from '../repositories/certificates.repo';
import { insertIncome } from '../repositories/ledger.repo';
import { requireWallet, requireWalletForEdit } from './guards';

const NOT_FOUND = 'الشهادة غير موجودة';
const UPCOMING_WINDOW_DAYS = 90;

function toReturnItem(r: repo.ReturnRow): CertificateReturnItem {
  return { ...r, difference: returnDifference(r.amount, r.actualAmount) };
}

type RateTerms = Pick<repo.CertificateRow, 'principal' | 'annualRatePercent' | 'maturityDate' | 'durationYears' | 'payoutFrequency' | 'rateType'>;

function planTerms(c: RateTerms, changes: readonly repo.RateChangeValues[]): CertificatePlanTerms {
  return {
    principal: c.principal,
    annualRatePercent: c.annualRatePercent,
    maturityDate: c.maturityDate,
    durationYears: c.durationYears,
    payoutFrequency: c.payoutFrequency,
    rateType: c.rateType,
    rateChanges: changes.map((x) => ({ effectiveDate: x.effectiveDate, ratePercent: x.ratePercent })),
  };
}

function toItem(c: repo.CertificateRow, returns: repo.ReturnRow[], rateChanges: CertificateRateChange[], todayDate: IsoDate): CertificateListItem {
  const figures = certificateFigures(planTerms(c, rateChanges), todayDate);
  const days = certificateDaysRemaining(c.maturityDate, todayDate);
  const received = returns.filter((r) => r.status === 'received');
  const next = returns.find((r) => r.status === 'expected');
  return {
    ...c,
    ...figures,
    daysRemaining: days,
    status: certificateStatus(days),
    returnsCount: returns.length,
    receivedCount: received.length,
    receivedTotal: Money.sum(received.map((r) => r.actualAmount!)).toString(),
    nextReturn: next ? { sequence: next.sequence, dueDate: next.dueDate, expectedAmount: next.amount } : null,
    rateChanges,
  };
}

// ---------------------------------------------------------------- read

export async function getOverview(q: Queryable, todayDate: IsoDate = today()): Promise<CertificatesOverview> {
  const [certs, returns, rateChanges] = await Promise.all([repo.listCertificates(q), repo.listReturns(q), repo.listRateChanges(q)]);
  const byCert = new Map<number, repo.ReturnRow[]>();
  for (const r of returns) byCert.set(r.certificateId, [...(byCert.get(r.certificateId) ?? []), r]);
  const changesByCert = new Map<number, CertificateRateChange[]>();
  for (const r of rateChanges) changesByCert.set(r.certificateId, [...(changesByCert.get(r.certificateId) ?? []), r]);
  const certificates = certs.map((c) => toItem(c, byCert.get(c.id) ?? [], changesByCert.get(c.id) ?? [], todayDate));

  const numberOf = new Map(certs.map((c) => [c.id, c.certificateNumber]));
  const pending = returns
    .filter((r) => r.status === 'expected')
    .map((r) => ({
      certificateId: r.certificateId,
      certificateNumber: numberOf.get(r.certificateId)!,
      returnId: r.id,
      sequence: r.sequence,
      dueDate: r.dueDate,
      expectedAmount: r.amount,
      overdue: r.dueDate < todayDate,
    }))
    .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : a.returnId - b.returnId));

  return {
    certificates,
    summary: summarizeCertificates(certificates.map((c) => ({ ...c, redeemed: c.redeemedDate !== null }))),
    upcomingReturns: [...pending.filter((p) => p.overdue), ...pending.filter((p) => !p.overdue).slice(0, 8)],
    upcomingTotal: Money.sum(
      pending.filter((p) => !p.overdue && daysBetween(todayDate, p.dueDate) <= UPCOMING_WINDOW_DAYS).map((p) => p.expectedAmount),
    ).toString(),
  };
}

export async function getCertificate(q: Queryable, id: number, todayDate: IsoDate = today()): Promise<CertificateDetail> {
  const c = await repo.getCertificate(q, id);
  if (!c) throw new NotFoundError(NOT_FOUND);
  const [returns, rateChanges] = await Promise.all([repo.listReturns(q, id), repo.listRateChanges(q, id)]);
  return { ...toItem(c, returns, rateChanges, todayDate), returns: returns.map(toReturnItem) };
}

// ---------------------------------------------------------------- write

async function assertNumberAvailable(q: Queryable, number: string, excludeId?: number) {
  if (await repo.findByNumber(q, number, excludeId)) {
    throw new FinancialRuleError('DUPLICATE', `يوجد شهادة أخرى بنفس الرقم: ${number}`, { field: 'certificateNumber' });
  }
}

const sameRate = (a: string | null, b: string | null) => (a === null || b === null ? a === b : new FinanceDecimal(a).equals(b));

function sameRateChanges(a: readonly repo.RateChangeValues[], b: readonly repo.RateChangeValues[]): boolean {
  const key = (x: repo.RateChangeValues) => `${x.effectiveDate}|${new FinanceDecimal(x.ratePercent).toFixed()}|${x.referenceRatePercent ? new FinanceDecimal(x.referenceRatePercent).toFixed() : ''}`;
  const ka = a.map(key).sort();
  const kb = b.map(key).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i]);
}

export function createCertificate(db: Database, input: CertificateCreate): Promise<CertificateDetail> {
  return db.transaction(async (tx) => {
    await assertNumberAvailable(tx, input.certificateNumber);
    const rateChanges = input.rateType === 'declining' ? decliningRateChanges(input.maturityDate, input.durationYears, input.decliningRates) : [];
    const terms = planTerms(input, rateChanges);
    const figures = certificateFigures(terms);
    if (input.walletId) await requireWallet(tx, input.walletId, figures.issueDate);
    const id = await repo.insertCertificate(tx, {
      certificate_number: input.certificateNumber,
      bank_name: input.bankName,
      principal: input.principal,
      annual_rate_percent: input.annualRatePercent,
      rate_type: input.rateType,
      reference_rate_percent: input.referenceRatePercent,
      rate_margin_percent: input.rateMarginPercent,
      maturity_date: input.maturityDate,
      duration_years: input.durationYears,
      payout_frequency: input.payoutFrequency,
      start_date: figures.issueDate,
      wallet_id: input.walletId,
      notes: input.notes,
    });
    await repo.replaceRateChanges(tx, id, rateChanges);
    await repo.replaceSchedule(tx, id, certificateReturnSchedule(terms));
    return getCertificate(tx, id);
  });
}

export function updateCertificate(db: Database, id: number, patch: CertificateUpdate): Promise<CertificateDetail> {
  return db.transaction(async (tx) => {
    const c = await repo.getCertificate(tx, id, true);
    if (!c) throw new NotFoundError(NOT_FOUND);
    if (patch.certificateNumber) await assertNumberAvailable(tx, patch.certificateNumber, id);

    const maturityDate = patch.maturityDate ?? c.maturityDate;
    const durationYears = patch.durationYears ?? c.durationYears;
    const rateType = patch.rateType ?? c.rateType;
    const typeChanged = rateType !== c.rateType;
    const existing = await repo.listRateChanges(tx, id);

    let annualRatePercent = patch.annualRatePercent ?? c.annualRatePercent;
    let referenceRatePercent: string | null = null;
    let rateMarginPercent: string | null = null;
    if (rateType === 'floating') {
      referenceRatePercent = patch.referenceRatePercent ?? c.referenceRatePercent;
      rateMarginPercent = patch.rateMarginPercent ?? c.rateMarginPercent;
      if (referenceRatePercent === null) throw new FinancialRuleError('INVALID_INPUT', 'أدخل السعر المرجعي', { field: 'referenceRatePercent' });
      if (rateMarginPercent === null) throw new FinancialRuleError('INVALID_INPUT', 'أدخل الهامش فوق السعر المرجعي', { field: 'rateMarginPercent' });
      annualRatePercent = floatingRate(referenceRatePercent, rateMarginPercent);
    }

    // Declining: preset years from the patch (or the current ones, re-dated to the new term).
    // Variable/floating: recorded changes are kept (floating ones follow a new margin); a new type starts without any.
    let rateChanges: repo.RateChangeValues[] = [];
    if (rateType === 'declining') {
      const later = patch.decliningRates ?? (typeChanged ? undefined : existing.map((x) => x.ratePercent));
      if (!later?.length) throw new FinancialRuleError('INVALID_INPUT', 'أدخل عائد كل سنة بعد السنة الأولى', { field: 'decliningRates' });
      rateChanges = decliningRateChanges(maturityDate, durationYears, later);
    } else if (!typeChanged && rateType !== 'fixed') {
      rateChanges = existing.map((x) => ({
        ...x,
        ratePercent: rateType === 'floating' && x.referenceRatePercent ? floatingRate(x.referenceRatePercent, rateMarginPercent!) : x.ratePercent,
      }));
    }

    const terms = planTerms(
      { principal: patch.principal ?? c.principal, annualRatePercent, maturityDate, durationYears, payoutFrequency: patch.payoutFrequency ?? c.payoutFrequency, rateType },
      rateChanges,
    );
    const termsChanged =
      !Money.of(terms.principal).eq(c.principal) ||
      !new FinanceDecimal(terms.annualRatePercent).equals(c.annualRatePercent) ||
      terms.maturityDate !== c.maturityDate ||
      terms.durationYears !== c.durationYears ||
      terms.payoutFrequency !== c.payoutFrequency ||
      typeChanged ||
      !sameRate(referenceRatePercent, c.referenceRatePercent) ||
      !sameRate(rateMarginPercent, c.rateMarginPercent) ||
      !sameRateChanges(rateChanges, existing);
    if (termsChanged && (await repo.countReceived(tx, id)) > 0) {
      throw new FinancialRuleError(
        'INVALID_STATE',
        'لا يمكن تغيير الأصل أو العائد أو نوع العائد أو المدة أو تاريخ الاستحقاق أو دورية صرف العائد بعد استلام عوائد؛ ألغِ العوائد المستلمة أولاً',
      );
    }
    const figures = certificateFigures(terms);
    const walletId = patch.walletId === undefined ? c.walletId : patch.walletId;
    if (walletId) await requireWalletForEdit(tx, walletId, figures.issueDate, walletId !== c.walletId);
    if (c.redeemedDate && c.redeemedDate < figures.issueDate) {
      throw new FinancialRuleError('INVALID_INPUT', 'تاريخ الاسترداد يسبق تاريخ الإصدار الجديد', { field: 'maturityDate' });
    }

    await repo.updateCertificate(tx, id, {
      certificateNumber: patch.certificateNumber,
      bankName: patch.bankName,
      principal: patch.principal,
      annualRatePercent,
      rateType,
      referenceRatePercent,
      rateMarginPercent,
      maturityDate: patch.maturityDate,
      durationYears: patch.durationYears,
      payoutFrequency: patch.payoutFrequency,
      startDate: figures.issueDate,
      walletId: patch.walletId,
      notes: patch.notes,
    });
    if (termsChanged) {
      await repo.replaceRateChanges(tx, id, rateChanges);
      await repo.replaceSchedule(tx, id, certificateReturnSchedule(terms));
    }
    return getCertificate(tx, id);
  });
}

// ---------------------------------------------------------------- rate changes

/**
 * Re-price the returns not yet received for a new set of rate changes.
 * Refused when a received return would change: its income is already booked.
 */
async function reprice(tx: Queryable, c: repo.CertificateRow, changes: readonly repo.RateChangeValues[]): Promise<void> {
  const schedule = certificateReturnSchedule(planTerms(c, changes));
  for (const r of await repo.listReturns(tx, c.id)) {
    const expected = schedule[r.sequence - 1]?.expectedAmount;
    if (expected === undefined || Money.of(expected).eq(r.amount)) continue;
    if (r.status === 'received') {
      throw new FinancialRuleError(
        'INVALID_STATE',
        `هذا التغيير يمس العائد ${r.sequence} المستلم بالفعل؛ اجعل تاريخ السريان بعد آخر عائد مستلم أو ألغِ استلامه أولاً`,
        { field: 'effectiveDate' },
      );
    }
    await repo.updateExpectedAmount(tx, r.id, expected);
  }
}

function assertRecordsRateChanges(c: repo.CertificateRow) {
  if (CERTIFICATE_RECORDED_RATE_TYPES.includes(c.rateType)) return;
  throw new FinancialRuleError(
    'INVALID_STATE',
    c.rateType === 'declining' ? 'نسب الشهادة ذات العائد المتناقص تُحدد من تعديل الشهادة' : 'الشهادة ذات العائد الثابت لا تقبل تغيير النسبة',
  );
}

/** Record a rate change of a variable or floating certificate; the returns not yet received follow it. */
export function addRateChange(db: Database, id: number, input: CertificateRateChangeCreate): Promise<CertificateDetail> {
  return db.transaction(async (tx) => {
    const c = await repo.getCertificate(tx, id, true);
    if (!c) throw new NotFoundError(NOT_FOUND);
    assertRecordsRateChanges(c);
    let change: repo.RateChangeValues;
    if (c.rateType === 'floating') {
      if (input.referenceRatePercent === undefined) throw new FinancialRuleError('INVALID_INPUT', 'أدخل السعر المرجعي الجديد', { field: 'referenceRatePercent' });
      change = { effectiveDate: input.effectiveDate, ratePercent: floatingRate(input.referenceRatePercent, c.rateMarginPercent!), referenceRatePercent: input.referenceRatePercent, notes: input.notes };
    } else {
      if (input.ratePercent === undefined) throw new FinancialRuleError('INVALID_INPUT', 'أدخل النسبة الجديدة', { field: 'ratePercent' });
      change = { effectiveDate: input.effectiveDate, ratePercent: input.ratePercent, notes: input.notes };
    }
    await reprice(tx, c, [...(await repo.listRateChanges(tx, id)), change]);
    await repo.insertRateChange(tx, id, change);
    return getCertificate(tx, id);
  });
}

/** Remove a recorded rate change; the returns not yet received are re-priced without it. */
export function removeRateChange(db: Database, id: number, changeId: number): Promise<CertificateDetail> {
  return db.transaction(async (tx) => {
    const c = await repo.getCertificate(tx, id, true);
    if (!c) throw new NotFoundError(NOT_FOUND);
    const existing = await repo.listRateChanges(tx, id);
    if (!existing.some((x) => x.id === changeId)) throw new NotFoundError('تغيير النسبة غير موجود');
    assertRecordsRateChanges(c);
    await reprice(tx, c, existing.filter((x) => x.id !== changeId));
    await repo.deleteRateChange(tx, id, changeId);
    return getCertificate(tx, id);
  });
}

export function deleteCertificate(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    if (!(await repo.getCertificate(tx, id, true))) throw new NotFoundError(NOT_FOUND);
    await repo.deleteCertificate(tx, id);
  });
}

/** Receive a return: creates income under "عائد شهادات" and links it, atomically. */
export function receiveReturn(db: Database, id: number, returnId: number, input: CertificateReturnReceive): Promise<CertificateDetail> {
  return db.transaction(async (tx) => {
    const c = await repo.getCertificate(tx, id, true);
    if (!c) throw new NotFoundError(NOT_FOUND);
    const r = await repo.getReturn(tx, id, returnId);
    if (!r) throw new NotFoundError('العائد غير موجود');
    if (r.status === 'received') throw new FinancialRuleError('INVALID_STATE', 'هذا العائد مسجل كمستلم بالفعل');
    if (input.receivedDate < c.startDate) {
      throw new FinancialRuleError('INVALID_INPUT', 'تاريخ الاستلام لا يمكن أن يسبق تاريخ إصدار الشهادة', { field: 'receivedDate' });
    }
    await requireWallet(tx, input.walletId, input.receivedDate);
    const { rows } = await tx.query<{ id: number }>('SELECT id FROM income_sources WHERE is_system AND name = $1', [CERTIFICATE_RETURNS_SOURCE_NAME]);
    if (!rows[0]) throw new FinancialRuleError('INVALID_STATE', `مصدر الدخل "${CERTIFICATE_RETURNS_SOURCE_NAME}" غير موجود`);

    const actual = input.actualAmount ?? r.amount;
    const income = await insertIncome(tx, {
      date: input.receivedDate,
      amount: actual,
      walletId: input.walletId,
      incomeSourceId: rows[0].id,
      description: `عائد شهادة ${c.certificateNumber} — العائد ${r.sequence}`,
      notes: input.notes,
    });
    await repo.markReceived(tx, returnId, { actualAmount: actual, receivedDate: input.receivedDate, incomeTransactionId: income.id, notes: input.notes });
    return getCertificate(tx, id);
  });
}

/** Undo a received return: removes its income and makes it expected again. */
export function unreceiveReturn(db: Database, id: number, returnId: number): Promise<CertificateDetail> {
  return db.transaction(async (tx) => {
    const r = await repo.getReturn(tx, id, returnId);
    if (!r) throw new NotFoundError('العائد غير موجود');
    if (r.status !== 'received') throw new FinancialRuleError('INVALID_STATE', 'هذا العائد لم يُستلم بعد');
    await repo.markExpected(tx, returnId);
    await tx.query('DELETE FROM income_transactions WHERE id = $1', [r.incomeTransactionId]);
    return getCertificate(tx, id);
  });
}

/** Principal back into a wallet (wallet ledger: certificate_redemption). */
export function redeemCertificate(db: Database, id: number, input: CertificateRedeem): Promise<CertificateDetail> {
  return db.transaction(async (tx) => {
    const c = await repo.getCertificate(tx, id, true);
    if (!c) throw new NotFoundError(NOT_FOUND);
    if (c.redeemedDate) throw new FinancialRuleError('INVALID_STATE', 'تم تسجيل استرداد الأصل بالفعل');
    if (input.date < c.startDate) {
      throw new FinancialRuleError('INVALID_INPUT', 'تاريخ الاسترداد لا يمكن أن يسبق تاريخ الإصدار', { field: 'date' });
    }
    await requireWallet(tx, input.walletId, input.date);
    await repo.updateCertificate(tx, id, { redeemedDate: input.date, redemptionWalletId: input.walletId });
    return getCertificate(tx, id);
  });
}

export function undoRedemption(db: Database, id: number): Promise<CertificateDetail> {
  return db.transaction(async (tx) => {
    const c = await repo.getCertificate(tx, id, true);
    if (!c) throw new NotFoundError(NOT_FOUND);
    await repo.updateCertificate(tx, id, { redeemedDate: null, redemptionWalletId: null });
    return getCertificate(tx, id);
  });
}
