/**
 * Zakat calculator and tracker — investment gold and bank certificates.
 *
 * Read-only towards every financial record: the gold held on a date comes
 * from the gold module's own sale allocation (allocateGoldSales over the
 * purchases and sales dated on or before it), certificates and their returns
 * from the certificates module's records, prices from the recorded daily gold
 * prices (on or before the date only). A preview writes nothing; saving
 * writes one immutable snapshot row; payments are tracking rows that never
 * move a wallet or create an expense (a payment may only point at an expense
 * the user already recorded, once).
 */
import {
  DEFAULT_ZAKAT_SETTINGS,
  NO_ZAKAT_EXTRA,
  ZAKAT_EXTRA_LABELS,
  type ZakatOtherItem,
  type ZakatOthersInput,
  assetCategoryLabel,
  buildMonthlyReport,
  periodOf,
  FinanceDecimal,
  FinancialRuleError,
  type GoldKarat,
  type GoldSaleRecord,
  type IsoDate,
  Money,
  ZAKAT_REFERENCES,
  ZAKAT_REFERENCES_CHECKED_ON,
  ZAKAT_RULE_FIELDS,
  type ZakatCalculationItem,
  type ZakatConfirmations,
  type ZakatInput,
  type ZakatManualPrice,
  type ZakatOverview,
  type ZakatPaymentItem,
  type ZakatResult,
  type ZakatSettings,
  allocateGoldSales,
  calculateZakat,
  today,
  type zakatPaymentCreateSchema,
  type zakatPaymentUpdateSchema,
  type zakatSettingsUpdateSchema,
} from '@pfm/shared';
import type { z } from 'zod';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import type { MarketData } from '../market-data/provider';
import { getDashboardOverview } from './dashboard.service';
import * as certificates from '../repositories/certificates.repo';
import * as gold from '../repositories/gold.repo';
import * as repo from '../repositories/zakat.repo';

const CALCULATION_NOT_FOUND = 'حساب الزكاة غير موجود';
const PAYMENT_NOT_FOUND = 'دفعة الزكاة غير موجودة';
const EARLIEST_DATE = '2000-01-01';

// ---------------------------------------------------------------- settings

const trimDecimal = (v: string) => new FinanceDecimal(v).toFixed();

function toSettings(row: repo.SettingsRow | null): ZakatSettings {
  if (!row) return DEFAULT_ZAKAT_SETTINGS;
  return {
    nisabGrams: new FinanceDecimal(row.nisabGrams).toFixed(3),
    nisabKarat: row.nisabKarat,
    ratePercent: trimDecimal(row.ratePercent),
    returnsTenthRatePercent: trimDecimal(row.returnsTenthRatePercent),
    certificateScenario: row.certificateScenario as ZakatSettings['certificateScenario'],
    priceSide: row.priceSide as ZakatSettings['priceSide'],
    nisabMode: row.nisabMode as ZakatSettings['nisabMode'],
    includeGold: row.includeGold,
    includeCertificates: row.includeCertificates,
    extra: { ...NO_ZAKAT_EXTRA, ...(row.extra ?? {}) },
    stalePriceDays: row.stalePriceDays,
    hawlStartDate: row.hawlStartDate,
    rulesReviewedAt: row.rulesReviewedAt,
    rulesReviewNote: row.rulesReviewNote,
    updatedAt: row.updatedAt,
  };
}

export async function getSettings(q: Queryable): Promise<ZakatSettings> {
  return toSettings(await repo.getSettings(q));
}

const sameValue = (a: unknown, b: unknown) =>
  typeof a === 'object' && typeof b === 'object'
    ? JSON.stringify(a) === JSON.stringify(b)
    : typeof a === 'string' && typeof b === 'string' && /^[\d.]+$/.test(a) && /^[\d.]+$/.test(b)
      ? new FinanceDecimal(a).equals(b)
      : a === b;

/**
 * Save settings. Changing a rule (nisab, rate, scenario, price side, nisab
 * mode, inclusions) withdraws an earlier review unless the same request
 * confirms the review again — a review applies to the settings it saw.
 */
