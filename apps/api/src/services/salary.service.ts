/**
 * Salary planner ("تخطيط يوم القبض"): the user's salary schedule and
 * deductions, and for every expected payment what is planned against it
 * and what actually happened.
 *
 * The plan itself is computed on every read (packages/shared/src/salary),
 * from data the app already has — Income Planning, recurring transactions
 * and their occurrence records, association installments — plus the
 * planner's own settings. Reading it never writes anything, so it is always
 * safe to recompute.
 *
 * Actual events go through the existing flows, inside one transaction:
 * - salary received → an income (income service), or an income already
 *   recorded linked to the payment. A payment already received isn't
 *   received again (unless the user adds a further part), and one income
 *   can belong to only one payment (unique), so salary is never counted
 *   twice.
 * - deduction paid → an expense, a transfer (with its usual fee rule) or a
 *   debt repayment (settlement service), or just "set aside" when the
 *   deduction records nothing. One payment per deduction and due date
 *   (unique). Deleting the transaction (anywhere in the app) makes it
 *   unpaid again.
 * - a deduction linked to a recurring transaction is paid by that recurring
 *   transaction (its own occurrence), never by the planner.
 */
import {
  DEFAULT_SALARY_SCHEDULE,
  FinancialRuleError,
  type IsoDate,
  Money,
  type MoneyString,
  type OccurrenceStatus,
  type PaydaySummary,
  type Period,
  type RecurringFrequency,
  type RecurringStatus,
  SALARY_LIMITS,
  SALARY_MAX_POSTPONE_DAYS,
  type SalaryAssociationInstallment,
  type SalaryDebtDue,
  type SalaryPostponement,
  type SalaryDeductionInput,
  type SalaryDeductionItem,
  type SalaryDeductionPay,
  type SalaryDeductionRule,
  type SalaryIncomeCandidate,
  type SalaryPaymentAdjust,
  type SalaryPaymentPlan,
  type SalaryPlanResponse,
  type SalaryReceive,
  type SalaryRecurringItem,
  type SalarySchedule,
  type SalaryScheduleInput,
  type SalaryScheduleView,
  addDays,
  buildSalaryPlan,
  daysBetween,
  daysInMonth,
  formatIsoDate,
  frequencyLabel,
  periodOf,
  recurringOccurrencesBetween,
  salaryMonthTotals,
  salaryPlanWindow,
  salaryScheduleLabel,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { getMonthlyObligations } from './associations.service';
import { allCardDues } from './credit-card.service';
import { createExpense, deleteExpense } from './expense.service';
import { requireCategory, requireIncomeSource, requireWallet } from './guards';
import { createIncome, getIncome } from './income.service';
import { addRepayment, deleteRepayment } from './settlement.service';
import { createTransfer, deleteTransfer } from './transfer.service';

// ---------------------------------------------------------------- schedule

interface ScheduleRow {
  frequency: SalarySchedule['frequency'];
  anchor_date: string;
  slots: SalarySchedule['slots'];
  amount_source: SalarySchedule['amountSource'];
  weekend_rule: SalarySchedule['weekendRule'];
  weekend_days: number[];
  association_timing: SalarySchedule['associationTiming'];
  income_source_id: number | null;
  income_source_name: string | null;
  wallet_id: number | null;
  wallet_name: string | null;
  updated_at: Date;
}

export async function getSchedule(q: Queryable): Promise<SalaryScheduleView> {
  const { rows } = await q.query<ScheduleRow>(
    `SELECT s.frequency, s.anchor_date::text AS anchor_date, s.slots, s.amount_source, s.weekend_rule, s.weekend_days, s.association_timing,
            s.income_source_id, src.name AS income_source_name, s.wallet_id, w.name AS wallet_name, s.updated_at
       FROM salary_schedules s
       LEFT JOIN income_sources src ON src.id = s.income_source_id AND src.user_id = s.user_id
       LEFT JOIN wallets w ON w.id = s.wallet_id AND w.user_id = s.user_id`,
  );
  const r = rows[0];
  if (!r) {
    return { ...DEFAULT_SALARY_SCHEDULE, isDefault: true, label: salaryScheduleLabel(DEFAULT_SALARY_SCHEDULE), incomeSourceId: null, incomeSourceName: null, walletId: null, walletName: null, updatedAt: null };
  }
  const schedule: SalarySchedule = {
    frequency: r.frequency,
    anchorDate: r.anchor_date,
    slots: r.slots.map((s) => ({ day: s.day ?? null, amount: s.amount === null || s.amount === undefined ? null : Money.of(s.amount).toString() })),
    amountSource: r.amount_source,
    weekendRule: r.weekend_rule,
    weekendDays: r.weekend_days,
    associationTiming: r.association_timing,
  };
  return {
    ...schedule,
    isDefault: false,
    label: salaryScheduleLabel(schedule),
    incomeSourceId: r.income_source_id,
    incomeSourceName: r.income_source_name,
    walletId: r.wallet_id,
    walletName: r.wallet_name,
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

/** Save the schedule. Receipts, payments and every recorded transaction stay exactly as they are. */
export function saveSchedule(db: Database, input: SalaryScheduleInput): Promise<SalaryScheduleView> {
  return db.transaction(async (tx) => {
    if (input.incomeSourceId !== null) await requireIncomeSource(tx, input.incomeSourceId);
    if (input.walletId !== null) await requireWallet(tx, input.walletId);
    await tx.query(
      `INSERT INTO salary_schedules (frequency, anchor_date, slots, amount_source, weekend_rule, weekend_days, association_timing, income_source_id, wallet_id)
       VALUES ($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7, $8, $9)
       ON CONFLICT (user_id) DO UPDATE
         SET frequency = EXCLUDED.frequency, anchor_date = EXCLUDED.anchor_date, slots = EXCLUDED.slots, amount_source = EXCLUDED.amount_source,
             weekend_rule = EXCLUDED.weekend_rule, weekend_days = EXCLUDED.weekend_days, association_timing = EXCLUDED.association_timing,
             income_source_id = EXCLUDED.income_source_id, wallet_id = EXCLUDED.wallet_id`,
      [
        input.frequency,
        input.anchorDate,
        JSON.stringify(input.slots),
        input.amountSource,
        input.weekendRule,
        JSON.stringify(input.weekendDays),
        input.associationTiming,
        input.incomeSourceId,
        input.walletId,
      ],
    );
    return getSchedule(tx);
  });
}

// ---------------------------------------------------------------- deductions

interface DeductionRow {
  id: number;
  name: string;
  kind: SalaryDeductionItem['kind'];
  amount: string | null;
  percent: string | null;
  timing: SalaryDeductionItem['timing'];
  day_of_month: number | null;
  interval_months: number;
  start_date: string;
  end_date: string | null;
  is_active: boolean;
  action: SalaryDeductionItem['action'];
  wallet_id: number | null;
  wallet_name: string | null;
  category_id: number | null;
  category_name: string | null;
  to_wallet_id: number | null;
  to_wallet_name: string | null;
  debt_id: number | null;
  debt_name: string | null;
  recurring_id: number | null;
  recurring_name: string | null;
  recurring_amount: string | null;
  notes: string | null;
  paid_count: number;
  created_at: Date;
  updated_at: Date;
}

const DEDUCTION_SELECT = `
  SELECT d.id, d.name, d.kind, d.amount, rtrim(rtrim(d.percent::text, '0'), '.') AS percent, d.timing, d.day_of_month, d.interval_months,
         d.start_date::text AS start_date, d.end_date::text AS end_date, d.is_active, d.action,
         d.wallet_id, w.name AS wallet_name, d.category_id, c.name AS category_name, d.to_wallet_id, tw.name AS to_wallet_name,
         d.debt_id, db.lender_name AS debt_name, d.recurring_id, r.name AS recurring_name, r.amount AS recurring_amount, d.notes,
         (SELECT count(*)::int FROM salary_deduction_payments p WHERE p.deduction_id = d.id) AS paid_count,
         d.created_at, d.updated_at
    FROM salary_deductions d
    LEFT JOIN wallets w ON w.id = d.wallet_id AND w.user_id = d.user_id
    LEFT JOIN wallets tw ON tw.id = d.to_wallet_id AND tw.user_id = d.user_id
    LEFT JOIN expense_categories c ON c.id = d.category_id AND c.user_id = d.user_id
    LEFT JOIN debts db ON db.id = d.debt_id AND db.user_id = d.user_id
    LEFT JOIN recurring_transactions r ON r.id = d.recurring_id AND r.user_id = d.user_id`;

const toDeduction = (r: DeductionRow): SalaryDeductionItem => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  amount: r.amount,
  percent: r.percent,
  timing: r.timing,
  dayOfMonth: r.day_of_month,
  intervalMonths: r.interval_months,
  startDate: r.start_date,
  endDate: r.end_date,
  active: r.is_active,
  action: r.action,
  walletId: r.wallet_id,
  walletName: r.wallet_name,
  categoryId: r.category_id,
  categoryName: r.category_name,
  toWalletId: r.to_wallet_id,
  toWalletName: r.to_wallet_name,
  debtId: r.debt_id,
  debtName: r.debt_name,
  recurringId: r.recurring_id,
  recurringName: r.recurring_name,
  recurringAmount: r.recurring_amount,
  notes: r.notes,
  paidCount: r.paid_count,
  createdAt: new Date(r.created_at).toISOString(),
  updatedAt: new Date(r.updated_at).toISOString(),
});

const deductionNotFound = () => new NotFoundError('الخصم غير موجود');

export async function listDeductions(q: Queryable): Promise<SalaryDeductionItem[]> {
  const { rows } = await q.query<DeductionRow>(`${DEDUCTION_SELECT} ORDER BY d.is_active DESC, d.created_at, d.id`);
  return rows.map(toDeduction);
}

export async function getDeduction(q: Queryable, id: number, lock = false): Promise<SalaryDeductionItem> {
  const { rows } = await q.query<DeductionRow>(`${DEDUCTION_SELECT} WHERE d.id = $1${lock ? ' FOR UPDATE OF d' : ''}`, [id]);
  if (!rows[0]) throw deductionNotFound();
  return toDeduction(rows[0]);
}

/** References a deduction points at must be the user's own and usable (only re-checked when they change). */
async function requireDeductionRefs(q: Queryable, input: SalaryDeductionInput, existing?: SalaryDeductionItem): Promise<void> {
  const changed = <K extends keyof SalaryDeductionInput & keyof SalaryDeductionItem>(k: K) => input[k] !== null && input[k] !== existing?.[k];
  if (changed('walletId')) await requireWallet(q, input.walletId!, undefined, 'المحفظة');
  if (changed('toWalletId')) await requireWallet(q, input.toWalletId!, undefined, 'المحفظة المحوَّل إليها');
  if (changed('categoryId')) await requireCategory(q, input.categoryId!);
  if (changed('debtId')) {
    const { rows } = await q.query<{ status: string }>('SELECT status FROM debts WHERE id = $1', [input.debtId]);
    if (!rows[0]) throw new FinancialRuleError('INVALID_REFERENCE', 'الدين المحدد غير موجود', { field: 'debtId' });
    if (rows[0].status === 'settled') throw new FinancialRuleError('INVALID_INPUT', 'هذا الدين مسدد بالكامل', { field: 'debtId' });
  }
  if (changed('recurringId')) {
    const { rows } = await q.query<{ kind: string }>('SELECT kind FROM recurring_transactions WHERE id = $1', [input.recurringId]);
    if (!rows[0]) throw new FinancialRuleError('INVALID_REFERENCE', 'المعاملة المتكررة غير موجودة', { field: 'recurringId' });
    if (rows[0].kind === 'income') throw new FinancialRuleError('INVALID_INPUT', 'اربط الخصم بمصروف أو تحويل متكرر', { field: 'recurringId' });
    const taken = await q.query<{ name: string }>('SELECT name FROM salary_deductions WHERE recurring_id = $1 AND id IS DISTINCT FROM $2', [input.recurringId, existing?.id ?? null]);
    if (taken.rows[0]) {
      throw new FinancialRuleError('DUPLICATE', `هذه المعاملة المتكررة مرتبطة بالفعل بخصم «${taken.rows[0].name}»`, { field: 'recurringId' });
    }
  }
}

const deductionValues = (d: SalaryDeductionInput) => [
  d.name,
  d.kind,
  d.amount,
  d.percent,
  d.timing,
  d.dayOfMonth,
  d.intervalMonths,
  d.startDate,
  d.endDate,
  d.active,
  d.action,
  d.walletId,
  d.categoryId,
  d.toWalletId,
  d.debtId,
  d.recurringId,
  d.notes,
];

export function createDeduction(db: Database, input: SalaryDeductionInput): Promise<SalaryDeductionItem> {
  return db.transaction(async (tx) => {
    const { rows: count } = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM salary_deductions');
    if (count[0]!.n >= SALARY_LIMITS.maxDeductions) {
      throw new FinancialRuleError('INVALID_STATE', `وصلت للحد الأقصى (${SALARY_LIMITS.maxDeductions} خصماً)`);
    }
    await requireDeductionRefs(tx, input);
    const { rows } = await tx.query<{ id: number }>(
      `INSERT INTO salary_deductions (name, kind, amount, percent, timing, day_of_month, interval_months, start_date, end_date, is_active,
                                      action, wallet_id, category_id, to_wallet_id, debt_id, recurring_id, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING id`,
      deductionValues(input),
    );
    return getDeduction(tx, rows[0]!.id);
  });
}

/** Edit a deduction. Payments already recorded (and their transactions) are left as they were. */
export function updateDeduction(db: Database, id: number, input: SalaryDeductionInput): Promise<SalaryDeductionItem> {
  return db.transaction(async (tx) => {
    const existing = await getDeduction(tx, id, true);
    await requireDeductionRefs(tx, input, existing);
    await tx.query(
      `UPDATE salary_deductions
          SET name = $1, kind = $2, amount = $3, percent = $4, timing = $5, day_of_month = $6, interval_months = $7, start_date = $8, end_date = $9,
              is_active = $10, action = $11, wallet_id = $12, category_id = $13, to_wallet_id = $14, debt_id = $15, recurring_id = $16, notes = $17
        WHERE id = $18`,
      [...deductionValues(input), id],
    );
    return getDeduction(tx, id);
  });
}

export async function setDeductionActive(db: Database, id: number, active: boolean): Promise<SalaryDeductionItem> {
  const { rows } = await db.query<{ id: number }>('UPDATE salary_deductions SET is_active = $2 WHERE id = $1 RETURNING id', [id, active]);
  if (!rows[0]) throw deductionNotFound();
  return getDeduction(db, id);
}

/** Delete a deduction. Expenses, transfers and repayments recorded for it stay (they are ordinary records). */
export async function deleteDeduction(db: Database, id: number): Promise<void> {
  const { rows } = await db.query<{ id: number }>('DELETE FROM salary_deductions WHERE id = $1 RETURNING id', [id]);
  if (!rows[0]) throw deductionNotFound();
}

/** The amount of a variable deduction for one due date. */
export function setDeductionAmount(db: Database, id: number, dueDate: IsoDate, amount: MoneyString): Promise<SalaryDeductionItem> {
  return db.transaction(async (tx) => {
    const d = await getDeduction(tx, id, true);
    if (d.recurringId !== null || d.kind !== 'variable') throw new FinancialRuleError('INVALID_STATE', 'يمكن تحديد المبلغ لكل مرة للخصومات المتغيرة فقط');
    await tx.query(
      `INSERT INTO salary_deduction_amounts (deduction_id, due_date, amount) VALUES ($1, $2, $3)
       ON CONFLICT (deduction_id, due_date) DO UPDATE SET amount = EXCLUDED.amount`,
      [id, dueDate, amount],
    );
    return getDeduction(tx, id);
  });
}

// ---------------------------------------------------------------- plan data

const ruleOf = (d: SalaryDeductionItem): SalaryDeductionRule => ({
  id: d.id,
  name: d.name,
  kind: d.kind,
  amount: d.amount,
  percent: d.percent,
  timing: d.timing,
  dayOfMonth: d.dayOfMonth,
  intervalMonths: d.intervalMonths,
  startDate: d.startDate,
  endDate: d.endDate,
  active: d.active,
  action: d.action,
  categoryId: d.categoryId,
  categoryName: d.categoryName,
  walletName: d.walletName,
  recurringId: d.recurringId,
});

function monthsBetween(start: IsoDate, end: IsoDate): Period[] {
  const out: Period[] = [];
  for (let p = periodOf(start); `${p.year}-${String(p.month).padStart(2, '0')}` <= end.slice(0, 7); p = p.month === 12 ? { year: p.year + 1, month: 1 } : { year: p.year, month: p.month + 1 }) {
    out.push(p);
  }
  return out;
}

async function recurringBetween(q: Queryable, start: IsoDate, end: IsoDate) {
  const [{ rows: rules }, { rows: records }] = await Promise.all([
    q.query<{
      id: number;
      name: string;
      kind: 'expense' | 'transfer';
      amount: string;
      status: RecurringStatus;
      start_date: string;
      frequency: RecurringFrequency;
      interval_count: number;
      end_date: string | null;
      max_occurrences: number | null;
      next_index: number;
      next_date: string | null;
      auto_create: boolean;
      include_in_salary_plan: boolean;
      category_id: number | null;
      category_name: string | null;
      wallet_name: string;
      to_wallet_name: string | null;
    }>(
      `SELECT r.id, r.name, r.kind, r.amount, r.status, r.start_date::text AS start_date, r.frequency, r.interval_count, r.end_date::text AS end_date,
              r.max_occurrences, r.next_index, r.next_date::text AS next_date, r.auto_create, r.include_in_salary_plan,
              r.category_id, c.name AS category_name, w.name AS wallet_name, tw.name AS to_wallet_name
         FROM recurring_transactions r
         JOIN wallets w ON w.id = r.wallet_id AND w.user_id = r.user_id
         LEFT JOIN wallets tw ON tw.id = r.to_wallet_id AND tw.user_id = r.user_id
         LEFT JOIN expense_categories c ON c.id = r.category_id AND c.user_id = r.user_id
        WHERE r.kind IN ('expense', 'transfer')
        ORDER BY r.id`,
    ),
    q.query<{ id: number; recurring_id: number; occurrence_date: string; status: OccurrenceStatus; transaction_id: number | null; amount: string | null }>(
      `SELECT o.id, o.recurring_id, o.occurrence_date::text AS occurrence_date, o.status, o.transaction_id, coalesce(e.amount, t.amount) AS amount
         FROM recurring_occurrences o
         JOIN recurring_transactions r ON r.id = o.recurring_id AND r.user_id = o.user_id
         LEFT JOIN expense_transactions e ON r.kind = 'expense' AND e.id = o.transaction_id AND e.user_id = o.user_id
         LEFT JOIN wallet_transfers t ON r.kind = 'transfer' AND t.id = o.transaction_id AND t.user_id = o.user_id
        WHERE o.occurrence_date BETWEEN $1 AND $2 AND r.kind IN ('expense', 'transfer')`,
      [start, end],
    ),
  ]);
  return { rules, records };
}

/** Items the user moved to a later payday, around a plan window (by their own date or the date they moved to). */
async function postponementsBetween(q: Queryable, start: IsoDate, end: IsoDate): Promise<SalaryPostponement[]> {
  const { rows } = await q.query<{ item_key: string; from_date: string; to_date: string }>(
    `SELECT item_key, from_date::text AS from_date, to_date::text AS to_date FROM salary_postponements
      WHERE to_date BETWEEN $1 AND $2 OR from_date BETWEEN $1 AND $2`,
    [start, end],
  );
  return rows.map((r) => ({ key: r.item_key, fromDate: r.from_date, toDate: r.to_date }));
}

/**
 * Debt payments due between two dates: loan installments (what is left of each after its allocations) and
 * simple debts with a due date (what is left of the principal). A debt already planned by a deduction
 * linked to it (an active one) is left out, so it is never counted twice.
 */
async function debtDuesBetween(q: Queryable, start: IsoDate, end: IsoDate): Promise<SalaryDebtDue[]> {
  const linked = `NOT EXISTS (SELECT 1 FROM salary_deductions sd WHERE sd.debt_id = d.id AND sd.is_active)`;
  const [installments, simple] = await Promise.all([
    q.query<{ id: number; debt_id: number; lender_name: string; number: number; count: number; due_date: string; amount: string; remaining: string }>(
      `SELECT i.id, i.debt_id, d.lender_name, i.number, (SELECT count(*)::int FROM debt_installments x WHERE x.debt_id = i.debt_id) AS count,
              i.due_date::text AS due_date, (i.principal + i.interest + i.fees)::numeric(20,2)::text AS amount,
              greatest(i.principal + i.interest + i.fees - coalesce(a.paid, 0), 0)::numeric(20,2)::text AS remaining
         FROM debt_installments i
         JOIN debts d ON d.id = i.debt_id AND d.user_id = i.user_id
         LEFT JOIN (SELECT installment_id, sum(principal + interest + fees) AS paid FROM debt_repayment_allocations GROUP BY installment_id) a ON a.installment_id = i.id
        WHERE d.debt_type = 'installment' AND i.due_date BETWEEN $1 AND $2 AND ${linked}`,
      [start, end],
    ),
    q.query<{ id: number; lender_name: string; due_date: string; amount: string; remaining: string }>(
      `SELECT d.id, d.lender_name, d.due_date::text AS due_date, d.principal::text AS amount,
              greatest(d.principal - coalesce((SELECT sum(r.amount) FROM debt_repayments r WHERE r.debt_id = d.id), 0), 0)::numeric(20,2)::text AS remaining
         FROM debts d
        WHERE d.debt_type = 'simple' AND d.due_date BETWEEN $1 AND $2 AND ${linked}`,
      [start, end],
    ),
  ]);
  return [
    ...installments.rows.map((r) => ({ debtId: r.debt_id, name: r.lender_name, installmentId: r.id, installmentNumber: r.number, installmentCount: r.count, dueDate: r.due_date, amount: r.amount, remaining: r.remaining })),
    ...simple.rows.map((r) => ({ debtId: r.id, name: r.lender_name, installmentId: null, installmentNumber: null, installmentCount: null, dueDate: r.due_date, amount: r.amount, remaining: r.remaining })),
  ];
}

async function planBetween(q: Queryable, schedule: SalarySchedule, deductions: SalaryDeductionItem[], from: IsoDate, to: IsoDate, today: IsoDate): Promise<SalaryPaymentPlan[]> {
  const { start, end } = salaryPlanWindow(from, to);
  const margin = [addDays(start, -62), addDays(end, 62)];
  const postponements = await postponementsBetween(q, start, end);
  // A postponed item can come from before the window (at most SALARY_MAX_POSTPONE_DAYS): read from there.
  const earliest = postponements.reduce((min, m) => (m.fromDate < min ? m.fromDate : min), start);
  const months = monthsBetween(earliest, end);
  const [plans, payments, receipts, amounts, paid, recurring, associations] = await Promise.all([
    q.query<{ year: number; month: number; expected_amount: string }>(
      'SELECT year, month, expected_amount FROM monthly_income_plans WHERE year * 12 + month BETWEEN $1 AND $2',
      [months[0]!.year * 12 + months[0]!.month, months.at(-1)!.year * 12 + months.at(-1)!.month],
    ),
    q.query<{ scheduled_date: string; expected_date: string | null; expected_amount: string | null; note: string | null; planned_date: string; planned_amount: string | null }>(
      `SELECT scheduled_date::text AS scheduled_date, expected_date::text AS expected_date, expected_amount, note, planned_date::text AS planned_date, planned_amount
         FROM salary_payments WHERE scheduled_date BETWEEN $1 AND $2`,
      margin,
    ),
    q.query<{ scheduled_date: string; income_transaction_id: number; date: string; amount: string; wallet_name: string }>(
      `SELECT p.scheduled_date::text AS scheduled_date, r.income_transaction_id, i.date::text AS date, i.amount, w.name AS wallet_name
         FROM salary_receipts r
         JOIN salary_payments p ON p.id = r.salary_payment_id AND p.user_id = r.user_id
         JOIN income_transactions i ON i.id = r.income_transaction_id AND i.user_id = r.user_id
         JOIN wallets w ON w.id = i.wallet_id AND w.user_id = i.user_id
        WHERE p.scheduled_date BETWEEN $1 AND $2
        ORDER BY i.date, i.id`,
      margin,
    ),
    q.query<{ deduction_id: number; due_date: string; amount: string }>(
      'SELECT deduction_id, due_date::text AS due_date, amount FROM salary_deduction_amounts WHERE due_date BETWEEN $1 AND $2',
      [start, end],
    ),
    q.query<{ deduction_id: number; due_date: string; paid_date: string; amount: string; expense_transaction_id: number | null; transfer_id: number | null; debt_repayment_id: number | null }>(
      `SELECT p.deduction_id, p.due_date::text AS due_date, p.paid_date::text AS paid_date, coalesce(e.amount, t.amount, dr.amount, p.amount) AS amount,
              p.expense_transaction_id, p.transfer_id, p.debt_repayment_id
         FROM salary_deduction_payments p
         LEFT JOIN expense_transactions e ON e.id = p.expense_transaction_id AND e.user_id = p.user_id
         LEFT JOIN wallet_transfers t ON t.id = p.transfer_id AND t.user_id = p.user_id
         LEFT JOIN debt_repayments dr ON dr.id = p.debt_repayment_id AND dr.user_id = p.user_id
        WHERE p.due_date BETWEEN $1 AND $2`,
      [start, end],
    ),
    recurringBetween(q, start, end),
    schedule.associationTiming === 'none' ? Promise.resolve([]) : Promise.all(months.map((m) => getMonthlyObligations(q, m))),
  ]);
  const movedKeys = new Set(postponements.map((m) => m.key));
  const cardDues = (await allCardDues(q, today)).filter((d) => (d.dueDate >= start && d.dueDate <= end) || movedKeys.has(`c:${d.cardId}:${d.dueDate}`));
  const debtDues = await debtDuesBetween(q, earliest, end);

  const monthlyIncome: Record<string, MoneyString> = {};
  for (const p of plans.rows) monthlyIncome[`${p.year}-${String(p.month).padStart(2, '0')}`] = p.expected_amount;
  const recordsByRule = new Map<number, typeof recurring.records>();
  for (const r of recurring.records) recordsByRule.set(r.recurring_id, [...(recordsByRule.get(r.recurring_id) ?? []), r]);
  const installments: SalaryAssociationInstallment[] = associations.flatMap((m) =>
    m.items.map((i) => ({ associationId: i.associationId, name: i.name, installmentNumber: i.installmentNumber, dueDate: i.dueDate, amount: i.amount, paid: i.paid, paidAmount: i.paidAmount })),
  );

  return buildSalaryPlan({
    schedule,
    today,
    from,
    to,
    monthlyIncome,
    payments: payments.rows.map((p) => ({
      scheduledDate: p.scheduled_date,
      expectedDate: p.expected_date,
      expectedAmount: p.expected_amount,
      note: p.note,
      plannedDate: p.planned_date,
      plannedAmount: p.planned_amount,
    })),
    receipts: receipts.rows.map((r) => ({ scheduledDate: r.scheduled_date, incomeTransactionId: r.income_transaction_id, date: r.date, amount: r.amount, walletName: r.wallet_name })),
    deductions: deductions.map(ruleOf),
    deductionAmounts: amounts.rows.map((a) => ({ deductionId: a.deduction_id, dueDate: a.due_date, amount: a.amount })),
    deductionPayments: paid.rows.map((p) => ({
      deductionId: p.deduction_id,
      dueDate: p.due_date,
      paidDate: p.paid_date,
      amount: p.amount,
      transaction:
        p.expense_transaction_id !== null
          ? { type: 'expense', id: p.expense_transaction_id }
          : p.transfer_id !== null
            ? { type: 'transfer', id: p.transfer_id }
            : p.debt_repayment_id !== null
              ? { type: 'debt_repayment', id: p.debt_repayment_id }
              : null,
    })),
    recurring: recurring.rules.flatMap((r) =>
      recurringOccurrencesBetween(
        {
          id: r.id,
          name: r.name,
          kind: r.kind,
          amount: r.amount,
          status: r.status,
          startDate: r.start_date,
          frequency: r.frequency,
          interval: r.interval_count,
          endDate: r.end_date,
          maxOccurrences: r.max_occurrences,
          nextIndex: r.next_index,
          autoCreate: r.auto_create,
          included: r.include_in_salary_plan,
          categoryId: r.category_id,
          categoryName: r.category_name,
          walletName: r.wallet_name,
          toWalletName: r.to_wallet_name,
        },
        (recordsByRule.get(r.id) ?? []).map((o) => ({ id: o.id, date: o.occurrence_date, status: o.status, transactionId: o.transaction_id, transactionAmount: o.amount })),
        start,
        end,
      ),
    ),
    associations: installments,
    cardDues: cardDues.map((d) => ({ cardId: d.cardId, cardName: d.cardName, dueDate: d.dueDate, amount: d.amount, remaining: d.remaining, projected: d.kind === 'unbilled' })),
    debtDues,
    postponements,
  });
}

/** One payment of the current plan, by its scheduled date (404 when the schedule has no such payment). */
async function paymentOf(q: Queryable, scheduledDate: IsoDate, today: IsoDate): Promise<{ schedule: SalaryScheduleView; plan: SalaryPaymentPlan }> {
  const schedule = await getSchedule(q);
  const deductions = await listDeductions(q);
  const span = SALARY_LIMITS.maxDateShiftDays + 14;
  const plans = await planBetween(q, schedule, deductions, addDays(scheduledDate, -span), addDays(scheduledDate, span), today);
  const plan = plans.find((p) => p.scheduledDate === scheduledDate);
  if (!plan) throw new NotFoundError('لا يوجد موعد قبض بهذا التاريخ في جدول المرتب');
  return { schedule, plan };
}

// ---------------------------------------------------------------- reading the plan

async function recurringItems(q: Queryable, deductions: SalaryDeductionItem[]): Promise<SalaryRecurringItem[]> {
  const { rows } = await q.query<{
    id: number;
    name: string;
    kind: 'expense' | 'transfer';
    amount: string;
    frequency: RecurringFrequency;
    interval_count: number;
    next_date: string | null;
    status: RecurringStatus;
    include_in_salary_plan: boolean;
    category_name: string | null;
    wallet_name: string;
    to_wallet_name: string | null;
  }>(
    `SELECT r.id, r.name, r.kind, r.amount, r.frequency, r.interval_count, r.next_date::text AS next_date, r.status, r.include_in_salary_plan,
            c.name AS category_name, w.name AS wallet_name, tw.name AS to_wallet_name
       FROM recurring_transactions r
       JOIN wallets w ON w.id = r.wallet_id AND w.user_id = r.user_id
       LEFT JOIN wallets tw ON tw.id = r.to_wallet_id AND tw.user_id = r.user_id
       LEFT JOIN expense_categories c ON c.id = r.category_id AND c.user_id = r.user_id
      WHERE r.kind IN ('expense', 'transfer')
      ORDER BY (r.status = 'active') DESC, r.next_date NULLS LAST, r.id`,
  );
  const linked = new Map(deductions.filter((d) => d.recurringId !== null).map((d) => [d.recurringId!, d]));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    amount: r.amount,
    frequencyLabel: frequencyLabel(r.frequency, r.interval_count),
    nextDate: r.next_date,
    status: r.status,
    included: r.include_in_salary_plan,
    categoryName: r.category_name,
    walletName: r.wallet_name,
    toWalletName: r.to_wallet_name,
    deductionId: linked.get(r.id)?.id ?? null,
    deductionName: linked.get(r.id)?.name ?? null,
  }));
}

