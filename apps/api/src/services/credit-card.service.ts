/**
 * Credit cards.
 *
 * A card = a credit_cards row + its own wallet of type "card" (its ledger).
 * Everything financial goes through the existing services and the ledger:
 * - purchase  → createExpense on the card's wallet (an expense, counted once
 *               in budgets and reports; no cash wallet is touched)
 * - repayment → createTransfer from a wallet to the card's wallet (moves real
 *               money out of that wallet and settles the liability — never a
 *               second expense; transfer fees and request-id idempotency apply)
 * - anything else recorded on the card's wallet elsewhere in the app (an
 *   expense entered on the expenses screen, a refund, a cash withdrawal) is
 *   part of the same ledger, so it counts too.
 *
 * Charges and statements (sync, idempotent): every movement out of the
 * ledger gets a credit_card_charges row with what it was given when first
 * seen — its own due date (purchase_days mode) or, once its cycle closes, the
 * statement that billed it (statement mode). Statements are written once per
 * card and closing date and never change; charges on a closed statement
 * can't be edited or deleted (guards in the expense and transfer services).
 * Changing a card's settings affects only charges and cycles from then on.
 *
 * Installment plans (credit-card-installments.service): the purchase, its
 * interest and its fees stay expenses on the ledger (counted once), but they
 * are never billed or due as such — the plan's lines are. A line is owed from
 * its billing date: purchase_days cards have one obligation per line; on
 * statement cards a line is billed on the statement whose cycle contains its
 * billing date (with the cycle's other charges). Lines not billed yet are
 * "scheduled": part of the outstanding balance, shown as future obligations.
 *
 * Payments are allocated oldest due date first (engine allocatePayments).
 * A payment can be reversed: its transfer (and fee) leaves the ledger, a
 * record of it stays in credit_card_repayment_reversals, and every figure is
 * recomputed from the payments still active — purchases, interest, fees and
 * installment schedules are untouched.
 * Currency: a card is kept in its wallet's currency (chosen when it is
 * created, fixed once it has a record) — its limit, balance, purchases,
 * payments, fees, statements and reminders are all in it; totals of cards in
 * different currencies are kept apart. A payment from a wallet in another
 * currency is a conversion: the card receives the amount in its currency and
 * the wallet pays its conversion at the rate the payment gives (never assumed).
 * All reads and writes are in the signed-in user's scope (Row Level
 * Security); a card's wallet is unique to it, so cards never share money.
 */
