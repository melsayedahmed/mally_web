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
 *
 * Destinations: a certificate may name the wallet its interest is received in
 * (return_wallet_id) and the wallet the principal comes back to at maturity
 * (maturity_wallet_id). Each return not yet received carries its planned
 * destination; changing the interest wallet moves the returns due on or after
 * an effective date (today by default) — earlier unreceived ones keep theirs,
 * and received returns and their income are never touched. Nothing is
 * credited until the user confirms receipt.
 */
import {
  CERTIFICATE_RECORDED_RATE_TYPES,
  CERTIFICATE_RETURNS_SOURCE_NAME,
  type CertificateCreate,
  type CertificateReceiptMethod,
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
  certificateReturnOutstanding,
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
import { assertCardAcceptsSpending, assertNotOnClosedStatement } from './credit-card-guards';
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
  const outstanding = returns.filter((r) => certificateReturnOutstanding(r, c.redeemedDate));
  const next = outstanding[0];
  return {
    ...c,
    ...figures,
    daysRemaining: days,
    status: certificateStatus(days, c.redeemedDate !== null),
    returnsCount: returns.length,
    receivedCount: received.length,
    receivedTotal: Money.sum(received.map((r) => r.actualAmount!)).toString(),
    outstandingCount: outstanding.length,
    outstandingTotal: Money.sum(outstanding.map((r) => r.amount)).toString(),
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
  const redeemedOn = new Map(certs.map((c) => [c.id, c.redeemedDate]));
  // Only the returns still owed: a redeemed certificate's returns due after its redemption date never come.
  const pending = returns
    .filter((r) => certificateReturnOutstanding(r, redeemedOn.get(r.certificateId) ?? null))
    .map((r) => ({
      certificateId: r.certificateId,
      certificateNumber: numberOf.get(r.certificateId)!,
      returnId: r.id,
      sequence: r.sequence,
      dueDate: r.dueDate,
      expectedAmount: r.amount,
      destinationWalletId: r.destinationWalletId,
      destinationWalletName: r.destinationWalletName,
      overdue: r.dueDate < todayDate,
    }))
    .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : a.returnId - b.returnId));

  return {
    certificates,
    summary: summarizeCertificates(certificates.map((c) => ({ ...c, redeemed: c.redeemedDate !== null, outstandingReturns: c.outstandingTotal }))),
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
    // A retry of a submission already recorded returns that certificate as it is.
    if (input.requestId) {
      const { rows } = await tx.query<{ id: number }>('SELECT id FROM bank_certificates WHERE request_id = $1', [input.requestId]);
      if (rows[0]) return getCertificate(tx, rows[0].id);
    }
    await assertNumberAvailable(tx, input.certificateNumber);
    const rateChanges = input.rateType === 'declining' ? decliningRateChanges(input.maturityDate, input.durationYears, input.decliningRates) : [];
    const terms = planTerms(input, rateChanges);
    const figures = certificateFigures(terms);
    if (input.walletId) {
      await requireWallet(tx, input.walletId, figures.issueDate);
      // A certificate bought with a card follows the card's pause and limit rules.
      await assertCardAcceptsSpending(tx, input.walletId, input.principal);
    }
    if (input.returnWalletId) await requireWallet(tx, input.returnWalletId, undefined, 'محفظة استلام العائد');
    if (input.maturityWalletId) await requireWallet(tx, input.maturityWalletId, undefined, 'محفظة استلام الأصل');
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
      return_wallet_id: input.returnWalletId,
      maturity_wallet_id: input.maturityWalletId,
      notes: input.notes,
      request_id: input.requestId,
    });
    await repo.replaceRateChanges(tx, id, rateChanges);
    await repo.replaceSchedule(tx, id, certificateReturnSchedule(terms), input.returnWalletId);
    return getCertificate(tx, id);
  });
}