/** Salary incomes around [from, to] that no payment claims yet — to link instead of recording twice. */
async function incomeCandidates(q: Queryable, schedule: SalaryScheduleView, from: IsoDate, to: IsoDate): Promise<SalaryIncomeCandidate[]> {
  const { rows } = await q.query<{ id: number; date: string; amount: string; wallet_name: string; source_name: string; description: string | null }>(
    `SELECT i.id, i.date::text AS date, i.amount, w.name AS wallet_name, s.name AS source_name, i.description
       FROM income_transactions i
       JOIN wallets w ON w.id = i.wallet_id AND w.user_id = i.user_id
       JOIN income_sources s ON s.id = i.income_source_id AND s.user_id = i.user_id
      WHERE i.date BETWEEN $1 AND $2
        AND (CASE WHEN $3::int IS NULL THEN s.type = 'salary' ELSE i.income_source_id = $3::int END)
        AND NOT EXISTS (SELECT 1 FROM salary_receipts r WHERE r.income_transaction_id = i.id)
        AND NOT EXISTS (SELECT 1 FROM certificate_returns cr WHERE cr.income_transaction_id = i.id)
        AND NOT EXISTS (SELECT 1 FROM bank_certificates bc WHERE bc.maturity_income_transaction_id = i.id)
      ORDER BY i.date, i.id
      LIMIT 30`,
    [addDays(from, -10), addDays(to, 10), schedule.incomeSourceId],
  );
  return rows.map((r) => ({ id: r.id, date: r.date, amount: r.amount, walletName: r.wallet_name, sourceName: r.source_name, description: r.description }));
}