import {
  type CardColor,
  type CardNetwork,
  type CardNumberDisplay,
  type CardObligation,
  type CardObligationInput,
  type CreditCardCharge,
  type CreditCardCreate,
  type CreditCardCredit,
  type CreditCardDeletePreview,
  type CreditCardDeleteResult,
  type CreditCardDetail,
  type CreditCardDue,
  type CreditCardPurchase,
  type CreditCardRepayment,
  type CreditCardRepaymentReverse,
  type CreditCardReversedPayment,
  type CreditCardStatementCredit,
  type CreditCardStatementDetail,
  type CreditCardStatementInstallment,
  type CreditCardStatementSummary,
  type CreditCardStatus,
  type CreditCardSummary,
  type CreditCardTotals,
  type CreditCardUpdate,
  type CreditCardsOverview,
  FinancialRuleError,
  type IsoDate,
  Money,
  planLineLimitRelease,
  type MoneyString,
  type TransferCreate,
  WALLET_MOVEMENT_EFFECT,
  type WalletMovementKind,
  addDays,
  allocatePayments,
  normalizeRate,
  cardFigures,
  cardLook,
  formatMoney,
  today as todayOnServer,
  minimumPayment,
  nextStatementCycle,
  purchaseDueDate,
  statementCycleFor,
  statementDueDate,
  utilizationThresholdReached,
  walletCreateSchema,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { runAsTenant } from '../db/tenant';
import { HttpError, NotFoundError } from '../lib/errors';
import { readMemo } from '../lib/read-memo';
import * as ref from '../repositories/reference.repo';
import { accountCurrency, resolveConversion } from './currency.service';
import { createExpense, deleteExpense, foreignPayment } from './expense.service';
import { requireCategory } from './guards';
import { assertNameAvailable } from './master-data.service';
import { type NewNotification, notify } from './notifications.service';
import { createTransfer, deleteTransfer } from './transfer.service';
import { newWalletCurrency } from './wallet.service';

// ---------------------------------------------------------------- rows

export interface CardRow {
  id: number;
  wallet_id: number;
  /** The card's currency (its wallet's). */
  currency: string;
  name: string;
  issuer: string | null;
  last_four: string | null;
  nickname: string | null;
  network: CardNetwork | null;
  color: CardColor | null;
  accent_color: string | null;
  number_display: CardNumberDisplay;
  credit_limit: string;
  repayment_mode: 'purchase_days' | 'statement';
  repayment_days: number | null;
  purchase_day_counts: boolean;
  statement_closing_day: number | null;
  due_rule: 'days_after_close' | 'fixed_day' | null;
  payment_due_days: number | null;
  payment_due_day: number | null;
  min_payment_type: 'none' | 'fixed' | 'percent';
  min_payment_value: string | null;
  reminder_days: number[];
  utilization_thresholds: number[];
  over_limit_policy: 'block' | 'warn';
  initial_due_date: string | null;
  status: CreditCardStatus;
  notes: string | null;
  deleted_at: Date | null;
  created_at: Date;
  updated_at: Date;
  opening_balance: string;
  opening_date: string;
}

const CARD_SELECT = `
  SELECT c.id, c.wallet_id, c.name, c.issuer, c.last_four, c.nickname, c.network, c.color, c.accent_color, c.number_display, c.credit_limit, c.repayment_mode, c.repayment_days, c.purchase_day_counts,
         c.statement_closing_day, c.due_rule, c.payment_due_days, c.payment_due_day, c.min_payment_type, c.min_payment_value,
         c.reminder_days, c.utilization_thresholds, c.over_limit_policy, c.initial_due_date::text AS initial_due_date, c.status, c.notes,
         c.deleted_at, c.created_at, c.updated_at, w.opening_balance, w.opening_date::text AS opening_date, btrim(w.currency) AS currency
    FROM credit_cards c JOIN wallets w ON w.id = c.wallet_id AND w.user_id = c.user_id`;

interface MovementRow {
  kind: WalletMovementKind;
  source_id: number;
  date: string;
  amount: string;
  description: string | null;
  created_day: string;
}

interface ChargeRow {
  id: number;
  movement_kind: string;
  source_id: number;
  charge_date: string;
  posting_date: string;
  due_date: string | null;
  days_used: number | null;
  purchase_day_counts: boolean | null;
  statement_id: number | null;
}

/** A live installment-plan line of the card (not replaced, plan not cancelled). */
export interface LineRow {
  id: number;
  plan_id: number;
  number: number;
  kind: 'down_payment' | 'installment' | 'settlement';
  billing_date: string;
  due_date: string;
  principal: string;
  interest: string;
  fees: string;
  statement_id: number | null;
  limit_impact: 'full' | 'billed';
}

export const lineAmount = (l: { principal: string; interest: string; fees: string }) => Money.of(l.principal).plus(l.interest).plus(l.fees);

async function linesOf(q: Queryable, cardId: number): Promise<LineRow[]> {
  const { rows } = await q.query<LineRow>(
    `SELECT l.id, l.plan_id, l.number, l.kind, l.billing_date::text AS billing_date, l.due_date::text AS due_date, l.principal, l.interest, l.fees,
            l.statement_id, p.limit_impact
       FROM credit_card_installments l JOIN credit_card_installment_plans p ON p.id = l.plan_id AND p.user_id = l.user_id
      WHERE p.card_id = $1 AND l.status = 'scheduled' AND p.status <> 'cancelled'
      ORDER BY l.billing_date, l.id`,
    [cardId],
  );
  return rows;
}

/** The card's expenses that belong to a (not cancelled) installment plan: charge key → plan id. */
async function planChargesOf(q: Queryable, cardId: number): Promise<Map<string, number>> {
  const { rows } = await q.query<{ id: number; e: number | null }>(
    `SELECT id, unnest(ARRAY[purchase_expense_id, interest_expense_id, fees_expense_id]) AS e
       FROM credit_card_installment_plans WHERE card_id = $1 AND status <> 'cancelled'`,
    [cardId],
  );
  return new Map(rows.filter((r) => r.e !== null).map((r) => [chargeKey('expense', r.e!), r.id]));
}

interface StatementRow {
  id: number;
  period_start: string;
  period_end: string;
  due_date: string;
  balance: string;
  minimum_payment: string | null;
  /** Credits recorded against it after it closed (credit_card_statement_credits). */
  credited: string;
}

const cardNotFound = () => new NotFoundError('البطاقة غير موجودة');
const maxDate = (a: IsoDate, b: IsoDate) => (a > b ? a : b);
const isOutflow = (k: WalletMovementKind) => WALLET_MOVEMENT_EFFECT[k] === -1;

export async function cardRow(q: Queryable, id: number, lock = false): Promise<CardRow> {
  const { rows } = await q.query<CardRow>(`${CARD_SELECT} WHERE c.id = $1${lock ? ' FOR UPDATE OF c' : ''}`, [id]);
  if (!rows[0]) throw cardNotFound();
  return rows[0];
}

async function movementsOf(q: Queryable, walletId: number): Promise<MovementRow[]> {
  return readMemo(`cardMovements:${walletId}`, async () => {
    const { rows } = await q.query<MovementRow>(
      `SELECT kind, source_id, date::text AS date, amount, description, created_at::date::text AS created_day
         FROM wallet_movements WHERE wallet_id = $1 ORDER BY date, created_at, source_id`,
      [walletId],
    );
    return rows;
  });
}

// ---------------------------------------------------------------- sync (charges, statements)

export interface CardState {
  card: CardRow;
  movements: MovementRow[];
  charges: ChargeRow[];
  statements: StatementRow[];
  lines: LineRow[];
  /** Plan expenses (never billed or due themselves): charge key → plan id. */
  planCharges: Map<string, number>;
  /** Payments assigned to one installment line (its transfer into the card): line id → total, paid to that line first. */
  assigned: Map<number, Money>;
}

/**
 * Σ payments assigned to each live line of the card: wallet payments whose
 * transfer is still in the card's ledger, and payments recorded without a
 * wallet still in it (not reversed).
 */
async function assignedOf(q: Queryable, cardWalletId: number, movements: readonly MovementRow[]): Promise<Map<number, Money>> {
  const { rows } = await q.query<{ id: number; line_id: number; method: 'wallet' | 'external'; transfer_id: number | null; amount: string }>(
    `SELECT a.id, a.line_id, a.method, a.transfer_id, COALESCE(t.to_amount, t.amount, a.amount) AS amount
       FROM credit_card_installment_payments a
       LEFT JOIN wallet_transfers t ON t.id = a.transfer_id AND t.user_id = a.user_id
       JOIN credit_card_installments l ON l.id = a.line_id AND l.user_id = a.user_id
       JOIN credit_card_installment_plans p ON p.id = l.plan_id AND p.user_id = l.user_id
       JOIN credit_cards c ON c.id = p.card_id AND c.user_id = p.user_id
      WHERE c.wallet_id = $1 AND (t.id IS NULL OR t.to_wallet_id = $1)`,
    [cardWalletId],
  );
  const live = new Set(movements.filter((m) => m.kind === 'transfer_in' || m.kind === 'card_external_payment').map((m) => `${m.kind}:${m.source_id}`));
  const out = new Map<number, Money>();
  for (const r of rows) {
    const key = r.method === 'wallet' ? `transfer_in:${r.transfer_id}` : `card_external_payment:${r.id}`;
    if (live.has(key)) out.set(r.line_id, (out.get(r.line_id) ?? Money.zero()).plus(r.amount));
  }
  return out;
}

const chargeKey = (kind: string, id: number) => `${kind}:${id}`;

/** Bring the card's charges and (statement mode) closed statements up to date. Idempotent. */
async function syncCard(q: Queryable, card: CardRow, today: IsoDate): Promise<CardState> {
  const movements = await movementsOf(q, card.wallet_id);
  const outflows = new Map(movements.filter((m) => isOutflow(m.kind)).map((m) => [chargeKey(m.kind, m.source_id), m]));
  const loadCharges = async () =>
    (
      await q.query<ChargeRow>(
        `SELECT id, movement_kind, source_id, charge_date::text AS charge_date, posting_date::text AS posting_date, due_date::text AS due_date,
                days_used, purchase_day_counts, statement_id
           FROM credit_card_charges WHERE card_id = $1 ORDER BY posting_date, id`,
        [card.id],
      )
    ).rows;
  const existing = await loadCharges();
  const known = new Map(existing.map((c) => [chargeKey(c.movement_kind, c.source_id), c]));

  for (const [key, m] of outflows) {
    const c = known.get(key);
    if (!c) {
      // First seen: the card's current rule is this charge's rule from now on.
      const days = card.repayment_mode === 'purchase_days' ? card.repayment_days : null;
      await q.query(
        `INSERT INTO credit_card_charges (card_id, movement_kind, source_id, charge_date, posting_date, due_date, days_used, purchase_day_counts)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (card_id, movement_kind, source_id) DO NOTHING`,
        [card.id, m.kind, m.source_id, m.date, maxDate(m.date, m.created_day), days ? purchaseDueDate(m.date, days, card.purchase_day_counts) : null, days, days ? card.purchase_day_counts : null],
      );
    } else if (c.charge_date !== m.date && c.statement_id === null) {
      // The record's date was edited: same rule, new date.
      const due = c.days_used ? purchaseDueDate(m.date, c.days_used, c.purchase_day_counts ?? false) : null;
      await q.query('UPDATE credit_card_charges SET charge_date = $2, posting_date = $3, due_date = $4 WHERE id = $1', [c.id, m.date, maxDate(m.date, m.created_day), due]);
    }
  }
  // Records deleted elsewhere (never one on a closed statement — the services refuse that).
  const gone = existing.filter((c) => !outflows.has(chargeKey(c.movement_kind, c.source_id)) && c.statement_id === null).map((c) => c.id);
  if (gone.length) await q.query('DELETE FROM credit_card_charges WHERE id = ANY($1::int[])', [gone]);

  let charges = await loadCharges();
  let statements = await loadStatements(q, card.id);
  const planCharges = await planChargesOf(q, card.id);
  let lines = await linesOf(q, card.id);

  if (card.repayment_mode === 'statement' && card.statement_closing_day && card.due_rule) {
    const unassigned = charges.filter((c) => c.statement_id === null && !planCharges.has(chargeKey(c.movement_kind, c.source_id)));
    const unbilledLines = lines.filter((l) => l.statement_id === null);
    if (unassigned.length || unbilledLines.length) {
      const closing = card.statement_closing_day;
      const last = statements.at(-1);
      const first = [unassigned[0]?.posting_date, unbilledLines[0]?.billing_date].filter((d): d is string => !!d).sort()[0]!;
      let cycle = statementCycleFor(first, closing);
      if (last && cycle.end <= last.period_end) cycle = statementCycleFor(addDays(last.period_end, 1), closing);
      if (last && cycle.start <= last.period_end) cycle = { start: addDays(last.period_end, 1), end: cycle.end };
      for (let i = 0; i < 600 && cycle.end < today; i++) {
        const billed = unassigned.filter((c) => c.statement_id === null && c.posting_date <= cycle.end);
        const billedLines = unbilledLines.filter((l) => l.statement_id === null && l.billing_date <= cycle.end);
        if (billed.length || billedLines.length) {
          const balance = Money.sum([
            ...billed.map((c) => outflows.get(chargeKey(c.movement_kind, c.source_id))?.amount ?? '0'),
            ...billedLines.map(lineAmount),
          ]).toString();
          const due = statementDueDate(cycle.end, card.due_rule, card.payment_due_days, card.payment_due_day);
          const minimum = minimumPayment(balance, card.min_payment_type, card.min_payment_value);
          const inserted = await q.query<{ id: number }>(
            `INSERT INTO credit_card_statements (card_id, period_start, period_end, due_date, balance, minimum_payment)
             VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (card_id, period_end) DO NOTHING RETURNING id`,
            [card.id, cycle.start, cycle.end, due, balance, minimum],
          );
          const id = inserted.rows[0]?.id ?? (await q.query<{ id: number }>('SELECT id FROM credit_card_statements WHERE card_id = $1 AND period_end = $2', [card.id, cycle.end])).rows[0]!.id;
          if (billed.length) await q.query('UPDATE credit_card_charges SET statement_id = $2 WHERE id = ANY($1::int[]) AND statement_id IS NULL', [billed.map((c) => c.id), id]);
          if (billedLines.length) await q.query('UPDATE credit_card_installments SET statement_id = $2 WHERE id = ANY($1::int[]) AND statement_id IS NULL', [billedLines.map((l) => l.id), id]);
          for (const c of billed) c.statement_id = id;
          for (const l of billedLines) l.statement_id = id;
        }
        cycle = nextStatementCycle(cycle, closing);
      }
      charges = await loadCharges();
      statements = await loadStatements(q, card.id);
      lines = await linesOf(q, card.id);
    }
  }
  return { card, movements, charges, statements, lines, planCharges, assigned: await assignedOf(q, card.wallet_id, movements) };
}

async function loadStatements(q: Queryable, cardId: number): Promise<StatementRow[]> {
  const { rows } = await q.query<StatementRow>(
    `SELECT s.id, s.period_start::text AS period_start, s.period_end::text AS period_end, s.due_date::text AS due_date, s.balance, s.minimum_payment,
            coalesce((SELECT sum(c.amount) FROM credit_card_statement_credits c WHERE c.statement_id = s.id), 0)::numeric(14,2) AS credited
       FROM credit_card_statements s WHERE s.card_id = $1 ORDER BY s.period_end`,
    [cardId],
  );
  return rows;
}

// ---------------------------------------------------------------- figures

/** What a plan line has received from the card's payments (allocated oldest due first). */
export interface LineState {
  paid: MoneyString;
  remaining: MoneyString;
  /** Owed now: on a statement, in the open cycle, or (purchase_days) its billing date reached. */
  billed: boolean;
  /** The date it is due: its statement's due date once billed (statement cards). */
  dueDate: IsoDate;
}

export interface Computed {
  state: CardState;
  summary: CreditCardSummary;
  items: CardObligation[];
  statements: CreditCardStatementSummary[];
  lineStates: Map<number, LineState>;
}

function compute(state: CardState, today: IsoDate): Computed {
  const { card, movements, charges, statements, lines, planCharges, assigned } = state;
  const isPlanCharge = (c: ChargeRow) => planCharges.has(chargeKey(c.movement_kind, c.source_id));
  const amountOf = new Map(movements.map((m) => [chargeKey(m.kind, m.source_id), m.amount]));
  const inflow = Money.sum(movements.filter((m) => !isOutflow(m.kind)).map((m) => m.amount));
  const outflow = Money.sum(movements.filter((m) => isOutflow(m.kind)).map((m) => m.amount));
  const ledger = Money.of(card.opening_balance).plus(inflow).minus(outflow);

  // Payments assigned to an installment pay that line first (never more than the line); the rest of the
  // payments are applied to everything due, oldest first, as always.
  const lineById = new Map(lines.map((l) => [l.id, l]));
  const ownPaid = new Map<number, Money>();
  for (const [lineId, total] of assigned) {
    const l = lineById.get(lineId);
    if (l) ownPaid.set(lineId, Money.min(total, lineAmount(l)));
  }
  const due = (l: LineRow) => lineAmount(l).minus(ownPaid.get(l.id) ?? Money.zero());
  const pooled = inflow.minus(Money.sum([...ownPaid.values()].map((v) => v.toString())));

  const obligations: CardObligationInput[] = [];
  if (Money.of(card.opening_balance).isNegative()) {
    obligations.push({ key: 'opening', kind: 'opening', dueDate: card.initial_due_date ?? card.opening_date, amount: Money.of(card.opening_balance).negated().toString(), order: '0', label: 'الرصيد السابق' });
  }
  const unassigned = charges.filter((c) => c.statement_id === null && !isPlanCharge(c));
  // Obligations that are a group (statement, open cycle): their members, in billing order, share what the group received.
  type Member = { lineId: number | null; date: string; order: number; amount: Money };
  const members = new Map<string, Member[]>();
  const addMember = (key: string, m: Member) => members.set(key, [...(members.get(key) ?? []), m]);
  const lineKind = (l: LineRow): 'installment' | 'scheduled' => (l.billing_date <= today ? 'installment' : 'scheduled');
  const pushLine = (l: LineRow) =>
    obligations.push({ key: `line:${l.id}`, kind: lineKind(l), dueDate: l.due_date, amount: due(l).toString(), order: `${l.billing_date}:${String(l.id).padStart(10, '0')}`, label: l.billing_date });
  if (card.repayment_mode === 'purchase_days') {
    for (const l of lines) pushLine(l);
    for (const c of charges) {
      if (isPlanCharge(c)) continue;
      obligations.push({
        key: `charge:${c.id}`,
        kind: 'purchase',
        dueDate: c.due_date ?? c.posting_date,
        amount: Money.of(amountOf.get(chargeKey(c.movement_kind, c.source_id)) ?? '0').toString(),
        order: `${c.posting_date}:${String(c.id).padStart(10, '0')}`,
        label: c.charge_date,
      });
    }
  } else {
    for (const s of statements) {
      // A statement owes its balance less what was reversed after it closed (credits) and what was paid to its own
      // installment lines directly.
      const own = Money.sum(lines.filter((l) => l.statement_id === s.id).map((l) => (ownPaid.get(l.id) ?? Money.zero()).toString()));
      const owed = Money.max(Money.zero(), Money.of(s.balance).minus(s.credited).minus(own));
      obligations.push({ key: `statement:${s.id}`, kind: 'statement', dueDate: s.due_date, amount: owed.toString(), order: s.period_end, label: s.period_end, statementId: s.id });
    }
    for (const c of charges) {
      if (c.statement_id !== null) addMember(`statement:${c.statement_id}`, { lineId: null, date: c.posting_date, order: c.id, amount: Money.of(amountOf.get(chargeKey(c.movement_kind, c.source_id)) ?? '0') });
    }
    for (const l of lines) {
      if (l.statement_id !== null) addMember(`statement:${l.statement_id}`, { lineId: l.id, date: l.billing_date, order: l.id, amount: due(l) });
    }
    // Unbilled: grouped by the cycle they will be billed in (projected with the current settings).
    const groups = new Map<string, { due: IsoDate; amount: Money }>();
    const group = (date: string, amount: Money, member: Member) => {
      const cycle = statementCycleFor(date, card.statement_closing_day!);
      const g = groups.get(cycle.end) ?? { due: statementDueDate(cycle.end, card.due_rule!, card.payment_due_days, card.payment_due_day), amount: Money.zero() };
      g.amount = g.amount.plus(amount);
      groups.set(cycle.end, g);
      addMember(`unbilled:${cycle.end}`, member);
    };
    for (const c of unassigned) {
      const amount = Money.of(amountOf.get(chargeKey(c.movement_kind, c.source_id)) ?? '0');
      group(c.posting_date, amount, { lineId: null, date: c.posting_date, order: c.id, amount });
    }
    for (const l of lines) {
      if (l.statement_id !== null) continue;
      // Billing date reached: on the open cycle's statement; later: a future installment.
      if (l.billing_date <= today) group(l.billing_date, due(l), { lineId: l.id, date: l.billing_date, order: l.id, amount: due(l) });
      else pushLine(l);
    }
    for (const [end, g] of groups) obligations.push({ key: `unbilled:${end}`, kind: 'unbilled', dueDate: g.due, amount: g.amount.toString(), order: end, label: end });
  }
  const { items } = allocatePayments(obligations, pooled, today);

  // Each plan line's share of the payments (its own assigned payments first).
  const lineStates = new Map<number, LineState>();
  const statementDue = new Map(statements.map((s) => [s.id, s.due_date]));
  const plus = (paid: string, lineId: number) => Money.of(paid).plus(ownPaid.get(lineId) ?? Money.zero()).toString();
  for (const l of lines) {
    // Fully paid by its own payments: no share of the pool (statement / open-cycle members are set below).
    if (ownPaid.has(l.id)) lineStates.set(l.id, { paid: ownPaid.get(l.id)!.toString(), remaining: due(l).toString(), billed: l.statement_id !== null || l.billing_date <= today, dueDate: l.due_date });
  }
  for (const item of items) {
    if (item.key.startsWith('line:')) {
      const l = lineById.get(Number(item.key.slice(5)))!;
      lineStates.set(l.id, { paid: plus(item.paid, l.id), remaining: item.remaining, billed: item.kind === 'installment', dueDate: l.due_date });
      continue;
    }
    const list = members.get(item.key);
    if (!list) continue;
    let left = Money.of(item.paid);
    for (const m of [...list].sort((a, b) => (a.date === b.date ? a.order - b.order : a.date < b.date ? -1 : 1))) {
      const paid = Money.min(left, m.amount);
      left = left.minus(paid);
      if (m.lineId === null) continue;
      const l = lineById.get(m.lineId)!;
      lineStates.set(m.lineId, {
        paid: plus(paid.toString(), m.lineId),
        remaining: m.amount.minus(paid).toString(),
        billed: true,
        dueDate: l.statement_id !== null ? (statementDue.get(l.statement_id) ?? l.due_date) : item.dueDate,
      });
    }
  }
  // Plan lines: unpaid interest and fees never use the limit; a "billed" plan's installments not billed yet don't either.
  const release = Money.sum(
    lines.map((l) => planLineLimitRelease(l, lineStates.get(l.id)?.remaining ?? lineAmount(l).toString(), l.limit_impact, !(l.statement_id === null && lineKind(l) === 'scheduled'))),
  );
  const figures = cardFigures(ledger, card.credit_limit, items, today, release);
  const chargeCount = new Map<number, number>();
  for (const c of charges) if (c.statement_id !== null) chargeCount.set(c.statement_id, (chargeCount.get(c.statement_id) ?? 0) + 1);
  for (const l of lines) if (l.statement_id !== null) chargeCount.set(l.statement_id, (chargeCount.get(l.statement_id) ?? 0) + 1);
  const statementSummaries: CreditCardStatementSummary[] = statements.map((s) => {
    const o = items.find((i) => i.statementId === s.id)!;
    return {
      id: s.id,
      periodStart: s.period_start,
      periodEnd: s.period_end,
      dueDate: s.due_date,
      balance: Money.of(s.balance).toString(),
      minimumPayment: s.minimum_payment === null ? null : Money.of(s.minimum_payment).toString(),
      credited: Money.of(s.credited).toString(),
      paid: o.paid,
      remaining: o.remaining,
      status: o.status,
      charges: chargeCount.get(s.id) ?? 0,
    };
  });
  const summary: CreditCardSummary = {
    id: card.id,
    walletId: card.wallet_id,
    currency: card.currency,
    name: card.name,
    nickname: card.nickname,
    issuer: card.issuer,
    network: card.network,
    lastFour: card.last_four,
    color: card.color,
    accentColor: card.accent_color,
    numberDisplay: card.number_display,
    creditLimit: Money.of(card.credit_limit).toString(),
    repaymentMode: card.repayment_mode,
    repaymentDays: card.repayment_days,
    purchaseDayCounts: card.purchase_day_counts,
    statementClosingDay: card.statement_closing_day,
    dueRule: card.due_rule,
    paymentDueDays: card.payment_due_days,
    paymentDueDay: card.payment_due_day,
    minPaymentType: card.min_payment_type,
    minPaymentValue: card.min_payment_value === null ? null : Money.of(card.min_payment_value).toString(),
    reminderDays: card.reminder_days,
    utilizationThresholds: card.utilization_thresholds,
    overLimitPolicy: card.over_limit_policy,
    notes: card.notes,
    status: card.status,
    openingDate: card.opening_date,
    figures,
    currentStatement: statementSummaries.at(-1) ?? null,
    paidTotal: inflow.toString(),
    utilizationAlert: utilizationThresholdReached(figures.utilizationPercent, card.utilization_thresholds),
    deletedAt: card.deleted_at ? new Date(card.deleted_at).toISOString() : null,
    createdAt: new Date(card.created_at).toISOString(),
    updatedAt: new Date(card.updated_at).toISOString(),
  };
  return { state, summary, items, statements: statementSummaries, lineStates };
}

export async function load(q: Queryable, card: CardRow, today: IsoDate): Promise<Computed> {
  return compute(await syncCard(q, card, today), today);
}

// ---------------------------------------------------------------- reading

async function listCardRows(q: Queryable): Promise<CardRow[]> {
  const { rows } = await q.query<CardRow>(`${CARD_SELECT} ORDER BY (c.status = 'archived'), c.created_at, c.id`);
  return rows;
}

export async function getOverview(q: Queryable, today: IsoDate): Promise<CreditCardsOverview> {
  return readMemo(`cardsOverview:${today}`, () => readOverview(q, today));
}

async function readOverview(q: Queryable, today: IsoDate): Promise<CreditCardsOverview> {
  const computed: Computed[] = [];
  for (const card of await listCardRows(q)) computed.push(await load(q, card, today));
  // Owing: every card not archived — a deleted card that still owes stays disabled, never archived.
  const owing = computed.filter((c) => c.summary.status !== 'archived');
  const live = owing.filter((c) => c.summary.deletedAt === null);
  const sum = (list: Computed[], pick: (c: Computed) => MoneyString) => Money.sum(list.map(pick)).toString();
  const horizon = addDays(today, 60);
  const calendar = dues(computed).filter((d) => Money.of(d.remaining).isPositive() && d.dueDate <= horizon);
  // Per currency: cards of different currencies are never added together.
  const account = await accountCurrency(q);
  const totalsIn = (currency: string): CreditCardTotals => {
    const own = (list: Computed[]) => list.filter((c) => c.summary.currency === currency);
    return {
      limit: sum(own(live), (c) => c.summary.creditLimit),
      outstanding: sum(own(owing), (c) => c.summary.figures.outstanding),
      available: sum(own(live), (c) => c.summary.figures.available),
      dueNow: sum(own(owing), (c) => Money.of(c.summary.figures.dueToday).plus(c.summary.figures.overdue).toString()),
      overdue: sum(own(owing), (c) => c.summary.figures.overdue),
      cards: own(live).length,
    };
  };
  const currencies = [...new Set([account, ...computed.map((c) => c.summary.currency)])].filter((cur, i) => i === 0 || owing.some((c) => c.summary.currency === cur));
  return {
    today,
    cards: computed.filter((c) => c.summary.deletedAt === null).map((c) => c.summary),
    deletedCards: computed
      .filter((c) => c.summary.deletedAt !== null)
      .map((c) => c.summary)
      .sort((a, b) => (a.deletedAt! < b.deletedAt! ? 1 : -1)),
    totals: totalsIn(account),
    totalsByCurrency: currencies.map((currency) => ({ currency, ...totalsIn(currency) })),
    calendar,
  };
}

/** Payments per card and due date (several obligations due the same day on one card are one payment). */
function dues(computed: Computed[]): CreditCardDue[] {
  const out: CreditCardDue[] = [];
  for (const c of computed) {
    if (c.summary.status === 'archived') continue;
    const byDate = new Map<string, CardObligation[]>();
    for (const o of c.items) byDate.set(`${o.dueDate}|${o.kind === 'unbilled' ? 'u' : 'b'}`, [...(byDate.get(`${o.dueDate}|${o.kind === 'unbilled' ? 'u' : 'b'}`) ?? []), o]);
    for (const list of byDate.values()) {
      const first = list[0]!;
      const remaining = Money.sum(list.map((o) => o.remaining));
      const paid = Money.sum(list.map((o) => o.paid));
      out.push({
        cardId: c.summary.id,
        cardName: c.summary.name,
        currency: c.summary.currency,
        dueDate: first.dueDate,
        amount: Money.sum(list.map((o) => o.amount)).toString(),
        remaining: remaining.toString(),
        status: !remaining.isPositive()
          ? 'paid'
          : list.some((o) => o.status === 'overdue')
            ? 'overdue'
            : list.some((o) => o.status === 'due_today')
              ? 'due_today'
              : paid.isPositive()
                ? 'partial'
                : 'upcoming',
        daysUntil: first.daysUntil,
        kind: first.kind,
      });
    }
  }
  return out.sort((a, b) => (a.dueDate === b.dueDate ? a.cardName.localeCompare(b.cardName, 'ar') : a.dueDate < b.dueDate ? -1 : 1));
}

/** Every card's payments (all dates) — for the salary planner. */
export async function allCardDues(q: Queryable, today: IsoDate): Promise<CreditCardDue[]> {
  return readMemo(`cardDues:${today}`, () => readAllCardDues(q, today));
}

async function readAllCardDues(q: Queryable, today: IsoDate): Promise<CreditCardDue[]> {
  const computed: Computed[] = [];
  for (const card of await listCardRows(q)) if (card.status !== 'archived') computed.push(await load(q, card, today));
  return dues(computed);
}

/** A payment that was a conversion: what left the paying wallet, in its currency, and the rate. */
function conversionOf(t: { amount: string; to_amount: string | null; exchange_rate: string | null; rate_base: string | null; rate_quote: string | null; from_currency: string } | undefined) {
  if (!t || t.to_amount === null || t.exchange_rate === null || t.rate_base === null || t.rate_quote === null) return null;
  return { amount: Money.of(t.amount).toString(), currency: t.from_currency, rate: normalizeRate(t.exchange_rate), rateBase: t.rate_base, rateQuote: t.rate_quote };
}

export async function getCard(q: Queryable, id: number, today: IsoDate): Promise<CreditCardDetail> {
  const c = await load(q, await cardRow(q, id), today);
  const [chargeInfo, creditInfo, reversed] = await Promise.all([
    q.query<{ kind: string; source_id: number; category_name: string | null }>(
      `SELECT 'expense' AS kind, e.id AS source_id, cat.name AS category_name FROM expense_transactions e
         JOIN expense_categories cat ON cat.id = e.category_id AND cat.user_id = e.user_id WHERE e.wallet_id = $1`,
      [c.state.card.wallet_id],
    ),
    q.query<{ source_id: number; from_name: string; fee_amount: string; fee_currency: string; locked: boolean; amount: string; to_amount: string | null; exchange_rate: string | null; rate_base: string | null; rate_quote: string | null; from_currency: string }>(
      `SELECT t.id AS source_id, w.name AS from_name, t.fee_amount, t.amount, t.to_amount, t.exchange_rate::text AS exchange_rate,
              btrim(t.rate_base) AS rate_base, btrim(t.rate_quote) AS rate_quote, btrim(w.currency) AS from_currency,
              -- A conversion fee the card's settings charged is the card's (in its currency); any other, the paying wallet's.
              CASE WHEN t.fee_payer = 'destination' THEN (SELECT btrim(cw.currency) FROM wallets cw WHERE cw.id = t.to_wallet_id) ELSE btrim(w.currency) END AS fee_currency,
              EXISTS (SELECT 1 FROM credit_card_charges ch
                       WHERE ch.statement_id IS NOT NULL
                         AND ((ch.movement_kind = 'transfer_out' AND ch.source_id = t.id)
                           OR (ch.movement_kind = 'expense' AND ch.source_id IN (SELECT f.id FROM expense_transactions f WHERE f.transfer_id = t.id)))) AS locked
         FROM wallet_transfers t JOIN wallets w ON w.id = t.from_wallet_id AND w.user_id = t.user_id WHERE t.to_wallet_id = $1`,
      [c.state.card.wallet_id],
    ),
    reversedPaymentsOf(q, id),
  ]);
  const category = new Map(chargeInfo.rows.map((r) => [r.source_id, r.category_name]));
  const transferInfo = new Map(creditInfo.rows.map((r) => [r.source_id, r]));
  const fromWallet = new Map(creditInfo.rows.map((r) => [r.source_id, r.from_name]));
  const movement = new Map(c.state.movements.map((m) => [chargeKey(m.kind, m.source_id), m]));
  const charges: CreditCardCharge[] = c.state.charges
    // A charge whose record was deleted after its statement closed lives on as that statement's credit.
    .filter((ch) => movement.has(chargeKey(ch.movement_kind, ch.source_id)))
    .map((ch) => {
      const m = movement.get(chargeKey(ch.movement_kind, ch.source_id));
      return {
        movementKind: ch.movement_kind,
        sourceId: ch.source_id,
        date: ch.charge_date,
        postingDate: ch.posting_date,
        amount: Money.of(m?.amount ?? '0').toString(),
        description: m?.description ?? null,
        categoryName: ch.movement_kind === 'expense' ? (category.get(ch.source_id) ?? null) : null,
        dueDate: ch.due_date,
        statementId: ch.statement_id,
        installmentPlanId: c.state.planCharges.get(chargeKey(ch.movement_kind, ch.source_id)) ?? null,
        isPurchase: ch.movement_kind === 'expense' && !c.state.planCharges.has(chargeKey(ch.movement_kind, ch.source_id)),
        locked: ch.statement_id !== null,
      };
    })
    .reverse();
  const credits: CreditCardCredit[] = c.state.movements
    .filter((m) => !isOutflow(m.kind))
    .map((m) => ({
      movementKind: m.kind,
      sourceId: m.source_id,
      date: m.date,
      amount: Money.of(m.amount).toString(),
      description: m.description,
      fromWalletName: m.kind === 'transfer_in' ? (fromWallet.get(m.source_id) ?? null) : null,
      isRepayment: m.kind === 'transfer_in',
      feeAmount: Money.of(m.kind === 'transfer_in' ? (transferInfo.get(m.source_id)?.fee_amount ?? '0') : '0').toString(),
      feeCurrency: (m.kind === 'transfer_in' ? transferInfo.get(m.source_id)?.fee_currency : undefined) ?? c.state.card.currency,
      conversion: m.kind === 'transfer_in' ? conversionOf(transferInfo.get(m.source_id)) : null,
      canReverse: m.kind === 'transfer_in' && !transferInfo.get(m.source_id)?.locked,
      reverseBlockedReason:
        m.kind === 'card_external_payment'
          ? 'سداد قسط بدون محفظة — يُعلَّم كغير مدفوع من صفحة خطة التقسيط'
          : m.kind !== 'transfer_in'
            ? null
            : transferInfo.get(m.source_id)?.locked
              ? REPAYMENT_LOCKED
              : null,
    }))
    .reverse();
  return { ...c.summary, obligations: c.items, statements: [...c.statements].reverse(), charges, credits, reversedPayments: reversed };
}

export async function getStatement(q: Queryable, id: number, statementId: number, today: IsoDate): Promise<CreditCardStatementDetail> {
  const detail = await getCard(q, id, today);
  const s = detail.statements.find((x) => x.id === statementId);
  if (!s) throw new NotFoundError('الكشف غير موجود');
  const { rows } = await q.query<{ id: number; plan_id: number; description: string; number: number; count: number; kind: CreditCardStatementInstallment['kind']; principal: string; interest: string; fees: string }>(
    `SELECT l.id, l.plan_id, p.description, l.number, p.installment_count AS count, l.kind, l.principal, l.interest, l.fees
       FROM credit_card_installments l JOIN credit_card_installment_plans p ON p.id = l.plan_id AND p.user_id = l.user_id
      WHERE l.statement_id = $1 AND l.status = 'scheduled' AND p.status <> 'cancelled' ORDER BY l.billing_date, l.id`,
    [statementId],
  );
  const installments: CreditCardStatementInstallment[] = rows.map((r) => ({
    lineId: r.id,
    planId: r.plan_id,
    description: r.description,
    number: r.number,
    count: r.count,
    kind: r.kind,
    principal: Money.of(r.principal).toString(),
    interest: Money.of(r.interest).toString(),
    fees: Money.of(r.fees).toString(),
    amount: lineAmount(r).toString(),
  }));
  const credits = await q.query<{ id: number; amount: string; kind: CreditCardStatementCredit['kind']; description: string; created_at: Date }>(
    'SELECT id, amount, kind, description, created_at FROM credit_card_statement_credits WHERE statement_id = $1 ORDER BY id',
    [statementId],
  );
  return {
    ...s,
    cardId: id,
    items: detail.charges.filter((c) => c.statementId === statementId),
    installments,
    credits: credits.rows.map((r) => ({ id: r.id, amount: Money.of(r.amount).toString(), kind: r.kind, description: r.description, createdAt: new Date(r.created_at).toISOString() })),
  };
}

// ---------------------------------------------------------------- corrections that reach closed statements

/**
 * What closed statements billed of these card expenses (a purchase and its fee row): statement → amount.
 * Their deletion keeps the statements as printed and credits them instead (creditStatements).
 */
export async function closedBilling(q: Queryable, expenseIds: readonly number[]): Promise<Map<number, Money>> {
  const out = new Map<number, Money>();
  if (!expenseIds.length) return out;
  const { rows } = await q.query<{ statement_id: number; amount: string }>(
    `SELECT ch.statement_id, e.amount FROM credit_card_charges ch
       JOIN expense_transactions e ON e.id = ch.source_id AND e.user_id = ch.user_id
      WHERE ch.movement_kind = 'expense' AND ch.statement_id IS NOT NULL
        AND (e.id = ANY($1::int[]) OR e.fee_for_expense_id = ANY($1::int[]))`,
    [expenseIds],
  );
  for (const r of rows) out.set(r.statement_id, (out.get(r.statement_id) ?? Money.zero()).plus(r.amount));
  return out;
}

/** Record what was reversed against each closed statement (amounts ≤ 0 are skipped). */
export async function creditStatements(q: Queryable, amounts: ReadonlyMap<number, Money>, kind: CreditCardStatementCredit['kind'], description: string): Promise<MoneyString> {
  let total = Money.zero();
  for (const [statementId, amount] of amounts) {
    if (!amount.isPositive()) continue;
    await q.query('INSERT INTO credit_card_statement_credits (statement_id, amount, kind, description) VALUES ($1, $2, $3, $4)', [statementId, amount.toString(), kind, description.slice(0, 300)]);
    total = total.plus(amount);
  }
  return total.toString();
}

// ---------------------------------------------------------------- settings

const settingsValues = (s: CreditCardUpdate) => [
  s.name,
  s.issuer,
  s.lastFour,
  s.creditLimit,
  s.repaymentMode,
  s.repaymentDays,
  s.purchaseDayCounts,
  s.statementClosingDay,
  s.dueRule,
  s.paymentDueDays,
  s.paymentDueDay,
  s.minPaymentType,
  s.minPaymentValue,
  JSON.stringify(s.reminderDays),
  JSON.stringify(s.utilizationThresholds),
  s.overLimitPolicy,
  s.notes,
];

/** The card's look as saved: on an update, a field the request left out keeps its current value. */
function lookOf(input: CreditCardUpdate, card?: CardRow) {
  const pick = <K extends 'nickname' | 'network' | 'color' | 'accentColor' | 'numberDisplay'>(k: K, current: unknown) =>
    input[k] === undefined ? current : input[k];
  const look = {
    nickname: pick('nickname', card?.nickname ?? null) as string | null,
    network: pick('network', card?.network ?? null) as CardNetwork | null,
    color: pick('color', card?.color ?? null) as CardColor | null,
    accentColor: pick('accentColor', card?.accent_color ?? null) as string | null,
    numberDisplay: (pick('numberDisplay', card?.number_display ?? null) ?? 'last_four') as CardNumberDisplay,
  };
  return { ...look, values: [look.nickname, look.network, look.color, look.accentColor, look.numberDisplay] };
}

export function createCard(db: Database, input: CreditCardCreate, today: IsoDate): Promise<CreditCardDetail> {
  return db.transaction(async (tx) => {
    await assertNameAvailable(tx, 'wallets', input.name, { effectiveStatus: 'active' });
    // The card's own ledger: a wallet of type "card" (owing = negative balance), in the card's currency. It is the one
    // wallet that starts below zero (what is already owed): the wallet checks run on it at zero — they refuse a
    // negative start for every other wallet — and the amount owed is set here, where the card itself is made.
    const ledger = walletCreateSchema.parse({
      name: input.name,
      type: 'card',
      openingBalance: '0.00',
      openingDate: input.openingDate,
      // Wherever the card's wallet shows, it wears the card's colour.
      color: cardLook(lookOf(input).color).base,
      notes: 'محفظة البطاقة الائتمانية — تُدار من صفحة البطاقات',
      currency: await newWalletCurrency(tx, input.currency),
    });
    const wallet = await ref.insertWallet(tx, { ...ledger, openingBalance: Money.of(input.initialBalance).negated().toString() });
    const { rows } = await tx.query<{ id: number }>(
      `INSERT INTO credit_cards (wallet_id, name, issuer, last_four, credit_limit, repayment_mode, repayment_days, purchase_day_counts,
                                 statement_closing_day, due_rule, payment_due_days, payment_due_day, min_payment_type, min_payment_value,
                                 reminder_days, utilization_thresholds, over_limit_policy, notes, initial_due_date,
                                 nickname, network, color, accent_color, number_display)
       VALUES ($18, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15::jsonb, $16, $17, $19, $20, $21, $22, $23, $24) RETURNING id`,
      [...settingsValues(input), wallet.id, Money.of(input.initialBalance).isPositive() ? (input.initialDueDate ?? input.openingDate) : null, ...lookOf(input).values],
    );
    return getCard(tx, rows[0]!.id, today);
  });
}

/** Edit a card's settings. Existing charges and closed statements keep what they were given. */
export function updateCard(db: Database, id: number, input: CreditCardUpdate, today: IsoDate): Promise<CreditCardDetail> {
  return db.transaction(async (tx) => {
    const card = await cardRow(tx, id, true);
    assertNotDeleted(card);
    if (input.repaymentMode !== card.repayment_mode) {
      const { summary } = await load(tx, card, today);
      if (Money.of(summary.figures.outstanding).isPositive()) {
        throw new FinancialRuleError('INVALID_STATE', 'لا يمكن تغيير طريقة السداد والبطاقة عليها مبلغ مستحق — سدّد الرصيد أولاً', { field: 'repaymentMode' });
      }
    }
    if (input.currency !== undefined && input.currency !== card.currency) {
      // Its limit, balance and every record are amounts in its currency: changed only while there are none.
      const facts = await deletionFacts(tx, card, today);
      if (facts.mode !== 'remove') {
        throw new FinancialRuleError('INVALID_STATE', `لا يمكن تغيير عملة «${card.name}» بعد تسجيل عمليات أو رصيد عليها — كل مبالغها بعملة ${card.currency}. أنشئ بطاقة جديدة بعملة ${input.currency}`, { field: 'currency' });
      }
      await newWalletCurrency(tx, input.currency);
      await tx.query('UPDATE wallets SET currency = $2 WHERE id = $1', [card.wallet_id, input.currency]);
    }
    const look = lookOf(input, card);
    if (input.name !== card.name) {
      await assertNameAvailable(tx, 'wallets', input.name, { excludeId: card.wallet_id, effectiveStatus: 'active' });
      await tx.query('UPDATE wallets SET name = $2 WHERE id = $1', [card.wallet_id, input.name]);
    }
    await tx.query(
      `UPDATE credit_cards SET name = $1, issuer = $2, last_four = $3, credit_limit = $4, repayment_mode = $5, repayment_days = $6, purchase_day_counts = $7,
              statement_closing_day = $8, due_rule = $9, payment_due_days = $10, payment_due_day = $11, min_payment_type = $12, min_payment_value = $13,
              reminder_days = $14::jsonb, utilization_thresholds = $15::jsonb, over_limit_policy = $16, notes = $17,
              nickname = $19, network = $20, color = $21, accent_color = $22, number_display = $23
        WHERE id = $18`,
      [...settingsValues(input), id, ...look.values],
    );
    if (look.color !== card.color) await tx.query('UPDATE wallets SET color = $2 WHERE id = $1', [card.wallet_id, cardLook(look.color).base]);
    return getCard(tx, id, today);
  });
}

/**
 * Active / temporarily disabled (no new purchases; repayments still work) /
 * archived (history kept, nothing new; only when nothing is owed or held).
 */
export function setCardStatus(db: Database, id: number, status: CreditCardStatus, today: IsoDate): Promise<CreditCardDetail> {
  return db.transaction(async (tx) => {
    const card = await cardRow(tx, id, true);
    assertNotDeleted(card);
    if (status === 'archived' && card.status !== 'archived') {
      const { summary } = await load(tx, card, today);
      if (Money.of(summary.figures.outstanding).isPositive() || Money.of(summary.figures.creditBalance).isPositive()) {
        throw new FinancialRuleError('INVALID_STATE', 'لا يمكن أرشفة بطاقة عليها مبلغ مستحق أو رصيد دائن — يمكنك إيقافها مؤقتاً', { field: 'status' });
      }
    }
    await tx.query('UPDATE credit_cards SET status = $2 WHERE id = $1', [id, status]);
    await tx.query('UPDATE wallets SET status = $2 WHERE id = $1', [card.wallet_id, status === 'archived' ? 'archived' : 'active']);
    return getCard(tx, id, today);
  });
}

// ---------------------------------------------------------------- deletion

const DELETED = 'البطاقة محذوفة — استعدها أولاً لتعديلها';
function assertNotDeleted(card: CardRow): void {
  if (card.deleted_at) throw new FinancialRuleError('INVALID_STATE', DELETED);
}

/** What the card has on record and owes — decides how it is deleted. */
async function deletionFacts(q: Queryable, card: CardRow, today: IsoDate): Promise<CreditCardDeletePreview> {
  const [{ summary }, counts] = await Promise.all([
    load(q, card, today),
    q.query<{ purchases: number; payments: number; statements: number; plans: number; active_plans: number; movements: number }>(
      `SELECT (SELECT count(*)::int FROM wallet_movements WHERE wallet_id = $2 AND kind = 'expense') AS purchases,
              (SELECT count(*)::int FROM wallet_movements WHERE wallet_id = $2 AND kind IN ('transfer_in', 'card_external_payment')) AS payments,
              (SELECT count(*)::int FROM credit_card_statements WHERE card_id = $1) AS statements,
              (SELECT count(*)::int FROM credit_card_installment_plans WHERE card_id = $1) AS plans,
              (SELECT count(*)::int FROM credit_card_installment_plans WHERE card_id = $1 AND status = 'active') AS active_plans,
              (SELECT count(*)::int FROM wallet_movements WHERE wallet_id = $2) AS movements`,
      [card.id, card.wallet_id],
    ),
  ]);
  const n = counts.rows[0]!;
  const f = summary.figures;
  const hasRecords = n.movements > 0 || n.statements > 0 || n.plans > 0 || !Money.of(card.opening_balance).isZero();
  return {
    cardId: card.id,
    name: card.name,
    mode: hasRecords ? 'keep_history' : 'remove',
    hasBalance: Money.of(f.outstanding).isPositive() || Money.of(f.creditBalance).isPositive(),
    outstanding: f.outstanding,
    creditBalance: f.creditBalance,
    overdue: f.overdue,
    dueNow: Money.of(f.dueToday).plus(f.overdue).toString(),
    scheduledInstallments: f.scheduledInstallments,
    activePlans: n.active_plans,
    purchases: n.purchases,
    payments: n.payments,
    statements: n.statements,
  };
}

export async function previewDeleteCard(q: Queryable, id: number, today: IsoDate): Promise<CreditCardDeletePreview> {
  const card = await cardRow(q, id);
  assertNotDeleted(card);
  return deletionFacts(q, card, today);
}

/**
 * Delete a card, in one transaction (the card row is locked, so a second
 * request waits and then finds it already deleted):
 * - no records at all → the card and its wallet are removed for good;
 * - otherwise the card is marked deleted and leaves the card list, but none of
 *   its expenses, transfers, statements or installment schedules change, so
 *   balances, budgets and reports stay exactly as they were. While a balance
 *   is owed (or held) it stays disabled — no new purchases, payments still
 *   accepted, its dues still counted and reminded — with its wallet active so
 *   the debt keeps counting; with nothing owed, the card and wallet are archived.
 */
export function deleteCard(db: Database, id: number, today: IsoDate): Promise<CreditCardDeleteResult> {
  return db.transaction(async (tx) => {
    const card = await cardRow(tx, id, true);
    if (card.deleted_at) throw new FinancialRuleError('INVALID_STATE', 'البطاقة محذوفة بالفعل');
    const facts = await deletionFacts(tx, card, today);
    if (facts.mode === 'remove') {
      await tx.query('DELETE FROM credit_cards WHERE id = $1', [id]);
      await tx.query('DELETE FROM wallets WHERE id = $1', [card.wallet_id]);
      return { mode: 'remove', status: null };
    }
    const status: CreditCardStatus = facts.hasBalance ? 'disabled' : 'archived';
    await tx.query('UPDATE credit_cards SET deleted_at = now(), status = $2 WHERE id = $1', [id, status]);
    await tx.query('UPDATE wallets SET status = $2 WHERE id = $1', [card.wallet_id, status === 'archived' ? 'archived' : 'active']);
    return { mode: 'keep_history', status };
  });
}

/** Bring a deleted card back to the card list, active (its records never changed). */
export function restoreCard(db: Database, id: number, today: IsoDate): Promise<CreditCardDetail> {
  return db.transaction(async (tx) => {
    const card = await cardRow(tx, id, true);
    if (!card.deleted_at) throw new FinancialRuleError('INVALID_STATE', 'البطاقة ليست محذوفة');
    await assertNameAvailable(tx, 'wallets', card.name, { excludeId: card.wallet_id, effectiveStatus: 'active' });
    await tx.query("UPDATE credit_cards SET deleted_at = NULL, status = 'active' WHERE id = $1", [id]);
    await tx.query("UPDATE wallets SET status = 'active' WHERE id = $1", [card.wallet_id]);
    return getCard(tx, id, today);
  });
}

// ---------------------------------------------------------------- purchases

export interface PurchaseResult {
  card: CreditCardDetail;
  expenseId: number;
  /** Recorded above the limit (the card's policy allows it with a warning). */
  overLimit: boolean;
}

/**
 * The card rules for money leaving its wallet through another module (credit-card-guards.ts
 * assertCardAcceptsSpending): paused → refused; over the limit with policy 'block' → refused.
 */
export async function cardSpendingCheck(q: Queryable, id: number, amount: string, released = '0'): Promise<void> {
  const card = await cardRow(q, id, true);
  if (card.status === 'disabled') throw new FinancialRuleError('INVALID_STATE', `البطاقة «${card.name}» موقوفة مؤقتاً — لا يمكن تسجيل عمليات خصم عليها حتى تعيد تفعيلها`, { field: 'walletId' });
  if (card.over_limit_policy !== 'block' || !Money.of(amount).minus(released).isPositive()) return;
  const { summary } = await load(q, card, todayOnServer());
  if (Money.of(summary.figures.limitUsed).minus(released).plus(amount).gt(card.credit_limit)) {
    throw new FinancialRuleError('INVALID_INPUT', `المبلغ يتجاوز الحد المتاح على البطاقة «${card.name}» (المتاح ${formatMoney(summary.figures.available, { currency: card.currency })})`, { field: 'amount' });
  }
}

/** Record a purchase: an expense on the card's ledger. A retried request (same requestId) returns the first one. */
export function addPurchase(db: Database, id: number, input: CreditCardPurchase, today: IsoDate): Promise<PurchaseResult> {
  return db.transaction(async (tx) => {
    const card = await cardRow(tx, id, true);
    if (input.requestId) {
      const { rows } = await tx.query<{ source_id: number }>("SELECT source_id FROM credit_card_charges WHERE request_id = $1 AND card_id = $2 AND movement_kind = 'expense'", [input.requestId, id]);
      if (rows[0]) return { card: await getCard(tx, id, today), expenseId: rows[0].source_id, overLimit: false };
    }
    if (card.status !== 'active') throw new FinancialRuleError('INVALID_STATE', card.status === 'archived' ? 'البطاقة مؤرشفة' : 'البطاقة موقوفة مؤقتاً — لا يمكن تسجيل مشتريات عليها');
    await requireCategory(tx, input.categoryId);
    // Paid in another currency (0142): the card is charged its conversion — the limit is checked with that.
    const amount = input.foreign ? foreignPayment(card.currency, input.foreign).amount : input.amount;
    const { summary } = await load(tx, card, today);
    const after = Money.of(summary.figures.limitUsed).plus(amount);
    const overLimit = after.gt(card.credit_limit);
    if (overLimit && card.over_limit_policy === 'block') {
      throw new FinancialRuleError('INVALID_INPUT', `المبلغ يتجاوز الحد المتاح على البطاقة (المتاح ${formatMoney(summary.figures.available, { currency: card.currency })})`, { field: 'amount' });
    }
    const expense = await createExpense(
      db,
      { date: input.date, amount, walletId: card.wallet_id, categoryId: input.categoryId, description: input.description, notes: input.notes, foreign: input.foreign ?? null },
      { cardRulesChecked: true },
    );
    await syncCard(tx, card, today);
    if (input.requestId) {
      await tx.query("UPDATE credit_card_charges SET request_id = $3 WHERE card_id = $1 AND movement_kind = 'expense' AND source_id = $2", [id, expense.id, input.requestId]);
    }
    return { card: await getCard(tx, id, today), expenseId: expense.id, overLimit };
  });
}

export function deletePurchase(db: Database, id: number, expenseId: number, today: IsoDate): Promise<CreditCardDetail> {
  return db.transaction(async (tx) => {
    const card = await cardRow(tx, id, true);
    const { rows } = await tx.query<{ id: number; date: string; description: string | null; amount: string }>(
      'SELECT id, date::text AS date, description, amount FROM expense_transactions WHERE id = $1 AND wallet_id = $2 FOR UPDATE',
      [expenseId, card.wallet_id],
    );
    if (!rows[0]) throw new NotFoundError('المشتريات غير موجودة على هذه البطاقة');
    const plan = await tx.query<{ id: number }>(
      'SELECT id FROM credit_card_installment_plans WHERE $1 IN (purchase_expense_id, interest_expense_id, fees_expense_id)',
      [expenseId],
    );
    if (plan.rows[0]) throw new FinancialRuleError('LINKED_RECORD', 'هذا الشراء مقسط — احذفه من صفحة خطة التقسيط (تُعكس أقساطه وسداداته معه)');
    await load(tx, card, today); // bill what is due first
    // On a closed statement: the statement stays as printed and is credited with what it billed (a refund).
    const billed = await closedBilling(tx, [expenseId]);
    const e = rows[0];
    await creditStatements(tx, billed, 'purchase_deleted', `حذف عملية الشراء: ${e.description ?? formatMoney(e.amount, { currency: card.currency })} (${e.date})`);
    await deleteExpense(db, expenseId, { closedStatementsCredited: billed.size > 0 });
    return getCard(tx, id, today);
  });
}

// ---------------------------------------------------------------- repayments

export interface RepaymentResult {
  card: CreditCardDetail;
  transferId: number;
}

/**
 * Repay a card from a wallet: one transfer (the wallet goes down by the
 * amount, the card's liability by the same amount; no expense). A retried
 * request (same requestId) returns the first transfer.
 * `amount` is what the payment settles, in the card's currency. From a wallet
 * in another currency it is a conversion: at the rate chosen, else the
 * card's (or the wallet's) own rate, else the saved rate in effect on the
 * date — never assumed —, and the wallet pays `sourceAmount` — or the amount
 * converted at the rate — in its own currency (createTransfer checks that the
 * two agree), with the conversion fee of the card's (or wallet's) settings
 * unless one is entered or it is skipped.
 */
export function addRepayment(db: Database, id: number, input: CreditCardRepayment, today: IsoDate): Promise<RepaymentResult> {
  return db.transaction(async (tx) => {
    const card = await cardRow(tx, id, true);
    if (input.requestId) {
      const { rows } = await tx.query<{ id: number }>('SELECT id FROM wallet_transfers WHERE request_id = $1 AND to_wallet_id = $2', [input.requestId, card.wallet_id]);
      if (rows[0]) return { card: await getCard(tx, id, today), transferId: rows[0].id };
    }
    if (card.status === 'archived') throw new FinancialRuleError('INVALID_STATE', 'البطاقة مؤرشفة');
    if (input.fromWalletId === card.wallet_id) throw new FinancialRuleError('INVALID_INPUT', 'اختر محفظة غير البطاقة نفسها', { field: 'fromWalletId' });
    const { summary } = await load(tx, card, today);
    if (Money.of(input.amount).gt(summary.figures.outstanding)) {
      throw new FinancialRuleError('INVALID_INPUT', `المبلغ أكبر من المستحق على البطاقة (${formatMoney(summary.figures.outstanding, { currency: card.currency })})`, { field: 'amount' });
    }
    const source = await ref.getWallet(tx, input.fromWalletId);
    const cardWallet = await ref.getWallet(tx, card.wallet_id);
    const conversion = source !== null && cardWallet !== null && source.currency !== card.currency;
    let amount = input.amount;
    let rate: Pick<TransferCreate, 'exchangeRate' | 'rateSide' | 'exchangeRateId' | 'rateWalletId'> = {};
    if (conversion) {
      // The rate (and so what leaves the wallet) settled once here; createTransfer checks the same request again.
      const c = (await resolveConversion(tx, source, cardWallet, { ...input, amount: input.sourceAmount, toAmount: input.amount }, input.date))!;
      amount = c.amount;
      rate = { exchangeRate: c.exchangeRate, rateSide: c.rateSide, exchangeRateId: c.exchangeRateId ?? undefined, rateWalletId: c.rateWalletId ?? undefined };
    } else if (input.sourceAmount !== undefined) {
      throw new FinancialRuleError('INVALID_INPUT', 'المحفظة والبطاقة بنفس العملة — لا يوجد مبلغ آخر للخصم', { field: 'sourceAmount' });
    }
    const transfer = await createTransfer(db, {
      date: input.date,
      amount,
      fromWalletId: input.fromWalletId,
      toWalletId: card.wallet_id,
      notes: input.notes ? `سداد بطاقة ${card.name} — ${input.notes}` : `سداد بطاقة ${card.name}`,
      requestId: input.requestId,
      ...(conversion ? { toAmount: input.amount, ...rate, applyFee: input.applyFee } : { exchangeRate: input.exchangeRate, rateSide: input.rateSide, exchangeRateId: input.exchangeRateId, rateWalletId: input.rateWalletId }),
      conversionFee: input.conversionFee,
      expectedFee: input.expectedFee,
    });
    return { card: await getCard(tx, id, today), transferId: transfer.id };
  });
}

export function deleteRepayment(db: Database, id: number, transferId: number, today: IsoDate): Promise<CreditCardDetail> {
  return db.transaction(async (tx) => {
    const card = await cardRow(tx, id, true);
    const { rows } = await tx.query<{ id: number }>('SELECT id FROM wallet_transfers WHERE id = $1 AND to_wallet_id = $2', [transferId, card.wallet_id]);
    if (!rows[0]) throw new NotFoundError('السداد غير موجود على هذه البطاقة');
    await deleteTransfer(db, transferId);
    return getCard(tx, id, today);
  });
}

const REPAYMENT_LOCKED = 'هذا السداد ضمن كشف حساب مغلق للبطاقة التي دُفع منها — لا يمكن التراجع عنه';

async function reversedPaymentsOf(q: Queryable, cardId: number): Promise<CreditCardReversedPayment[]> {
  const { rows } = await q.query<{
    id: number;
    transfer_id: number;
    date: string;
    amount: string;
    fee_amount: string;
    fee_currency: string;
    from_wallet_name: string;
    notes: string | null;
    reason: string | null;
    recorded_at: Date;
    reversed_at: Date;
    source_amount: string | null;
    source_currency: string | null;
    exchange_rate: string | null;
    rate_base: string | null;
    rate_quote: string | null;
  }>(
    `SELECT id, transfer_id, date::text AS date, amount, fee_amount, from_wallet_name, notes, reason, recorded_at, reversed_at,
            CASE WHEN fee_payer = 'destination' OR source_currency IS NULL
                 THEN (SELECT btrim(w.currency) FROM credit_cards c JOIN wallets w ON w.id = c.wallet_id WHERE c.id = card_id)
                 ELSE btrim(source_currency) END AS fee_currency,
            source_amount, btrim(source_currency) AS source_currency, exchange_rate::text AS exchange_rate, btrim(rate_base) AS rate_base, btrim(rate_quote) AS rate_quote
       FROM credit_card_repayment_reversals WHERE card_id = $1 ORDER BY reversed_at DESC, id DESC`,
    [cardId],
  );
  return rows.map((r) => ({
    id: r.id,
    transferId: r.transfer_id,
    date: r.date,
    amount: Money.of(r.amount).toString(),
    feeAmount: Money.of(r.fee_amount).toString(),
    feeCurrency: r.fee_currency,
    fromWalletName: r.from_wallet_name,
    conversion:
      r.source_amount !== null && r.source_currency !== null && r.exchange_rate !== null && r.rate_base !== null && r.rate_quote !== null
        ? { amount: Money.of(r.source_amount).toString(), currency: r.source_currency, rate: normalizeRate(r.exchange_rate), rateBase: r.rate_base, rateQuote: r.rate_quote }
        : null,
    notes: r.notes,
    reason: r.reason,
    recordedAt: new Date(r.recorded_at).toISOString(),
    reversedAt: new Date(r.reversed_at).toISOString(),
  }));
}

/**
 * التراجع عن سداد: reverse ONE card payment. Its transfer leaves the ledger
 * (with its fee expense, if any), so the source wallet gets back exactly what
 * left it and the card owes the amount again; outstanding, available credit,
 * statements and installment lines are recomputed from the payments still
 * active (oldest due first, as always). The purchase, its interest and fees
 * and every installment schedule stay as they are. The payment is kept in
 * credit_card_repayment_reversals; plans whose lines lose paid amounts get a
 * 'payment_reversed' event. The card row is locked, so of two concurrent
 * reversals only one succeeds.
 */
export function reverseRepayment(db: Database, id: number, transferId: number, input: CreditCardRepaymentReverse, today: IsoDate): Promise<CreditCardDetail> {
  return db.transaction(async (tx) => {
    const card = await cardRow(tx, id, true);
    const { rows } = await tx.query<{
      id: number;
      date: string;
      amount: string;
      fee_amount: string;
      fee_payer: 'source' | 'destination' | null;
      from_wallet_id: number;
      from_name: string;
      notes: string | null;
      request_id: string | null;
      created_at: Date;
      source_amount: string | null;
      source_currency: string | null;
      exchange_rate: string | null;
      rate_base: string | null;
      rate_quote: string | null;
    }>(
      // amount: what the card received (its currency); a conversion also keeps what left the wallet, in its currency.
      `SELECT t.id, t.date::text AS date, coalesce(t.to_amount, t.amount) AS amount, t.fee_amount, t.fee_payer, t.from_wallet_id, w.name AS from_name, t.notes, t.request_id, t.created_at,
              CASE WHEN t.to_amount IS NOT NULL THEN t.amount END AS source_amount, CASE WHEN t.to_amount IS NOT NULL THEN w.currency END AS source_currency,
              t.exchange_rate, t.rate_base, t.rate_quote
         FROM wallet_transfers t JOIN wallets w ON w.id = t.from_wallet_id AND w.user_id = t.user_id
        WHERE t.id = $1 AND t.to_wallet_id = $2 FOR UPDATE OF t`,
      [transferId, card.wallet_id],
    );
    const t = rows[0];
    if (!t) {
      const done = await tx.query('SELECT 1 FROM credit_card_repayment_reversals WHERE card_id = $1 AND transfer_id = $2', [id, transferId]);
      if (done.rows.length) throw new HttpError(409, 'CONFLICT', 'تم التراجع عن هذا السداد من قبل');
      throw new NotFoundError('السداد غير موجود على هذه البطاقة');
    }
    const before = (await load(tx, card, today)).lineStates;
    await tx.query(
      `INSERT INTO credit_card_repayment_reversals (card_id, transfer_id, date, amount, fee_amount, fee_payer, from_wallet_id, from_wallet_name, notes, request_id, recorded_at, reason,
                                                    source_amount, source_currency, exchange_rate, rate_base, rate_quote)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
      [id, t.id, t.date, t.amount, t.fee_amount, t.fee_payer, t.from_wallet_id, t.from_name, t.notes, t.request_id, t.created_at, input.reason, t.source_amount, t.source_currency, t.exchange_rate, t.rate_base, t.rate_quote],
    );
    // Refuses a transfer (or its fee) billed on a closed statement of the paying card; the fee expense goes with the transfer.
    await deleteTransfer(db, t.id);
    const after = (await load(tx, card, today)).lineStates;

    // What each plan line lost: recorded on its plan's history.
    const changed = [...before]
      .map(([lineId, b]) => ({ lineId, paidBefore: b.paid, paidAfter: after.get(lineId)?.paid ?? '0.00' }))
      .filter((x) => Money.of(x.paidAfter).lt(x.paidBefore));
    if (changed.length) {
      const { rows: lines } = await tx.query<{ id: number; plan_id: number; number: number; kind: string }>(
        'SELECT id, plan_id, number, kind FROM credit_card_installments WHERE id = ANY($1::int[])',
        [changed.map((x) => x.lineId)],
      );
      const byPlan = new Map<number, { number: number; kind: string; paidBefore: string; paidAfter: string }[]>();
      for (const l of lines) {
        const x = changed.find((c) => c.lineId === l.id)!;
        byPlan.set(l.plan_id, [...(byPlan.get(l.plan_id) ?? []), { number: l.number, kind: l.kind, paidBefore: x.paidBefore, paidAfter: x.paidAfter }]);
      }
      for (const [planId, list] of byPlan) {
        await tx.query(`INSERT INTO credit_card_installment_events (plan_id, kind, detail) VALUES ($1, 'payment_reversed', $2)`, [
          planId,
          JSON.stringify({
            transferId: t.id,
            date: t.date,
            amount: Money.of(t.amount).toString(),
            fromWalletName: t.from_name,
            reason: input.reason,
            lines: list.sort((a, b) => a.number - b.number),
          }),
        ]);
      }
    }
    return getCard(tx, id, today);
  });
}

// ---------------------------------------------------------------- reminders

const dayWords = (n: number) => (n === 1 ? 'غداً' : n === 0 ? 'اليوم' : n === 2 ? 'بعد يومين' : `بعد ${n} أيام`);

/** The reminders due today for the signed-in user's cards (deduplicated by card, due date and stage). */
export async function cardNotifications(q: Queryable, today: IsoDate): Promise<NewNotification[]> {
  const out: NewNotification[] = [];
  for (const card of await listCardRows(q)) {
    if (card.status === 'archived') continue;
    const c = await load(q, card, today);
    for (const d of dues([c])) {
      if (d.kind === 'unbilled' || !Money.of(d.remaining).isPositive()) continue;
      const amount = formatMoney(d.remaining, { currency: card.currency });
      const withLines = [...c.lineStates.values()].some((l) => l.dueDate === d.dueDate && Money.of(l.remaining).isPositive());
      const includes = withLines ? ' يشمل أقساط تقسيط مستحقة.' : '';
      if (d.daysUntil >= 0 && card.reminder_days.includes(d.daysUntil)) {
        out.push({
          category: 'financial',
          type: 'credit_card_due',
          title: `سداد بطاقة ${card.name} ${dayWords(d.daysUntil)}`,
          message: `المستحق ${amount} بتاريخ ${d.dueDate}.${includes} لا يُسجَّل أي سداد إلا عندما تؤكده.`,
          actionUrl: `/credit-cards/${card.id}`,
          metadata: { cardId: card.id, dueDate: d.dueDate },
          dedupeKey: `credit-card:${card.id}:${d.dueDate}:${d.daysUntil}`,
        });
      } else if (d.daysUntil < 0 && d.daysUntil >= -7 && card.reminder_days.includes(-1)) {
        out.push({
          category: 'financial',
          type: 'credit_card_overdue',
          title: `سداد بطاقة ${card.name} متأخر`,
          message: `لم يُسجَّل سداد ${amount} المستحق بتاريخ ${d.dueDate}.${includes}`,
          actionUrl: `/credit-cards/${card.id}`,
          metadata: { cardId: card.id, dueDate: d.dueDate },
          dedupeKey: `credit-card:${card.id}:${d.dueDate}:overdue`,
        });
      }
    }
    const { rows: paidLines } = await q.query<{ line_id: number; plan_id: number; description: string; number: number; kind: string; count: number }>(
      `SELECT e.line_id, e.plan_id, p.description, l.number, l.kind, p.installment_count AS count
         FROM credit_card_installment_events e
         JOIN credit_card_installment_plans p ON p.id = e.plan_id AND p.user_id = e.user_id
         JOIN credit_card_installments l ON l.id = e.line_id AND l.user_id = e.user_id
        WHERE p.card_id = $1 AND e.kind = 'paid' AND e.created_at >= now() - interval '3 days'`,
      [card.id],
    );
    for (const r of paidLines) {
      const which = r.kind === 'down_payment' ? 'الدفعة المقدمة' : r.kind === 'settlement' ? 'السداد المبكر' : `القسط ${r.number} من ${r.count}`;
      out.push({
        category: 'financial',
        type: 'credit_card_installment_paid',
        title: `تم سداد ${which} — ${r.description}`,
        message: `اكتمل سداد ${which} لخطة «${r.description}» على بطاقة ${card.name}.`,
        actionUrl: `/credit-cards/installments/${r.plan_id}`,
        metadata: { cardId: card.id, planId: r.plan_id, lineId: r.line_id },
        dedupeKey: `installment-paid:${r.line_id}`,
      });
    }
    // An installment's own turn: on its due day, once, while not fully paid.
    const dueToday = [...c.lineStates].filter(([, l]) => l.dueDate === today && Money.of(l.remaining).isPositive());
    if (dueToday.length) {
      const { rows: turns } = await q.query<{ line_id: number; plan_id: number; description: string; number: number; kind: string; count: number }>(
        `SELECT l.id AS line_id, l.plan_id, p.description, l.number, l.kind, p.installment_count AS count
           FROM credit_card_installments l
           JOIN credit_card_installment_plans p ON p.id = l.plan_id AND p.user_id = l.user_id
          WHERE l.id = ANY($1::int[]) AND l.status = 'scheduled' AND p.status = 'active'
          ORDER BY l.plan_id, l.number`,
        [dueToday.map(([id]) => id)],
      );
      for (const r of turns) {
        const line = c.lineStates.get(r.line_id)!;
        const which = r.kind === 'down_payment' ? 'الدفعة المقدمة' : r.kind === 'settlement' ? 'السداد المبكر' : `القسط ${r.number} من ${r.count}`;
        const money = (v: string) => formatMoney(v, { currency: card.currency });
        const owed = Money.of(line.paid).isPositive() ? `المتبقي ${money(line.remaining)} من ${money(Money.of(line.paid).plus(line.remaining).toString())}` : money(line.remaining);
        out.push({
          category: 'financial',
          type: 'credit_card_installment_due',
          title: `${which} مستحق اليوم — ${r.description}`,
          message: `${which} لخطة «${r.description}» على بطاقة ${card.name} مستحق اليوم: ${owed}.`,
          actionUrl: `/credit-cards/installments/${r.plan_id}`,
          metadata: { cardId: card.id, planId: r.plan_id, lineId: r.line_id, dueDate: line.dueDate },
          dedupeKey: `installment-due:${r.line_id}:${line.dueDate}`,
        });
      }
    }
    const reached = c.summary.utilizationAlert;
    if (reached !== null && !card.deleted_at) {
      out.push({
        category: 'financial',
        type: 'credit_card_utilization',
        title: `استخدام بطاقة ${card.name} وصل ${reached}%`,
        message: `المستخدم ${formatMoney(c.summary.figures.outstanding, { currency: card.currency })} من حد ${formatMoney(c.summary.creditLimit, { currency: card.currency })} (${c.summary.figures.utilizationPercent}%).`,
        actionUrl: `/credit-cards/${card.id}`,
        metadata: { cardId: card.id, threshold: reached },
        dedupeKey: `credit-card-utilization:${card.id}:${reached}:${today.slice(0, 7)}`,
      });
    }
  }
  return out;
}

/** Daily job / sign-in: every account's card reminders, each computed in that account's own scope. */
export async function creditCardReminders(db: Database, today: IsoDate, userId: number | null = null): Promise<{ created: number }> {
  const { rows } = await db.query<{ user_id: number }>(
    `SELECT DISTINCT user_id FROM credit_cards WHERE status <> 'archived' AND ($1::int IS NULL OR user_id = $1) ORDER BY user_id`,
    [userId],
  );
  let created = 0;
  for (const { user_id } of rows) {
    const notes = await runAsTenant(db, user_id, (t) => cardNotifications(t, today));
    for (const n of notes) if (await notify(db, user_id, n)) created++;
  }
  return { created };
}
