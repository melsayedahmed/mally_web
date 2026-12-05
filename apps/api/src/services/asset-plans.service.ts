/**
 * Asset payment plans (migration 0114): the schedule of an asset bought in
 * installments, the payments made against it, its documents and its updates.
 * The engine (dates, allocation, figures) is shared: packages/shared/src/asset-plans.ts.
 *
 * Money and wallets — one rule, per payment:
 * - 'external': recorded on the asset only. No wallet, income or expense moves.
 * - 'wallet': inside one database transaction, the principal part is an
 *   'asset_payment' wallet movement (the view reads it from the payment row —
 *   not an expense) and the maintenance / fee part is one expense under the
 *   system category «صيانة ورسوم الأصول», linked to the payment (the expenses
 *   page can't edit or delete it; it goes with the payment).
 * - A payment is never edited or deleted. Reversing keeps it (date, reason) and
 *   removes its expense; its wallet movement leaves the view. Correcting is a
 *   reversal plus the corrected payment, in one transaction, linked to it.
 * - request_id: retrying a payment returns the one already recorded — never a
 *   second debit.
 */
import {
  ASSET_COSTS_CATEGORY_NAME,
  ASSET_PLAN_LIMITS,
  type AssetDocumentItem,
  type AssetDocumentUpload,
  type AssetPaymentData,
  type AssetPaymentLineData,
  type AssetPaymentSeriesData,
  type AssetPlan,
  type AssetPlanLineRecord,
  type AssetPlanPaymentRecord,
  type AssetPlanView,
  type AssetUpdateItem,
  FinancialRuleError,
  type TimeShareYear,
  type TimeShareYearData,
  timeShareDueDate,
  timeShareYearAmount,
  type IsoDate,
  Money,
  allocateAssetPayment,
  buildAssetPlan,
  deliveryDateOf,
  seriesDueDates,
  today,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError, ValidationError } from '../lib/errors';
import { findNameConflict, getSystemCategory } from '../repositories/reference.repo';
import * as tx from '../repositories/transactions.repo';
import { DOCUMENT_IMAGE, checkPdf, sanitizeImage, sniffType } from '../lib/image-upload';
import { requireWallet } from './guards';

// ---------------------------------------------------------------- reading

interface LineRow {
  id: number;
  asset_id: number;
  series_id: number | null;
  kind: string;
  component: AssetPlanLineRecord['component'];
  label: string;
  amount: string;
  discount: string;
  due_date: string | null;
  relative_to: 'delivery' | null;
  relative_months: number;
  relative_days: number;
  rescheduled_from: string | null;
  notes: string | null;
}
const LINE_COLUMNS = `id, asset_id, series_id, kind, component, label, amount, discount, due_date::text AS due_date, relative_to, relative_months, relative_days,
  rescheduled_from::text AS rescheduled_from, notes`;
const toLine = (r: LineRow): AssetPlanLineRecord => ({
  id: r.id,
  seriesId: r.series_id,
  kind: r.kind,
  component: r.component,
  label: r.label,
  amount: Money.of(r.amount).toString(),
  discount: Money.of(r.discount).toString(),
  dueDate: r.due_date,
  relativeTo: r.relative_to,
  relativeMonths: r.relative_months,
  relativeDays: r.relative_days,
  rescheduledFrom: r.rescheduled_from,
  notes: r.notes,
});

interface PaymentRow {
  id: number;
  asset_id: number;
  date: string;
  amount: string;
  principal_amount: string;
  cost_amount: string;
  method: 'wallet' | 'external';
  wallet_id: number | null;
  wallet_name: string | null;
  cost_expense_id: number | null;
  replaces_id: number | null;
  notes: string | null;
  reversed_at: Date | null;
  reversal_reason: string | null;
  created_at: Date;
}
const PAYMENT_SELECT = `
  SELECT p.id, p.asset_id, p.date::text AS date, p.amount, p.principal_amount, p.cost_amount, p.method, p.wallet_id, w.name AS wallet_name,
         p.cost_expense_id, p.replaces_id, p.notes, p.reversed_at, p.reversal_reason, p.created_at
    FROM asset_payments p LEFT JOIN wallets w ON w.id = p.wallet_id`;