const UPCOMING_DAYS = 120;

async function nextPayments(q: Queryable, schedule: SalarySchedule, deductions: SalaryDeductionItem[], today: IsoDate) {
  // Today's payment is still "next" until its salary is received.
  const plans = (await planBetween(q, schedule, deductions, today, addDays(today, UPCOMING_DAYS), today)).filter((p) => p.expectedDate >= today && p.status !== 'received');
  const first = plans[0];
  return { next: first ? { ...first, daysUntil: daysBetween(today, first.expectedDate) } : null, rest: plans.slice(1, 7) };
}

export async function getPlan(q: Queryable, query: { year?: number; month?: number }, today: IsoDate): Promise<SalaryPlanResponse> {
  const period: Period = query.year && query.month ? { year: query.year, month: query.month } : periodOf(today);
  const from = formatIsoDate({ year: period.year, month: period.month, day: 1 });
  const to = formatIsoDate({ year: period.year, month: period.month, day: daysInMonth(period.year, period.month) });
  const [schedule, deductions] = await Promise.all([getSchedule(q), listDeductions(q)]);
  const [payments, upcoming, recurring, candidates] = await Promise.all([
    planBetween(q, schedule, deductions, from, to, today),
    nextPayments(q, schedule, deductions, today),
    recurringItems(q, deductions),
    incomeCandidates(q, schedule, from < today ? from : today, to > today ? to : today),
  ]);
  return {
    today,
    schedule,
    deductions,
    recurring,
    totals: salaryMonthTotals(period, payments),
    payments,
    next: upcoming.next,
    upcoming: upcoming.rest.map((p) => ({
      scheduledDate: p.scheduledDate,
      expectedDate: p.expectedDate,
      expectedAmount: p.expectedAmount,
      planned: p.totals.planned,
      remainingPlanned: p.totals.remainingPlanned,
      items: p.deductions.length + p.obligations.length,
      status: p.status,
    })),
    incomeCandidates: candidates,
  };
}

