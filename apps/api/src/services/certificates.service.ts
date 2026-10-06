/**
 * Bank certificates. The principal is an asset (an optional funding wallet
 * pays it; redemption returns it to a wallet). Returns follow the schedule of
 * the certificate's payout frequency (monthly … at maturity); a return becomes income under "عائد شهادات" only when it is
 * actually received — the income and the return record change together.
 * All figures, status and days remaining come from engine/certificate.ts,
 * with "today" in the application timezone.
 */
import {
  CERTIFICATE_RETURNS_SOURCE_NAME,
  type CertificateCreate,
  type CertificateDetail,
  type CertificateListItem,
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

function toItem(c: repo.CertificateRow, returns: repo.ReturnRow[], todayDate: IsoDate): CertificateListItem {
  const figures = certificateFigures(c);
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
  };
}

// ---------------------------------------------------------------- read

export async function getOverview(q: Queryable, todayDate: IsoDate = today()): Promise<CertificatesOverview> {
  const [certs, returns] = await Promise.all([repo.listCertificates(q), repo.listReturns(q)]);
  const byCert = new Map<number, repo.ReturnRow[]>();
  for (const r of returns) byCert.set(r.certificateId, [...(byCert.get(r.certificateId) ?? []), r]);
  const certificates = certs.map((c) => toItem(c, byCert.get(c.id) ?? [], todayDate));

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
  const returns = await repo.listReturns(q, id);
  return { ...toItem(c, returns, todayDate), returns: returns.map(toReturnItem) };
}

// ---------------------------------------------------------------- write

async function assertNumberAvailable(q: Queryable, number: string, excludeId?: number) {
  if (await repo.findByNumber(q, number, excludeId)) {
    throw new FinancialRuleError('DUPLICATE', `يوجد شهادة أخرى بنفس الرقم: ${number}`, { field: 'certificateNumber' });
  }
}

export function createCertificate(db: Database, input: CertificateCreate): Promise<CertificateDetail> {
  return db.transaction(async (tx) => {
    await assertNumberAvailable(tx, input.certificateNumber);
    const figures = certificateFigures(input);
    if (input.walletId) await requireWallet(tx, input.walletId, figures.issueDate);
    const id = await repo.insertCertificate(tx, {
      certificate_number: input.certificateNumber,
      bank_name: input.bankName,
      principal: input.principal,
      annual_rate_percent: input.annualRatePercent,
      maturity_date: input.maturityDate,
      duration_years: input.durationYears,
      payout_frequency: input.payoutFrequency,
      start_date: figures.issueDate,
      wallet_id: input.walletId,
      notes: input.notes,
    });
    await repo.replaceSchedule(tx, id, certificateReturnSchedule(input));
    return getCertificate(tx, id);
  });
}

export function updateCertificate(db: Database, id: number, patch: CertificateUpdate): Promise<CertificateDetail> {
  return db.transaction(async (tx) => {
    const c = await repo.getCertificate(tx, id, true);
    if (!c) throw new NotFoundError(NOT_FOUND);
    if (patch.certificateNumber) await assertNumberAvailable(tx, patch.certificateNumber, id);

    const terms = {
      principal: patch.principal ?? c.principal,
      annualRatePercent: patch.annualRatePercent ?? c.annualRatePercent,
      maturityDate: patch.maturityDate ?? c.maturityDate,
      durationYears: patch.durationYears ?? c.durationYears,
      payoutFrequency: patch.payoutFrequency ?? c.payoutFrequency,
    };
    const termsChanged =
      !Money.of(terms.principal).eq(c.principal) ||
      !new FinanceDecimal(terms.annualRatePercent).equals(c.annualRatePercent) ||
      terms.maturityDate !== c.maturityDate ||
      terms.durationYears !== c.durationYears ||
      terms.payoutFrequency !== c.payoutFrequency;
    if (termsChanged && (await repo.countReceived(tx, id)) > 0) {
      throw new FinancialRuleError(
        'INVALID_STATE',
        'لا يمكن تغيير الأصل أو العائد أو المدة أو تاريخ الاستحقاق أو دورية صرف العائد بعد استلام عوائد؛ ألغِ العوائد المستلمة أولاً',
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
      annualRatePercent: patch.annualRatePercent,
      maturityDate: patch.maturityDate,
      durationYears: patch.durationYears,
      payoutFrequency: patch.payoutFrequency,
      startDate: figures.issueDate,
      walletId: patch.walletId,
      notes: patch.notes,
    });
    if (termsChanged) await repo.replaceSchedule(tx, id, certificateReturnSchedule(terms));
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