async function linesOf(q: Queryable, assetIds: number[]): Promise<Map<number, AssetPlanLineRecord[]>> {
  const out = new Map<number, AssetPlanLineRecord[]>();
  if (!assetIds.length) return out;
  const { rows } = await q.query<LineRow>(`SELECT ${LINE_COLUMNS} FROM asset_payment_lines WHERE asset_id = ANY ($1) ORDER BY id`, [assetIds]);
  for (const r of rows) out.set(r.asset_id, [...(out.get(r.asset_id) ?? []), toLine(r)]);
  return out;
}

async function paymentsOf(q: Queryable, assetIds: number[]): Promise<Map<number, AssetPlanPaymentRecord[]>> {
  const out = new Map<number, AssetPlanPaymentRecord[]>();
  if (!assetIds.length) return out;
  const [{ rows }, { rows: allocs }] = await Promise.all([
    q.query<PaymentRow>(`${PAYMENT_SELECT} WHERE p.asset_id = ANY ($1) ORDER BY p.date DESC, p.id DESC`, [assetIds]),
    q.query<{ payment_id: number; line_id: number; amount: string }>(
      'SELECT a.payment_id, a.line_id, a.amount FROM asset_payment_allocations a JOIN asset_payments p ON p.id = a.payment_id WHERE p.asset_id = ANY ($1) ORDER BY a.line_id',
      [assetIds],
    ),
  ]);
  const byPayment = new Map<number, { lineId: number; amount: string }[]>();
  for (const a of allocs) byPayment.set(a.payment_id, [...(byPayment.get(a.payment_id) ?? []), { lineId: a.line_id, amount: Money.of(a.amount).toString() }]);
  for (const r of rows) {
    const p: AssetPlanPaymentRecord = {
      id: r.id,
      date: r.date,
      amount: Money.of(r.amount).toString(),
      principalAmount: Money.of(r.principal_amount).toString(),
      costAmount: Money.of(r.cost_amount).toString(),
      method: r.method,
      walletId: r.wallet_id,
      walletName: r.wallet_name,
      costExpenseId: r.cost_expense_id,
      replacesId: r.replaces_id,
      notes: r.notes,
      reversedAt: r.reversed_at ? new Date(r.reversed_at).toISOString() : null,
      reversalReason: r.reversal_reason,
      createdAt: new Date(r.created_at).toISOString(),
      allocations: byPayment.get(r.id) ?? [],
    };
    out.set(r.asset_id, [...(out.get(r.asset_id) ?? []), p]);
  }
  return out;
}

/** The plans of several assets (an asset with no line has none). */
export async function plansFor(q: Queryable, assets: { id: number; details: Record<string, unknown> }[], todayDate: IsoDate = today()): Promise<Map<number, AssetPlan>> {
  const ids = assets.map((a) => a.id);
  const [lines, payments] = await Promise.all([linesOf(q, ids), paymentsOf(q, ids)]);
  const out = new Map<number, AssetPlan>();
  for (const a of assets) {
    const l = lines.get(a.id);
    if (l?.length) out.set(a.id, buildAssetPlan(l, payments.get(a.id) ?? [], deliveryDateOf(a.details), todayDate));
  }
  return out;
}