/** Salary payments expected between two dates — for the financial calendar (none until the user sets a schedule). */
export async function paymentsBetween(q: Queryable, from: IsoDate, to: IsoDate, today: IsoDate): Promise<{ schedule: SalaryScheduleView; payments: SalaryPaymentPlan[] }> {
  const schedule = await getSchedule(q);
  if (schedule.isDefault) return { schedule, payments: [] };
  const payments = await planBetween(q, schedule, await listDeductions(q), from, to, today);
  return { schedule, payments: payments.filter((p) => p.expectedDate >= from && p.expectedDate <= to) };
}

/** Dashboard: the next salary payment and its plan. */
export async function getPaydaySummary(q: Queryable, today: IsoDate): Promise<PaydaySummary> {
  const [schedule, deductions] = await Promise.all([getSchedule(q), listDeductions(q)]);
  const { next } = await nextPayments(q, schedule, deductions, today);
  return { today, scheduleConfigured: !schedule.isDefault, next };
}

// ---------------------------------------------------------------- payments: adjust, receive

/** The stored row of a payment (created on first use, locked for the rest of the transaction). */
async function lockPayment(q: Queryable, plan: SalaryPaymentPlan): Promise<number> {
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO salary_payments (scheduled_date, planned_date, planned_amount) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, scheduled_date) DO UPDATE SET planned_date = EXCLUDED.planned_date, planned_amount = EXCLUDED.planned_amount
     RETURNING id`,
    [plan.scheduledDate, plan.expectedDate, plan.expectedAmount],
  );
  return rows[0]!.id;
}

/** Set (or clear) one payment's expected date / amount. */
export function adjustPayment(db: Database, scheduledDate: IsoDate, input: SalaryPaymentAdjust, today: IsoDate): Promise<SalaryPaymentPlan> {
  return db.transaction(async (tx) => {
    const { plan } = await paymentOf(tx, scheduledDate, today);
    if (input.expectedDate && Math.abs(daysBetween(scheduledDate, input.expectedDate)) > SALARY_LIMITS.maxDateShiftDays) {
      throw new FinancialRuleError('INVALID_INPUT', `يمكن تغيير موعد القبض بحد أقصى ${SALARY_LIMITS.maxDateShiftDays} يوماً`, { field: 'expectedDate' });
    }
    const id = await lockPayment(tx, plan);
    await tx.query('UPDATE salary_payments SET expected_date = $2, expected_amount = $3, note = $4 WHERE id = $1', [id, input.expectedDate, input.expectedAmount, input.note]);
    return (await paymentOf(tx, scheduledDate, today)).plan;
  });
}

/**
 * Move one unpaid obligation of a payment (an association installment, a debt payment, a card payment)
 * to the next payday: it is planned — and counted — there instead. Nothing is recorded or paid; the
 * association, debt or card itself is unchanged. Moving it again from the next payday moves it further,
 * up to SALARY_MAX_POSTPONE_DAYS from its own due date.
 */
export function postponeLine(db: Database, scheduledDate: IsoDate, key: string, today: IsoDate): Promise<SalaryPaymentPlan> {
  return db.transaction(async (tx) => {
    const { plan } = await paymentOf(tx, scheduledDate, today);
    const line = plan.obligations.find((l) => l.key === key);
    if (!line) throw new NotFoundError('هذا البند ليس في خطة هذا القبض');
    if (!line.postponable) throw new FinancialRuleError('INVALID_STATE', 'لا يمكن تأجيل بند مدفوع', { field: 'key' });
    if (!plan.periodEnd) throw new FinancialRuleError('INVALID_STATE', 'لا يوجد قبض تالٍ في الجدول للتأجيل إليه', { field: 'key' });
    const fromDate = line.postponedFrom ?? line.dueDate;
    if (Math.abs(daysBetween(fromDate, plan.periodEnd)) > SALARY_MAX_POSTPONE_DAYS) {
      throw new FinancialRuleError('INVALID_INPUT', `لا يمكن تأجيل بند أكثر من ${SALARY_MAX_POSTPONE_DAYS} يوماً عن موعده`, { field: 'key' });
    }
    await tx.query(
      `INSERT INTO salary_postponements (item_key, from_date, to_date) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, item_key) DO UPDATE SET to_date = EXCLUDED.to_date`,
      [key, fromDate, plan.periodEnd],
    );
    return (await paymentOf(tx, scheduledDate, today)).plan;
  });
}

/** Undo a postponement: the item is planned on its own due date again. */
export async function undoPostpone(db: Database, key: string): Promise<void> {
  const { rows } = await db.query<{ id: number }>('DELETE FROM salary_postponements WHERE item_key = $1 RETURNING id', [key]);
  if (!rows.length) throw new NotFoundError('هذا البند غير مؤجل');
}

/**
 * Record the salary of a payment: a new income through the income service,
 * or an income already recorded linked to it. Never twice: a received
 * payment needs `additional` for a further part, and an income that looks
 * like this salary already recorded (same source and amount, within 5 days)
 * must be linked instead unless the user confirms it is another one.
 */
export function receiveSalary(db: Database, scheduledDate: IsoDate, input: SalaryReceive, today: IsoDate): Promise<SalaryPaymentPlan> {
  return db.transaction(async (tx) => {
    const { schedule, plan } = await paymentOf(tx, scheduledDate, today);
    const paymentId = await lockPayment(tx, plan);
    const { rows: existing } = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM salary_receipts WHERE salary_payment_id = $1', [paymentId]);

    let incomeId: number;
    if (input.mode === 'link') {
      const income = await getIncome(tx, input.incomeTransactionId);
      if (income.linkedTo) throw new FinancialRuleError('LINKED_RECORD', 'هذا الدخل مرتبط بعملية أخرى ولا يمكن ربطه بالمرتب');
      const { rows } = await tx.query<{ scheduled_date: string }>(
        `SELECT p.scheduled_date::text AS scheduled_date FROM salary_receipts r JOIN salary_payments p ON p.id = r.salary_payment_id WHERE r.income_transaction_id = $1`,
        [income.id],
      );
      if (rows[0]) throw new FinancialRuleError('DUPLICATE', `هذا الدخل مسجل بالفعل كمرتب ${rows[0].scheduled_date}`);
      incomeId = income.id;
    } else {
      if (existing[0]!.n > 0 && !input.additional) {
        throw new FinancialRuleError('INVALID_STATE', 'تم تسجيل استلام هذا المرتب بالفعل. لإضافة جزء آخر منه اختر «جزء إضافي».');
      }
      const sourceId = input.incomeSourceId ?? schedule.incomeSourceId;
      if (sourceId === null) throw new FinancialRuleError('INVALID_INPUT', 'اختر مصدر الدخل', { field: 'incomeSourceId' });
      if (!input.allowDuplicate) {
        const { rows } = await tx.query<{ id: number; date: string }>(
          `SELECT i.id, i.date::text AS date FROM income_transactions i
            WHERE i.income_source_id = $1 AND i.amount = $2 AND i.date BETWEEN $3 AND $4
              AND NOT EXISTS (SELECT 1 FROM salary_receipts r WHERE r.income_transaction_id = i.id)
            ORDER BY abs(i.date - $5::date), i.id LIMIT 1`,
          [sourceId, input.amount, addDays(input.date, -5), addDays(input.date, 5), input.date],
        );
        if (rows[0]) {
          throw new FinancialRuleError('DUPLICATE', `يوجد دخل مسجل بنفس المبلغ والمصدر بتاريخ ${rows[0].date}. اربطه بهذا القبض بدلاً من تسجيله مرة أخرى.`, {
            incomeTransactionId: rows[0].id,
          });
        }
      }
      const income = await createIncome(db, {
        date: input.date,
        amount: input.amount,
        walletId: input.walletId,
        incomeSourceId: sourceId,
        description: `مرتب ${plan.scheduledDate}`,
        notes: input.notes,
      });
      incomeId = income.id;
    }
    await tx.query('INSERT INTO salary_receipts (salary_payment_id, income_transaction_id) VALUES ($1, $2)', [paymentId, incomeId]);
    return (await paymentOf(tx, scheduledDate, today)).plan;
  });
}

/** Detach an income from a payment (the income itself stays). */
export function unlinkReceipt(db: Database, scheduledDate: IsoDate, incomeId: number, today: IsoDate): Promise<SalaryPaymentPlan> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ id: number }>(
      `DELETE FROM salary_receipts r USING salary_payments p
        WHERE r.salary_payment_id = p.id AND p.scheduled_date = $1 AND r.income_transaction_id = $2 RETURNING r.id`,
      [scheduledDate, incomeId],
    );
    if (!rows[0]) throw new NotFoundError('هذا الدخل غير مرتبط بموعد القبض');
    return (await paymentOf(tx, scheduledDate, today)).plan;
  });
}

// ---------------------------------------------------------------- deductions: pay, undo

/** Record a planned deduction as paid, through the transaction its action calls for. */
export function payDeduction(db: Database, id: number, input: SalaryDeductionPay, today: IsoDate): Promise<SalaryPaymentPlan> {
  return db.transaction(async (tx) => {
    const d = await getDeduction(tx, id, true);
    if (d.recurringId !== null) {
      throw new FinancialRuleError('LINKED_RECORD', 'هذا الخصم مرتبط بمعاملة متكررة ويُسجَّل من خلالها في موعده');
    }
    if (!d.active) throw new FinancialRuleError('INVALID_STATE', 'الخصم موقوف');
    const schedule = await getSchedule(tx);
    const plans = await planBetween(tx, schedule, [d], addDays(input.dueDate, -45), addDays(input.dueDate, 45), today);
    const plan = plans.find((p) => p.deductions.some((l) => l.deductionId === id && l.dueDate === input.dueDate));
    if (!plan) throw new FinancialRuleError('INVALID_INPUT', 'هذا الخصم غير مستحق في هذا التاريخ', { field: 'dueDate' });
    const { rows: done } = await tx.query<{ id: number }>('SELECT id FROM salary_deduction_payments WHERE deduction_id = $1 AND due_date = $2', [id, input.dueDate]);
    if (done[0]) throw new FinancialRuleError('INVALID_STATE', 'تم تسجيل دفع هذا الخصم بالفعل');

    const walletId = input.walletId ?? d.walletId;
    const needWallet = () => {
      if (walletId === null) throw new FinancialRuleError('INVALID_INPUT', 'اختر المحفظة', { field: 'walletId' });
      return walletId;
    };
    const refs: { expense: number | null; transfer: number | null; repayment: number | null } = { expense: null, transfer: null, repayment: null };
    if (d.action === 'expense') {
      const expense = await createExpense(db, {
        date: input.date,
        amount: input.amount,
        walletId: needWallet(),
        categoryId: input.categoryId ?? d.categoryId!,
        description: d.name,
        notes: input.notes,
      });
      refs.expense = expense.id;
    } else if (d.action === 'transfer') {
      const transfer = await createTransfer(db, { date: input.date, amount: input.amount, fromWalletId: needWallet(), toWalletId: d.toWalletId!, notes: input.notes ? `${d.name} — ${input.notes}` : d.name });
      refs.transfer = transfer.id;
    } else if (d.action === 'debt_repayment') {
      await addRepayment(db, 'debt', d.debtId!, { date: input.date, amount: input.amount, walletId: needWallet(), notes: input.notes ?? d.name });
      const { rows } = await tx.query<{ id: number }>('SELECT max(id) AS id FROM debt_repayments WHERE debt_id = $1', [d.debtId]);
      refs.repayment = rows[0]!.id;
    }
    await tx.query(
      `INSERT INTO salary_deduction_payments (deduction_id, due_date, paid_date, amount, expense_transaction_id, transfer_id, debt_repayment_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, input.dueDate, input.date, input.amount, refs.expense, refs.transfer, refs.repayment],
    );
    return (await planBetween(tx, schedule, await listDeductions(tx), plan.expectedDate, plan.expectedDate, today))[0]!;
  });
}