export function updateCertificate(db: Database, id: number, patch: CertificateUpdate): Promise<CertificateDetail> {
  return db.transaction(async (tx) => {
    const c = await repo.getCertificate(tx, id, true);
    if (!c) throw new NotFoundError(NOT_FOUND);
    if (patch.certificateNumber) await assertNumberAvailable(tx, patch.certificateNumber, id);
    // Bought with a card: amount, wallet and purchase date (from maturity and duration) are fixed once a closed statement billed it.
    if (
      (patch.principal !== undefined && !Money.of(patch.principal).eq(c.principal)) ||
      (patch.walletId !== undefined && patch.walletId !== c.walletId) ||
      (patch.maturityDate !== undefined && patch.maturityDate !== c.maturityDate) ||
      (patch.durationYears !== undefined && patch.durationYears !== c.durationYears)
    ) {
      await assertNotOnClosedStatement(tx, 'certificate_purchase', id);
    }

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
    const returnWalletId = patch.returnWalletId === undefined ? c.returnWalletId : patch.returnWalletId;
    const maturityWalletId = patch.maturityWalletId === undefined ? c.maturityWalletId : patch.maturityWalletId;
    if (returnWalletId && returnWalletId !== c.returnWalletId) await requireWallet(tx, returnWalletId, undefined, 'محفظة استلام العائد');
    if (maturityWalletId && maturityWalletId !== c.maturityWalletId) await requireWallet(tx, maturityWalletId, undefined, 'محفظة استلام الأصل');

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
      returnWalletId: patch.returnWalletId,
      maturityWalletId: patch.maturityWalletId,
      notes: patch.notes,
    });
    if (termsChanged) {
      await repo.replaceRateChanges(tx, id, rateChanges);
      await repo.replaceSchedule(tx, id, certificateReturnSchedule(terms), returnWalletId);
    } else if (returnWalletId !== c.returnWalletId) {
      await repo.setReturnDestination(tx, id, returnWalletId, patch.destinationEffectiveDate ?? today());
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
    await assertNotOnClosedStatement(tx, 'certificate_purchase', id);
    await repo.deleteCertificate(tx, id);
  });
}

async function certificateReturnsSource(tx: Queryable): Promise<number> {
  const { rows } = await tx.query<{ id: number }>('SELECT id FROM income_sources WHERE is_system AND name = $1', [CERTIFICATE_RETURNS_SOURCE_NAME]);
  if (!rows[0]) throw new FinancialRuleError('INVALID_STATE', `مصدر الدخل "${CERTIFICATE_RETURNS_SOURCE_NAME}" غير موجود`);
  return rows[0].id;
}

/**
 * Record one return as received, by the method chosen for it:
 * - 'wallet': income under "عائد شهادات" in the chosen wallet (else the
 *   return's planned destination, else the certificate's), linked to it;
 * - 'no_wallet': the receipt (date, amount) only — no income, no wallet moves.
 * The return row is locked, so it can't be received twice.
 */
async function recordReturn(
  tx: Queryable,
  c: repo.CertificateRow,
  r: repo.ReturnRow,
  input: { receiptMethod?: CertificateReceiptMethod; receivedDate: IsoDate; walletId?: number; actualAmount?: string; notes?: string | null },
): Promise<void> {
  if (r.status === 'received') throw new FinancialRuleError('INVALID_STATE', 'هذا العائد مسجل كمستلم بالفعل');
  if (input.receivedDate < c.startDate) {
    throw new FinancialRuleError('INVALID_INPUT', 'تاريخ الاستلام لا يمكن أن يسبق تاريخ إصدار الشهادة', { field: 'receivedDate' });
  }
  const actual = input.actualAmount ?? r.amount;
  if (input.receiptMethod === 'no_wallet') {
    if (input.walletId !== undefined) throw new FinancialRuleError('INVALID_INPUT', 'الاستلام بدون محفظة لا يضيف المبلغ لأي محفظة', { field: 'walletId' });
    await repo.markReceived(tx, r.id, { actualAmount: actual, receivedDate: input.receivedDate, incomeTransactionId: null, notes: input.notes ?? null });
    return;
  }
  const walletId = input.walletId ?? r.destinationWalletId ?? c.returnWalletId;
  if (!walletId) throw new FinancialRuleError('INVALID_INPUT', 'اختر المحفظة التي استلمت فيها العائد', { field: 'walletId' });
  await requireWallet(tx, walletId, input.receivedDate);
  const income = await insertIncome(tx, {
    date: input.receivedDate,
    amount: actual,
    walletId,
    incomeSourceId: await certificateReturnsSource(tx),
    description: `عائد شهادة ${c.certificateNumber} — العائد ${r.sequence}`,
    notes: input.notes ?? null,
  });
  await repo.markReceived(tx, r.id, { actualAmount: actual, receivedDate: input.receivedDate, incomeTransactionId: income.id, notes: input.notes ?? null });
}