interface AssetHead {
  id: number;
  name: string;
  status: string;
  category: string;
  details: Record<string, unknown>;
}
async function assetHead(q: Queryable, id: number, lock = false): Promise<AssetHead> {
  const { rows } = await q.query<AssetHead>(`SELECT id, name, status, category, details FROM assets WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  if (!rows[0]) throw new NotFoundError('الأصل غير موجود');
  return rows[0];
}

interface YearRow {
  id: number;
  year: number;
  will_use: boolean | null;
  used_amount: string;
  unused_amount: string;
  override_amount: string | null;
  due_date: string;
  line_id: number | null;
  notes: string | null;
}
const YEAR_COLUMNS = 'id, year, will_use, used_amount, unused_amount, override_amount, due_date::text AS due_date, line_id, notes';

/** A Time Share's years with what is paid of each (from its maintenance line), newest first. */
function yearsOf(rows: YearRow[], plan: AssetPlan): TimeShareYear[] {
  const lines = new Map(plan.lines.map((l) => [l.id, l]));
  return rows
    .map((r) => {
      const base = { willUse: r.will_use, usedAmount: Money.of(r.used_amount).toString(), unusedAmount: Money.of(r.unused_amount).toString(), overrideAmount: r.override_amount === null ? null : Money.of(r.override_amount).toString() };
      const line = r.line_id === null ? undefined : lines.get(r.line_id);
      return {
        id: r.id,
        year: r.year,
        ...base,
        amount: timeShareYearAmount(base),
        dueDate: r.due_date,
        lineId: line ? line.id : null,
        paid: line ? line.paid : '0.00',
        remaining: line ? line.remaining : '0.00',
        status: line ? line.status : null,
        notes: r.notes,
      };
    })
    .sort((a, b) => b.year - a.year);
}

export async function planView(q: Queryable, assetId: number, todayDate: IsoDate = today()): Promise<AssetPlanView> {
  const a = await assetHead(q, assetId);
  const [lines, payments, docs, updates, years] = await Promise.all([
    linesOf(q, [assetId]),
    paymentsOf(q, [assetId]),
    q.query<{ id: number; name: string; content_type: AssetDocumentItem['contentType']; size: number; created_at: Date }>(
      'SELECT id, name, content_type, size, created_at FROM asset_documents WHERE asset_id = $1 ORDER BY id DESC',
      [assetId],
    ),
    q.query<{ id: number; date: string; text: string; created_at: Date }>('SELECT id, date::text AS date, text, created_at FROM asset_updates WHERE asset_id = $1 ORDER BY date DESC, id DESC', [assetId]),
    a.category === 'time_share' ? q.query<YearRow>(`SELECT ${YEAR_COLUMNS} FROM asset_timeshare_years WHERE asset_id = $1`, [assetId]) : Promise.resolve({ rows: [] as YearRow[] }),
  ]);
  const deliveryDate = deliveryDateOf(a.details);
  const plan = buildAssetPlan(lines.get(assetId) ?? [], payments.get(assetId) ?? [], deliveryDate, todayDate);
  return {
    plan,
    timeShareYears: yearsOf(years.rows, plan),
    deliveryDate,
    payments: payments.get(assetId) ?? [],
    documents: docs.rows.map((d) => ({ id: d.id, name: d.name, contentType: d.content_type, size: d.size, createdAt: new Date(d.created_at).toISOString() })),
    updates: updates.rows.map((u) => ({ id: u.id, date: u.date, text: u.text, createdAt: new Date(u.created_at).toISOString() })),
  };
}

// ---------------------------------------------------------------- the schedule

const owned = (a: AssetHead) => {
  if (a.status === 'archived') throw new FinancialRuleError('INVALID_STATE', 'الأصل مؤرشف — استعده أولاً لتعديل جدول السداد');
};

async function assertRoom(q: Queryable, assetId: number, adding: number): Promise<void> {
  const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM asset_payment_lines WHERE asset_id = $1', [assetId]);
  if (rows[0]!.n + adding > ASSET_PLAN_LIMITS.linesPerAsset) {
    throw new FinancialRuleError('INVALID_STATE', `جدول السداد يتسع لـ ${ASSET_PLAN_LIMITS.linesPerAsset} دفعة على الأكثر`);
  }
}

const timingValues = (l: AssetPaymentLineData) =>
  l.timing.mode === 'date' ? [l.timing.dueDate, null, 0, 0] : [null, 'delivery', l.timing.relativeMonths, l.timing.relativeDays];

export function addLine(db: Database, assetId: number, input: AssetPaymentLineData, todayDate: IsoDate = today()): Promise<AssetPlanView> {
  return db.transaction(async (q) => {
    owned(await assetHead(q, assetId, true));
    await assertRoom(q, assetId, 1);
    await q.query(
      `INSERT INTO asset_payment_lines (asset_id, kind, component, label, amount, discount, due_date, relative_to, relative_months, relative_days, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [assetId, input.kind, input.component, input.label, input.amount, input.discount, ...timingValues(input), input.notes],
    );
    return planView(q, assetId, todayDate);
  });
}

/** What payments not reversed have paid of a line. */
async function paidOfLine(q: Queryable, lineId: number): Promise<Money> {
  const { rows } = await q.query<{ paid: string | null }>(
    'SELECT sum(a.amount) AS paid FROM asset_payment_allocations a JOIN asset_payments p ON p.id = a.payment_id WHERE a.line_id = $1 AND p.reversed_at IS NULL',
    [lineId],
  );
  return Money.of(rows[0]?.paid ?? 0);
}

async function lineOf(q: Queryable, assetId: number, lineId: number): Promise<AssetPlanLineRecord> {
  const { rows } = await q.query<LineRow>(`SELECT ${LINE_COLUMNS} FROM asset_payment_lines WHERE id = $1 AND asset_id = $2 FOR UPDATE`, [lineId, assetId]);
  if (!rows[0]) throw new NotFoundError('الدفعة غير موجودة في جدول السداد');
  return toLine(rows[0]);
}

