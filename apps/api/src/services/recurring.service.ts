/**
 * Recurring transactions: schedules that create income, expenses or
 * transfers on their dates.
 *
 * Generation (processDue) runs on the server only — the daily job, sign-in,
 * and when the user opens or changes their schedules — always inside one
 * user's Row Level Security scope, using the same services (and the same
 * validation) as a manual entry. It is idempotent: each occurrence date is
 * claimed by inserting its recurring_occurrences row first (unique per rule
 * and date) and the rule row is locked while it advances, so overlapping
 * runs never create a transaction twice.
 *
 * Missed runs are caught up (bounded per run; the rest continues next run).
 * A paused period is not caught up: resuming continues from today.
 * When a transaction can't be created (e.g. the wallet was archived), the
 * occurrence is marked failed, the schedule pauses and the user is told —
 * nothing is created silently in the wrong place.
 */
import {
  FinancialRuleError,
  type IsoDate,
  RECURRING_LIMITS,
  type RecurrenceRule,
  type RecurringCreate,
  type RecurringDetail,
  type RecurringFrequency,
  type RecurringItem,
  type RecurringKind,
  type RecurringOccurrence,
  type RecurringRunResult,
  type RecurringStatus,
  type RecurringUpdate,
  firstIndexOnOrAfter,
  formatMoney,
  occurrenceDate,
  upcomingDates,
  withinLimits,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { runAsTenant } from '../db/tenant';
import { HttpError, NotFoundError } from '../lib/errors';
import { createExpense } from './expense.service';
import { requireCategory, requireIncomeSource, requireWallet } from './guards';
import { createIncome } from './income.service';
import { type NewNotification, notify } from './notifications.service';
import { createTransfer } from './transfer.service';

interface Row {
  id: number;
  kind: RecurringKind;
  name: string;
  amount: string;
  notes: string | null;
  wallet_id: number;
  wallet_name: string;
  /** The wallet's currency: the schedule's amount is in it. */
  currency: string;
  to_wallet_id: number | null;
  to_wallet_name: string | null;
  category_id: number | null;
  category_name: string | null;
  income_source_id: number | null;
  income_source_name: string | null;
  frequency: RecurringFrequency;
  interval_count: number;
  start_date: string;
  end_date: string | null;
  max_occurrences: number | null;
  auto_create: boolean;
  status: RecurringStatus;
  next_index: number;
  next_date: string | null;
  last_error: string | null;
  pending_count: number;
  done_count: number;
  created_at: Date;
  updated_at: Date;
}

const SELECT = `
  SELECT r.id, r.kind, r.name, r.amount::text AS amount, r.notes,
         r.wallet_id, w.name AS wallet_name, btrim(w.currency) AS currency, r.to_wallet_id, tw.name AS to_wallet_name,
         r.category_id, c.name AS category_name, r.income_source_id, s.name AS income_source_name,
         r.frequency, r.interval_count, r.start_date::text AS start_date, r.end_date::text AS end_date,
         r.max_occurrences, r.auto_create, r.status, r.next_index, r.next_date::text AS next_date, r.last_error,
         (SELECT count(*)::int FROM recurring_occurrences o WHERE o.recurring_id = r.id AND o.status = 'pending') AS pending_count,
         (SELECT count(*)::int FROM recurring_occurrences o WHERE o.recurring_id = r.id AND o.status IN ('created', 'skipped')) AS done_count,
         r.created_at, r.updated_at
    FROM recurring_transactions r
    JOIN wallets w ON w.id = r.wallet_id AND w.user_id = r.user_id
    LEFT JOIN wallets tw ON tw.id = r.to_wallet_id AND tw.user_id = r.user_id
    LEFT JOIN expense_categories c ON c.id = r.category_id AND c.user_id = r.user_id
    LEFT JOIN income_sources s ON s.id = r.income_source_id AND s.user_id = r.user_id`;

const toItem = (r: Row): RecurringItem => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  amount: r.amount,
  notes: r.notes,
  walletId: r.wallet_id,
  walletName: r.wallet_name,
  currency: r.currency,
  toWalletId: r.to_wallet_id,
  toWalletName: r.to_wallet_name,
  categoryId: r.category_id,
  categoryName: r.category_name,
  incomeSourceId: r.income_source_id,
  incomeSourceName: r.income_source_name,
  frequency: r.frequency,
  interval: r.interval_count,
  startDate: r.start_date,
  endDate: r.end_date,
  maxOccurrences: r.max_occurrences,
  autoCreate: r.auto_create,
  status: r.status,
  nextDate: r.next_date,
  occurrencesDone: r.done_count,
  pendingCount: r.pending_count,
  lastError: r.last_error,
  createdAt: new Date(r.created_at).toISOString(),
  updatedAt: new Date(r.updated_at).toISOString(),
});