/** Undo a deduction payment: delete the transaction recorded for it (through its own service). */
export function undoDeductionPayment(db: Database, id: number, dueDate: IsoDate): Promise<void> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ id: number; expense_transaction_id: number | null; transfer_id: number | null; debt_repayment_id: number | null; debt_id: number | null }>(
      `SELECT p.id, p.expense_transaction_id, p.transfer_id, p.debt_repayment_id, dr.debt_id
         FROM salary_deduction_payments p
         LEFT JOIN debt_repayments dr ON dr.id = p.debt_repayment_id AND dr.user_id = p.user_id
        WHERE p.deduction_id = $1 AND p.due_date = $2 FOR UPDATE OF p`,
      [id, dueDate],
    );
    const p = rows[0];
    if (!p) throw new NotFoundError('لا يوجد دفع مسجل لهذا الخصم في هذا التاريخ');
    if (p.expense_transaction_id !== null) await deleteExpense(db, p.expense_transaction_id);
    else if (p.transfer_id !== null) await deleteTransfer(db, p.transfer_id);
    else if (p.debt_repayment_id !== null) await deleteRepayment(db, 'debt', p.debt_id!, p.debt_repayment_id);
    // The transaction's deletion removed the payment (cascade); one that recorded nothing is removed here.
    await tx.query('DELETE FROM salary_deduction_payments WHERE id = $1', [p.id]);
  });
}

// ---------------------------------------------------------------- recurring transactions in the plan

export async function setRecurringIncluded(db: Database, id: number, included: boolean): Promise<void> {
  const { rows } = await db.query<{ id: number }>(
    `UPDATE recurring_transactions SET include_in_salary_plan = $2 WHERE id = $1 AND kind IN ('expense', 'transfer') RETURNING id`,
    [id, included],
  );
  if (!rows[0]) throw new NotFoundError('المعاملة المتكررة غير موجودة');
}