/** Receive a return: creates income under "عائد شهادات" and links it, atomically. */
export function receiveReturn(db: Database, id: number, returnId: number, input: CertificateReturnReceive): Promise<CertificateDetail> {
  return db.transaction(async (tx) => {
    const c = await repo.getCertificate(tx, id, true);
    if (!c) throw new NotFoundError(NOT_FOUND);
    const r = await repo.getReturn(tx, id, returnId);
    if (!r) throw new NotFoundError('العائد غير موجود');
    await recordReturn(tx, c, r, input);
    return getCertificate(tx, id);
  });
}

/** Undo a received return: removes its income (if it was received into a wallet) and makes it expected again. */
export function unreceiveReturn(db: Database, id: number, returnId: number): Promise<CertificateDetail> {
  return db.transaction(async (tx) => {
    const r = await repo.getReturn(tx, id, returnId);
    if (!r) throw new NotFoundError('العائد غير موجود');
    if (r.status !== 'received') throw new FinancialRuleError('INVALID_STATE', 'هذا العائد لم يُستلم بعد');
    await repo.markExpected(tx, returnId);
    // A no-wallet receipt has no income: nothing else to undo.
    if (r.incomeTransactionId !== null) await tx.query('DELETE FROM income_transactions WHERE id = $1', [r.incomeTransactionId]);
    return getCertificate(tx, id);
  });
}

/**
 * Maturity payout: the principal back into a wallet (wallet ledger:
 * certificate_redemption — an asset coming back, never income), optionally
 * with the final scheduled return (received like any return, so it is never
 * counted twice) and other proceeds (income), all in one transaction.
 */
export function redeemCertificate(db: Database, id: number, input: CertificateRedeem): Promise<CertificateDetail> {
  return db.transaction(async (tx) => {
    const c = await repo.getCertificate(tx, id, true);
    if (!c) throw new NotFoundError(NOT_FOUND);
    if (c.redeemedDate) throw new FinancialRuleError('INVALID_STATE', 'تم تسجيل استرداد الأصل بالفعل');
    if (input.date < c.startDate) {
      throw new FinancialRuleError('INVALID_INPUT', 'تاريخ الاسترداد لا يمكن أن يسبق تاريخ الإصدار', { field: 'date' });
    }
    const walletId = input.walletId ?? c.maturityWalletId;
    if (!walletId) throw new FinancialRuleError('INVALID_INPUT', 'اختر المحفظة التي استلمت فيها أصل الشهادة', { field: 'walletId' });
    await requireWallet(tx, walletId, input.date);

    if (input.finalReturn) {
      const returns = await repo.listReturns(tx, id);
      const last = returns.at(-1);
      if (!last) throw new NotFoundError('العائد غير موجود');
      if (last.status === 'received') {
        throw new FinancialRuleError('INVALID_STATE', 'العائد الأخير مسجل كمستلم بالفعل — لا يُسجل مرة أخرى مع الأصل', { field: 'finalReturn' });
      }
      await recordReturn(tx, c, (await repo.getReturn(tx, id, last.id))!, { receivedDate: input.date, ...input.finalReturn });
    }

    let maturityIncomeTransactionId: number | undefined;
    if (input.otherProceeds) {
      const income = await insertIncome(tx, {
        date: input.date,
        amount: input.otherProceeds,
        walletId,
        incomeSourceId: await certificateReturnsSource(tx),
        description: `متحصلات أخرى عند استحقاق شهادة ${c.certificateNumber}`,
        notes: null,
      });
      maturityIncomeTransactionId = income.id;
    }
    await repo.updateCertificate(tx, id, { redeemedDate: input.date, redemptionWalletId: walletId, maturityIncomeTransactionId });
    return getCertificate(tx, id);
  });
}

/** Undo the principal's redemption and remove any other proceeds recorded with it (a final return stays received; undo it on its own). */
export function undoRedemption(db: Database, id: number): Promise<CertificateDetail> {
  return db.transaction(async (tx) => {
    const c = await repo.getCertificate(tx, id, true);
    if (!c) throw new NotFoundError(NOT_FOUND);
    await repo.updateCertificate(tx, id, { redeemedDate: null, redemptionWalletId: null, maturityIncomeTransactionId: null });
    if (c.maturityIncomeTransactionId) await tx.query('DELETE FROM income_transactions WHERE id = $1', [c.maturityIncomeTransactionId]);
    return getCertificate(tx, id);
  });
}