const ruleOf = (r: Pick<Row, 'start_date' | 'frequency' | 'interval_count' | 'end_date' | 'max_occurrences'>) => ({
  startDate: r.start_date,
  frequency: r.frequency,
  interval: r.interval_count,
  endDate: r.end_date,
  maxOccurrences: r.max_occurrences,
});

/** The rule's position after `index` occurrences: next date, or ended. */
function position(rule: RecurrenceRule & { endDate: IsoDate | null; maxOccurrences: number | null }, index: number) {
  return withinLimits(rule, index)
    ? { status: 'active' as const, nextDate: occurrenceDate(rule, index) }
    : { status: 'ended' as const, nextDate: null };
}

const notFound = () => new NotFoundError('المعاملة المتكررة غير موجودة');

// ---------------------------------------------------------------- reading

export async function listRecurring(q: Queryable, f: { status?: RecurringStatus; kind?: RecurringKind } = {}): Promise<RecurringItem[]> {
  const { rows } = await q.query<Row>(
    `${SELECT}
      WHERE ($1::text IS NULL OR r.status = $1) AND ($2::text IS NULL OR r.kind = $2)
      ORDER BY (r.status = 'active') DESC, r.next_date NULLS LAST, r.id`,
    [f.status ?? null, f.kind ?? null],
  );
  return rows.map(toItem);
}

async function getRow(q: Queryable, id: number, lock = false): Promise<Row> {
  const { rows } = await q.query<Row>(`${SELECT} WHERE r.id = $1${lock ? ' FOR UPDATE OF r' : ''}`, [id]);
  if (!rows[0]) throw notFound();
  return rows[0];
}

export async function getRecurring(q: Queryable, id: number): Promise<RecurringDetail> {
  const row = await getRow(q, id);
  const { rows } = await q.query<{ id: number; recurring_id: number; occurrence_date: string; status: RecurringOccurrence['status']; transaction_id: number | null; error: string | null; created_at: Date }>(
    `SELECT id, recurring_id, occurrence_date::text AS occurrence_date, status, transaction_id, error, created_at
       FROM recurring_occurrences WHERE recurring_id = $1 ORDER BY occurrence_date DESC LIMIT 50`,
    [id],
  );
  return {
    ...toItem(row),
    upcoming: row.status === 'active' ? upcomingDates(ruleOf(row), row.next_index, 6) : [],
    occurrences: rows.map((o) => ({
      id: o.id,
      recurringId: o.recurring_id,
      date: o.occurrence_date,
      status: o.status,
      transactionId: o.transaction_id,
      error: o.error,
      createdAt: new Date(o.created_at).toISOString(),
    })),
  };
}

// ---------------------------------------------------------------- validation of references

interface Refs {
  kind: RecurringKind;
  walletId: number;
  toWalletId?: number | null;
  categoryId?: number | null;
  incomeSourceId?: number | null;
}