export function updateSettings(db: Database, patch: z.infer<typeof zakatSettingsUpdateSchema>): Promise<ZakatSettings> {
  return db.transaction(async (tx) => {
    const row = await repo.getSettings(tx, true);
    const current = toSettings(row);
    if (patch.hawlStartDate && patch.hawlStartDate > today()) {
      throw new FinancialRuleError('INVALID_INPUT', 'تاريخ بداية الحول لا يمكن أن يكون في المستقبل', { field: 'hawlStartDate' });
    }
    const { rulesReviewed, ...fields } = patch;
    const next = { ...current, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) } as ZakatSettings;
    const rulesChanged = ZAKAT_RULE_FIELDS.some((k) => !sameValue(current[k], next[k]));
    let rulesReviewedAt = current.rulesReviewedAt;
    if (rulesReviewed === true) rulesReviewedAt = new Date().toISOString();
    else if (rulesReviewed === false || rulesChanged) rulesReviewedAt = null;
    const values = {
      nisabGrams: next.nisabGrams,
      nisabKarat: next.nisabKarat,
      ratePercent: next.ratePercent,
      returnsTenthRatePercent: next.returnsTenthRatePercent,
      certificateScenario: next.certificateScenario,
      priceSide: next.priceSide,
      nisabMode: next.nisabMode,
      includeGold: next.includeGold,
      includeCertificates: next.includeCertificates,
      extra: JSON.stringify(next.extra),
      stalePriceDays: next.stalePriceDays,
      hawlStartDate: next.hawlStartDate,
      rulesReviewedAt,
      rulesReviewNote: rulesReviewedAt ? next.rulesReviewNote : rulesReviewed === false ? null : next.rulesReviewNote,
    };
    if (row) await repo.updateSettings(tx, values);
    else await repo.insertSettings(tx, values);
    return toSettings(await repo.getSettings(tx));
  });
}

// ---------------------------------------------------------------- calculation

export interface CalculationRequest {
  date?: IsoDate;
  confirmations: ZakatConfirmations;
  nisabPrice: ZakatManualPrice | null;
}

function checkDate(date: IsoDate) {
  if (date > today()) throw new FinancialRuleError('INVALID_INPUT', 'تاريخ الحساب لا يمكن أن يكون في المستقبل', { field: 'date' });
  if (date < EARLIEST_DATE) throw new FinancialRuleError('INVALID_INPUT', `تاريخ الحساب يجب أن يكون في ${EARLIEST_DATE} أو بعده`, { field: 'date' });
}

/**
 * Everything else the account holds and owes, valued today (the same figures as net worth), each marked chosen or
 * not by the settings. Read-only.
 */
async function othersToday(q: Queryable, market: MarketData, settings: ZakatSettings, date: IsoDate): Promise<ZakatOthersInput> {
  const overview = await getDashboardOverview(q, periodOf(date), date, market);
  const m = buildMonthlyReport(overview).money;
  const { parts, excludedWallets, assetCategories } = settings.extra;
  const has = (p: (typeof parts)[number]) => parts.includes(p);
  const items: ZakatOtherItem[] = [];
  const add = (item: Omit<ZakatOtherItem, 'amount'> & { amount: string }) => {
    const amount = Money.of(item.amount);
    if (amount.isPositive()) items.push({ ...item, amount: amount.toString() });
  };
  for (const w of overview.wallets) {
    if (w.isCard) continue;
    add({ key: `wallets:${w.walletId}`, part: 'wallets', label: w.name, amount: w.balance, kind: 'asset', included: has('wallets') && !excludedWallets.includes(w.walletId) });
  }
  add({ key: 'stocks', part: 'stocks', label: ZAKAT_EXTRA_LABELS.stocks, amount: m.stocksValue, kind: 'asset', included: has('stocks') });
  add({ key: 'clouds', part: 'clouds', label: ZAKAT_EXTRA_LABELS.clouds, amount: m.cloudsValue, kind: 'asset', included: has('clouds') });
  add({ key: 'silver', part: 'silver', label: ZAKAT_EXTRA_LABELS.silver, amount: m.silverValue, kind: 'asset', included: has('silver') });
  add({ key: 'loans', part: 'loans', label: ZAKAT_EXTRA_LABELS.loans, amount: overview.kpis.outstandingLoans, kind: 'asset', included: has('loans') });
  add({ key: 'cardCredit', part: 'cardCredit', label: ZAKAT_EXTRA_LABELS.cardCredit, amount: overview.kpis.creditCardCredit, kind: 'asset', included: has('cardCredit') });
  for (const c of overview.assets.byCategory) {
    add({ key: `assets:${c.category}`, part: 'assets', label: assetCategoryLabel(c.category), amount: c.attributableValue, kind: 'asset', included: (assetCategories as string[]).includes(c.category) });
  }
  add({ key: 'debts', part: 'debts', label: ZAKAT_EXTRA_LABELS.debts, amount: overview.kpis.outstandingDebts, kind: 'deduction', included: has('debts') });
  add({ key: 'cardDebt', part: 'cardDebt', label: ZAKAT_EXTRA_LABELS.cardDebt, amount: overview.kpis.creditCardDebt, kind: 'deduction', included: has('cardDebt') });
  add({ key: 'assetInstallments', part: 'assetInstallments', label: ZAKAT_EXTRA_LABELS.assetInstallments, amount: overview.assets.installmentsRemaining ?? '0', kind: 'deduction', included: has('assetInstallments') });
  return { valuedOn: date, items };
}

