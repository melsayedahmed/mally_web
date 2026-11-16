/**
 * Credit-card installment plans (Buy Now, Pay Later on a card).
 *
 * Accounting — the card's existing model, extended (never a second system):
 * - The purchase is ONE expense on the card's ledger (its wallet), so budgets
 *   and reports count it once and the card's outstanding balance includes it
 *   once. The plan's interest and its administrative fees are their own
 *   expenses on the same ledger (system category «فوائد ورسوم التقسيط»), kept
 *   apart and always equal to what the live schedule charges.
 * - The plan's lines (down payment, installments, an early-settlement line)
 *   decide WHEN that debt is owed. The card service bills them on statements
 *   (statement cards) or makes each one due on its date (purchase_days
 *   cards); lines not billed yet are future obligations. The lines always add
 *   up to the plan's expenses, so nothing is counted twice.
 * - Paying is an ordinary card repayment (a transfer from a wallet), applied
 *   oldest due first like every card payment. A line is paid only when
 *   payments cover it — never because its date passed. requestId makes a
 *   retried payment return the first one.
 * - Changes are history-safe: a line on a closed statement is never rewritten;
 *   rescheduling and early settlement replace only lines not billed yet (kept
 *   as "replaced"); cancelling keeps every line and the reason. Every change is
 *   an event (and audit_log keeps row changes).
 * - Available credit follows the card's figures: by default the purchase's
 *   remaining principal uses the limit (limit_impact 'full') — its interest and
 *   fees only once an installment is billed; an issuer that only counts billed
 *   installments is modelled with limit_impact 'billed'. The obligation always
 *   includes every interest and fee.
 *
 * All reads and writes are in the signed-in user's scope (Row Level Security).
 */