/**
 * Income and expenses may be on a wallet of any currency (the amount is in
 * it). A transfer repeats between two wallets of one currency: a conversion
 * needs a rate each time, so it is never recorded on its own.
 */
async function requireRefs(q: Queryable, r: Refs, firstDate: IsoDate): Promise<void> {
  if (r.kind === 'transfer') {
    if (!r.toWalletId) throw new FinancialRuleError('INVALID_INPUT', 'اختر المحفظة المحوَّل إليها', { field: 'toWalletId' });
    if (r.toWalletId === r.walletId) throw new FinancialRuleError('INVALID_INPUT', 'لا يمكن التحويل إلى نفس المحفظة', { field: 'toWalletId' });
    const from = await requireWallet(q, r.walletId, firstDate, 'المحفظة المحوَّل منها', { currency: 'any' });
    const to = await requireWallet(q, r.toWalletId, firstDate, 'المحفظة المحوَّل إليها', { currency: 'any' });
    if (from.currency !== to.currency) {
      throw new FinancialRuleError(
        'CURRENCY_MISMATCH',
        `«${from.name}» بعملة ${from.currency} و«${to.name}» بعملة ${to.currency} — التحويل المتكرر بين محفظتين بنفس العملة فقط؛ التحويل بين عملتين يحتاج سعر صرف في كل مرة، فسجّله بنفسك`,
        { field: 'toWalletId' },
      );
    }
    return;
  }
  await requireWallet(q, r.walletId, firstDate, undefined, { currency: 'any' });
  if (r.kind === 'expense') {
    if (!r.categoryId) throw new FinancialRuleError('INVALID_INPUT', 'اختر التصنيف', { field: 'categoryId' });
    await requireCategory(q, r.categoryId);
  } else {
    if (!r.incomeSourceId) throw new FinancialRuleError('INVALID_INPUT', 'اختر مصدر الدخل', { field: 'incomeSourceId' });
    await requireIncomeSource(q, r.incomeSourceId);
  }
}

function assertStartDate(startDate: IsoDate, today: IsoDate): void {
  if (startDate < today) {
    throw new FinancialRuleError('INVALID_INPUT', 'تاريخ البداية لا يمكن أن يكون في الماضي. سجّل العمليات السابقة يدوياً.', { field: 'startDate' });
  }
  const limit = occurrenceDate({ startDate: today, frequency: 'daily', interval: 1 }, RECURRING_LIMITS.maxStartAheadDays);
  if (startDate > limit) throw new FinancialRuleError('INVALID_INPUT', 'تاريخ البداية بعيد جداً (سنتان كحد أقصى)', { field: 'startDate' });
}

// ---------------------------------------------------------------- changes

export function createRecurring(db: Database, input: RecurringCreate, today: IsoDate): Promise<RecurringDetail> {
  return db.transaction(async (tx) => {
    assertStartDate(input.startDate, today);
    const { rows: count } = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM recurring_transactions');
    if (count[0]!.n >= RECURRING_LIMITS.maxRules) {
      throw new FinancialRuleError('INVALID_STATE', `وصلت للحد الأقصى (${RECURRING_LIMITS.maxRules} معاملة متكررة)`);
    }
    await requireRefs(tx, input, input.startDate);
    const { rows } = await tx.query<{ id: number }>(
      `INSERT INTO recurring_transactions
         (kind, name, amount, notes, wallet_id, to_wallet_id, category_id, income_source_id,
          frequency, interval_count, start_date, end_date, max_occurrences, auto_create, status, next_index, next_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'active', 0, $11)
       RETURNING id`,
      [
        input.kind,
        input.name,
        input.amount,
        input.notes,
        input.walletId,
        input.kind === 'transfer' ? input.toWalletId : null,
        input.kind === 'expense' ? input.categoryId : null,
        input.kind === 'income' ? input.incomeSourceId : null,
        input.frequency,
        input.interval,
        input.startDate,
        input.endDate,
        input.maxOccurrences,
        input.autoCreate,
      ],
    );
    return getRecurring(tx, rows[0]!.id);
  });
}