/** Everything the engine needs, read as of `date` (read-only). */
async function engineInput(q: Queryable, market: MarketData, date: IsoDate, req: CalculationRequest): Promise<ZakatInput> {
  const [settings, purchases, sales, prices, certs, returns] = await Promise.all([
    getSettings(q),
    // Gold only: silver has its own nisab and is not part of this calculation.
    gold.listPurchases(q, 'gold'),
    gold.listSales(q, 'gold'),
    repo.pricesOnOrBefore(q, date),
    certificates.listCertificates(q),
    certificates.listReturns(q),
  ]);
  // The gold held on the date: the gold module's allocation over what was recorded by then.
  const piecesByDate = purchases.filter((p) => p.date <= date);
  const salesByDate = sales.filter((s) => s.date <= date);
  const allocation = allocateGoldSales(
    piecesByDate,
    salesByDate.map(
      (s): GoldSaleRecord => ({ id: s.id, date: s.date, karat: s.karat, weightGrams: s.weightGrams, sourcePurchaseId: s.sourcePurchaseId, netProceeds: s.purchasePrice, saleFees: s.saleFees }),
    ),
  );
  const unallocated = salesByDate.filter((s) => s.sourcePurchaseId === null);
  const returnsByCert = new Map<number, certificates.ReturnRow[]>();
  for (const r of returns) returnsByCert.set(r.certificateId, [...(returnsByCert.get(r.certificateId) ?? []), r]);
  return {
    date,
    settings,
    gold: piecesByDate.map((p) => ({ purchaseId: p.id, date: p.date, karat: p.karat as GoldKarat, remainingGrams: allocation.positions.get(p.id)!.remainingGrams, description: p.description })),
    prices,
    certificates: certs.map((c) => ({
      id: c.id,
      certificateNumber: c.certificateNumber,
      bankName: c.bankName,
      principal: c.principal,
      startDate: c.startDate,
      maturityDate: c.maturityDate,
      redeemedDate: c.redeemedDate,
      returns: (returnsByCert.get(c.id) ?? []).map((r) => ({ id: r.id, dueDate: r.dueDate, amount: r.amount, actualAmount: r.actualAmount, status: r.status, receivedDate: r.receivedDate })),
    })),
    confirmations: req.confirmations,
    nisabPrice: req.nisabPrice,
    unallocatedGoldSales: { count: unallocated.length, grams: unallocated.reduce((t, s) => t.plus(s.weightGrams), new FinanceDecimal(0)).toFixed(3) },
    // Only today's values are known for everything else.
    others: date === today() ? await othersToday(q, market, settings, date) : null,
  };
}

/** Compute without saving anything. */
export async function preview(q: Queryable, market: MarketData, req: CalculationRequest): Promise<ZakatResult> {
  const date = req.date ?? today();
  checkDate(date);
  return calculateZakat(await engineInput(q, market, date, req));
}

function toCalculationItem(row: repo.CalculationRow): Omit<ZakatCalculationItem, 'result'> {
  return {
    id: row.id,
    createdAt: row.createdAt,
    date: row.date,
    label: row.label,
    notes: row.notes,
    status: row.status,
    base: row.base,
    estimatedZakat: row.estimatedZakat,
    calculatedAmount: row.calculatedAmount,
    paid: row.paid,
    remaining: Money.of(row.estimatedZakat).minus(row.paid).toString(),
  };
}

export async function getCalculation(q: Queryable, id: number): Promise<ZakatCalculationItem> {
  const row = await repo.getCalculation(q, id);
  if (!row) throw new NotFoundError(CALCULATION_NOT_FOUND);
  return { ...toCalculationItem(row), result: row.result! };
}

/** Compute and keep the result as an immutable snapshot. */
export function saveCalculation(db: Database, market: MarketData, req: CalculationRequest & { label: string | null; notes: string | null }): Promise<ZakatCalculationItem> {
  return db.transaction(async (tx) => {
    const result = await preview(tx, market, req);
    const id = await repo.insertCalculation(tx, { date: result.date, label: req.label, notes: req.notes, result });
    return getCalculation(tx, id);
  });
}