/**
 * Change one line. A line with payments keeps its component (what was paid stays what it was) and can't
 * go below what is paid of it.
 */
export function updateLine(db: Database, assetId: number, lineId: number, input: AssetPaymentLineData, todayDate: IsoDate = today()): Promise<AssetPlanView> {
  return db.transaction(async (q) => {
    owned(await assetHead(q, assetId, true));
    const line = await lineOf(q, assetId, lineId);
    const paid = await paidOfLine(q, lineId);
    if (paid.isPositive()) {
      if (input.component !== line.component) throw new FinancialRuleError('INVALID_STATE', 'سُجّل سداد على هذه الدفعة — لا يمكن تغيير تصنيفها (ثمن / صيانة / رسوم)', { field: 'component' });
      if (Money.of(input.amount).minus(input.discount).lt(paid)) {
        throw new FinancialRuleError('INVALID_INPUT', `المدفوع من هذه الدفعة ${paid.toString()} — لا يمكن أن تقل قيمتها بعد الخصم عنه`, { field: 'amount' });
      }
    }
    await q.query(
      `UPDATE asset_payment_lines SET kind = $3, component = $4, label = $5, amount = $6, discount = $7, due_date = $8, relative_to = $9, relative_months = $10, relative_days = $11, notes = $12
        WHERE id = $1 AND asset_id = $2`,
      [lineId, assetId, input.kind, input.component, input.label, input.amount, input.discount, ...timingValues(input), input.notes],
    );
    return planView(q, assetId, todayDate);
  });
}

/** Move an unpaid line to a new date; the date it had is kept (rescheduled from). */
export function rescheduleLine(db: Database, assetId: number, lineId: number, input: { dueDate: IsoDate; notes: string | null }, todayDate: IsoDate = today()): Promise<AssetPlanView> {
  return db.transaction(async (q) => {
    const a = await assetHead(q, assetId, true);
    owned(a);
    const line = await lineOf(q, assetId, lineId);
    const plan = buildAssetPlan([line], [], deliveryDateOf(a.details), todayDate);
    const before = plan.lines[0]!.resolvedDate;
    const paid = await paidOfLine(q, lineId);
    if (paid.gte(Money.of(line.amount).minus(line.discount))) throw new FinancialRuleError('INVALID_STATE', 'هذه الدفعة مدفوعة بالكامل');
    if (before === input.dueDate) throw new FinancialRuleError('INVALID_INPUT', 'هذا هو موعدها الحالي', { field: 'dueDate' });
    await q.query(
      `UPDATE asset_payment_lines SET due_date = $3, relative_to = NULL, relative_months = 0, relative_days = 0, rescheduled_from = coalesce($4::date, rescheduled_from), notes = coalesce($5, notes)
        WHERE id = $1 AND asset_id = $2`,
      [lineId, assetId, input.dueDate, before, input.notes],
    );
    return planView(q, assetId, todayDate);
  });
}

/** Remove a line nothing has paid (a reversed payment doesn't count; it stays in the history). */
export function deleteLine(db: Database, assetId: number, lineId: number, todayDate: IsoDate = today()): Promise<AssetPlanView> {
  return db.transaction(async (q) => {
    owned(await assetHead(q, assetId, true));
    await lineOf(q, assetId, lineId);
    if ((await paidOfLine(q, lineId)).isPositive()) throw new FinancialRuleError('INVALID_STATE', 'سُجّل سداد على هذه الدفعة — ألغِ السداد أولاً ثم احذفها');
    await q.query('DELETE FROM asset_payment_lines WHERE id = $1 AND asset_id = $2', [lineId, assetId]);
    return planView(q, assetId, todayDate);
  });
}