export function updateRecurring(db: Database, id: number, patch: RecurringUpdate, today: IsoDate): Promise<RecurringDetail> {
  return db.transaction(async (tx) => {
    const row = await getRow(tx, id, true);
    const kind = row.kind;
    const refs: Refs = {
      kind,
      walletId: patch.walletId ?? row.wallet_id,
      toWalletId: kind === 'transfer' ? (patch.toWalletId ?? row.to_wallet_id) : null,
      categoryId: kind === 'expense' ? (patch.categoryId ?? row.category_id) : null,
      incomeSourceId: kind === 'income' ? (patch.incomeSourceId ?? row.income_source_id) : null,
    };
    const scheduleChanged =
      (patch.frequency !== undefined && patch.frequency !== row.frequency) ||
      (patch.interval !== undefined && patch.interval !== row.interval_count) ||
      (patch.startDate !== undefined && patch.startDate !== row.start_date);

    // A new schedule starts fresh from its start date (today or later); past occurrences stay as they were.
    let startDate = row.start_date;
    let nextIndex = row.next_index;
    if (scheduleChanged) {
      startDate = patch.startDate ?? (row.next_date && row.next_date > today ? row.next_date : today);
      assertStartDate(startDate, today);
      nextIndex = 0;
    }
    const rule = {
      startDate,
      frequency: patch.frequency ?? row.frequency,
      interval: patch.interval ?? row.interval_count,
      endDate: patch.endDate !== undefined ? patch.endDate : row.end_date,
      maxOccurrences: patch.maxOccurrences !== undefined ? patch.maxOccurrences : row.max_occurrences,
    };
    if (rule.endDate && rule.endDate < rule.startDate) {
      throw new FinancialRuleError('INVALID_INPUT', 'تاريخ الانتهاء يجب أن يكون بعد تاريخ البداية', { field: 'endDate' });
    }
    // Validate references a future occurrence would use (newly chosen ones must be active).
    const changedRefs =
      refs.walletId !== row.wallet_id || refs.toWalletId !== row.to_wallet_id || refs.categoryId !== row.category_id || refs.incomeSourceId !== row.income_source_id;
    if (changedRefs) await requireRefs(tx, refs, today > rule.startDate ? today : rule.startDate);

    // A paused schedule stays paused; an ended one becomes active again if its new limits allow.
    const pos = position(rule, nextIndex);
    const status: RecurringStatus = row.status === 'paused' && pos.status === 'active' ? 'paused' : pos.status;
    await tx.query(
      `UPDATE recurring_transactions
          SET name = $2, amount = $3, notes = $4, wallet_id = $5, to_wallet_id = $6, category_id = $7, income_source_id = $8,
              frequency = $9, interval_count = $10, start_date = $11, end_date = $12, max_occurrences = $13,
              auto_create = $14, status = $15, next_index = $16, next_date = $17,
              last_error = CASE WHEN $15 = 'active' THEN NULL ELSE last_error END
        WHERE id = $1`,
      [
        id,
        patch.name ?? row.name,
        patch.amount ?? row.amount,
        patch.notes !== undefined ? patch.notes : row.notes,
        refs.walletId,
        refs.toWalletId,
        refs.categoryId,
        refs.incomeSourceId,
        rule.frequency,
        rule.interval,
        rule.startDate,
        rule.endDate,
        rule.maxOccurrences,
        patch.autoCreate ?? row.auto_create,
        status,
        nextIndex,
        status === 'ended' ? null : pos.nextDate,
      ],
    );
    return getRecurring(tx, id);
  });
}

