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
 * Payments are allocated oldest due date first (engine allocatePayments).
 * All reads and writes are in the signed-in user's scope (Row Level
 * Security); a card's wallet is unique to it, so cards never share money.
 */
import {
  type CardObligation,
  type CardObligationInput,
  type CreditCardCharge,
  type CreditCardCreate,
  type CreditCardCredit,
  type CreditCardDetail,
  type CreditCardDue,
  type CreditCardPurchase,
  type CreditCardRepayment,
  type CreditCardStatementDetail,
  type CreditCardStatementSummary,
  type CreditCardStatus,
  type CreditCardSummary,
  type CreditCardUpdate,
  type CreditCardsOverview,
  FinancialRuleError,
  type IsoDate,
  Money,
  type MoneyString,
  WALLET_MOVEMENT_EFFECT,
  type WalletMovementKind,
  addDays,
  allocatePayments,
  cardFigures,
  formatMoney,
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
import { NotFoundError } from '../lib/errors';
import * as ref from '../repositories/reference.repo';
import { createExpense, deleteExpense } from './expense.service';
import { requireCategory } from './guards';
import { assertNameAvailable } from './master-data.service';
import { type NewNotification, notify } from './notifications.service';
import { createTransfer, deleteTransfer } from './transfer.service';

// ---------------------------------------------------------------- rows

interface CardRow {
  id: number;
  wallet_id: number;
  name: string;
  issuer: string | null;
  last_four: string | null;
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
  created_at: Date;
  updated_at: Date;
  opening_balance: string;
  opening_date: string;
}

const CARD_SELECT = `
  SELECT c.id, c.wallet_id, c.name, c.issuer, c.last_four, c.credit_limit, c.repayment_mode, c.repayment_days, c.purchase_day_counts,
         c.statement_closing_day, c.due_rule, c.payment_due_days, c.payment_due_day, c.min_payment_type, c.min_payment_value,
         c.reminder_days, c.utilization_thresholds, c.over_limit_policy, c.initial_due_date::text AS initial_due_date, c.status, c.notes,
         c.created_at, c.updated_at, w.opening_balance, w.opening_date::text AS opening_date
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

interface StatementRow {
  id: number;
  period_start: string;
  period_end: string;
  due_date: string;
  balance: string;
  minimum_payment: string | null;
}

const cardNotFound = () => new NotFoundError('البطاقة غير موجودة');
const maxDate = (a: IsoDate, b: IsoDate) => (a > b ? a : b);
const isOutflow = (k: WalletMovementKind) => WALLET_MOVEMENT_EFFECT[k] === -1;

async function cardRow(q: Queryable, id: number, lock = false): Promise<CardRow> {
  const { rows } = await q.query<CardRow>(`${CARD_SELECT} WHERE c.id = $1${lock ? ' FOR UPDATE OF c' : ''}`, [id]);
  if (!rows[0]) throw cardNotFound();
  return rows[0];
}

async function movementsOf(q: Queryable, walletId: number): Promise<MovementRow[]> {
  const { rows } = await q.query<MovementRow>(
    `SELECT kind, source_id, date::text AS date, amount, description, created_at::date::text AS created_day
       FROM wallet_movements WHERE wallet_id = $1 ORDER BY date, created_at, source_id`,
    [walletId],
  );
  return rows;
}

// ---------------------------------------------------------------- sync (charges, statements)

interface CardState {
  card: CardRow;
  movements: MovementRow[];
  charges: ChargeRow[];
  statements: StatementRow[];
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

  if (card.repayment_mode === 'statement' && card.statement_closing_day && card.due_rule) {
    const unassigned = charges.filter((c) => c.statement_id === null);
    if (unassigned.length) {
      const closing = card.statement_closing_day;
      const last = statements.at(-1);
      let cycle = statementCycleFor(unassigned[0]!.posting_date, closing);
      if (last && cycle.end <= last.period_end) cycle = statementCycleFor(addDays(last.period_end, 1), closing);
      if (last && cycle.start <= last.period_end) cycle = { start: addDays(last.period_end, 1), end: cycle.end };
      for (let i = 0; i < 600 && cycle.end < today; i++) {
        const billed = unassigned.filter((c) => c.statement_id === null && c.posting_date <= cycle.end);
        if (billed.length) {
          const balance = Money.sum(billed.map((c) => outflows.get(chargeKey(c.movement_kind, c.source_id))?.amount ?? '0')).toString();
          const due = statementDueDate(cycle.end, card.due_rule, card.payment_due_days, card.payment_due_day);
          const minimum = minimumPayment(balance, card.min_payment_type, card.min_payment_value);
          const inserted = await q.query<{ id: number }>(
            `INSERT INTO credit_card_statements (card_id, period_start, period_end, due_date, balance, minimum_payment)
             VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (card_id, period_end) DO NOTHING RETURNING id`,
            [card.id, cycle.start, cycle.end, due, balance, minimum],
          );
          const id = inserted.rows[0]?.id ?? (await q.query<{ id: number }>('SELECT id FROM credit_card_statements WHERE card_id = $1 AND period_end = $2', [card.id, cycle.end])).rows[0]!.id;
          await q.query('UPDATE credit_card_charges SET statement_id = $2 WHERE id = ANY($1::int[]) AND statement_id IS NULL', [billed.map((c) => c.id), id]);
          for (const c of billed) c.statement_id = id;
        }
        cycle = nextStatementCycle(cycle, closing);
      }
      charges = await loadCharges();
      statements = await loadStatements(q, card.id);
    }
  }
  return { card, movements, charges, statements };
}

async function loadStatements(q: Queryable, cardId: number): Promise<StatementRow[]> {
  const { rows } = await q.query<StatementRow>(
    `SELECT id, period_start::text AS period_start, period_end::text AS period_end, due_date::text AS due_date, balance, minimum_payment
       FROM credit_card_statements WHERE card_id = $1 ORDER BY period_end`,
    [cardId],
  );
  return rows;
}

// ---------------------------------------------------------------- figures

interface Computed {
  state: CardState;
  summary: CreditCardSummary;
  items: CardObligation[];
  statements: CreditCardStatementSummary[];
}

function compute(state: CardState, today: IsoDate): Computed {
  const { card, movements, charges, statements } = state;
  const amountOf = new Map(movements.map((m) => [chargeKey(m.kind, m.source_id), m.amount]));
  const inflow = Money.sum(movements.filter((m) => !isOutflow(m.kind)).map((m) => m.amount));
  const outflow = Money.sum(movements.filter((m) => isOutflow(m.kind)).map((m) => m.amount));
  const ledger = Money.of(card.opening_balance).plus(inflow).minus(outflow);

  const obligations: CardObligationInput[] = [];
  if (Money.of(card.opening_balance).isNegative()) {
    obligations.push({ key: 'opening', kind: 'opening', dueDate: card.initial_due_date ?? card.opening_date, amount: Money.of(card.opening_balance).negated().toString(), order: '0', label: 'الرصيد السابق' });
  }
  const unassigned = charges.filter((c) => c.statement_id === null);
  if (card.repayment_mode === 'purchase_days') {
    for (const c of charges) {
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
      obligations.push({ key: `statement:${s.id}`, kind: 'statement', dueDate: s.due_date, amount: Money.of(s.balance).toString(), order: s.period_end, label: s.period_end, statementId: s.id });
    }
    // Unbilled: grouped by the cycle they will be billed in (projected with the current settings).
    const groups = new Map<string, { due: IsoDate; amount: Money }>();
    for (const c of unassigned) {
      const cycle = statementCycleFor(c.posting_date, card.statement_closing_day!);
      const g = groups.get(cycle.end) ?? { due: statementDueDate(cycle.end, card.due_rule!, card.payment_due_days, card.payment_due_day), amount: Money.zero() };
      g.amount = g.amount.plus(amountOf.get(chargeKey(c.movement_kind, c.source_id)) ?? '0');
      groups.set(cycle.end, g);
    }
    for (const [end, g] of groups) obligations.push({ key: `unbilled:${end}`, kind: 'unbilled', dueDate: g.due, amount: g.amount.toString(), order: end, label: end });
  }
  const { items } = allocatePayments(obligations, inflow, today);
  const figures = cardFigures(ledger, card.credit_limit, items, today);
  const chargeCount = new Map<number, number>();
  for (const c of charges) if (c.statement_id !== null) chargeCount.set(c.statement_id, (chargeCount.get(c.statement_id) ?? 0) + 1);
  const statementSummaries: CreditCardStatementSummary[] = statements.map((s) => {
    const o = items.find((i) => i.statementId === s.id)!;
    return {
      id: s.id,
      periodStart: s.period_start,
      periodEnd: s.period_end,
      dueDate: s.due_date,
      balance: Money.of(s.balance).toString(),
      minimumPayment: s.minimum_payment === null ? null : Money.of(s.minimum_payment).toString(),
      paid: o.paid,
      remaining: o.remaining,
      status: o.status,
      charges: chargeCount.get(s.id) ?? 0,
    };
  });
  const summary: CreditCardSummary = {
    id: card.id,
    walletId: card.wallet_id,
    name: card.name,
    issuer: card.issuer,
    lastFour: card.last_four,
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
    createdAt: new Date(card.created_at).toISOString(),
    updatedAt: new Date(card.updated_at).toISOString(),
  };
  return { state, summary, items, statements: statementSummaries };
}

async function load(q: Queryable, card: CardRow, today: IsoDate): Promise<Computed> {
  return compute(await syncCard(q, card, today), today);
}

// ---------------------------------------------------------------- reading

async function listCardRows(q: Queryable): Promise<CardRow[]> {
  const { rows } = await q.query<CardRow>(`${CARD_SELECT} ORDER BY (c.status = 'archived'), c.created_at, c.id`);
  return rows;
}

export async function getOverview(q: Queryable, today: IsoDate): Promise<CreditCardsOverview> {
  const computed: Computed[] = [];
  for (const card of await listCardRows(q)) computed.push(await load(q, card, today));
  const live = computed.filter((c) => c.summary.status !== 'archived');
  const sum = (pick: (c: Computed) => MoneyString) => Money.sum(live.map(pick)).toString();
  const horizon = addDays(today, 60);
  const calendar = dues(computed).filter((d) => Money.of(d.remaining).isPositive() && d.dueDate <= horizon);
  return {
    today,
    cards: computed.map((c) => c.summary),
    totals: {
      limit: sum((c) => c.summary.creditLimit),
      outstanding: sum((c) => c.summary.figures.outstanding),
      available: sum((c) => c.summary.figures.available),
      dueNow: sum((c) => Money.of(c.summary.figures.dueToday).plus(c.summary.figures.overdue).toString()),
      overdue: sum((c) => c.summary.figures.overdue),
      cards: live.length,
    },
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
  const computed: Computed[] = [];
  for (const card of await listCardRows(q)) if (card.status !== 'archived') computed.push(await load(q, card, today));
  return dues(computed);
}

export async function getCard(q: Queryable, id: number, today: IsoDate): Promise<CreditCardDetail> {
  const c = await load(q, await cardRow(q, id), today);
  const [chargeInfo, creditInfo] = await Promise.all([
    q.query<{ kind: string; source_id: number; category_name: string | null }>(
      `SELECT 'expense' AS kind, e.id AS source_id, cat.name AS category_name FROM expense_transactions e
         JOIN expense_categories cat ON cat.id = e.category_id AND cat.user_id = e.user_id WHERE e.wallet_id = $1`,
      [c.state.card.wallet_id],
    ),
    q.query<{ source_id: number; from_name: string }>(
      `SELECT t.id AS source_id, w.name AS from_name FROM wallet_transfers t JOIN wallets w ON w.id = t.from_wallet_id AND w.user_id = t.user_id WHERE t.to_wallet_id = $1`,
      [c.state.card.wallet_id],
    ),
  ]);
  const category = new Map(chargeInfo.rows.map((r) => [r.source_id, r.category_name]));
  const fromWallet = new Map(creditInfo.rows.map((r) => [r.source_id, r.from_name]));
  const movement = new Map(c.state.movements.map((m) => [chargeKey(m.kind, m.source_id), m]));
  const charges: CreditCardCharge[] = c.state.charges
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
        isPurchase: ch.movement_kind === 'expense',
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
    }))
    .reverse();
  return { ...c.summary, obligations: c.items, statements: [...c.statements].reverse(), charges, credits };
}

export async function getStatement(q: Queryable, id: number, statementId: number, today: IsoDate): Promise<CreditCardStatementDetail> {
  const detail = await getCard(q, id, today);
  const s = detail.statements.find((x) => x.id === statementId);
  if (!s) throw new NotFoundError('الكشف غير موجود');
  return { ...s, cardId: id, items: detail.charges.filter((c) => c.statementId === statementId) };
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

export function createCard(db: Database, input: CreditCardCreate, today: IsoDate): Promise<CreditCardDetail> {
  return db.transaction(async (tx) => {
    await assertNameAvailable(tx, 'wallets', input.name, { effectiveStatus: 'active' });
    // The card's own ledger: a wallet of type "card" (owing = negative balance).
    const wallet = await ref.insertWallet(
      tx,
      walletCreateSchema.parse({
        name: input.name,
        type: 'card',
        openingBalance: Money.of(input.initialBalance).negated().toString(),
        openingDate: input.openingDate,
        color: '#7c3aed',
        notes: 'محفظة البطاقة الائتمانية — تُدار من صفحة البطاقات',
      }),
    );
    const { rows } = await tx.query<{ id: number }>(
      `INSERT INTO credit_cards (wallet_id, name, issuer, last_four, credit_limit, repayment_mode, repayment_days, purchase_day_counts,
                                 statement_closing_day, due_rule, payment_due_days, payment_due_day, min_payment_type, min_payment_value,
                                 reminder_days, utilization_thresholds, over_limit_policy, notes, initial_due_date)
       VALUES ($18, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15::jsonb, $16, $17, $19) RETURNING id`,
      [...settingsValues(input), wallet.id, Money.of(input.initialBalance).isPositive() ? (input.initialDueDate ?? input.openingDate) : null],
    );
    return getCard(tx, rows[0]!.id, today);
  });
}

/** Edit a card's settings. Existing charges and closed statements keep what they were given. */
export function updateCard(db: Database, id: number, input: CreditCardUpdate, today: IsoDate): Promise<CreditCardDetail> {
  return db.transaction(async (tx) => {
    const card = await cardRow(tx, id, true);
    if (input.repaymentMode !== card.repayment_mode) {
      const { summary } = await load(tx, card, today);
      if (Money.of(summary.figures.outstanding).isPositive()) {
        throw new FinancialRuleError('INVALID_STATE', 'لا يمكن تغيير طريقة السداد والبطاقة عليها مبلغ مستحق — سدّد الرصيد أولاً', { field: 'repaymentMode' });
      }
    }
    if (input.name !== card.name) {
      await assertNameAvailable(tx, 'wallets', input.name, { excludeId: card.wallet_id, effectiveStatus: 'active' });
      await tx.query('UPDATE wallets SET name = $2 WHERE id = $1', [card.wallet_id, input.name]);
    }
    await tx.query(
      `UPDATE credit_cards SET name = $1, issuer = $2, last_four = $3, credit_limit = $4, repayment_mode = $5, repayment_days = $6, purchase_day_counts = $7,
              statement_closing_day = $8, due_rule = $9, payment_due_days = $10, payment_due_day = $11, min_payment_type = $12, min_payment_value = $13,
              reminder_days = $14::jsonb, utilization_thresholds = $15::jsonb, over_limit_policy = $16, notes = $17
        WHERE id = $18`,
      [...settingsValues(input), id],
    );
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

/** Delete a card that has no records at all (otherwise archive it). */
export function deleteCard(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    const card = await cardRow(tx, id, true);
    const movements = await movementsOf(tx, card.wallet_id);
    if (movements.length || Money.of(card.opening_balance).isNegative()) {
      throw new FinancialRuleError('IN_USE', 'البطاقة عليها عمليات مسجلة — أرشفها بدلاً من حذفها حتى يبقى سجلها');
    }
    await tx.query('DELETE FROM credit_cards WHERE id = $1', [id]);
    await tx.query('DELETE FROM wallets WHERE id = $1', [card.wallet_id]);
  });
}

// ---------------------------------------------------------------- purchases

export interface PurchaseResult {
  card: CreditCardDetail;
  expenseId: number;
  /** Recorded above the limit (the card's policy allows it with a warning). */
  overLimit: boolean;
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
    const { summary } = await load(tx, card, today);
    const after = Money.of(summary.figures.outstanding).plus(input.amount);
    const overLimit = after.gt(card.credit_limit);
    if (overLimit && card.over_limit_policy === 'block') {
      throw new FinancialRuleError('INVALID_INPUT', `المبلغ يتجاوز الحد المتاح على البطاقة (المتاح ${formatMoney(summary.figures.available)})`, { field: 'amount' });
    }
    const expense = await createExpense(db, { date: input.date, amount: input.amount, walletId: card.wallet_id, categoryId: input.categoryId, description: input.description, notes: input.notes });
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
    const { rows } = await tx.query<{ id: number }>('SELECT id FROM expense_transactions WHERE id = $1 AND wallet_id = $2', [expenseId, card.wallet_id]);
    if (!rows[0]) throw new NotFoundError('المشتريات غير موجودة على هذه البطاقة');
    await deleteExpense(db, expenseId); // refuses one on a closed statement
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
      throw new FinancialRuleError('INVALID_INPUT', `المبلغ أكبر من المستحق على البطاقة (${formatMoney(summary.figures.outstanding)})`, { field: 'amount' });
    }
    const transfer = await createTransfer(db, {
      date: input.date,
      amount: input.amount,
      fromWalletId: input.fromWalletId,
      toWalletId: card.wallet_id,
      notes: input.notes ? `سداد بطاقة ${card.name} — ${input.notes}` : `سداد بطاقة ${card.name}`,
      requestId: input.requestId,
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
      const amount = formatMoney(d.remaining);
      if (d.daysUntil >= 0 && card.reminder_days.includes(d.daysUntil)) {
        out.push({
          category: 'financial',
          type: 'credit_card_due',
          title: `سداد بطاقة ${card.name} ${dayWords(d.daysUntil)}`,
          message: `المستحق ${amount} بتاريخ ${d.dueDate}. لا يُسجَّل أي سداد إلا عندما تؤكده.`,
          actionUrl: `/credit-cards/${card.id}`,
          metadata: { cardId: card.id, dueDate: d.dueDate },
          dedupeKey: `credit-card:${card.id}:${d.dueDate}:${d.daysUntil}`,
        });
      } else if (d.daysUntil < 0 && d.daysUntil >= -7 && card.reminder_days.includes(-1)) {
        out.push({
          category: 'financial',
          type: 'credit_card_overdue',
          title: `سداد بطاقة ${card.name} متأخر`,
          message: `لم يُسجَّل سداد ${amount} المستحق بتاريخ ${d.dueDate}.`,
          actionUrl: `/credit-cards/${card.id}`,
          metadata: { cardId: card.id, dueDate: d.dueDate },
          dedupeKey: `credit-card:${card.id}:${d.dueDate}:overdue`,
        });
      }
    }
    const reached = c.summary.utilizationAlert;
    if (reached !== null) {
      out.push({
        category: 'financial',
        type: 'credit_card_utilization',
        title: `استخدام بطاقة ${card.name} وصل ${reached}%`,
        message: `المستخدم ${formatMoney(c.summary.figures.outstanding)} من حد ${formatMoney(c.summary.creditLimit)} (${c.summary.figures.utilizationPercent}%).`,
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
