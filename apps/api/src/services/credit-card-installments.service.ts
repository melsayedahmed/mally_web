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
  type InstallmentDue,
  type InstallmentEvent,
  type InstallmentLine,
  type InstallmentPay,
  type InstallmentPlanCreate,
  type InstallmentPlanCreated,
  type InstallmentPlanDetail,
  type InstallmentPlanSummary,
  type InstallmentPlanUpdate,
  type InstallmentPlansQuery,
  type InstallmentReschedule,
  type InstallmentSettle,
  type InstallmentSettlementPreview,
  type InstallmentsOverview,
  type IsoDate,
  Money,
  type MoneyString,
  type PlanPreview,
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
import { type CardRow, type Computed, type LineState, addRepayment, cardRow, lineAmount, load } from './credit-card.service';
import { createExpense, deleteExpense } from './expense.service';
import { requireCategory } from './guards';

// ---------------------------------------------------------------- rows

interface PlanRow {
  id: number;
  card_id: number;
  card_name: string;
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
  SELECT p.id, p.card_id, c.name AS card_name, c.status AS card_status, p.description, p.purchase_date::text AS purchase_date, p.purchase_amount,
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
    });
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

function lineView(l: AnyLineRow, states: Map<number, LineState>, today: IsoDate): InstallmentLine {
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
    superseded,
  };
}

function summarize(plan: PlanRow, all: AnyLineRow[], states: Map<number, LineState>, today: IsoDate): { summary: InstallmentPlanSummary; lines: InstallmentLine[] } {
  const lines = all.map((l) => lineView(l, states, today));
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
      canCancel: plan.status === 'active' && !rawLines.some((l) => l.statement_id !== null),
      canReschedule: plan.status === 'active' && rawLines.some((l) => isOpen(l, today)),
      createdAt: new Date(plan.created_at).toISOString(),
    },
  };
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
  const { summary, lines } = summarize(plan, await linesOfPlans(q, [id]), states, today);
  const [events, payments] = await Promise.all([
    q.query<{ id: number; kind: InstallmentEvent['kind']; detail: Record<string, unknown>; created_at: Date }>(
      'SELECT id, kind, detail, created_at FROM credit_card_installment_events WHERE plan_id = $1 ORDER BY id DESC',
      [id],
    ),
    q.query<{ id: number; date: string; amount: string; from_name: string | null; reversed_at: Date | null; reason: string | null }>(
      `SELECT * FROM (
         SELECT t.id, t.date::text AS date, t.amount, w.name AS from_name, NULL::timestamptz AS reversed_at, NULL::text AS reason
           FROM wallet_transfers t
           JOIN credit_cards c ON c.wallet_id = t.to_wallet_id AND c.user_id = t.user_id
           LEFT JOIN wallets w ON w.id = t.from_wallet_id AND w.user_id = t.user_id
          WHERE c.id = $1 AND t.date >= $2
         UNION ALL
         SELECT r.transfer_id, r.date::text, r.amount, r.from_wallet_name, r.reversed_at, r.reason
           FROM credit_card_repayment_reversals r
          WHERE r.card_id = $1 AND r.date >= $2
       ) x ORDER BY date DESC, id DESC LIMIT 100`,
      [plan.card_id, plan.purchase_date],
    ),
  ]);
  return {
    ...summary,
    lines,
    events: events.rows.map((e) => ({ id: e.id, kind: e.kind, detail: e.detail, createdAt: new Date(e.created_at).toISOString() })),
    payments: payments.rows.map((p) => ({
      transferId: p.id,
      date: p.date,
      amount: Money.of(p.amount).toString(),
      fromWalletName: p.from_name,
      reversedAt: p.reversed_at ? new Date(p.reversed_at).toISOString() : null,
      reversalReason: p.reason,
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
  return {
    today,
    plans: filtered.map((x) => x.summary),
    totals: {
      remaining: sum(owing),
      billedRemaining: sum(owing.filter(({ l }) => l.status !== 'upcoming')),
      scheduled: sum(owing.filter(({ l }) => l.status === 'upcoming')),
      dueThisMonth: sum(owing.filter(({ l }) => l.dueDate.slice(0, 7) === month)),
      overdue: sum(owing.filter(({ l }) => l.status === 'overdue')),
      activePlans: open.length,
      monthlyCommitment: Money.sum(
        open.map((x) => {
          const n = x.lines.filter((l) => !l.superseded && Money.of(l.remaining).isPositive()).sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1))[0];
          return n ? n.amount : '0';
        }),
      ).toString(),
    },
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
      throw new FinancialRuleError('INVALID_INPUT', `إجمالي الخطة يتجاوز الحد المتاح على البطاقة (المتاح ${formatMoney(summary.figures.available)})`, { field: 'amount' });
    }

    const purchase = await createExpense(db, { date: input.date, amount: input.amount, walletId: card.wallet_id, categoryId: input.categoryId, description: input.description, notes: input.notes });
    const costs = async (amount: string, label: string) =>
      Money.of(amount).isPositive()
        ? (await createExpense(db, { date: input.date, amount, walletId: card.wallet_id, categoryId: await installmentCostsCategory(tx), description: `${label} — ${input.description}`, notes: null })).id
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
    const billed = (await linesOfPlans(tx, [id])).filter((l) => l.status === 'scheduled' && l.statement_id !== null);
    if (billed.length) throw new FinancialRuleError('LINKED_RECORD', 'بعض أقساط الخطة ضمن كشف حساب مغلق — لا يمكن إلغاؤها؛ استخدم السداد المبكر');
    const expenses = [plan.purchase_expense_id, plan.interest_expense_id, plan.fees_expense_id].filter((e): e is number => e !== null);
    const amounts = (await tx.query<{ amount: string }>('SELECT amount FROM expense_transactions WHERE id = ANY($1::int[])', [expenses])).rows;
    await tx.query(
      `UPDATE credit_card_installment_plans SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2,
              purchase_expense_id = NULL, interest_expense_id = NULL, fees_expense_id = NULL WHERE id = $1`,
      [id, reason],
    );
    await tx.query("UPDATE credit_card_installments SET status = 'cancelled' WHERE plan_id = $1 AND status = 'scheduled'", [id]);
    for (const e of expenses) await deleteExpense(db, e);
    await event(tx, id, 'cancelled', { reason, removedExpenses: expenses.length, removedTotal: Money.sum(amounts.map((a) => a.amount)).toString() });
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
    const res = await addRepayment(db, plan.card_id, { fromWalletId: input.fromWalletId, date: input.date, amount, notes: `أقساط — ${plan.description}`, requestId: input.requestId }, today);
    await recordPaidLines(tx, plan.card_id, today);
    return { plan: await getPlan(tx, id, today), transferId: res.transferId };
  });
}