/** Pause, resume (continues from today — a paused period is not caught up) or end. */
export function setRecurringStatus(db: Database, id: number, action: 'pause' | 'resume' | 'end', today: IsoDate): Promise<RecurringDetail> {
  return db.transaction(async (tx) => {
    const row = await getRow(tx, id, true);
    if (action === 'pause') {
      if (row.status !== 'active') throw new FinancialRuleError('INVALID_STATE', 'المعاملة ليست نشطة');
      await tx.query(`UPDATE recurring_transactions SET status = 'paused' WHERE id = $1`, [id]);
    } else if (action === 'end') {
      if (row.status === 'ended') throw new FinancialRuleError('INVALID_STATE', 'المعاملة منتهية بالفعل');
      await tx.query(`UPDATE recurring_transactions SET status = 'ended', next_date = NULL WHERE id = $1`, [id]);
    } else {
      if (row.status !== 'paused') throw new FinancialRuleError('INVALID_STATE', 'المعاملة ليست متوقفة');
      const rule = ruleOf(row);
      const index = Math.max(row.next_index, firstIndexOnOrAfter(rule, today));
      // References may have changed while paused: they must be usable again.
      await requireRefs(tx, { kind: row.kind, walletId: row.wallet_id, toWalletId: row.to_wallet_id, categoryId: row.category_id, incomeSourceId: row.income_source_id }, today);
      const pos = position(rule, index);
      await tx.query(`UPDATE recurring_transactions SET status = $2, next_index = $3, next_date = $4, last_error = NULL WHERE id = $1`, [id, pos.status, index, pos.nextDate]);
    }
    return getRecurring(tx, id);
  });
}

/** Delete the schedule. Transactions it already created stay (they are ordinary records). */
export async function deleteRecurring(db: Database, id: number): Promise<void> {
  const { rows } = await db.query<{ id: number }>('DELETE FROM recurring_transactions WHERE id = $1 RETURNING id', [id]);
  if (!rows[0]) throw notFound();
}

/** Skip the next occurrence (nothing is created for it). */
export function skipNext(db: Database, id: number): Promise<RecurringDetail> {
  return db.transaction(async (tx) => {
    const row = await getRow(tx, id, true);
    if (row.status !== 'active' || !row.next_date) throw new FinancialRuleError('INVALID_STATE', 'لا يوجد موعد قادم لتخطيه');
    await tx.query(
      `INSERT INTO recurring_occurrences (recurring_id, occurrence_index, occurrence_date, status) VALUES ($1, $2, $3, 'skipped')
       ON CONFLICT (recurring_id, occurrence_date) DO NOTHING`,
      [id, row.next_index, row.next_date],
    );
    const pos = position(ruleOf(row), row.next_index + 1);
    await tx.query(`UPDATE recurring_transactions SET status = $2, next_index = $3, next_date = $4 WHERE id = $1`, [id, pos.status, row.next_index + 1, pos.nextDate]);
    return getRecurring(tx, id);
  });
}

// ---------------------------------------------------------------- occurrences

/** Create the income / expense / transfer of one occurrence (through the normal services and checks). */
async function createTransaction(db: Database, r: Pick<Row, 'kind' | 'name' | 'amount' | 'notes' | 'wallet_id' | 'to_wallet_id' | 'category_id' | 'income_source_id'>, date: IsoDate): Promise<number> {
  if (r.kind === 'income') {
    return (await createIncome(db, { date, amount: r.amount, walletId: r.wallet_id, incomeSourceId: r.income_source_id!, description: r.name, notes: r.notes })).id;
  }
  if (r.kind === 'expense') {
    return (await createExpense(db, { date, amount: r.amount, walletId: r.wallet_id, categoryId: r.category_id!, description: r.name, notes: r.notes })).id;
  }
  return (await createTransfer(db, { date, amount: r.amount, fromWalletId: r.wallet_id, toWalletId: r.to_wallet_id!, notes: r.notes ? `${r.name} — ${r.notes}` : r.name })).id;
}

const failureMessage = (err: unknown) =>
  err instanceof FinancialRuleError || err instanceof HttpError ? err.message : 'تعذر تسجيل العملية بسبب خطأ غير متوقع';