import {
  type CardBillingRules,
  FinancialRuleError,
  INSTALLMENT_COSTS_CATEGORY_NAME,
  type InstallmentDeletePreview,
  type InstallmentDownPaymentUndoPreview,
  type InstallmentDue,
  type InstallmentEvent,
  type InstallmentLine,
  type InstallmentLineDueDate,
  type InstallmentLinePay,
  type InstallmentLinePayment,
  type InstallmentLineUnpay,
  type InstallmentPay,
  type InstallmentPaymentCorrect,
  type InstallmentPaymentMethod,
  type InstallmentPlanCreate,
  type InstallmentPlanCreated,
  type InstallmentPlanDetail,
  type InstallmentPlanSummary,
  type InstallmentPlanUpdate,
  type InstallmentPlansQuery,
  type InstallmentPurchaseDeleted,
  type InstallmentReschedule,
  type InstallmentSettle,
  type InstallmentSettlementPreview,
  type InstallmentsOverview,
  type IsoDate,
  Money,
  type MoneyString,
  type PlanPreview,
  type StatementCreditPreview,
  buildSchedule,
  formatMoney,
  installmentDates,
  installmentStatus,
  planLimitTakenNow,
  planPreview,
  regularChargeDates,
  settlementQuote,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { findNameConflict, getSystemCategory } from '../repositories/reference.repo';
import { type CardRow, type Computed, type LineState, addRepayment, cardRow, creditStatements, getCard, lineAmount, load, reverseRepayment } from './credit-card.service';
import { accountCurrency } from './currency.service';
import { createExpense, deleteExpense } from './expense.service';
import { requireCategory, requireWallet } from './guards';

/**
 * Installments are paid from a wallet in the card's currency (a plan's
 * amounts are in it). A payment from another currency is a conversion with
 * its rate: made as a card payment from the card's page.
 */
async function assertPaysInCardCurrency(q: Queryable, walletId: number, plan: Pick<PlanRow, 'currency' | 'card_name'>): Promise<void> {
  const { rows } = await q.query<{ name: string; currency: string }>('SELECT name, btrim(currency) AS currency FROM wallets WHERE id = $1', [walletId]);
  const w = rows[0];
  if (w && w.currency !== plan.currency) {
    throw new FinancialRuleError(
      'CURRENCY_MISMATCH',
      `«${w.name}» بعملة ${w.currency} وبطاقة «${plan.card_name}» بعملة ${plan.currency} — ادفع الأقساط من محفظة بعملة ${plan.currency}، أو سدّد البطاقة من صفحتها بسعر صرف`,
      { field: 'fromWalletId' },
    );
  }
}

// ---------------------------------------------------------------- rows

interface PlanRow {
  id: number;
  card_id: number;
  card_name: string;
  /** The card's currency: every amount of the plan is in it. */
  currency: string;
  card_status: string;
  description: string;
  purchase_date: string;
  purchase_amount: string;
  down_payment: string;
  installment_count: number;
  first_due_date: string;
  method: InstallmentPlanSummary['method'];
  rate: string | null;
  rate_basis: InstallmentPlanSummary['rateBasis'];
  finance_charge: string | null;
  fees: string;
  fees_timing: InstallmentPlanSummary['feesTiming'];
  limit_impact: InstallmentPlanSummary['limitImpact'];
  early_interest_policy: InstallmentPlanSummary['earlyInterestPolicy'];
  purchase_expense_id: number | null;
  interest_expense_id: number | null;
  fees_expense_id: number | null;
  status: 'active' | 'settled' | 'cancelled';
  settled_on: string | null;
  cancel_reason: string | null;
  notes: string | null;
  created_at: Date;
  category_id: number | null;
  category_name: string | null;
}

const PLAN_SELECT = `
  SELECT p.id, p.card_id, c.name AS card_name, (SELECT btrim(w.currency) FROM wallets w WHERE w.id = c.wallet_id AND w.user_id = c.user_id) AS currency,
         c.status AS card_status, p.description, p.purchase_date::text AS purchase_date, p.purchase_amount,
         p.down_payment, p.installment_count, p.first_due_date::text AS first_due_date, p.method, p.rate, p.rate_basis, p.finance_charge, p.fees,
         p.fees_timing, p.limit_impact, p.early_interest_policy, p.purchase_expense_id, p.interest_expense_id, p.fees_expense_id, p.status,
         p.settled_on::text AS settled_on, p.cancel_reason, p.notes, p.created_at, e.category_id, cat.name AS category_name
    FROM credit_card_installment_plans p
    JOIN credit_cards c ON c.id = p.card_id AND c.user_id = p.user_id
    LEFT JOIN expense_transactions e ON e.id = p.purchase_expense_id AND e.user_id = p.user_id
    LEFT JOIN expense_categories cat ON cat.id = e.category_id AND cat.user_id = e.user_id`;

interface AnyLineRow {
  id: number;
  plan_id: number;
  number: number;
  kind: InstallmentLine['kind'];
  billing_date: string;
  due_date: string;
  principal: string;
  interest: string;
  fees: string;
  statement_id: number | null;
  status: 'scheduled' | 'replaced' | 'cancelled';
}

const planNotFound = () => new NotFoundError('خطة التقسيط غير موجودة');

async function planRow(q: Queryable, id: number, lock = false): Promise<PlanRow> {
  if (lock) await q.query('SELECT id FROM credit_card_installment_plans WHERE id = $1 FOR UPDATE', [id]);
  const { rows } = await q.query<PlanRow>(`${PLAN_SELECT} WHERE p.id = $1`, [id]);
  if (!rows[0]) throw planNotFound();
  return rows[0];
}

async function linesOfPlans(q: Queryable, planIds: number[]): Promise<AnyLineRow[]> {
  if (!planIds.length) return [];
  const { rows } = await q.query<AnyLineRow>(
    `SELECT id, plan_id, number, kind, billing_date::text AS billing_date, due_date::text AS due_date, principal, interest, fees, statement_id, status
       FROM credit_card_installments WHERE plan_id = ANY($1::int[]) ORDER BY plan_id, number, id`,
    [planIds],
  );
  return rows;
}

export const rulesOf = (card: CardRow): CardBillingRules => ({
  repaymentMode: card.repayment_mode,
  repaymentDays: card.repayment_days,
  purchaseDayCounts: card.purchase_day_counts,
  statementClosingDay: card.statement_closing_day,
  dueRule: card.due_rule,
  paymentDueDays: card.payment_due_days,
  paymentDueDay: card.payment_due_day,
});

/** A future installment that rescheduling or early settlement may replace: not billed, its billing date after `date`. */
const isOpen = (l: AnyLineRow, date: IsoDate) => l.status === 'scheduled' && l.kind === 'installment' && l.statement_id === null && l.billing_date > date;

/** The category of the plans' interest and fees (created once per account, like transfer fees). */
async function installmentCostsCategory(q: Queryable): Promise<number> {
  const system = await getSystemCategory(q, INSTALLMENT_COSTS_CATEGORY_NAME);
  if (system) return system.id;
  const existing = await findNameConflict(q, 'expense_categories', INSTALLMENT_COSTS_CATEGORY_NAME, { includeArchived: false });
  if (existing) return existing.id;
  await q.query(
    `INSERT INTO expense_categories (name, kind, color, is_system, sort_order) VALUES ($1, 'other', '#64748b', true, 905) ON CONFLICT DO NOTHING`,
    [INSTALLMENT_COSTS_CATEGORY_NAME],
  );
  return (await getSystemCategory(q, INSTALLMENT_COSTS_CATEGORY_NAME))!.id;
}

async function event(q: Queryable, planId: number, kind: InstallmentEvent['kind'], detail: Record<string, unknown>): Promise<void> {
  await q.query('INSERT INTO credit_card_installment_events (plan_id, kind, detail) VALUES ($1, $2, $3::jsonb)', [planId, kind, JSON.stringify(detail)]);
}

/**
 * Keep a plan's interest / fees expense equal to what its live lines charge:
 * change it by `delta` (create it when there is none, remove it at zero).
 */
async function adjustCost(db: Database, tx: Queryable, plan: PlanRow, card: CardRow, which: 'interest' | 'fees', delta: Money, date: IsoDate): Promise<void> {
  if (delta.isZero()) return;
  const column = which === 'interest' ? 'interest_expense_id' : 'fees_expense_id';
  const id = plan[column];
  if (id === null) {
    if (delta.isNegative()) throw new FinancialRuleError('INVALID_STATE', 'لا توجد تكلفة مسجلة لتخفيضها');
    const created = await createExpense(db, {
      date,
      amount: delta.toString(),
      walletId: card.wallet_id,
      categoryId: await installmentCostsCategory(tx),
      description: `${which === 'interest' ? 'فوائد تقسيط' : 'مصاريف إدارية للتقسيط'} — ${plan.description}`,
      notes: null,
    }, { cardRulesChecked: true });
    await tx.query(`UPDATE credit_card_installment_plans SET ${column} = $2 WHERE id = $1`, [plan.id, created.id]);
    plan[column] = created.id;
    return;
  }
  const { rows } = await tx.query<{ amount: string }>('SELECT amount FROM expense_transactions WHERE id = $1 FOR UPDATE', [id]);
  const next = Money.of(rows[0]!.amount).plus(delta);
  if (next.isNegative()) throw new FinancialRuleError('INVALID_STATE', 'لا يمكن أن تصبح التكلفة بالسالب');
  if (next.isZero()) {
    await tx.query(`UPDATE credit_card_installment_plans SET ${column} = NULL WHERE id = $1`, [plan.id]);
    plan[column] = null;
    await deleteExpense(db, id);
    return;
  }
  await tx.query('UPDATE expense_transactions SET amount = $2 WHERE id = $1', [id, next.toString()]);
}

async function insertLines(
  q: Queryable,
  planId: number,
  lines: { number: number; kind: InstallmentLine['kind']; billingDate: IsoDate; dueDate: IsoDate; principal: string; interest: string; fees: string }[],
): Promise<void> {
  for (const l of lines) {
    await q.query(
      `INSERT INTO credit_card_installments (plan_id, number, kind, billing_date, due_date, principal, interest, fees)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [planId, l.number, l.kind, l.billingDate, l.dueDate, l.principal, l.interest, l.fees],
    );
  }
}

// ---------------------------------------------------------------- views

const NO_STATE: LineState = { paid: '0.00', remaining: '0.00', billed: false, dueDate: '1970-01-01' };

/**
 * The payments assigned to each line: card repayments still in the ledger (a
 * reversed one's link goes with it) and payments recorded without a wallet
 * that were not reversed.
 */
async function linePayments(q: Queryable, lineIds: readonly number[]): Promise<Map<number, InstallmentLinePayment[]>> {
  const out = new Map<number, InstallmentLinePayment[]>();
  if (!lineIds.length) return out;
  const { rows } = await q.query<{
    id: number;
    line_id: number;
    method: InstallmentPaymentMethod;
    transfer_id: number | null;
    date: string;
    amount: string;
    from_wallet_id: number | null;
    from_name: string | null;
    notes: string | null;
  }>(
    `SELECT a.id, a.line_id, a.method, a.transfer_id, COALESCE(t.date, a.date)::text AS date, COALESCE(t.to_amount, t.amount, a.amount) AS amount,
            t.from_wallet_id, w.name AS from_name, a.notes
       FROM credit_card_installment_payments a
       LEFT JOIN wallet_transfers t ON t.id = a.transfer_id AND t.user_id = a.user_id
       LEFT JOIN wallets w ON w.id = t.from_wallet_id AND w.user_id = t.user_id
      WHERE a.line_id = ANY($1::int[]) AND a.reversed_at IS NULL AND (a.method = 'external' OR t.id IS NOT NULL)
      ORDER BY COALESCE(t.date, a.date), a.id`,
    [lineIds],
  );
  for (const r of rows) {
    out.set(r.line_id, [
      ...(out.get(r.line_id) ?? []),
      {
        id: r.id,
        method: r.method,
        transferId: r.transfer_id,
        date: r.date,
        amount: Money.of(r.amount).toString(),
        fromWalletId: r.from_wallet_id,
        fromWalletName: r.from_name,
        notes: r.notes,
      },
    ]);
  }
  return out;
}

function lineView(l: AnyLineRow, states: Map<number, LineState>, today: IsoDate, payments: Map<number, InstallmentLinePayment[]> = new Map()): InstallmentLine {
  const superseded = l.status !== 'scheduled';
  const st = superseded ? NO_STATE : (states.get(l.id) ?? { ...NO_STATE, remaining: lineAmount(l).toString() });
  const dueDate = superseded ? l.due_date : st.dueDate === NO_STATE.dueDate ? l.due_date : st.dueDate;
  return {
    id: l.id,
    number: l.number,
    kind: l.kind,
    billingDate: l.billing_date,
    dueDate,
    principal: Money.of(l.principal).toString(),
    interest: Money.of(l.interest).toString(),
    fees: Money.of(l.fees).toString(),
    amount: lineAmount(l).toString(),
    paid: st.paid,
    remaining: st.remaining,
    status: installmentStatus({ cancelled: superseded, billed: st.billed || l.statement_id !== null, dueDate, paid: st.paid, remaining: st.remaining }, today),
    statementId: l.statement_id,
    locked: superseded || !isOpen(l, today),
    dueDateEditable: !superseded && l.kind === 'installment' && isOpen(l, today) && !Money.of(st.paid).isPositive() && !(payments.get(l.id)?.length ?? 0),
    superseded,
    payments: payments.get(l.id) ?? [],
  };
}

function summarize(
  plan: PlanRow,
  all: AnyLineRow[],
  states: Map<number, LineState>,
  today: IsoDate,
  payments: Map<number, InstallmentLinePayment[]> = new Map(),
): { summary: InstallmentPlanSummary; lines: InstallmentLine[] } {
  const lines = all.map((l) => lineView(l, states, today, payments));
  const live = lines.filter((l) => !l.superseded);
  const sum = (list: InstallmentLine[], pick: (l: InstallmentLine) => string) => Money.sum(list.map(pick));
  const counted = live.filter((l) => l.kind !== 'down_payment');
  const remaining = sum(live, (l) => l.remaining);
  const next = live.filter((l) => Money.of(l.remaining).isPositive()).sort((a, b) => (a.dueDate === b.dueDate ? a.number - b.number : a.dueDate < b.dueDate ? -1 : 1))[0];
  const status: InstallmentPlanSummary['status'] = plan.status === 'active' && live.length && !remaining.isPositive() ? 'completed' : plan.status;
  const rawLines = all.filter((l) => l.status === 'scheduled');
  return {
    lines,
    summary: {
      id: plan.id,
      cardId: plan.card_id,
      cardName: plan.card_name,
      currency: plan.currency,
      description: plan.description,
      categoryId: plan.category_id,
      categoryName: plan.category_name,
      notes: plan.notes,
      purchaseDate: plan.purchase_date,
      purchaseAmount: Money.of(plan.purchase_amount).toString(),
      downPayment: Money.of(plan.down_payment).toString(),
      financed: Money.of(plan.purchase_amount).minus(plan.down_payment).toString(),
      totalInterest: sum(live, (l) => l.interest).toString(),
      totalFees: sum(live, (l) => l.fees).toString(),
      totalPayable: sum(live, (l) => l.amount).toString(),
      count: plan.installment_count,
      method: plan.method,
      rate: plan.rate === null ? null : String(Number(plan.rate)),
      rateBasis: plan.rate_basis,
      financeCharge: plan.finance_charge === null ? null : Money.of(plan.finance_charge).toString(),
      feesTiming: plan.fees_timing,
      limitImpact: plan.limit_impact,
      earlyInterestPolicy: plan.early_interest_policy,
      status,
      paidTotal: sum(live, (l) => l.paid).toString(),
      remaining: remaining.toString(),
      installmentsPaid: counted.filter((l) => l.status === 'paid').length,
      installmentsTotal: counted.length,
      overdue: sum(
        live.filter((l) => l.status === 'overdue'),
        (l) => l.remaining,
      ).toString(),
      next: next ? { dueDate: next.dueDate, amount: next.remaining, number: next.number } : null,
      finalDueDate: live.length ? live.map((l) => l.dueDate).sort().at(-1)! : null,
      settledOn: plan.settled_on,
      cancelReason: plan.cancel_reason,
      canCancel: plan.status === 'active',
      cancelBlockedReason: cancelBlockedReason(plan.status),
      canReschedule: plan.status === 'active' && rawLines.some((l) => isOpen(l, today)),
      canUndoDownPayment:
        plan.status === 'active' && Money.of(plan.down_payment).isPositive() && rawLines.some((l) => l.kind === 'down_payment') && rawLines.some((l) => isOpen(l, today)),
      createdAt: new Date(plan.created_at).toISOString(),
    },
  };
}

/** Why «إلغاء الخطة» isn't offered (null: it is). Lines on closed statements no longer block it — they are credited. */
function cancelBlockedReason(status: PlanRow['status']): string | null {
  if (status === 'settled') return 'سُددت الخطة مبكراً بالكامل — لا توجد أقساط قائمة لإلغائها. يمكنك حذف عملية الشراء نهائياً إن لزم.';
  if (status === 'cancelled') return 'الخطة ملغاة بالفعل.';
  return null;
}

/** Live lines billed on closed statements: what each statement billed of them (credited when they are reversed). */
function billedOnStatements(lines: readonly AnyLineRow[]): Map<number, Money> {
  const out = new Map<number, Money>();
  for (const l of lines) {
    if (l.status !== 'scheduled' || l.statement_id === null) continue;
    out.set(l.statement_id, (out.get(l.statement_id) ?? Money.zero()).plus(lineAmount(l)));
  }
  return out;
}

async function creditPreview(q: Queryable, amounts: ReadonlyMap<number, Money>): Promise<StatementCreditPreview[]> {
  if (!amounts.size) return [];
  const { rows } = await q.query<{ id: number; period_end: string }>('SELECT id, period_end::text AS period_end FROM credit_card_statements WHERE id = ANY($1::int[]) ORDER BY period_end', [
    [...amounts.keys()],
  ]);
  return rows.map((r) => ({ statementId: r.id, periodEnd: r.period_end, amount: amounts.get(r.id)!.toString() }));
}

/** Line states of every card the plans are on (each card synced and allocated once). */
async function statesFor(q: Queryable, cardIds: Iterable<number>, today: IsoDate): Promise<Map<number, LineState>> {
  const out = new Map<number, LineState>();
  for (const id of new Set(cardIds)) {
    const computed: Computed = await load(q, await cardRow(q, id), today);
    for (const [k, v] of computed.lineStates) out.set(k, v);
  }
  return out;
}

export async function getPlan(q: Queryable, id: number, today: IsoDate): Promise<InstallmentPlanDetail> {
  const plan = await planRow(q, id);
  const states = await statesFor(q, [plan.card_id], today);
  const rows = await linesOfPlans(q, [id]);
  const { summary, lines } = summarize(plan, rows, states, today, await linePayments(q, rows.map((l) => l.id)));
  const assignedTo = new Map(lines.flatMap((l) => l.payments.filter((p) => p.transferId !== null).map((p) => [p.transferId!, { lineId: l.id, paymentId: p.id }] as const)));
  const [events, payments] = await Promise.all([
    q.query<{ id: number; kind: InstallmentEvent['kind']; detail: Record<string, unknown>; created_at: Date }>(
      'SELECT id, kind, detail, created_at FROM credit_card_installment_events WHERE plan_id = $1 ORDER BY id DESC',
      [id],
    ),
    q.query<{ id: number; method: InstallmentPaymentMethod; date: string; amount: string; from_name: string | null; reversed_at: Date | null; reason: string | null; line_id: number | null }>(
      `SELECT * FROM (
         SELECT t.id, 'wallet' AS method, t.date::text AS date, coalesce(t.to_amount, t.amount) AS amount, w.name AS from_name, NULL::timestamptz AS reversed_at, NULL::text AS reason, NULL::int AS line_id
           FROM wallet_transfers t
           JOIN credit_cards c ON c.wallet_id = t.to_wallet_id AND c.user_id = t.user_id
           LEFT JOIN wallets w ON w.id = t.from_wallet_id AND w.user_id = t.user_id
          WHERE c.id = $1 AND t.date >= $2
         UNION ALL
         SELECT r.transfer_id, 'wallet', r.date::text, r.amount, r.from_wallet_name, r.reversed_at, r.reason, NULL
           FROM credit_card_repayment_reversals r
          WHERE r.card_id = $1 AND r.date >= $2
         UNION ALL
         SELECT e.id, 'external', e.date::text, e.amount, NULL, e.reversed_at, e.reversal_reason, e.line_id
           FROM credit_card_installment_payments e JOIN credit_card_installments l ON l.id = e.line_id
          WHERE l.plan_id = $3 AND e.method = 'external'
       ) x ORDER BY date DESC, id DESC LIMIT 100`,
      [plan.card_id, plan.purchase_date, plan.id],
    ),
  ]);
  return {
    ...summary,
    lines,
    events: events.rows.map((e) => ({ id: e.id, kind: e.kind, detail: e.detail, createdAt: new Date(e.created_at).toISOString() })),
    payments: payments.rows.map((p) => ({
      method: p.method,
      transferId: p.method === 'wallet' ? p.id : null,
      paymentId: p.method === 'external' ? p.id : p.reversed_at ? null : (assignedTo.get(p.id)?.paymentId ?? null),
      date: p.date,
      amount: Money.of(p.amount).toString(),
      fromWalletName: p.from_name,
      reversedAt: p.reversed_at ? new Date(p.reversed_at).toISOString() : null,
      reversalReason: p.reason,
      lineId: p.reversed_at ? null : p.method === 'external' ? p.line_id : (assignedTo.get(p.id)?.lineId ?? null),
    })),
  };
}

export async function listPlans(q: Queryable, f: InstallmentPlansQuery, today: IsoDate): Promise<InstallmentsOverview> {
  const { rows: plans } = await q.query<PlanRow>(`${PLAN_SELECT} ORDER BY (p.status = 'cancelled'), p.purchase_date DESC, p.id DESC`);
  const states = await statesFor(
    q,
    plans.map((p) => p.card_id),
    today,
  );
  const lines = await linesOfPlans(
    q,
    plans.map((p) => p.id),
  );
  const byPlan = new Map<number, AnyLineRow[]>();
  for (const l of lines) byPlan.set(l.plan_id, [...(byPlan.get(l.plan_id) ?? []), l]);
  const all = plans.map((p) => ({ plan: p, ...summarize(p, byPlan.get(p.id) ?? [], states, today) }));

  const open = all.filter((x) => x.summary.status !== 'cancelled' && Money.of(x.summary.remaining).isPositive());
  const liveLines = open.flatMap((x) => x.lines.filter((l) => !l.superseded).map((l) => ({ x, l })));
  const owing = liveLines.filter(({ l }) => Money.of(l.remaining).isPositive());
  const sum = (list: typeof owing) => Money.sum(list.map(({ l }) => l.remaining)).toString();
  const due = ({ x, l }: (typeof owing)[number]): InstallmentDue => ({
    planId: x.summary.id,
    lineId: l.id,
    cardId: x.summary.cardId,
    cardName: x.summary.cardName,
    currency: x.summary.currency,
    description: x.summary.description,
    number: l.number,
    count: x.summary.count,
    kind: l.kind,
    dueDate: l.dueDate,
    amount: l.amount,
    remaining: l.remaining,
    status: l.status,
  });
  const byDue = (a: (typeof owing)[number], b: (typeof owing)[number]) => (a.l.dueDate === b.l.dueDate ? a.l.id - b.l.id : a.l.dueDate < b.l.dueDate ? -1 : 1);
  const month = today.slice(0, 7);

  const filtered = all.filter(({ summary: s, lines: ls }) => {
    if (f.cardId && s.cardId !== f.cardId) return false;
    if (f.status === 'open' && !(s.status === 'active' || (s.status === 'settled' && Money.of(s.remaining).isPositive()))) return false;
    if (f.status && f.status !== 'open' && s.status !== f.status) return false;
    if (f.minCount && s.count < f.minCount) return false;
    if (f.maxCount && s.count > f.maxCount) return false;
    if (f.dueFrom || f.dueTo) {
      const inRange = ls.some((l) => !l.superseded && (!f.dueFrom || l.dueDate >= f.dueFrom) && (!f.dueTo || l.dueDate <= f.dueTo));
      if (!inRange) return false;
    }
    return true;
  });

  const shown = new Set(filtered.map((x) => x.summary.id));
  // Per currency: plans on cards of different currencies are never added together.
  const totalsIn = (currency: string): InstallmentsOverview['totals'] => {
    const lines = owing.filter(({ x }) => x.summary.currency === currency);
    const plansIn = open.filter((x) => x.summary.currency === currency);
    return {
      remaining: sum(lines),
      billedRemaining: sum(lines.filter(({ l }) => l.status !== 'upcoming')),
      scheduled: sum(lines.filter(({ l }) => l.status === 'upcoming')),
      dueThisMonth: sum(lines.filter(({ l }) => l.dueDate.slice(0, 7) === month)),
      overdue: sum(lines.filter(({ l }) => l.status === 'overdue')),
      activePlans: plansIn.length,
      monthlyCommitment: Money.sum(
        plansIn.map((x) => {
          const n = x.lines.filter((l) => !l.superseded && Money.of(l.remaining).isPositive()).sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1))[0];
          return n ? n.amount : '0';
        }),
      ).toString(),
    };
  };
  const account = await accountCurrency(q);
  const currencies = [account, ...new Set(open.map((x) => x.summary.currency).filter((c) => c !== account))];
  return {
    today,
    plans: filtered.map((x) => x.summary),
    totals: totalsIn(account),
    totalsByCurrency: currencies.map((currency) => ({ currency, ...totalsIn(currency) })),
    // The lists follow the filters (the totals above are the whole account's).
    upcoming: owing
      .filter(({ x }) => shown.has(x.summary.id))
      .filter(({ l }) => l.status !== 'overdue')
      .sort(byDue)
      .slice(0, 30)
      .map(due),
    overdue: owing
      .filter(({ x }) => shown.has(x.summary.id))
      .filter(({ l }) => l.status === 'overdue')
      .sort(byDue)
      .map(due),
  };
}

// ---------------------------------------------------------------- create

const termsOf = (input: Pick<InstallmentPlanCreate, 'count' | 'method' | 'rate' | 'rateBasis' | 'financeCharge' | 'fees' | 'feesTiming'>) => ({
  count: input.count,
  method: input.method,
  rate: input.rate,
  rateBasis: input.rateBasis,
  financeCharge: input.financeCharge,
  fees: input.fees,
  feesTiming: input.feesTiming,
});

function previewOf(card: CardRow, input: InstallmentPlanCreate): PlanPreview {
  return planPreview(
    { ...termsOf(input), purchaseAmount: input.amount, downPayment: input.downPayment, purchaseDate: input.date, firstDueDate: input.firstDueDate },
    rulesOf(card),
  );
}

/** What the plan takes from the available credit now (full: the principal — interest and fees only once billed). */
const limitTakenNow = (p: PlanPreview, impact: InstallmentPlanCreate['limitImpact'], today: IsoDate) => planLimitTakenNow(p.lines, impact, today);

export interface PlanPreviewResult {
  preview: PlanPreview;
  available: MoneyString;
  /** Available credit after this plan (negative = above the limit). */
  availableAfter: MoneyString;
  overLimit: boolean;
  overLimitPolicy: 'block' | 'warn';
}

/** The plan exactly as it would be saved (server calculation), with its effect on the available credit. */
export async function previewPlan(q: Queryable, cardId: number, input: InstallmentPlanCreate, today: IsoDate): Promise<PlanPreviewResult> {
  const card = await cardRow(q, cardId);
  const preview = previewOf(card, input);
  const { summary } = await load(q, card, today);
  const after = Money.of(card.credit_limit).minus(summary.figures.limitUsed).minus(limitTakenNow(preview, input.limitImpact, today));
  return { preview, available: summary.figures.available, availableAfter: after.toString(), overLimit: after.isNegative(), overLimitPolicy: card.over_limit_policy };
}

/**
 * Record a purchase paid in installments: the purchase (+ interest, + fees)
 * on the card's ledger and its schedule, in one transaction. A retried
 * request (same requestId) returns the first plan.
 */
export function createPlan(db: Database, cardId: number, input: InstallmentPlanCreate, today: IsoDate): Promise<InstallmentPlanCreated> {
  return db.transaction(async (tx) => {
    const card = await cardRow(tx, cardId, true);
    if (input.requestId) {
      const { rows } = await tx.query<{ id: number }>('SELECT id FROM credit_card_installment_plans WHERE request_id = $1 AND card_id = $2', [input.requestId, cardId]);
      if (rows[0]) return { plan: await getPlan(tx, rows[0].id, today), overLimit: false };
    }
    if (card.status !== 'active') throw new FinancialRuleError('INVALID_STATE', card.status === 'archived' ? 'البطاقة مؤرشفة' : 'البطاقة موقوفة مؤقتاً — لا يمكن تسجيل مشتريات عليها');
    if (input.date < card.opening_date) throw new FinancialRuleError('INVALID_INPUT', `تاريخ الشراء قبل بداية متابعة البطاقة (${card.opening_date})`, { field: 'date' });
    await requireCategory(tx, input.categoryId);
    const preview = previewOf(card, input);
    const { summary } = await load(tx, card, today);
    const overLimit = Money.of(summary.figures.limitUsed).plus(limitTakenNow(preview, input.limitImpact, today)).gt(card.credit_limit);
    if (overLimit && card.over_limit_policy === 'block') {
      throw new FinancialRuleError('INVALID_INPUT', `إجمالي الخطة يتجاوز الحد المتاح على البطاقة (المتاح ${formatMoney(summary.figures.available, { currency: card.currency })})`, { field: 'amount' });
    }

    const purchase = await createExpense(db, { date: input.date, amount: input.amount, walletId: card.wallet_id, categoryId: input.categoryId, description: input.description, notes: input.notes }, { cardRulesChecked: true });
    const costs = async (amount: string, label: string) =>
      Money.of(amount).isPositive()
        ? (await createExpense(db, { date: input.date, amount, walletId: card.wallet_id, categoryId: await installmentCostsCategory(tx), description: `${label} — ${input.description}`, notes: null }, { cardRulesChecked: true })).id
        : null;
    const interestId = await costs(preview.totalInterest, 'فوائد تقسيط');
    const feesId = await costs(preview.totalFees, 'مصاريف إدارية للتقسيط');

    const { rows } = await tx.query<{ id: number }>(
      `INSERT INTO credit_card_installment_plans (card_id, description, purchase_date, purchase_amount, down_payment, installment_count, first_due_date, method, rate,
                                                  rate_basis, finance_charge, fees, fees_timing, limit_impact, early_interest_policy, purchase_expense_id,
                                                  interest_expense_id, fees_expense_id, notes, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20) RETURNING id`,
      [
        cardId,
        input.description,
        input.date,
        input.amount,
        input.downPayment,
        input.count,
        input.firstDueDate,
        input.method,
        input.rate,
        input.rateBasis,
        input.financeCharge,
        input.fees,
        input.feesTiming,
        input.limitImpact,
        input.earlyInterestPolicy,
        purchase.id,
        interestId,
        feesId,
        input.notes ?? null,
        input.requestId ?? null,
      ],
    );
    const planId = rows[0]!.id;
    await insertLines(tx, planId, preview.lines);
    await event(tx, planId, 'created', {
      purchaseAmount: preview.purchaseAmount,
      downPayment: preview.downPayment,
      financed: preview.financed,
      totalInterest: preview.totalInterest,
      totalFees: preview.totalFees,
      totalPayable: preview.totalPayable,
      count: preview.count,
      regularAmount: preview.regularAmount,
      method: input.method,
      rate: input.rate,
      rateBasis: input.rateBasis,
      firstDueDate: preview.firstDueDate,
      finalDueDate: preview.finalDueDate,
    });
    return { plan: await getPlan(tx, planId, today), overLimit };
  });
}

// ---------------------------------------------------------------- edit, reschedule

/** Description, category and notes (no amount changes; the purchase expense follows). */
export function updatePlan(db: Database, id: number, input: InstallmentPlanUpdate, today: IsoDate): Promise<InstallmentPlanDetail> {
  return db.transaction(async (tx) => {
    const plan = await planRow(tx, id, true);
    if (plan.status === 'cancelled') throw new FinancialRuleError('INVALID_STATE', 'الخطة ملغاة');
    await requireCategory(tx, input.categoryId);
    await tx.query('UPDATE credit_card_installment_plans SET description = $2, notes = $3 WHERE id = $1', [id, input.description, input.notes ?? null]);
    await tx.query('UPDATE expense_transactions SET description = $2, category_id = $3, notes = $4 WHERE id = $1', [plan.purchase_expense_id, input.description, input.categoryId, input.notes ?? null]);
    if (plan.interest_expense_id) await tx.query('UPDATE expense_transactions SET description = $2 WHERE id = $1', [plan.interest_expense_id, `فوائد تقسيط — ${input.description}`]);
    if (plan.fees_expense_id) await tx.query('UPDATE expense_transactions SET description = $2 WHERE id = $1', [plan.fees_expense_id, `مصاريف إدارية للتقسيط — ${input.description}`]);
    await event(tx, id, 'edited', {
      before: { description: plan.description, categoryId: plan.category_id, notes: plan.notes },
      after: { description: input.description, categoryId: input.categoryId, notes: input.notes ?? null },
    });
    return getPlan(tx, id, today);
  });
}

/**
 * New terms for the installments not billed yet: their remaining principal
 * (and fees) is scheduled again. Billed and paid lines stay exactly as they
 * are; the replaced lines are kept. The plan's interest follows the new
 * schedule.
 */
export function reschedulePlan(db: Database, id: number, input: InstallmentReschedule, today: IsoDate): Promise<InstallmentPlanDetail> {
  return db.transaction(async (tx) => {
    const plan = await planRow(tx, id, true);
    if (plan.status !== 'active') throw new FinancialRuleError('INVALID_STATE', 'لا يمكن إعادة جدولة خطة غير نشطة');
    const card = await cardRow(tx, plan.card_id, true);
    await load(tx, card, today); // bill what is due first
    const all = await linesOfPlans(tx, [id]);
    const open = all.filter((l) => isOpen(l, today));
    if (!open.length) throw new FinancialRuleError('INVALID_STATE', 'لا توجد أقساط مستقبلية لم تُفوتر بعد لإعادة جدولتها');
    const kept = all.filter((l) => l.status === 'scheduled' && !open.includes(l));
    const lastKeptDue = kept.map((l) => l.due_date).sort().at(-1);
    if (input.firstDueDate <= today || (lastKeptDue && input.firstDueDate <= lastKeptDue)) {
      throw new FinancialRuleError('INVALID_INPUT', `موعد أول قسط جديد بعد اليوم${lastKeptDue ? ` وبعد آخر قسط مُفوتر (${lastKeptDue})` : ''}`, { field: 'firstDueDate' });
    }
    const keptInstallments = kept.filter((l) => l.kind === 'installment').length;
    if (keptInstallments + input.count > 240) throw new FinancialRuleError('INVALID_INPUT', 'عدد الأقساط كبير جداً', { field: 'count' });

    const principal = Money.sum(open.map((l) => l.principal));
    const fees = Money.sum(open.map((l) => l.fees));
    const oldInterest = Money.sum(open.map((l) => l.interest));
    const schedule = buildSchedule({ ...termsOf({ ...input, fees: fees.toString(), feesTiming: plan.fees_timing }), principal });
    const dates = installmentDates(today, input.firstDueDate, input.count, rulesOf(card));
    const start = Math.max(0, ...kept.map((l) => l.number)) + 1;

    await tx.query("UPDATE credit_card_installments SET status = 'replaced', replaced_at = now() WHERE id = ANY($1::int[])", [open.map((l) => l.id)]);
    await insertLines(
      tx,
      id,
      schedule.lines.map((l, k) => ({ number: start + k, kind: 'installment' as const, ...l, ...dates[k]! })),
    );
    await adjustCost(db, tx, plan, card, 'interest', Money.of(schedule.totalInterest).minus(oldInterest), plan.purchase_date);
    await tx.query('UPDATE credit_card_installment_plans SET installment_count = $2, method = $3, rate = $4, rate_basis = $5, finance_charge = $6 WHERE id = $1', [
      id,
      keptInstallments + input.count,
      input.method,
      input.rate,
      input.rateBasis,
      input.financeCharge,
    ]);
    await event(tx, id, 'rescheduled', {
      reason: input.reason ?? null,
      before: { lines: open.length, principal: principal.toString(), interest: oldInterest.toString(), fees: fees.toString(), method: plan.method, rate: plan.rate, rateBasis: plan.rate_basis },
      after: {
        count: input.count,
        method: input.method,
        rate: input.rate,
        rateBasis: input.rateBasis,
        financeCharge: input.financeCharge,
        interest: schedule.totalInterest,
        regularAmount: schedule.regularAmount,
        firstDueDate: dates[0]!.dueDate,
        finalDueDate: dates.at(-1)!.dueDate,
      },
    });
    return getPlan(tx, id, today);
  });
}

// ---------------------------------------------------------------- early settlement

async function settlementData(q: Queryable, plan: PlanRow, card: CardRow, input: Pick<InstallmentSettle, 'date' | 'accruedInterest' | 'settlementFee'>, today: IsoDate) {
  if (plan.status !== 'active') throw new FinancialRuleError('INVALID_STATE', 'لا يمكن تسوية خطة غير نشطة');
  if (input.date > today) throw new FinancialRuleError('INVALID_INPUT', 'تاريخ السداد المبكر لا يكون في المستقبل', { field: 'date' });
  if (input.date < plan.purchase_date) throw new FinancialRuleError('INVALID_INPUT', 'تاريخ السداد المبكر قبل تاريخ الشراء', { field: 'date' });
  await load(q, card, today);
  const all = await linesOfPlans(q, [plan.id]);
  const open = all.filter((l) => isOpen(l, input.date));
  if (!open.length) throw new FinancialRuleError('INVALID_STATE', 'لا توجد أقساط مستقبلية لم تُفوتر بعد — سدّد المستحق من البطاقة');
  const quote = settlementQuote(open, plan.early_interest_policy, input.accruedInterest, input.settlementFee);
  const dueDate = card.repayment_mode === 'statement' ? regularChargeDates(input.date, rulesOf(card)).dueDate : input.date;
  return { all, open, quote, dueDate };
}

export async function previewSettlement(q: Queryable, id: number, input: InstallmentSettle, today: IsoDate): Promise<InstallmentSettlementPreview> {
  const plan = await planRow(q, id);
  const card = await cardRow(q, plan.card_id);
  const { quote, dueDate } = await settlementData(q, plan, card, input, today);
  return { ...quote, date: input.date, policy: plan.early_interest_policy, dueDate };
}

/**
 * Settle the plan early: every installment not billed yet becomes one
 * settlement line (remaining principal + the interest the agreement keeps +
 * accrued interest + fees). Optionally paid at once from a wallet.
 */
export function settlePlan(db: Database, id: number, input: InstallmentSettle, today: IsoDate): Promise<InstallmentPlanDetail> {
  return db.transaction(async (tx) => {
    const plan = await planRow(tx, id, true);
    if (input.requestId && plan.status === 'settled') {
      const { rows } = await tx.query("SELECT 1 FROM credit_card_installment_events WHERE plan_id = $1 AND kind = 'settled' AND detail->>'requestId' = $2", [id, input.requestId]);
      if (rows.length) return getPlan(tx, id, today);
    }
    const card = await cardRow(tx, plan.card_id, true);
    const { all, open, quote, dueDate } = await settlementData(tx, plan, card, input, today);
    await tx.query("UPDATE credit_card_installments SET status = 'replaced', replaced_at = now() WHERE id = ANY($1::int[])", [open.map((l) => l.id)]);
    await insertLines(tx, id, [
      {
        number: Math.max(0, ...all.filter((l) => l.status === 'scheduled').map((l) => l.number)) + 1,
        kind: 'settlement',
        billingDate: input.date,
        dueDate,
        principal: quote.remainingPrincipal,
        interest: Money.of(quote.interestKept).plus(quote.accruedInterest).toString(),
        fees: Money.of(quote.feesKept).plus(quote.settlementFee).toString(),
      },
    ]);
    await adjustCost(db, tx, plan, card, 'interest', Money.of(quote.interestChange), input.date);
    await adjustCost(db, tx, plan, card, 'fees', Money.of(quote.settlementFee), input.date);
    await tx.query("UPDATE credit_card_installment_plans SET status = 'settled', settled_on = $2 WHERE id = $1", [id, input.date]);
    await event(tx, id, 'settled', { ...quote, date: input.date, dueDate, policy: plan.early_interest_policy, requestId: input.requestId ?? null, paidFromWalletId: input.fromWalletId });
    if (input.fromWalletId) {
      await assertPaysInCardCurrency(tx, input.fromWalletId, plan);
      await addRepayment(db, card.id, { fromWalletId: input.fromWalletId, date: input.date, amount: quote.total, notes: `سداد مبكر — ${plan.description}`, requestId: input.requestId }, today);
      await recordPaidLines(tx, card.id, today);
    }
    return getPlan(tx, id, today);
  });
}

// ---------------------------------------------------------------- cancel

/**
 * Cancel a plan none of whose lines is on a closed statement (e.g. the
 * purchase was returned): its purchase, interest and fees expenses are
 * removed; the plan and every line are kept as cancelled, with the reason.
 * Payments already made stay on the card (applied to what else is owed, or a
 * credit balance). A plan already billed is settled early instead.
 */
export function cancelPlan(db: Database, id: number, reason: string, today: IsoDate): Promise<InstallmentPlanDetail> {
  return db.transaction(async (tx) => {
    const plan = await planRow(tx, id, true);
    if (plan.status !== 'active') throw new FinancialRuleError('INVALID_STATE', 'لا يمكن إلغاء خطة غير نشطة');
    const card = await cardRow(tx, plan.card_id, true);
    await load(tx, card, today); // bill what is due first
    const removed = await cancelCore(db, tx, plan, reason, 'plan_cancelled', `إلغاء خطة تقسيط: ${plan.description}`);
    await event(tx, id, 'cancelled', { reason, ...removed });
    await load(tx, card, today);
    return getPlan(tx, id, today);
  });
}

/**
 * Cancel a plan's records: its expenses (purchase, interest, fees) leave the card, its scheduled lines are
 * kept as cancelled. A line already billed on a closed statement stays on it as printed; the statement is
 * credited with it (what it owes drops by the line), so the card's figures follow the removed expenses.
 */
async function cancelCore(
  db: Database,
  tx: Queryable,
  plan: PlanRow,
  reason: string,
  creditKind: 'plan_cancelled' | 'purchase_deleted',
  creditLabel: string,
): Promise<{ removedExpenses: number; removedTotal: MoneyString; creditedTotal: MoneyString }> {
  const expenses = [plan.purchase_expense_id, plan.interest_expense_id, plan.fees_expense_id].filter((e): e is number => e !== null);
  const amounts = (await tx.query<{ amount: string }>('SELECT amount FROM expense_transactions WHERE id = ANY($1::int[])', [expenses])).rows;
  const creditedTotal = await creditStatements(tx, billedOnStatements(await linesOfPlans(tx, [plan.id])), creditKind, creditLabel);
  await tx.query(
    `UPDATE credit_card_installment_plans SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2,
            purchase_expense_id = NULL, interest_expense_id = NULL, fees_expense_id = NULL WHERE id = $1`,
    [plan.id, reason],
  );
  await tx.query("UPDATE credit_card_installments SET status = 'cancelled' WHERE plan_id = $1 AND status = 'scheduled'", [plan.id]);
  for (const e of expenses) await deleteExpense(db, e);
  return { removedExpenses: expenses.length, removedTotal: Money.sum(amounts.map((a) => a.amount)).toString(), creditedTotal };
}

// ---------------------------------------------------------------- delete the purchase

/**
 * What deleting a purchase permanently («حذف عملية الشراء نهائياً») would do:
 * - every payment made to its installments is reversed once by its own method (a wallet payment with the
 *   card's reversal — the money back to its wallet; a payment recorded without a wallet marked reversed);
 * - installments billed on closed statements: those statements stay as printed and are credited with them;
 * - the purchase, interest and fees expenses leave the card, and the plan, its schedule and its history
 *   are deleted (audit_log keeps the rows).
 * General card payments that reached it (applied oldest due first) are not this purchase's: they stay on
 * the card. Blocked, with the reason, only when a payment's own reversal is refused (e.g. paid from another
 * card and billed on that card's closed statement).
 */
async function deletePreview(q: Queryable, id: number, today: IsoDate): Promise<InstallmentDeletePreview> {
  const plan = await planRow(q, id);
  const detail = await getPlan(q, id, today);
  const blockers: string[] = [];
  const title = (l: InstallmentLine) => lineName(l);
  const pooled = Money.sum(detail.lines.filter((l) => !l.superseded).map((l) => Money.max(Money.zero(), Money.of(l.paid).minus(Money.sum(l.payments.map((x) => x.amount)))).toString()));
  const reversals = detail.lines.flatMap((l) =>
    l.payments.map((x) => ({ lineId: l.id, lineTitle: title(l), method: x.method, amount: x.amount, date: x.date, fromWalletName: x.fromWalletName, transferId: x.transferId })),
  );
  if (reversals.some((r) => r.method === 'wallet')) {
    const credits = (await getCard(q, plan.card_id, today)).credits;
    for (const r of reversals.filter((x) => x.method === 'wallet')) {
      const credit = credits.find((c) => c.isRepayment && c.sourceId === r.transferId);
      if (credit && !credit.canReverse) blockers.push(`سداد ${r.lineTitle} (${formatMoney(r.amount, { currency: detail.currency })} من ${r.fromWalletName ?? 'محفظة'}): ${credit.reverseBlockedReason ?? 'لا يمكن التراجع عنه'}`);
    }
  }
  const refunds = new Map<string, Money>();
  for (const r of reversals) if (r.method === 'wallet') refunds.set(r.fromWalletName ?? 'محفظة', (refunds.get(r.fromWalletName ?? 'محفظة') ?? Money.zero()).plus(r.amount));
  const expenses = [plan.purchase_expense_id, plan.interest_expense_id, plan.fees_expense_id].filter((e): e is number => e !== null);
  const amounts = (await q.query<{ amount: string }>('SELECT amount FROM expense_transactions WHERE id = ANY($1::int[])', [expenses])).rows;
  const live = detail.lines.filter((l) => !l.superseded);
  return {
    planId: id,
    description: detail.description,
    cardName: detail.cardName,
    purchaseAmount: detail.purchaseAmount,
    count: detail.count,
    paidLines: live.filter((l) => l.status === 'paid').length,
    unpaidLines: live.filter((l) => l.status !== 'paid').length,
    totalInterest: detail.totalInterest,
    totalFees: detail.totalFees,
    expensesTotal: Money.sum(amounts.map((a) => a.amount)).toString(),
    reversals: reversals.map(({ transferId: _, ...r }) => r),
    walletRefunds: [...refunds].map(([walletName, amount]) => ({ walletName, amount: amount.toString() })),
    statementCredits: await creditPreview(q, billedOnStatements(await linesOfPlans(q, [id]))),
    pooledPaid: pooled.toString(),
    blockers,
    canDelete: blockers.length === 0,
  };
}

export function previewDeletePurchase(db: Database, id: number, today: IsoDate): Promise<InstallmentDeletePreview> {
  return db.transaction(async (tx) => {
    const plan = await planRow(tx, id);
    await load(tx, await cardRow(tx, plan.card_id), today); // what is due is billed, as the deletion would see it
    return deletePreview(tx, id, today);
  });
}

/**
 * Delete the purchase permanently, in one transaction (the plan and the card locked): reverse every
 * payment tied to it, credit the closed statements that billed it, remove its expenses, then delete the
 * plan with its schedule, events and payment links. Refused, with nothing changed, when the preview has
 * a blocker; a repeated request finds nothing to delete.
 */
export function deletePurchase(db: Database, id: number, reason: string, today: IsoDate): Promise<InstallmentPurchaseDeleted> {
  return db.transaction(async (tx) => {
    const plan = await planRow(tx, id, true);
    const card = await cardRow(tx, plan.card_id, true);
    await load(tx, card, today); // bill what is due first
    const preview = await deletePreview(tx, id, today);
    if (!preview.canDelete) throw new FinancialRuleError('LINKED_RECORD', preview.blockers.join(' — '));
    const detail = await getPlan(tx, id, today);
    for (const l of detail.lines) for (const p of l.payments) await reverseLinePayment(db, tx, plan, p, `حذف عملية الشراء: ${reason}`, today);
    let creditedTotal = '0.00';
    if (plan.status !== 'cancelled') {
      ({ creditedTotal } = await cancelCore(db, tx, plan, reason, 'purchase_deleted', `حذف عملية الشراء: ${plan.description}`));
    }
    // The plan's rows: payment links, events, lines, then the plan (each deletion goes to audit_log).
    await tx.query('DELETE FROM credit_card_installment_payments WHERE line_id IN (SELECT id FROM credit_card_installments WHERE plan_id = $1)', [id]);
    await tx.query('DELETE FROM credit_card_installment_events WHERE plan_id = $1', [id]);
    await tx.query('DELETE FROM credit_card_installments WHERE plan_id = $1', [id]);
    await tx.query('DELETE FROM credit_card_installment_plans WHERE id = $1', [id]);
    await load(tx, card, today);
    return { deleted: true, planId: id, cardId: plan.card_id, creditedTotal };
  });
}

// ---------------------------------------------------------------- undo the down payment

/**
 * The plan's open installments and how they would carry the down payment (shared by the preview and the
 * undo). The down payment is financed on its own at the plan's terms over those installments (a fixed
 * finance charge stays what was agreed: no extra charge), and each open installment carries its share on
 * top of what it already had — so they keep their dates and earlier amounts, and interest only follows
 * the added principal.
 */
async function downPaymentUndoData(q: Queryable, plan: PlanRow, today: IsoDate) {
  const all = await linesOfPlans(q, [plan.id]);
  const dp = all.find((l) => l.kind === 'down_payment' && l.status === 'scheduled') ?? null;
  const open = all.filter((l) => isOpen(l, today)).sort((x, y) => x.number - y.number);
  const blockers: string[] = [];
  if (plan.status !== 'active') blockers.push('الخطة غير نشطة');
  if (!Money.of(plan.down_payment).isPositive() || !dp) blockers.push('لا توجد دفعة مقدمة مسجلة على هذه الخطة');
  if (!open.length) blockers.push('لا توجد أقساط مستقبلية لم تُفوتر بعد لتحمل مبلغ المقدم — استخدم إلغاء الخطة أو حذف عملية الشراء');
  let added: { principal: string; interest: string; fees: string }[] | null = null;
  let addedInterest = Money.zero();
  if (!blockers.length) {
    const share = buildSchedule({
      count: open.length,
      method: plan.method,
      rate: plan.rate,
      rateBasis: plan.rate_basis,
      financeCharge: plan.method === 'fixed_charge' ? '0.00' : plan.finance_charge,
      fees: '0.00',
      feesTiming: plan.fees_timing,
      principal: Money.of(dp!.principal),
    });
    addedInterest = Money.of(share.totalInterest).plus(dp!.interest);
    added = share.lines.map((l, k) => ({
      principal: l.principal,
      // The down payment's own interest and fees (if it carried any) go with the first open installment.
      interest: k === 0 ? Money.of(l.interest).plus(dp!.interest).toString() : l.interest,
      fees: k === 0 ? Money.of(l.fees).plus(dp!.fees).toString() : l.fees,
    }));
  }
  const after = added ? open.map((l, k) => Money.of(lineAmount(l)).plus(added![k]!.principal).plus(added![k]!.interest).plus(added![k]!.fees)) : [];
  return { dp, open, blockers, added, addedInterest, after };
}

async function downPaymentPreview(q: Queryable, plan: PlanRow, today: IsoDate): Promise<InstallmentDownPaymentUndoPreview & { data: Awaited<ReturnType<typeof downPaymentUndoData>> }> {
  const data = await downPaymentUndoData(q, plan, today);
  const blockers = [...data.blockers];
  let reversals: InstallmentDownPaymentUndoPreview['reversals'] = [];
  let pooled = Money.zero();
  if (data.dp) {
    const { line } = await lineDetail(q, plan.id, data.dp.id, today);
    reversals = line.payments.map((x) => ({ method: x.method, amount: x.amount, date: x.date, fromWalletName: x.fromWalletName }));
    pooled = Money.max(Money.zero(), Money.of(line.paid).minus(Money.sum(line.payments.map((x) => x.amount))));
    if (line.payments.some((x) => x.method === 'wallet')) {
      const credits = (await getCard(q, plan.card_id, today)).credits;
      for (const x of line.payments.filter((p) => p.method === 'wallet')) {
        const credit = credits.find((c) => c.isRepayment && c.sourceId === x.transferId);
        if (credit && !credit.canReverse) blockers.push(`سداد الدفعة المقدمة (${formatMoney(x.amount, { currency: plan.currency })}): ${credit.reverseBlockedReason ?? 'لا يمكن التراجع عنه'}`);
      }
    }
  }
  return {
    planId: plan.id,
    downPayment: Money.of(plan.down_payment).toString(),
    reversals,
    statementCredits: data.dp ? await creditPreview(q, billedOnStatements([data.dp])) : [],
    pooledPaid: pooled.toString(),
    openInstallments: data.open.length,
    regularBefore: data.open[0] ? lineAmount(data.open[0]).toString() : null,
    regularAfter: data.after[0] ? data.after[0].toString() : null,
    interestBefore: Money.sum(data.open.map((l) => l.interest)).toString(),
    interestAfter: Money.sum(data.open.map((l) => l.interest)).plus(data.added ? data.addedInterest.minus(data.dp!.interest) : Money.zero()).toString(),
    blockers,
    canUndo: blockers.length === 0,
    data,
  };
}

export function previewUndoDownPayment(db: Database, id: number, today: IsoDate): Promise<InstallmentDownPaymentUndoPreview> {
  return db.transaction(async (tx) => {
    const plan = await planRow(tx, id);
    const card = await cardRow(tx, plan.card_id);
    await load(tx, card, today);
    const { data: _, ...preview } = await downPaymentPreview(tx, plan, today);
    return preview;
  });
}

/**
 * «التراجع عن تسجيل المقدم»: the down payment returns to the financed amount. In one transaction (the plan
 * and card locked): every payment made to the down payment is reversed by its own method; the down
 * payment line is cancelled (a closed statement that billed it is credited, its printed balance stays);
 * the installments not billed yet are scheduled again with the same terms on principal + down payment
 * (the plan's interest expense follows the new schedule). The purchase amount, billed and paid
 * installments are unchanged. A repeated request finds no down payment and changes nothing.
 */
export function undoDownPayment(db: Database, id: number, reason: string, today: IsoDate): Promise<InstallmentPlanDetail> {
  return db.transaction(async (tx) => {
    const plan = await planRow(tx, id, true);
    const card = await cardRow(tx, plan.card_id, true);
    await load(tx, card, today); // bill what is due first
    const preview = await downPaymentPreview(tx, plan, today);
    if (!preview.canUndo) throw new FinancialRuleError(Money.of(plan.down_payment).isPositive() ? 'LINKED_RECORD' : 'INVALID_STATE', preview.blockers.join(' — '));
    const { dp, open, added, addedInterest } = preview.data;
    const { line } = await lineDetail(tx, plan.id, dp!.id, today);
    for (const p of line.payments) await reverseLinePayment(db, tx, plan, p, `التراجع عن تسجيل المقدم: ${reason}`, today);
    const credited = await creditStatements(tx, billedOnStatements([dp!]), 'down_payment_undone', `التراجع عن مقدم: ${plan.description}`);
    await tx.query("UPDATE credit_card_installments SET status = 'cancelled' WHERE id = $1", [dp!.id]);
    // Each open installment is replaced by itself plus its share (same number and dates; the old one kept as history).
    await tx.query("UPDATE credit_card_installments SET status = 'replaced', replaced_at = now() WHERE id = ANY($1::int[])", [open.map((l) => l.id)]);
    await insertLines(
      tx,
      id,
      open.map((l, k) => ({
        number: l.number,
        kind: 'installment' as const,
        billingDate: l.billing_date,
        dueDate: l.due_date,
        principal: Money.of(l.principal).plus(added![k]!.principal).toString(),
        interest: Money.of(l.interest).plus(added![k]!.interest).toString(),
        fees: Money.of(l.fees).plus(added![k]!.fees).toString(),
      })),
    );
    // The interest expense follows the added interest (the down payment's own interest moved, not added).
    await adjustCost(db, tx, plan, card, 'interest', addedInterest.minus(dp!.interest), plan.purchase_date);
    await tx.query('UPDATE credit_card_installment_plans SET down_payment = 0 WHERE id = $1', [id]);
    await event(tx, id, 'rescheduled', {
      action: 'down_payment_undone',
      reason,
      downPayment: Money.of(plan.down_payment).toString(),
      reversedPayments: preview.reversals,
      statementCredited: credited,
      before: { lines: open.length, interest: preview.interestBefore, regularAmount: preview.regularBefore },
      after: { lines: open.length, interest: preview.interestAfter, regularAmount: preview.regularAfter },
    });
    await load(tx, card, today);
    return getPlan(tx, id, today);
  });
}

// ---------------------------------------------------------------- payments

/** Note (once per line) the plan lines payments have fully covered — the source of "installment paid" notices. */
export async function recordPaidLines(q: Queryable, cardId: number, today: IsoDate): Promise<void> {
  const { lineStates } = await load(q, await cardRow(q, cardId), today);
  const paid = [...lineStates].filter(([, s]) => !Money.of(s.remaining).isPositive()).map(([id]) => id);
  if (!paid.length) return;
  await q.query(
    `INSERT INTO credit_card_installment_events (plan_id, kind, line_id, detail)
     SELECT l.plan_id, 'paid', l.id, jsonb_build_object('number', l.number, 'amount', (l.principal + l.interest + l.fees)::text)
       FROM credit_card_installments l WHERE l.id = ANY($1::int[])
     ON CONFLICT (line_id) WHERE kind = 'paid' DO NOTHING`,
    [paid],
  );
}

/**
 * Pay installments: one card repayment of the selected lines' remaining
 * amounts (or of a custom amount — a partial payment), from a wallet. Like
 * every card payment it is applied to the oldest amount due on the card
 * first. A retried request (same requestId) returns the first payment.
 */
export function payInstallments(db: Database, id: number, input: InstallmentPay, today: IsoDate): Promise<{ plan: InstallmentPlanDetail; transferId: number }> {
  return db.transaction(async (tx) => {
    const plan = await planRow(tx, id, true);
    if (input.requestId) {
      // A retried payment returns the first one (checked before anything else: its lines are paid by now).
      const { rows } = await tx.query<{ id: number }>(
        'SELECT t.id FROM wallet_transfers t JOIN credit_cards c ON c.wallet_id = t.to_wallet_id AND c.user_id = t.user_id WHERE t.request_id = $1 AND c.id = $2',
        [input.requestId, plan.card_id],
      );
      if (rows[0]) return { plan: await getPlan(tx, id, today), transferId: rows[0].id };
    }
    if (plan.status === 'cancelled') throw new FinancialRuleError('INVALID_STATE', 'الخطة ملغاة');
    let amount = input.amount;
    if (amount === null) {
      const detail = await getPlan(tx, id, today);
      const chosen = detail.lines.filter((l) => input.lineIds.includes(l.id) && !l.superseded);
      if (chosen.length !== new Set(input.lineIds).size) throw new FinancialRuleError('INVALID_INPUT', 'قسط غير موجود في هذه الخطة', { field: 'lineIds' });
      const total = Money.sum(chosen.map((l) => l.remaining));
      if (!total.isPositive()) throw new FinancialRuleError('INVALID_INPUT', 'الأقساط المختارة مدفوعة بالكامل', { field: 'lineIds' });
      amount = total.toString();
    }
    await assertPaysInCardCurrency(tx, input.fromWalletId, plan);
    const res = await addRepayment(db, plan.card_id, { fromWalletId: input.fromWalletId, date: input.date, amount, notes: `أقساط — ${plan.description}`, requestId: input.requestId }, today);
    await recordPaidLines(tx, plan.card_id, today);
    return { plan: await getPlan(tx, id, today), transferId: res.transferId };
  });
}

// ---------------------------------------------------------------- one installment

/**
 * Control over ONE installment line. Paid status always comes from card
 * payments (never a flag). Paying records a payment assigned to the line (it
 * pays that line first), either from a wallet (a card repayment: its wallet
 * transfer) or without any wallet (an 'external' payment: the card's debt
 * falls, no wallet moves). Marking unpaid reverses the line's payments (a
 * wallet payment with the card's own reversal; an external one is marked
 * reversed): kept in history with the reason, the card (and the wallet) back
 * once. Correcting reverses one and records the corrected payment,
 * atomically. The plan row is locked, so concurrent changes to one plan run
 * one at a time.
 */
async function lineForUpdate(q: Queryable, lineId: number): Promise<{ line: AnyLineRow; plan: PlanRow }> {
  const { rows } = await q.query<AnyLineRow>(
    `SELECT id, plan_id, number, kind, billing_date::text AS billing_date, due_date::text AS due_date, principal, interest, fees, statement_id, status
       FROM credit_card_installments WHERE id = $1`,
    [lineId],
  );
  if (!rows[0]) throw new NotFoundError('القسط غير موجود');
  const plan = await planRow(q, rows[0].plan_id, true);
  if (plan.status === 'cancelled') throw new FinancialRuleError('INVALID_STATE', 'الخطة ملغاة');
  if (rows[0].status !== 'scheduled') throw new FinancialRuleError('INVALID_STATE', 'هذا القسط استُبدل بإعادة جدولة أو سداد مبكر؛ لا يُعدَّل');
  return { line: rows[0], plan };
}

const lineName = (l: Pick<AnyLineRow, 'kind' | 'number'>) => (l.kind === 'down_payment' ? 'الدفعة المقدمة' : l.kind === 'settlement' ? 'السداد المبكر' : `القسط ${l.number}`);

async function lineDetail(q: Queryable, planId: number, lineId: number, today: IsoDate): Promise<{ detail: InstallmentPlanDetail; line: InstallmentLine }> {
  const detail = await getPlan(q, planId, today);
  return { detail, line: detail.lines.find((l) => l.id === lineId)! };
}

async function assign(q: Queryable, lineId: number, transferId: number): Promise<number> {
  const { rows } = await q.query<{ id: number }>('INSERT INTO credit_card_installment_payments (line_id, transfer_id) VALUES ($1, $2) RETURNING id', [lineId, transferId]);
  return rows[0]!.id;
}

/** A request already recorded on this card (either method): a retry returns the first payment. */
async function recordedRequest(q: Queryable, cardId: number, requestId: string): Promise<boolean> {
  const { rows } = await q.query(
    `SELECT 1 FROM wallet_transfers t JOIN credit_cards c ON c.wallet_id = t.to_wallet_id AND c.user_id = t.user_id WHERE t.request_id = $1 AND c.id = $2
     UNION ALL
     SELECT 1 FROM credit_card_installment_payments WHERE request_id = $1`,
    [requestId, cardId],
  );
  return rows.length > 0;
}

interface LinePaymentInput {
  method: InstallmentPaymentMethod;
  fromWalletId: number | null;
  date: IsoDate;
  amount: MoneyString;
  notes: string | null;
  requestId?: string;
}

/**
 * Record one payment of a line. 'wallet': a card repayment (the wallet is
 * deducted once, by its transfer) assigned to the line. 'external': no
 * transfer, no wallet — the payment row itself pays the line and lowers the
 * card's debt (the card's 'card_external_payment' movement). Both follow the
 * card's rules: an active card, not before its opening, not above what it owes.
 */
async function recordLinePayment(
  db: Database,
  q: Queryable,
  plan: PlanRow,
  line: AnyLineRow,
  input: LinePaymentInput,
  correction: boolean,
  today: IsoDate,
): Promise<{ paymentId: number; transferId: number | null }> {
  const label = `${lineName(line)} — ${plan.description}${correction ? ' (تصحيح)' : ''}`;
  if (input.method === 'wallet') {
    const notes = input.notes ? `${label} — ${input.notes}` : label;
    await assertPaysInCardCurrency(q, input.fromWalletId!, plan);
    const res = await addRepayment(db, plan.card_id, { fromWalletId: input.fromWalletId!, date: input.date, amount: input.amount, notes, requestId: input.requestId }, today);
    return { paymentId: await assign(q, line.id, res.transferId), transferId: res.transferId };
  }
  const card = await cardRow(q, plan.card_id, true);
  if (card.status === 'archived') throw new FinancialRuleError('INVALID_STATE', 'البطاقة مؤرشفة');
  await requireWallet(q, card.wallet_id, input.date, `البطاقة "${card.name}"`, { incoming: true, currency: 'any' });
  const { summary } = await load(q, card, today);
  if (Money.of(input.amount).gt(summary.figures.outstanding)) {
    throw new FinancialRuleError('INVALID_INPUT', `المبلغ أكبر من المستحق على البطاقة (${formatMoney(summary.figures.outstanding, { currency: card.currency })})`, { field: 'amount' });
  }
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO credit_card_installment_payments (line_id, method, date, amount, notes, request_id) VALUES ($1, 'external', $2, $3, $4, $5) RETURNING id`,
    [line.id, input.date, input.amount, input.notes, input.requestId ?? null],
  );
  return { paymentId: rows[0]!.id, transferId: null };
}

/** Undo one payment of a line: a wallet payment by the card's reversal (money back to its wallet once); an external one is marked reversed (kept). */
async function reverseLinePayment(db: Database, q: Queryable, plan: PlanRow, p: InstallmentLinePayment, reason: string, today: IsoDate): Promise<void> {
  if (p.method === 'wallet') {
    await reverseRepayment(db, plan.card_id, p.transferId!, { reason }, today);
    return;
  }
  await cardRow(q, plan.card_id, true);
  const { rows } = await q.query('UPDATE credit_card_installment_payments SET reversed_at = now(), reversal_reason = $2 WHERE id = $1 AND reversed_at IS NULL RETURNING id', [p.id, reason]);
  if (!rows.length) throw new FinancialRuleError('DUPLICATE', 'تم التراجع عن هذا السداد من قبل');
}

const paymentLog = (p: InstallmentLinePayment) => ({ method: p.method, paymentId: p.id, transferId: p.transferId, date: p.date, amount: p.amount, fromWalletName: p.fromWalletName });

/** Pay ONE installment (its remaining amount, or part of it), from a wallet or without any wallet. A retried request returns the first payment. */
export function payLine(db: Database, lineId: number, input: InstallmentLinePay, today: IsoDate): Promise<InstallmentPlanDetail> {
  return db.transaction(async (tx) => {
    const { line, plan } = await lineForUpdate(tx, lineId);
    if (input.requestId && (await recordedRequest(tx, plan.card_id, input.requestId))) return getPlan(tx, plan.id, today);
    const { line: view } = await lineDetail(tx, plan.id, lineId, today);
    if (!Money.of(view.remaining).isPositive()) throw new FinancialRuleError('DUPLICATE', `${lineName(line)} مدفوع بالكامل`, { field: 'amount' });
    const amount = input.amount ?? view.remaining;
    if (Money.of(amount).gt(view.remaining)) throw new FinancialRuleError('INVALID_INPUT', `المبلغ أكبر من المتبقي على ${lineName(line)} (${formatMoney(view.remaining, { currency: plan.currency })})`, { field: 'amount' });
    const paid = await recordLinePayment(db, tx, plan, line, { ...input, amount }, false, today);
    await event(tx, plan.id, 'payment_assigned', { action: 'paid', lineId, number: line.number, method: input.method, ...paid, amount: Money.of(amount).toString(), date: input.date });
    await recordPaidLines(tx, plan.card_id, today);
    return getPlan(tx, plan.id, today);
  });
}

/** Mark an installment unpaid: every payment assigned to it is reversed (kept with the reason; the card, and a wallet, back once). */
export function unpayLine(db: Database, lineId: number, input: InstallmentLineUnpay, today: IsoDate): Promise<InstallmentPlanDetail> {
  return db.transaction(async (tx) => {
    const { line, plan } = await lineForUpdate(tx, lineId);
    const { line: view } = await lineDetail(tx, plan.id, lineId, today);
    if (!view.payments.length) {
      if (Money.of(view.paid).isPositive()) {
        throw new FinancialRuleError(
          'LINKED_RECORD',
          `${lineName(line)} مسدد ضمن سداد عام للبطاقة (يُوزَّع على الأقدم استحقاقاً). اربط ذلك السداد بهذا القسط أولاً، أو تراجع عنه من صفحة البطاقة`,
        );
      }
      throw new FinancialRuleError('INVALID_STATE', `${lineName(line)} غير مدفوع`);
    }
    for (const p of view.payments) await reverseLinePayment(db, tx, plan, p, input.reason, today);
    await event(tx, plan.id, 'payment_assigned', { action: 'unpaid', lineId, number: line.number, reason: input.reason, payments: view.payments.map(paymentLog) });
    return getPlan(tx, plan.id, today);
  });
}

/**
 * Move ONE unpaid installment not billed yet to a new due date. Its billing date follows the card's rule
 * (statement cards: the statement whose due date it becomes), never inside a closed statement's period.
 * Paid and billed installments, and every payment's own date, stay as they are. Reminders, the card's
 * dues and reports read the lines, so they follow.
 */
export function moveLineDueDate(db: Database, lineId: number, input: InstallmentLineDueDate, today: IsoDate): Promise<InstallmentPlanDetail> {
  return db.transaction(async (tx) => {
    const { line, plan } = await lineForUpdate(tx, lineId);
    if (plan.status !== 'active') throw new FinancialRuleError('INVALID_STATE', 'لا يمكن تعديل خطة غير نشطة');
    const card = await cardRow(tx, plan.card_id, true);
    await load(tx, card, today); // bill what is due first
    const { line: view } = await lineDetail(tx, plan.id, lineId, today);
    if (!view.dueDateEditable) {
      throw new FinancialRuleError(
        'INVALID_STATE',
        view.kind !== 'installment'
          ? `لا يمكن نقل موعد ${lineName(line)}`
          : Money.of(view.paid).isPositive() || view.payments.length
            ? `${lineName(line)} عليه سداد — تراجع عن السداد أولاً لتغيير موعده`
            : `${lineName(line)} مُفوتر بالفعل أو موعد فوترته اليوم أو قبله — لا يُغيَّر موعده`,
      );
    }
    if (input.dueDate <= today) throw new FinancialRuleError('INVALID_INPUT', 'الموعد الجديد بعد اليوم', { field: 'dueDate' });
    const [dates] = installmentDates(plan.purchase_date, input.dueDate, 1, rulesOf(card));
    const { rows: closed } = await tx.query<{ period_end: string }>('SELECT max(period_end)::text AS period_end FROM credit_card_statements WHERE card_id = $1', [card.id]);
    const lastClosed = closed[0]?.period_end ?? null;
    if (dates!.billingDate <= today || (lastClosed && dates!.billingDate <= lastClosed)) {
      throw new FinancialRuleError('INVALID_INPUT', 'هذا الموعد يقع في فترة كشف مغلق أو حالية — اختر موعداً لاحقاً', { field: 'dueDate' });
    }
    if (dates!.billingDate === line.billing_date && dates!.dueDate === line.due_date) return getPlan(tx, plan.id, today);
    await tx.query('UPDATE credit_card_installments SET billing_date = $2, due_date = $3 WHERE id = $1', [lineId, dates!.billingDate, dates!.dueDate]);
    await event(tx, plan.id, 'edited', {
      action: 'due_date_changed',
      lineId,
      number: line.number,
      before: { billingDate: line.billing_date, dueDate: line.due_date },
      after: { billingDate: dates!.billingDate, dueDate: dates!.dueDate },
    });
    await tx.query('UPDATE credit_card_installment_plans SET first_due_date = LEAST(first_due_date, $2::date) WHERE id = $1', [plan.id, dates!.dueDate]);
    return getPlan(tx, plan.id, today);
  });
}

/** Correct one payment of an installment (date, amount, method, source): reversed and recorded again in one step. */
export function correctLinePayment(db: Database, lineId: number, paymentId: number, input: InstallmentPaymentCorrect, today: IsoDate): Promise<InstallmentPlanDetail> {
  return db.transaction(async (tx) => {
    const { line, plan } = await lineForUpdate(tx, lineId);
    if (input.requestId && (await recordedRequest(tx, plan.card_id, input.requestId))) return getPlan(tx, plan.id, today);
    const before = (await lineDetail(tx, plan.id, lineId, today)).line.payments.find((p) => p.id === paymentId);
    if (!before) throw new NotFoundError('هذا السداد غير مرتبط بهذا القسط');
    await reverseLinePayment(db, tx, plan, before, input.reason, today);
    const { line: view } = await lineDetail(tx, plan.id, lineId, today);
    if (Money.of(input.amount).gt(view.remaining)) throw new FinancialRuleError('INVALID_INPUT', `المبلغ أكبر من المتبقي على ${lineName(line)} (${formatMoney(view.remaining, { currency: plan.currency })})`, { field: 'amount' });
    const paid = await recordLinePayment(db, tx, plan, line, input, true, today);
    await event(tx, plan.id, 'payment_assigned', {
      action: 'corrected',
      lineId,
      number: line.number,
      reason: input.reason,
      from: paymentLog(before),
      to: { method: input.method, ...paid, date: input.date, amount: Money.of(input.amount).toString() },
    });
    await recordPaidLines(tx, plan.card_id, today);
    return getPlan(tx, plan.id, today);
  });
}

/** Assign an existing card payment to this installment (or move it here from another one): no money moves. */
export function assignLinePayment(db: Database, lineId: number, transferId: number, today: IsoDate): Promise<InstallmentPlanDetail> {
  return db.transaction(async (tx) => {
    const { line, plan } = await lineForUpdate(tx, lineId);
    const { rows } = await tx.query<{ amount: string; line_id: number | null; plan_id: number | null }>(
      `SELECT coalesce(t.to_amount, t.amount) AS amount, a.line_id, l.plan_id FROM wallet_transfers t
         JOIN credit_cards c ON c.wallet_id = t.to_wallet_id AND c.user_id = t.user_id
         LEFT JOIN credit_card_installment_payments a ON a.transfer_id = t.id
         LEFT JOIN credit_card_installments l ON l.id = a.line_id
        WHERE t.id = $1 AND c.id = $2`,
      [transferId, plan.card_id],
    );
    const t = rows[0];
    if (!t) throw new NotFoundError('السداد غير موجود على بطاقة هذه الخطة');
    if (t.line_id === lineId) return getPlan(tx, plan.id, today);
    // What is already assigned to this line plus this payment must fit in the installment.
    const { line: view } = await lineDetail(tx, plan.id, lineId, today);
    const assignedHere = Money.sum(view.payments.map((p) => p.amount));
    if (assignedHere.plus(t.amount).gt(view.amount)) {
      throw new FinancialRuleError('INVALID_INPUT', `السداد (${formatMoney(t.amount, { currency: plan.currency })}) أكبر مما بقي من ${lineName(line)} لربطه (${formatMoney(Money.of(view.amount).minus(assignedHere).toString(), { currency: plan.currency })})`, { field: 'transferId' });
    }
    if (t.line_id === null) await assign(tx, lineId, transferId);
    else await tx.query('UPDATE credit_card_installment_payments SET line_id = $2 WHERE transfer_id = $1', [transferId, lineId]);
    await event(tx, plan.id, 'payment_assigned', { action: 'assigned', lineId, number: line.number, transferId, amount: Money.of(t.amount).toString(), fromLineId: t.line_id });
    if (t.plan_id !== null && t.plan_id !== plan.id) await event(tx, t.plan_id, 'payment_assigned', { action: 'moved_out', lineId: t.line_id, transferId, toPlanId: plan.id });
    await recordPaidLines(tx, plan.card_id, today);
    return getPlan(tx, plan.id, today);
  });
}

/**
 * Change an installment's number (a label: its due date, amount and payments
 * stay). Numbers stay unique: the installment holding the new number takes this
 * one's old number. Only regular installments, within 1 … the plan's count.
 */
export function renumberLine(db: Database, lineId: number, number: number, today: IsoDate): Promise<InstallmentPlanDetail> {
  return db.transaction(async (tx) => {
    const { line, plan } = await lineForUpdate(tx, lineId);
    if (line.kind !== 'installment') throw new FinancialRuleError('INVALID_INPUT', `${lineName(line)} ليس قسطاً مرقماً`, { field: 'number' });
    const { rows } = await tx.query<{ id: number; number: number }>(
      `SELECT id, number FROM credit_card_installments WHERE plan_id = $1 AND status = 'scheduled' AND kind = 'installment' ORDER BY number`,
      [plan.id],
    );
    const max = Math.max(plan.installment_count, ...rows.map((r) => r.number));
    if (number < 1 || number > max) throw new FinancialRuleError('INVALID_INPUT', `رقم القسط بين 1 و${max} في هذه الخطة`, { field: 'number' });
    if (number === line.number) return getPlan(tx, plan.id, today);
    const holder = rows.find((r) => r.number === number && r.id !== lineId);
    if (holder) {
      // Swap through a free number (installment numbers are unique per plan at every step).
      await tx.query('UPDATE credit_card_installments SET number = 32000 WHERE id = $1', [holder.id]);
      await tx.query('UPDATE credit_card_installments SET number = $2 WHERE id = $1', [lineId, number]);
      await tx.query('UPDATE credit_card_installments SET number = $2 WHERE id = $1', [holder.id, line.number]);
    } else {
      await tx.query('UPDATE credit_card_installments SET number = $2 WHERE id = $1', [lineId, number]);
    }
    await event(tx, plan.id, 'renumbered', { lineId, from: line.number, to: number, swappedWith: holder ? { lineId: holder.id, from: number, to: line.number } : null });
    return getPlan(tx, plan.id, today);
  });
}