export function deleteCalculation(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    if (!(await repo.calculationExists(tx, id))) throw new NotFoundError(CALCULATION_NOT_FOUND);
    const n = await repo.countPaymentsFor(tx, id);
    if (n > 0) throw new FinancialRuleError('LINKED_RECORD', `لا يمكن حذف هذا الحساب لأن ${n} دفعة مسجلة عليه؛ احذف الدفعات أو انقلها أولاً`);
    await repo.deleteCalculation(tx, id);
  });
}

// ---------------------------------------------------------------- payments

function toPaymentItem(r: repo.PaymentRow): ZakatPaymentItem {
  return {
    id: r.id,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    date: r.date,
    amount: r.amount,
    notes: r.notes,
    calculationId: r.calculationId,
    calculationDate: r.calculationDate,
    expenseTransactionId: r.expenseTransactionId,
    expense:
      r.expenseTransactionId !== null && r.expenseDate !== null
        ? { date: r.expenseDate, amount: r.expenseAmount!, description: r.expenseDescription, categoryName: r.expenseCategoryName! }
        : null,
  };
}

async function getPayment(q: Queryable, id: number): Promise<ZakatPaymentItem> {
  const r = await repo.getPayment(q, id);
  if (!r) throw new NotFoundError(PAYMENT_NOT_FOUND);
  return toPaymentItem(r);
}

/** References are checked inside the account (row-level security): another account's ids are simply not found. */
async function checkPaymentRefs(q: Queryable, v: { date?: IsoDate; calculationId?: number | null; expenseTransactionId?: number | null }, paymentId: number | null) {
  if (v.date && v.date > today()) throw new FinancialRuleError('INVALID_INPUT', 'تاريخ الدفع لا يمكن أن يكون في المستقبل', { field: 'date' });
  if (v.calculationId && !(await repo.calculationExists(q, v.calculationId))) {
    throw new FinancialRuleError('INVALID_REFERENCE', CALCULATION_NOT_FOUND, { field: 'calculationId' });
  }
  if (v.expenseTransactionId) {
    if (!(await repo.expenseExists(q, v.expenseTransactionId))) throw new FinancialRuleError('INVALID_REFERENCE', 'المصروف غير موجود', { field: 'expenseTransactionId' });
    if ((await repo.paymentForExpense(q, v.expenseTransactionId, paymentId)) !== null) {
      throw new FinancialRuleError('DUPLICATE', 'هذا المصروف مربوط بالفعل بدفعة زكاة أخرى — لا يُحتسب المبلغ مرتين', { field: 'expenseTransactionId' });
    }
  }
}

export function createPayment(db: Database, input: z.infer<typeof zakatPaymentCreateSchema>): Promise<ZakatPaymentItem> {
  return db.transaction(async (tx) => {
    await checkPaymentRefs(tx, input, null);
    const id = await repo.insertPayment(tx, input);
    return getPayment(tx, id);
  });
}

export function updatePayment(db: Database, id: number, patch: z.infer<typeof zakatPaymentUpdateSchema>): Promise<ZakatPaymentItem> {
  return db.transaction(async (tx) => {
    if (!(await repo.getPayment(tx, id, true))) throw new NotFoundError(PAYMENT_NOT_FOUND);
    await checkPaymentRefs(tx, patch, id);
    await repo.updatePayment(tx, id, patch);
    return getPayment(tx, id);
  });
}

/** Removes the tracking row only; a linked expense is left exactly as it is. */
export function deletePayment(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    if (!(await repo.deletePayment(tx, id))) throw new NotFoundError(PAYMENT_NOT_FOUND);
  });
}

// ---------------------------------------------------------------- overview

export async function getOverview(q: Queryable): Promise<ZakatOverview> {
  const [settings, calcs, payments] = await Promise.all([getSettings(q), repo.listCalculations(q), repo.listPayments(q)]);
  const calculations = calcs.map(toCalculationItem);
  const latest = calculations[0] ?? null;
  return {
    settings,
    references: ZAKAT_REFERENCES,
    referencesCheckedOn: ZAKAT_REFERENCES_CHECKED_ON,
    calculations,
    payments: payments.map(toPaymentItem),
    totals: {
      paid: Money.sum(payments.map((p) => p.amount)).toString(),
      unlinkedPaid: Money.sum(payments.filter((p) => p.calculationId === null).map((p) => p.amount)).toString(),
      latest: latest ? { calculationId: latest.id, date: latest.date, estimatedZakat: latest.estimatedZakat, paid: latest.paid, remaining: latest.remaining } : null,
    },
  };
}