/** Record a pending (or failed) occurrence now, on its own date. */
export function confirmOccurrence(db: Database, occurrenceId: number): Promise<RecurringDetail> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ recurring_id: number; occurrence_date: string; status: string }>(
      'SELECT recurring_id, occurrence_date::text AS occurrence_date, status FROM recurring_occurrences WHERE id = $1 FOR UPDATE',
      [occurrenceId],
    );
    const occ = rows[0];
    if (!occ) throw new NotFoundError('الموعد غير موجود');
    if (occ.status !== 'pending' && occ.status !== 'failed') throw new FinancialRuleError('INVALID_STATE', 'تم التعامل مع هذا الموعد بالفعل');
    const rule = await getRow(tx, occ.recurring_id);
    const transactionId = await createTransaction(db, rule, occ.occurrence_date);
    await tx.query(`UPDATE recurring_occurrences SET status = 'created', transaction_id = $2, error = NULL WHERE id = $1`, [occurrenceId, transactionId]);
    return getRecurring(tx, occ.recurring_id);
  });
}

export function skipOccurrence(db: Database, occurrenceId: number): Promise<RecurringDetail> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ recurring_id: number }>(
      `UPDATE recurring_occurrences SET status = 'skipped', error = NULL WHERE id = $1 AND status IN ('pending', 'failed') RETURNING recurring_id`,
      [occurrenceId],
    );
    if (!rows[0]) throw new NotFoundError('الموعد غير موجود أو تم التعامل معه بالفعل');
    return getRecurring(tx, rows[0].recurring_id);
  });
}

// ---------------------------------------------------------------- generation

export interface ProcessOutcome extends RecurringRunResult {
  notifications: NewNotification[];
}

/**
 * Handle every due occurrence of the current user's active schedules (in the
 * user's scope). Returns the notifications to deliver; the caller sends them
 * with the server's rights.
 */