/** A repeating payment: the rule is kept and its lines written now (each one editable on its own afterwards). */
export function addSeries(db: Database, assetId: number, input: AssetPaymentSeriesData, todayDate: IsoDate = today()): Promise<AssetPlanView> {
  return db.transaction(async (q) => {
    owned(await assetHead(q, assetId, true));
    await assertRoom(q, assetId, input.count);
    const { rows } = await q.query<{ id: number }>(
      `INSERT INTO asset_payment_series (asset_id, kind, component, label, amount, interval_months, count, start_date, day_of_month, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [assetId, input.kind, input.component, input.label, input.amount, input.intervalMonths, input.count, input.startDate, input.dayOfMonth, input.notes],
    );
    const dates = seriesDueDates(input);
    await q.query(
      `INSERT INTO asset_payment_lines (asset_id, series_id, kind, component, label, amount, due_date)
       SELECT $1, $2, $3, $4, $5 || ' ' || n::text, $6, d::date FROM unnest($7::text[]) WITH ORDINALITY AS u(d, n)`,
      [assetId, rows[0]!.id, input.kind, input.component, input.label, input.amount, dates],
    );
    return planView(q, assetId, todayDate);
  });
}

/** Remove what is left of a repeating payment: its unpaid lines (paid ones stay, with their history). */
export function deleteSeries(db: Database, assetId: number, seriesId: number, todayDate: IsoDate = today()): Promise<AssetPlanView> {
  return db.transaction(async (q) => {
    owned(await assetHead(q, assetId, true));
    const { rows } = await q.query<{ id: number }>('SELECT id FROM asset_payment_series WHERE id = $1 AND asset_id = $2', [seriesId, assetId]);
    if (!rows[0]) throw new NotFoundError('الدفعات المتكررة غير موجودة');
    await q.query(
      `DELETE FROM asset_payment_lines l WHERE l.series_id = $1 AND l.asset_id = $2
          AND NOT EXISTS (SELECT 1 FROM asset_payment_allocations a JOIN asset_payments p ON p.id = a.payment_id WHERE a.line_id = l.id AND p.reversed_at IS NULL)`,
      [seriesId, assetId],
    );
    await q.query('DELETE FROM asset_payment_series WHERE id = $1 AND asset_id = $2', [seriesId, assetId]);
    return planView(q, assetId, todayDate);
  });
}

// ---------------------------------------------------------------- payments

/** «صيانة ورسوم الأصول», created once per account (like the installment-costs category). */
async function costsCategory(q: Queryable): Promise<number> {
  const system = await getSystemCategory(q, ASSET_COSTS_CATEGORY_NAME);
  if (system) return system.id;
  const existing = await findNameConflict(q, 'expense_categories', ASSET_COSTS_CATEGORY_NAME, { includeArchived: false });
  if (existing) return existing.id;
  await q.query(`INSERT INTO expense_categories (name, kind, color, is_system, sort_order) VALUES ($1, 'other', '#0f766e', true, 906) ON CONFLICT DO NOTHING`, [ASSET_COSTS_CATEGORY_NAME]);
  return (await getSystemCategory(q, ASSET_COSTS_CATEGORY_NAME))!.id;
}

async function existingPayment(q: Queryable, requestId: string): Promise<{ id: number; asset_id: number } | null> {
  const { rows } = await q.query<{ id: number; asset_id: number }>('SELECT id, asset_id FROM asset_payments WHERE request_id = $1', [requestId]);
  return rows[0] ?? null;
}

/** Record one payment inside the caller's transaction (the asset row is locked). Returns its id. */
async function recordPayment(q: Queryable, a: AssetHead, input: AssetPaymentData, todayDate: IsoDate, replacesId: number | null): Promise<number> {
  if (input.date > todayDate) throw new FinancialRuleError('INVALID_INPUT', 'لا يمكن تسجيل سداد بتاريخ مستقبلي', { field: 'date' });
  const [lines, payments] = await Promise.all([linesOf(q, [a.id]), paymentsOf(q, [a.id])]);
  const plan = buildAssetPlan(lines.get(a.id) ?? [], payments.get(a.id) ?? [], deliveryDateOf(a.details), todayDate);
  if (input.lineId !== null && !plan.lines.some((l) => l.id === input.lineId)) throw new NotFoundError('الدفعة غير موجودة في جدول السداد');
  let parts: ReturnType<typeof allocateAssetPayment>;
  try {
    parts = allocateAssetPayment(plan, input.amount, input.lineId);
  } catch {
    const left = input.lineId === null ? plan.totals.remaining : plan.lines.find((l) => l.id === input.lineId)!.remaining;
    throw new FinancialRuleError('OVERPAYMENT', `المبلغ أكبر من المتبقي (${left})`, { field: 'amount' });
  }
  const principal = Money.sum(parts.filter((p) => p.component === 'principal').map((p) => p.amount));
  const cost = Money.of(input.amount).minus(principal);

  let costExpenseId: number | null = null;
  if (input.method === 'wallet') {
    const wallet = await requireWallet(q, input.walletId!, input.date);
    if (wallet.type === 'card') throw new FinancialRuleError('INVALID_INPUT', 'اختر محفظة نقدية أو بنكية — بطاقة الائتمان لا تُستخدم لسداد أقساط الأصول هنا', { field: 'walletId' });
    if (cost.isPositive()) {
      const { id } = await tx.insertExpenseOnce(q, {
        date: input.date,
        amount: cost.toString(),
        walletId: input.walletId!,
        categoryId: await costsCategory(q),
        description: `صيانة ورسوم — ${a.name}`,
        notes: input.notes,
        applyFee: false,
        feeAmount: '0.00',
        feeRule: null,
        requestId: null,
      });
      costExpenseId = id;
    }
  }
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO asset_payments (asset_id, date, amount, principal_amount, cost_amount, method, wallet_id, cost_expense_id, request_id, replaces_id, notes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [a.id, input.date, input.amount, principal.toString(), cost.toString(), input.method, input.method === 'wallet' ? input.walletId : null, costExpenseId, input.requestId, replacesId, input.notes],
  );
  const id = rows[0]!.id;
  await q.query(
    'INSERT INTO asset_payment_allocations (payment_id, line_id, amount) SELECT $1, l, a FROM unnest($2::int[], $3::numeric[]) AS u(l, a)',
    [id, parts.map((p) => p.lineId), parts.map((p) => p.amount)],
  );
  return id;
}

/** Pay: to one line or the earliest unpaid ones; from a wallet or outside the wallets. A retry returns the first one. */
export function pay(db: Database, assetId: number, input: AssetPaymentData, todayDate: IsoDate = today()): Promise<AssetPlanView> {
  return db.transaction(async (q) => {
    const a = await assetHead(q, assetId, true);
    const done = await existingPayment(q, input.requestId);
    if (done) {
      if (done.asset_id !== assetId) throw new FinancialRuleError('DUPLICATE', 'هذا الطلب سُجّل لأصل آخر');
      return planView(q, assetId, todayDate);
    }
    owned(a);
    await recordPayment(q, a, input, todayDate, null);
    return planView(q, assetId, todayDate);
  });
}

async function reverseInside(q: Queryable, assetId: number, paymentId: number, reason: string): Promise<void> {
  const { rows } = await q.query<{ reversed_at: Date | null; cost_expense_id: number | null }>(
    'SELECT reversed_at, cost_expense_id FROM asset_payments WHERE id = $1 AND asset_id = $2 FOR UPDATE',
    [paymentId, assetId],
  );
  const p = rows[0];
  if (!p) throw new NotFoundError('السداد غير موجود');
  if (p.reversed_at) throw new FinancialRuleError('INVALID_STATE', 'تم إلغاء هذا السداد من قبل');
  if (p.cost_expense_id !== null) {
    await q.query('UPDATE asset_payments SET cost_expense_id = NULL WHERE id = $1', [paymentId]);
    await tx.deleteExpense(q, p.cost_expense_id);
  }
  await q.query('UPDATE asset_payments SET reversed_at = clock_timestamp(), reversal_reason = $2 WHERE id = $1', [paymentId, reason]);
}

/** Reverse a payment: kept in the history with its reason; its wallet movement and expense go. */
export function reversePayment(db: Database, assetId: number, paymentId: number, reason: string, todayDate: IsoDate = today()): Promise<AssetPlanView> {
  return db.transaction(async (q) => {
    await assetHead(q, assetId, true);
    await reverseInside(q, assetId, paymentId, reason);
    return planView(q, assetId, todayDate);
  });
}

/** Correct a payment: the old one reversed (kept) and the corrected one recorded in its place — together or not at all. */
export function correctPayment(db: Database, assetId: number, paymentId: number, input: { reason: string; payment: AssetPaymentData }, todayDate: IsoDate = today()): Promise<AssetPlanView> {
  return db.transaction(async (q) => {
    const a = await assetHead(q, assetId, true);
    const done = await existingPayment(q, input.payment.requestId);
    if (done) return planView(q, assetId, todayDate);
    owned(a);
    await reverseInside(q, assetId, paymentId, input.reason);
    await recordPayment(q, a, input.payment, todayDate, paymentId);
    return planView(q, assetId, todayDate);
  });
}

// ---------------------------------------------------------------- Time Share: maintenance year by year

const timeShare = (a: AssetHead) => {
  if (a.category !== 'time_share') throw new FinancialRuleError('INVALID_STATE', 'الصيانة السنوية بحسب الاستخدام خاصة بالتايم شير');
  owned(a);
};
const detailMoney = (v: unknown) => (typeof v === 'string' && Money.isValid(v) ? Money.of(v).toString() : '0.00');
const detailInt = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : null);

/**
 * Set one year's maintenance: the choice (use / not / undecided), an amount by hand, the due date. The
 * year keeps the two amounts it was first set with; its maintenance line follows (never below what is
 * already paid of it). Other years are untouched.
 */
export function setTimeShareYear(db: Database, assetId: number, input: TimeShareYearData, todayDate: IsoDate = today()): Promise<AssetPlanView> {
  return db.transaction(async (q) => {
    const a = await assetHead(q, assetId, true);
    timeShare(a);
    const { rows } = await q.query<YearRow>(`SELECT ${YEAR_COLUMNS} FROM asset_timeshare_years WHERE asset_id = $1 AND year = $2 FOR UPDATE`, [assetId, input.year]);
    const existing = rows[0];
    const usedAmount = existing ? existing.used_amount : detailMoney(a.details.maintenanceUsed);
    const unusedAmount = existing ? existing.unused_amount : detailMoney(a.details.maintenanceUnused);
    const amount = Money.of(timeShareYearAmount({ willUse: input.willUse, usedAmount, unusedAmount, overrideAmount: input.overrideAmount }));
    const dueDate = input.dueDate ?? existing?.due_date ?? timeShareDueDate(input.year, detailInt(a.details.maintenanceDueMonth), detailInt(a.details.maintenanceDueDay));
    const label = `صيانة ${input.year}`;

    let lineId = existing?.line_id ?? null;
    const paid = lineId === null ? Money.zero() : await paidOfLine(q, lineId);
    if (amount.lt(paid)) throw new FinancialRuleError('INVALID_INPUT', `المدفوع من صيانة ${input.year} هو ${paid.toString()} — لا يمكن أن تقل عنه`, { field: 'overrideAmount' });
    if (amount.isPositive()) {
      if (lineId === null) {
        await assertRoom(q, assetId, 1);
        const { rows: made } = await q.query<{ id: number }>(
          `INSERT INTO asset_payment_lines (asset_id, kind, component, label, amount, due_date) VALUES ($1, 'maintenance', 'maintenance', $2, $3, $4) RETURNING id`,
          [assetId, label, amount.toString(), dueDate],
        );
        lineId = made[0]!.id;
      } else {
        await q.query('UPDATE asset_payment_lines SET amount = $2, discount = 0, due_date = $3, relative_to = NULL, label = $4 WHERE id = $1', [lineId, amount.toString(), dueDate, label]);
      }
    } else if (lineId !== null) {
      await q.query('DELETE FROM asset_payment_lines WHERE id = $1', [lineId]);
      lineId = null;
    }
    if (existing) {
      await q.query('UPDATE asset_timeshare_years SET will_use = $2, override_amount = $3, due_date = $4, line_id = $5, notes = $6 WHERE id = $1', [existing.id, input.willUse, input.overrideAmount, dueDate, lineId, input.notes]);
    } else {
      await q.query(
        'INSERT INTO asset_timeshare_years (asset_id, year, will_use, used_amount, unused_amount, override_amount, due_date, line_id, notes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
        [assetId, input.year, input.willUse, usedAmount, unusedAmount, input.overrideAmount, dueDate, lineId, input.notes],
      );
    }
    return planView(q, assetId, todayDate);
  });
}

/** Remove a year nothing has paid (its maintenance line goes with it). */
export function deleteTimeShareYear(db: Database, assetId: number, year: number, todayDate: IsoDate = today()): Promise<AssetPlanView> {
  return db.transaction(async (q) => {
    timeShare(await assetHead(q, assetId, true));
    const { rows } = await q.query<{ id: number; line_id: number | null }>('SELECT id, line_id FROM asset_timeshare_years WHERE asset_id = $1 AND year = $2 FOR UPDATE', [assetId, year]);
    if (!rows[0]) throw new NotFoundError('لا توجد صيانة مسجلة لهذه السنة');
    if (rows[0].line_id !== null) {
      if ((await paidOfLine(q, rows[0].line_id)).isPositive()) throw new FinancialRuleError('INVALID_STATE', 'سُجّل سداد على صيانة هذه السنة — ألغِ السداد أولاً');
      await q.query('DELETE FROM asset_payment_lines WHERE id = $1', [rows[0].line_id]);
    }
    await q.query('DELETE FROM asset_timeshare_years WHERE id = $1', [rows[0].id]);
    return planView(q, assetId, todayDate);
  });
}

// ---------------------------------------------------------------- documents and updates

export async function addDocument(db: Database, assetId: number, input: AssetDocumentUpload, todayDate: IsoDate = today()): Promise<AssetPlanView> {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(input.data)) throw new ValidationError({ data: 'الملف تالف' });
  const bytes = Buffer.from(input.data, 'base64');
  if (!bytes.length) throw new ValidationError({ data: 'اختر ملفاً' });
  if (bytes.length > ASSET_PLAN_LIMITS.documentBytes) throw new ValidationError({ data: 'الملف كبير — 2 ميجابايت على الأكثر' });
  const sniffed = sniffType(bytes);
  if (!sniffed || sniffed !== input.type) throw new ValidationError({ data: 'الملف بصيغة PDF أو PNG أو JPG أو WEBP' });
  // An image is decoded and re-encoded (no metadata or hidden content); a PDF must not be able to run anything.
  let stored: Buffer = bytes;
  if (sniffed === 'application/pdf') checkPdf(bytes, 'data');
  else stored = (await sanitizeImage(bytes, sniffed, DOCUMENT_IMAGE, 'data')).bytes;
  if (stored.length > ASSET_PLAN_LIMITS.documentBytes) throw new ValidationError({ data: 'الملف كبير — 2 ميجابايت على الأكثر' });
  // The name is a label only (downloads get a name the server chooses): no folders, no control characters.
  const name = input.name.split(/[/\\]/).pop()!.replace(/\p{Cc}/gu, '').trim().slice(0, 120) || 'document';
  return db.transaction(async (q) => {
    await assetHead(q, assetId, true);
    const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM asset_documents WHERE asset_id = $1', [assetId]);
    if (rows[0]!.n >= ASSET_PLAN_LIMITS.documentsPerAsset) throw new FinancialRuleError('INVALID_STATE', `${ASSET_PLAN_LIMITS.documentsPerAsset} مستنداً لكل أصل على الأكثر — احذف مستنداً قديماً أولاً`);
    await q.query('INSERT INTO asset_documents (asset_id, name, content_type, size, data) VALUES ($1, $2, $3, $4, $5)', [assetId, name, input.type, stored.length, stored]);
    return planView(q, assetId, todayDate);
  });
}

export async function getDocument(q: Queryable, assetId: number, documentId: number): Promise<{ name: string; type: string; data: Buffer }> {
  const { rows } = await q.query<{ name: string; content_type: string; data: Uint8Array }>('SELECT name, content_type, data FROM asset_documents WHERE id = $1 AND asset_id = $2', [documentId, assetId]);
  if (!rows[0]) throw new NotFoundError('المستند غير موجود');
  return { name: rows[0].name, type: rows[0].content_type, data: Buffer.from(rows[0].data) };
}

export async function deleteDocument(db: Database, assetId: number, documentId: number, todayDate: IsoDate = today()): Promise<AssetPlanView> {
  const { rows } = await db.query<{ id: number }>('DELETE FROM asset_documents WHERE id = $1 AND asset_id = $2 RETURNING id', [documentId, assetId]);
  if (!rows[0]) throw new NotFoundError('المستند غير موجود');
  return planView(db, assetId, todayDate);
}

export async function addUpdate(db: Database, assetId: number, input: { date: IsoDate; text: string }, todayDate: IsoDate = today()): Promise<AssetPlanView> {
  await assetHead(db, assetId);
  await db.query('INSERT INTO asset_updates (asset_id, date, text) VALUES ($1, $2, $3)', [assetId, input.date, input.text]);
  return planView(db, assetId, todayDate);
}

export async function deleteUpdate(db: Database, assetId: number, updateId: number, todayDate: IsoDate = today()): Promise<AssetPlanView> {
  const { rows } = await db.query<{ id: number }>('DELETE FROM asset_updates WHERE id = $1 AND asset_id = $2 RETURNING id', [updateId, assetId]);
  if (!rows[0]) throw new NotFoundError('التحديث غير موجود');
  return planView(db, assetId, todayDate);
}

export type { AssetDocumentItem, AssetUpdateItem };