export async function processDue(db: Database, today: IsoDate): Promise<ProcessOutcome> {
  const out: ProcessOutcome = { created: 0, pending: 0, failed: 0, rules: 0, notifications: [] };
  const { rows: due } = await db.query<{ id: number }>(
    `SELECT id FROM recurring_transactions WHERE status = 'active' AND next_date <= $1 ORDER BY next_date, id`,
    [today],
  );
  for (const { id } of due) {
    await db.transaction(async (tx) => {
      // Lock the rule; a concurrent run waits here and then sees the advanced position.
      const { rows } = await tx.query<Row>(`${SELECT} WHERE r.id = $1 AND r.status = 'active' AND r.next_date <= $2 FOR UPDATE OF r`, [id, today]);
      const row = rows[0];
      if (!row) return;
      out.rules++;
      const rule = ruleOf(row);
      let index = row.next_index;
      let handled = 0;
      let created = 0;
      let pending = 0;
      let failure: { date: IsoDate; message: string } | null = null;

      while (handled < RECURRING_LIMITS.maxCatchUpPerRun && withinLimits(rule, index)) {
        const date = occurrenceDate(rule, index);
        if (date > today) break;
        const claim = await tx.query<{ id: number }>(
          `INSERT INTO recurring_occurrences (recurring_id, occurrence_index, occurrence_date, status) VALUES ($1, $2, $3, 'pending')
           ON CONFLICT (recurring_id, occurrence_date) DO NOTHING RETURNING id`,
          [id, index, date],
        );
        const occurrenceId = claim.rows[0]?.id;
        if (occurrenceId !== undefined) {
          if (row.auto_create) {
            try {
              const transactionId = await createTransaction(db, row, date);
              await tx.query(`UPDATE recurring_occurrences SET status = 'created', transaction_id = $2 WHERE id = $1`, [occurrenceId, transactionId]);
              created++;
            } catch (err) {
              const message = failureMessage(err);
              await tx.query(`UPDATE recurring_occurrences SET status = 'failed', error = $2 WHERE id = $1`, [occurrenceId, message]);
              failure = { date, message };
              index++;
              break;
            }
          } else {
            pending++;
          }
        }
        index++;
        handled++;
      }

      const pos = position(rule, index);
      const status: RecurringStatus = failure ? 'paused' : pos.status;
      await tx.query(
        `UPDATE recurring_transactions SET next_index = $2, next_date = $3, status = $4, last_error = $5, last_run_at = now() WHERE id = $1`,
        [id, index, status === 'ended' ? null : pos.nextDate, status, failure?.message ?? null],
      );

      out.created += created;
      out.pending += pending;
      const amount = formatMoney(row.amount, { currency: row.currency });
      const what = row.kind === 'income' ? 'الدخل' : row.kind === 'expense' ? 'المصروف' : 'التحويل';
      if (created) {
        out.notifications.push({
          category: 'financial',
          type: 'recurring_created',
          title: 'تم تسجيل معاملة متكررة',
          message: created === 1 ? `تم تسجيل ${what} المتكرر «${row.name}» (${amount}) تلقائياً.` : `تم تسجيل ${what} المتكرر «${row.name}» تلقائياً ${created} مرات (${amount} لكل مرة).`,
          actionUrl: `/recurring-transactions?id=${id}`,
          metadata: { recurringId: id, count: created },
          dedupeKey: `recurring:${id}:created:${occurrenceDate(rule, index - 1)}`,
        });
      }
      if (pending) {
        out.notifications.push({
          category: 'financial',
          type: 'recurring_due',
          title: 'معاملة متكررة مستحقة',
          message: `حان موعد ${what} المتكرر «${row.name}» (${amount}). أكّده ليُسجَّل أو تخطَّه.`,
          actionUrl: `/recurring-transactions?id=${id}`,
          metadata: { recurringId: id, count: pending },
          dedupeKey: `recurring:${id}:due:${occurrenceDate(rule, index - 1)}`,
        });
      }
      if (failure) {
        out.failed++;
        out.notifications.push({
          category: 'financial',
          type: 'recurring_failed',
          title: 'تعذر تسجيل معاملة متكررة',
          message: `لم نتمكن من تسجيل «${row.name}» بتاريخ ${failure.date}: ${failure.message} أوقفنا المعاملة مؤقتاً — عدّلها ثم استأنفها.`,
          actionUrl: `/recurring-transactions?id=${id}`,
          metadata: { recurringId: id, date: failure.date },
          dedupeKey: `recurring:${id}:failed:${failure.date}`,
        });
      }
    });
  }
  return out;
}

/** Process one user's due schedules (their own scope), then deliver the notices. */
export async function processDueForUser(db: Database, userId: number, today: IsoDate): Promise<RecurringRunResult> {
  const outcome = await runAsTenant(db, userId, (tenant) => processDue(tenant, today));
  for (const n of outcome.notifications) await notify(db, userId, n);
  const { notifications: _, ...result } = outcome;
  return result;
}

/** The daily job: every account with due schedules. One account's problem never stops the others. */
export async function processAllDue(db: Database, today: IsoDate, onError?: (userId: number, err: unknown) => void): Promise<RecurringRunResult & { users: number }> {
  const total = { created: 0, pending: 0, failed: 0, rules: 0, users: 0 };
  const { rows } = await db.query<{ user_id: number }>(
    `SELECT DISTINCT user_id FROM recurring_transactions WHERE status = 'active' AND next_date <= $1 ORDER BY user_id`,
    [today],
  );
  for (const { user_id } of rows) {
    try {
      const r = await processDueForUser(db, user_id, today);
      total.created += r.created;
      total.pending += r.pending;
      total.failed += r.failed;
      total.rules += r.rules;
      total.users++;
    } catch (err) {
      onError?.(user_id, err);
    }
  }
  return total;
}
