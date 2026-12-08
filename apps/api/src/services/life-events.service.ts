/**
 * Life Events Planner (packages/shared/src/life-events.ts has the rules and
 * figures). Pro: the routes check the plan before calling anything here.
 *
 * Money and wallets:
 * - an event's wallet must be of the event's currency, and not a credit card;
 * - an entry only records the amount, unless the user confirmed creating the
 *   real transaction with it: a wallet transfer for a contribution (into the
 *   event's wallet) or a withdrawal (out of it) — never an expense or income —
 *   or an expense for a payment, in the same database transaction as the
 *   entry; deleting that transaction anywhere deletes the entry with it;
 * - a withdrawal, or a payment from the money set aside, never takes more
 *   than is on hand; a transfer or expense never takes more than its wallet
 *   holds;
 * - plans, sources, inflation and simulations are assumptions: nothing in
 *   them moves money or counts as income or expenses;
 * - request_id: a retried submission returns the event as it is, recording
 *   nothing twice.
 */
import {
  type CalendarEvent,
  type CapacityEventFacts,
  type CurrencyCashflow,
  type CurrencyHoldings,
  FinancialRuleError,
  type FundingSource,
  type FundingSourceInput,
  type IsoDate,
  type ItemPriority,
  LIFE_EVENT_ACTIONS_BY_STATUS,
  type LifeEntry,
  type LifeEntryInput,
  type LifeEntryUpdate,
  type LifeItemOrder,
  type LifeEntryKind,
  type LifeEventAction,
  type LifeEventCreate,
  type LifeEventDetail,
  type LifeEventItem,
  type LifeEventMode,
  type LifeEventPriority,
  type LifeEventStatus,
  type LifeEventTemplate,
  type LifeEventUpdate,
  type LifeEventsOverview,
  type LifeItem,
  type LifeItemInput,
  type LifePlan,
  type LifePlanInput,
  type LifeRecommendation,
  Money,
  walletPosition,
  type ObligationWindow,
  type PlanStrategy,
  type PlannedPaymentMethod,
  UPCOMING_DAYS,
  type UpcomingRequirement,
  addDays,
  addMonths,
  eventCapacity,
  lifeEventFigures,
  overlappingEvents,
  periodOf,
  simulatePlan,
  simulationContext,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { type MarketData, NO_MARKET_DATA } from '../market-data/provider';
import { getCalendar } from './calendar.service';
import { assertWalletCurrency, currencyOnly } from './currency.service';
import { getDashboardOverview } from './dashboard.service';
import { createExpense, deleteExpense } from './expense.service';
import { requireCategory, requireWallet } from './guards';
import { createTransfer, deleteTransfer } from './transfer.service';
import { assertWalletCovers, listWalletsWithBalances } from './wallet.service';
import { spendingSource } from '../repositories/spending.repo';

// ---------------------------------------------------------------- rows

interface EventRow {
  id: number;
  name: string;
  description: string | null;
  template: LifeEventTemplate;
  mode: LifeEventMode;
  target_amount: string;
  currency: string;
  target_date: string;
  initial_amount: string;
  wallet_id: number | null;
  wallet_name: string | null;
  priority: LifeEventPriority;
  inflation_rate: string;
  status: LifeEventStatus;
  completed_on: string | null;
  cancelled_on: string | null;
  start_date: string;
  created_at: Date;
}

interface ItemRow {
  id: number;
  event_id: number;
  name: string;
  planned_amount: string;
  priority: ItemPriority;
  due_date: string | null;
  payment_method: PlannedPaymentMethod;
  notes: string | null;
  position: number;
}

interface EntryRow {
  id: number;
  event_id: number;
  kind: LifeEntryKind;
  amount: string;
  date: string;
  item_id: number | null;
  item_name: string | null;
  from_savings: boolean;
  notes: string | null;
  transfer_id: number | null;
  expense_id: number | null;
  wallet_name: string | null;
  created_at: Date;
  updated_at: Date | null;
}

interface PlanRow {
  id: number;
  event_id: number;
  name: string;
  strategy: PlanStrategy;
  postpone_months: number | null;
  down_payment: string;
  installment_months: number | null;
  financing_rate: string;
  is_active: boolean;
}

interface SourceRow {
  id: number;
  plan_id: number;
  kind: FundingSource['kind'];
  label: string | null;
  amount: string;
  currency: string;
  rate: string | null;
  frequency: FundingSource['frequency'];
  start_date: string;
  months: number | null;
}

const EVENT_SELECT = `
  SELECT e.id, e.name, e.description, e.template, e.mode, e.target_amount, e.currency, e.target_date::text AS target_date, e.initial_amount,
         e.wallet_id, w.name AS wallet_name, e.priority, e.inflation_rate::text AS inflation_rate, e.status,
         e.completed_on::text AS completed_on, e.cancelled_on::text AS cancelled_on, e.created_at::date::text AS start_date, e.created_at
    FROM life_events e
    LEFT JOIN wallets w ON w.id = e.wallet_id AND w.user_id = e.user_id`;

const ORDER = `ORDER BY CASE e.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END,
                        CASE e.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, e.target_date, e.id`;

async function itemsOf(q: Queryable, ids: number[]): Promise<ItemRow[]> {
  if (!ids.length) return [];
  const { rows } = await q.query<ItemRow>(
    `SELECT id, event_id, name, planned_amount, priority, due_date::text AS due_date, payment_method, notes, position
       FROM life_event_items WHERE event_id = ANY($1::int[]) ORDER BY position, id`,
    [ids],
  );
  return rows;
}

/** Entries in order (date, then as recorded), with the wallet of the transaction each created. */
async function entriesOf(q: Queryable, ids: number[]): Promise<EntryRow[]> {
  if (!ids.length) return [];
  const { rows } = await q.query<EntryRow>(
    `SELECT x.id, x.event_id, x.kind, x.amount, x.date::text AS date, x.item_id, i.name AS item_name, x.from_savings, x.notes, x.transfer_id, x.expense_id,
            CASE WHEN x.expense_id IS NOT NULL THEN ew.name WHEN x.kind = 'contribution' THEN fw.name ELSE tw.name END AS wallet_name, x.created_at, x.updated_at
       FROM life_event_entries x
       LEFT JOIN life_event_items i ON i.id = x.item_id AND i.user_id = x.user_id
       LEFT JOIN wallet_transfers t ON t.id = x.transfer_id AND t.user_id = x.user_id
       LEFT JOIN wallets fw ON fw.id = t.from_wallet_id AND fw.user_id = t.user_id
       LEFT JOIN wallets tw ON tw.id = t.to_wallet_id AND tw.user_id = t.user_id
       LEFT JOIN expense_transactions ex ON ex.id = x.expense_id AND ex.user_id = x.user_id
       LEFT JOIN wallets ew ON ew.id = ex.wallet_id AND ew.user_id = ex.user_id
      WHERE x.event_id = ANY($1::int[])
      ORDER BY x.date, x.id`,
    [ids],
  );
  return rows;
}

async function plansOf(q: Queryable, ids: number[]): Promise<{ plans: PlanRow[]; sources: SourceRow[] }> {
  if (!ids.length) return { plans: [], sources: [] };
  const { rows: plans } = await q.query<PlanRow>(
    `SELECT id, event_id, name, strategy, postpone_months, down_payment, installment_months, financing_rate::text AS financing_rate, is_active
       FROM life_event_plans WHERE event_id = ANY($1::int[]) ORDER BY id`,
    [ids],
  );
  if (!plans.length) return { plans, sources: [] };
  const { rows: sources } = await q.query<SourceRow>(
    `SELECT id, plan_id, kind, label, amount, currency, rate::text AS rate, frequency, start_date::text AS start_date, months
       FROM life_event_funding_sources WHERE plan_id = ANY($1::int[]) ORDER BY position, id`,
    [plans.map((p) => p.id)],
  );
  return { plans, sources };
}

const toSource = (s: SourceRow): FundingSource => ({
  id: s.id,
  kind: s.kind,
  label: s.label,
  amount: Money.of(s.amount).toString(),
  currency: s.currency.trim(),
  rate: s.rate,
  frequency: s.frequency,
  startDate: s.start_date,
  months: s.months,
});

interface Loaded {
  rows: EventRow[];
  items: ItemRow[];
  entries: EntryRow[];
  plans: PlanRow[];
  sources: SourceRow[];
}

async function load(q: Queryable, where: string, params: unknown[]): Promise<Loaded> {
  const { rows } = await q.query<EventRow>(`${EVENT_SELECT} ${where} ${ORDER}`, params);
  const ids = rows.map((r) => r.id);
  const [items, entries, { plans, sources }] = await Promise.all([itemsOf(q, ids), entriesOf(q, ids), plansOf(q, ids)]);
  return { rows, items, entries, plans, sources };
}

function build(e: EventRow, l: Loaded, today: IsoDate): { item: LifeEventItem; plans: LifePlan[]; items: ItemRow[]; entries: EntryRow[] } {
  const items = l.items.filter((i) => i.event_id === e.id);
  const entries = l.entries.filter((x) => x.event_id === e.id);
  const facts = {
    mode: e.mode,
    targetAmount: Money.of(e.target_amount).toString(),
    targetDate: e.target_date,
    initialAmount: Money.of(e.initial_amount).toString(),
    inflationRate: e.inflation_rate,
    status: e.status,
    startDate: e.start_date,
    currency: e.currency.trim(),
  };
  const figures = lifeEventFigures(
    facts,
    items.map((i) => ({ id: i.id, name: i.name, plannedAmount: i.planned_amount, priority: i.priority, dueDate: i.due_date })),
    entries.map((x) => ({ kind: x.kind, amount: x.amount, date: x.date, itemId: x.item_id, fromSavings: x.from_savings })),
    today,
  );
  const ctx = simulationContext(facts, figures);
  const plans = l.plans
    .filter((p) => p.event_id === e.id)
    .map((p): LifePlan => {
      const sources = l.sources.filter((s) => s.plan_id === p.id).map(toSource);
      const facts = {
        id: p.id,
        name: p.name,
        strategy: p.strategy,
        postponeMonths: p.postpone_months,
        downPayment: Money.of(p.down_payment).toString(),
        installmentMonths: p.installment_months,
        financingRate: p.financing_rate,
        sources,
      };
      return { ...facts, active: p.is_active, simulation: simulatePlan(ctx, facts, today) };
    });
  const active = plans.find((p) => p.active);
  return {
    item: {
      id: e.id,
      name: e.name,
      description: e.description,
      template: e.template,
      mode: e.mode,
      targetAmount: facts.targetAmount,
      currency: facts.currency,
      targetDate: e.target_date,
      initialAmount: facts.initialAmount,
      walletId: e.wallet_id,
      walletName: e.wallet_name,
      priority: e.priority,
      inflationRate: e.inflation_rate,
      status: e.status,
      completedOn: e.completed_on,
      cancelledOn: e.cancelled_on,
      activePlanId: active?.id ?? null,
      itemCount: items.length,
      entryCount: entries.length,
      createdAt: new Date(e.created_at).toISOString(),
      figures,
      activePlan: active?.simulation ?? null,
    },
    plans,
    items,
    entries,
  };
}

async function eventRow(q: Queryable, id: number, lock = false): Promise<EventRow> {
  const { rows } = await q.query<EventRow>(`${EVENT_SELECT} WHERE e.id = $1${lock ? ' FOR UPDATE OF e' : ''}`, [id]);
  if (!rows[0]) throw new NotFoundError('المناسبة غير موجودة');
  return rows[0];
}

// ---------------------------------------------------------------- reading

export async function getEvent(q: Queryable, id: number, today: IsoDate): Promise<LifeEventDetail> {
  const l = await load(q, 'WHERE e.id = $1', [id]);
  const e = l.rows[0];
  if (!e) throw new NotFoundError('المناسبة غير موجودة');
  const { item, plans, items, entries } = build(e, l, today);
  const itemName = new Map(items.map((i) => [i.id, i.name]));
  const history: LifeEntry[] = entries
    .map((x) => ({
      id: x.id,
      kind: x.kind,
      amount: Money.of(x.amount).toString(),
      date: x.date,
      itemId: x.item_id,
      itemName: x.item_id === null ? null : (itemName.get(x.item_id) ?? x.item_name),
      fromSavings: x.from_savings,
      notes: x.notes,
      transferId: x.transfer_id,
      expenseId: x.expense_id,
      walletName: x.wallet_name,
      createdAt: new Date(x.created_at).toISOString(),
      updatedAt: x.updated_at === null ? null : new Date(x.updated_at).toISOString(),
    }))
    .reverse();
  const ctx = simulationContext(item, item.figures);
  return {
    ...item,
    items: items.map(
      (i): LifeItem => ({
        id: i.id,
        name: i.name,
        plannedAmount: Money.of(i.planned_amount).toString(),
        priority: i.priority,
        dueDate: i.due_date,
        paymentMethod: i.payment_method,
        notes: i.notes,
        position: i.position,
      }),
    ),
    plans,
    history,
    baseline: simulatePlan(ctx, { id: null, name: '', strategy: 'cash', postponeMonths: null, downPayment: '0.00', installmentMonths: null, financingRate: '0.00', sources: [] }, today),
  };
}

/** How many complete months back the actual monthly income and expenses are averaged over. */
export const CASHFLOW_MONTHS = 6;

/** Actual: average monthly income and expenses per currency over the last complete months that have any. */
async function cashflowOf(q: Queryable, currencies: string[], today: IsoDate): Promise<CurrencyCashflow[]> {
  if (!currencies.length) return [];
  const thisMonth = `${today.slice(0, 7)}-01`;
  const from = addMonths(thisMonth, -CASHFLOW_MONTHS);
  const spending = await spendingSource(q);
  const { rows } = await q.query<{ currency: string; kind: 'income' | 'expense'; month: string; total: string }>(
    `SELECT w.currency::text AS currency, 'income' AS kind, to_char(t.date, 'YYYY-MM') AS month, sum(t.amount)::numeric(20,2)::text AS total
       FROM income_transactions t JOIN wallets w ON w.id = t.wallet_id
      WHERE t.date >= $1 AND t.date < $2 AND w.currency::text = ANY($3::text[]) GROUP BY 1, 3
     UNION ALL
     SELECT w.currency::text, 'expense', to_char(t.date, 'YYYY-MM'), sum(t.amount)::numeric(20,2)::text
       FROM ${spending} t JOIN wallets w ON w.id = t.wallet_id
      WHERE t.date >= $1 AND t.date < $2 AND w.currency::text = ANY($3::text[]) GROUP BY 1, 3`,
    [from, thisMonth, currencies],
  );
  return currencies.map((currency) => {
    const mine = rows.filter((r) => r.currency.trim() === currency);
    const months = new Set(mine.map((r) => r.month)).size;
    const avg = (kind: 'income' | 'expense') => (months ? Money.sum(mine.filter((r) => r.kind === kind).map((r) => r.total)).dividedBy(months).toString() : null);
    return { currency, averageIncome: avg('income'), averageExpenses: avg('expense'), months };
  });
}

/** Actual holdings in each currency, valued as each feature's page values them. */
async function holdingsOf(q: Queryable, currencies: string[], today: IsoDate, market: MarketData): Promise<CurrencyHoldings[]> {
  if (!currencies.length) return [];
  const wallets = await listWalletsWithBalances(q, { status: 'active' });
  return Promise.all(
    currencies.map(async (currency): Promise<CurrencyHoldings> => {
      const mine = wallets.filter((w) => w.currency === currency);
      // Wallets owned and credit cards owed apart — by the linked credit card, never the wallet type.
      const position = walletPosition(mine.map((w) => ({ isCreditCard: w.isCreditCard, balance: w.balance.balance })));
      const liquid = Money.of(position.walletBalance);
      const cardDebt = Money.of(position.cardDebt);
      const d = await getDashboardOverview(q, periodOf(today), today, market, await currencyOnly(q, currency));
      return {
        currency,
        liquid: liquid.toString(),
        cardDebt: cardDebt.toString(),
        gold: d.investments.gold.estimatedCurrentValue,
        silver: d.investments.silver.estimatedCurrentValue,
        certificates: d.investments.certificates.heldPrincipal,
        stocks: d.investments.stocks.value,
        assets: d.assets.attributableValue,
        debtsOwed: d.kpis.outstandingDebts,
        loansDue: d.kpis.outstandingLoans,
        associationsRemaining: d.kpis.associationRemaining,
      };
    }),
  );
}

/** Days before an event's date whose known obligations are shown with it. */
export const OBLIGATION_WINDOW_DAYS = 60;

export async function overview(q: Queryable, today: IsoDate, market: MarketData = NO_MARKET_DATA): Promise<LifeEventsOverview> {
  const l = await load(q, '', []);
  const events = l.rows.map((e) => build(e, l, today).item);
  const open = events.filter((e) => e.status === 'active' || e.status === 'paused');
  const currencies = [...new Set(open.map((e) => e.currency))].sort();

  // Per currency, open events only: never added across currencies.
  const totals = currencies.map((currency) => {
    const mine = open.filter((e) => e.currency === currency);
    const sum = (f: (e: LifeEventItem) => string | null) => Money.sum(mine.map((e) => f(e) ?? '0')).toString();
    return {
      currency,
      plannedCost: sum((e) => e.figures.plannedCost),
      projectedCost: sum((e) => e.figures.projectedCost),
      covered: sum((e) => Money.of(e.figures.projectedCost).minus(e.figures.remaining).toString()),
      remaining: sum((e) => e.figures.remaining),
      requiredMonthly: sum((e) => e.figures.requiredMonthly),
      events: mine.length,
    };
  });

  // The known obligations in the window before each open event (from the calendar, the event planner's own dates left out).
  const ahead = open.filter((e) => e.targetDate >= today);
  const last = ahead.reduce<IsoDate>((d, e) => (e.targetDate > d ? e.targetDate : d), today);
  const [cashflow, holdings, calendar] = await Promise.all([
    cashflowOf(q, currencies, today),
    holdingsOf(q, currencies, today, market),
    ahead.length ? getCalendar(q, { from: today, to: last, types: [], status: 'all' }, today) : Promise.resolve(null),
  ]);
  const scheduled: CalendarEvent[] = calendar ? calendar.events.filter((c) => c.status !== 'done' && c.status !== 'skipped') : [];
  const obligations: ObligationWindow[] = ahead.map((e) => {
    const from = addDays(e.targetDate, -OBLIGATION_WINDOW_DAYS) > today ? addDays(e.targetDate, -OBLIGATION_WINDOW_DAYS) : today;
    const inWindow = scheduled.filter((c) => c.currency === e.currency && c.date >= from && c.date <= e.targetDate);
    const due = inWindow.filter((c) => c.flow === 'expense' && c.amount !== null);
    return {
      eventId: e.id,
      currency: e.currency,
      from,
      to: e.targetDate,
      count: due.length,
      amount: Money.sum(due.map((c) => c.amount!)).toString(),
      // Certificates maturing from today to the date: their principal could fund it.
      maturing: Money.sum(scheduled.filter((c) => c.source === 'certificate_maturity' && c.currency === e.currency && c.date <= e.targetDate && c.amount !== null).map((c) => c.amount!)).toString(),
    };
  });

  const capacityFacts: CapacityEventFacts[] = events.map((e) => ({
    id: e.id,
    name: e.name,
    currency: e.currency,
    priority: e.priority,
    targetDate: e.targetDate,
    status: e.status,
    requiredMonthly: e.figures.requiredMonthly,
    remaining: e.figures.remaining,
    monthsLeft: e.figures.monthsLeft,
  }));
  const capacity = eventCapacity(capacityFacts, cashflow);
  const overlaps = overlappingEvents(capacityFacts);

  const upcoming: UpcomingRequirement[] = [];
  const soon = addDays(today, UPCOMING_DAYS);
  for (const e of open) {
    if (e.figures.items.length) {
      const names = new Map(l.items.filter((i) => i.event_id === e.id).map((i) => [i.id, i.name]));
      for (const i of e.figures.items) {
        if ((i.state === 'overdue' || i.state === 'upcoming') && Money.of(i.unpaid).isPositive()) {
          upcoming.push({ eventId: e.id, eventName: e.name, itemId: i.id, name: names.get(i.id) ?? '', date: i.dueDate, amount: i.projectedUnpaid, currency: e.currency, overdue: i.state === 'overdue' });
        }
      }
    } else if (!e.figures.reached && e.targetDate <= soon) {
      upcoming.push({ eventId: e.id, eventName: e.name, itemId: null, name: e.name, date: e.targetDate, amount: e.figures.remaining, currency: e.currency, overdue: e.targetDate < today });
    }
  }
  upcoming.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.eventId - b.eventId));

  return { today, events, totals, cashflow, capacity, overlaps, holdings, upcoming, obligations, recommendations: recommend(events, capacity, overlaps, obligations, cashflow) };
}

/** Plain suggestions from the figures (the client words them; amounts in the event's currency). */
function recommend(
  events: LifeEventItem[],
  capacity: ReturnType<typeof eventCapacity>,
  overlaps: ReturnType<typeof overlappingEvents>,
  obligations: ObligationWindow[],
  cashflow: CurrencyCashflow[],
): LifeRecommendation[] {
  const out: LifeRecommendation[] = [];
  const byId = new Map(events.map((e) => [e.id, e]));
  for (const c of cashflow) {
    if (c.averageIncome === null && events.some((e) => e.status === 'active' && e.currency === c.currency)) {
      out.push({ kind: 'no_history', tone: 'info', eventId: null, currency: c.currency });
    }
  }
  for (const c of capacity) {
    for (const a of c.allocations) {
      if (Money.of(a.gap).isPositive()) out.push({ kind: 'gap', tone: 'warning', eventId: a.eventId, currency: c.currency, amount: a.gap, months: a.postponeMonthsSuggested ?? undefined });
    }
  }
  for (const e of events) {
    if (e.status !== 'active' && e.status !== 'paused') continue;
    if (e.figures.overdue) out.push({ kind: 'overdue', tone: 'warning', eventId: e.id, currency: e.currency });
    if (e.figures.overBudget !== null && Money.of(e.figures.overBudget).isPositive()) out.push({ kind: 'over_budget', tone: 'warning', eventId: e.id, currency: e.currency, amount: e.figures.overBudget });
    if (e.activePlan && !e.activePlan.feasible && Money.of(e.activePlan.shortfall).isPositive()) out.push({ kind: 'plan_shortfall', tone: 'warning', eventId: e.id, currency: e.currency, amount: e.activePlan.shortfall });
  }
  for (const o of overlaps) {
    if (byId.has(o.a) && byId.has(o.b)) out.push({ kind: 'overlap', tone: 'info', eventId: o.a, otherEventId: o.b, days: o.days });
  }
  for (const w of obligations) {
    if (Money.of(w.amount).isPositive()) out.push({ kind: 'obligations', tone: 'info', eventId: w.eventId, currency: w.currency, amount: w.amount, count: w.count });
    const e = byId.get(w.eventId);
    if (e && Money.of(w.maturing).isPositive() && Money.of(e.figures.remaining).isPositive()) out.push({ kind: 'maturing', tone: 'info', eventId: w.eventId, currency: w.currency, amount: w.maturing });
  }
  return out;
}

// ---------------------------------------------------------------- events

/** The event's currency is one the account can keep money in; its wallet (if any) is of that currency, and not a card. */
async function checkFields(q: Queryable, input: LifeEventCreate | LifeEventUpdate, keepWalletId: number | null = null): Promise<void> {
  await assertWalletCurrency(q, input.currency);
  if (input.walletId === null) return;
  const wallet =
    input.walletId === keepWalletId
      ? (
          await q.query<{ name: string; currency: string; isCreditCard: boolean }>(
            'SELECT name, currency, EXISTS (SELECT 1 FROM credit_cards cc WHERE cc.wallet_id = w.id) AS "isCreditCard" FROM wallets w WHERE w.id = $1',
            [input.walletId],
          )
        ).rows[0]
      : await requireWallet(q, input.walletId, undefined, 'المحفظة', { currency: 'any' });
  if (!wallet) throw new FinancialRuleError('INVALID_REFERENCE', 'المحفظة المحددة غير موجودة', { field: 'walletId' });
  // A credit card's ledger (by its card link, never the wallet type) holds no savings.
  if (wallet.isCreditCard) throw new FinancialRuleError('INVALID_INPUT', `«${wallet.name}» بطاقة ائتمان — لا تُحفظ مدخرات المناسبة في بطاقة؛ اختر محفظة أو حساباً`, { field: 'walletId' });
  if (wallet.currency.trim() !== input.currency) {
    throw new FinancialRuleError('CURRENCY_MISMATCH', `«${wallet.name}» بعملة ${wallet.currency.trim()} والمناسبة بعملة ${input.currency} — اختر محفظة بعملة المناسبة`, { field: 'walletId' });
  }
}

async function insertItem(q: Queryable, eventId: number, i: LifeItemInput, position: number): Promise<number> {
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO life_event_items (event_id, name, planned_amount, priority, due_date, payment_method, notes, position) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [eventId, i.name, i.plannedAmount, i.priority, i.dueDate, i.paymentMethod, i.notes, position],
  );
  return rows[0]!.id;
}

export function createEvent(db: Database, input: LifeEventCreate, today: IsoDate): Promise<LifeEventDetail> {
  return db.transaction(async (tx) => {
    await checkFields(tx, input);
    const { rows } = await tx.query<{ id: number }>(
      `INSERT INTO life_events (name, description, template, mode, target_amount, currency, target_date, initial_amount, wallet_id, priority, inflation_rate)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [input.name, input.description, input.template, input.mode, input.targetAmount, input.currency, input.targetDate, input.initialAmount, input.walletId, input.priority, input.inflationRate],
    );
    const id = rows[0]!.id;
    for (const [n, item] of input.items.entries()) await insertItem(tx, id, item, n);
    return getEvent(tx, id, today);
  });
}

async function countOf(q: Queryable, table: 'life_event_entries' | 'life_event_items' | 'life_event_plans', eventId: number): Promise<number> {
  const { rows } = await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE event_id = $1`, [eventId]);
  return rows[0]!.n;
}

export function updateEvent(db: Database, id: number, input: LifeEventUpdate, today: IsoDate): Promise<LifeEventDetail> {
  return db.transaction(async (tx) => {
    const e = await eventRow(tx, id, true);
    await checkFields(tx, input, e.wallet_id);
    if (input.currency !== e.currency.trim()) {
      // Its items, plans and entries are amounts in the old currency: never silently re-read in another.
      const used = (await countOf(tx, 'life_event_entries', id)) + (await countOf(tx, 'life_event_items', id)) + (await countOf(tx, 'life_event_plans', id));
      if (used > 0) throw new FinancialRuleError('INVALID_STATE', 'لا يمكن تغيير عملة مناسبة لها بنود أو خطط أو عمليات مسجلة', { field: 'currency' });
    }
    await tx.query(
      `UPDATE life_events SET name = $2, description = $3, template = $4, mode = $5, target_amount = $6, currency = $7, target_date = $8, initial_amount = $9,
              wallet_id = $10, priority = $11, inflation_rate = $12 WHERE id = $1`,
      [id, input.name, input.description, input.template, input.mode, input.targetAmount, input.currency, input.targetDate, input.initialAmount, input.walletId, input.priority, input.inflationRate],
    );
    await assertOnHand(tx, id, 'المبلغ المتاح من البداية');
    return getEvent(tx, id, today);
  });
}

const NEXT_STATUS: Record<LifeEventAction, LifeEventStatus> = { pause: 'paused', resume: 'active', complete: 'completed', cancel: 'cancelled', reopen: 'active' };

export function setEventStatus(db: Database, id: number, action: LifeEventAction, today: IsoDate): Promise<LifeEventDetail> {
  return db.transaction(async (tx) => {
    const e = await eventRow(tx, id, true);
    if (!LIFE_EVENT_ACTIONS_BY_STATUS[e.status].includes(action)) throw new FinancialRuleError('INVALID_STATE', 'لا يمكن تنفيذ هذا الإجراء على المناسبة في حالتها الحالية', { status: e.status });
    const status = NEXT_STATUS[action];
    await tx.query(
      `UPDATE life_events SET status = $2,
              completed_on = CASE WHEN $2 = 'completed' THEN $3::date END,
              cancelled_on = CASE WHEN $2 = 'cancelled' THEN $3::date END
        WHERE id = $1`,
      [id, status, today],
    );
    return getEvent(tx, id, today);
  });
}

/** Only an event with no recorded entries is deleted (its items and plans go with it); one with history is cancelled instead. */
export function deleteEvent(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    await eventRow(tx, id, true);
    if ((await countOf(tx, 'life_event_entries', id)) > 0) throw new FinancialRuleError('LINKED_RECORD', 'للمناسبة عمليات مسجلة — ألغِها بدلاً من حذفها ليبقى سجلها');
    await tx.query('DELETE FROM life_events WHERE id = $1', [id]);
  });
}

// ---------------------------------------------------------------- items

export function addItem(db: Database, eventId: number, input: LifeItemInput, today: IsoDate): Promise<LifeEventDetail> {
  return db.transaction(async (tx) => {
    await eventRow(tx, eventId, true);
    const { rows } = await tx.query<{ n: number }>('SELECT coalesce(max(position) + 1, 0)::int AS n FROM life_event_items WHERE event_id = $1', [eventId]);
    await insertItem(tx, eventId, input, rows[0]!.n);
    // Items make it an advanced plan.
    await tx.query(`UPDATE life_events SET mode = 'advanced' WHERE id = $1 AND mode <> 'advanced'`, [eventId]);
    return getEvent(tx, eventId, today);
  });
}

async function itemOf(q: Queryable, eventId: number, itemId: number): Promise<{ id: number; name: string }> {
  const { rows } = await q.query<{ id: number; name: string }>('SELECT id, name FROM life_event_items WHERE id = $1 AND event_id = $2', [itemId, eventId]);
  if (!rows[0]) throw new NotFoundError('البند غير موجود');
  return rows[0];
}

/**
 * The user's own order of the event's items: `ids` must be exactly its items, each once (a list
 * that is stale or names another event's or account's item is refused). Only positions change.
 */
export function reorderItems(db: Database, eventId: number, input: LifeItemOrder, today: IsoDate): Promise<LifeEventDetail> {
  return db.transaction(async (tx) => {
    await eventRow(tx, eventId, true);
    const { rows } = await tx.query<{ id: number }>('SELECT id FROM life_event_items WHERE event_id = $1', [eventId]);
    const own = new Set(rows.map((r) => r.id));
    if (input.ids.length !== own.size || input.ids.some((id) => !own.has(id))) {
      throw new FinancialRuleError('INVALID_INPUT', 'تغيّرت بنود المناسبة — حدّث الصفحة ثم رتّبها من جديد', { field: 'ids' });
    }
    await tx.query(
      `UPDATE life_event_items i SET position = o.n - 1 FROM unnest($2::int[]) WITH ORDINALITY AS o(id, n)
        WHERE i.id = o.id AND i.event_id = $1 AND i.position <> o.n - 1`,
      [eventId, input.ids],
    );
    return getEvent(tx, eventId, today);
  });
}

export function updateItem(db: Database, eventId: number, itemId: number, input: LifeItemInput, today: IsoDate): Promise<LifeEventDetail> {
  return db.transaction(async (tx) => {
    await eventRow(tx, eventId, true);
    await itemOf(tx, eventId, itemId);
    await tx.query(`UPDATE life_event_items SET name = $2, planned_amount = $3, priority = $4, due_date = $5, payment_method = $6, notes = $7 WHERE id = $1`, [
      itemId,
      input.name,
      input.plannedAmount,
      input.priority,
      input.dueDate,
      input.paymentMethod,
      input.notes,
    ]);
    return getEvent(tx, eventId, today);
  });
}

/** An item with payments recorded on it stays (its history would lose what it paid). */
export function deleteItem(db: Database, eventId: number, itemId: number, today: IsoDate): Promise<LifeEventDetail> {
  return db.transaction(async (tx) => {
    await eventRow(tx, eventId, true);
    await itemOf(tx, eventId, itemId);
    const { rows } = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM life_event_entries WHERE item_id = $1', [itemId]);
    if (rows[0]!.n > 0) throw new FinancialRuleError('LINKED_RECORD', 'على هذا البند دفعات مسجلة — احذف الدفعات أولاً أو عدّل مبلغه');
    await tx.query('DELETE FROM life_event_items WHERE id = $1', [itemId]);
    return getEvent(tx, eventId, today);
  });
}

// ---------------------------------------------------------------- plans

/** A source in another currency needs the user's rate to it (never looked up or assumed). */
async function checkSources(q: Queryable, eventCurrency: string, sources: FundingSourceInput[]): Promise<void> {
  for (const [n, s] of sources.entries()) {
    await assertWalletCurrency(q, s.currency, `sources.${n}.currency`);
    if (s.currency !== eventCurrency && !s.rate) {
      throw new FinancialRuleError('EXCHANGE_RATE_REQUIRED', `المصدر بعملة ${s.currency} والمناسبة بعملة ${eventCurrency} — أدخل سعر الصرف الذي تفترضه`, { field: `sources.${n}.rate` });
    }
  }
}

async function writeSources(q: Queryable, planId: number, eventCurrency: string, sources: FundingSourceInput[]): Promise<void> {
  await q.query('DELETE FROM life_event_funding_sources WHERE plan_id = $1', [planId]);
  for (const [n, s] of sources.entries()) {
    await q.query(
      `INSERT INTO life_event_funding_sources (plan_id, kind, label, amount, currency, rate, frequency, start_date, months, position) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      // A rate is only kept where the currencies differ.
      [planId, s.kind, s.label, s.amount, s.currency, s.currency === eventCurrency ? null : s.rate, s.frequency, s.startDate, s.frequency === 'monthly' ? s.months : null, n],
    );
  }
}

const planValues = (p: LifePlanInput) => [
  p.name,
  p.strategy,
  p.strategy === 'postpone' ? p.postponeMonths : null,
  p.strategy === 'installment' ? p.downPayment : '0',
  p.strategy === 'installment' ? p.installmentMonths : null,
  p.strategy === 'installment' ? p.financingRate : '0',
];

export function createPlan(db: Database, eventId: number, input: LifePlanInput, today: IsoDate): Promise<LifeEventDetail> {
  return db.transaction(async (tx) => {
    const e = await eventRow(tx, eventId, true);
    await checkSources(tx, e.currency.trim(), input.sources);
    // The first plan of an event is its active one.
    const first = (await countOf(tx, 'life_event_plans', eventId)) === 0;
    const { rows } = await tx.query<{ id: number }>(
      `INSERT INTO life_event_plans (event_id, name, strategy, postpone_months, down_payment, installment_months, financing_rate, is_active) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [eventId, ...planValues(input), first],
    );
    await writeSources(tx, rows[0]!.id, e.currency.trim(), input.sources);
    return getEvent(tx, eventId, today);
  });
}

async function planOf(q: Queryable, eventId: number, planId: number): Promise<void> {
  const { rows } = await q.query('SELECT id FROM life_event_plans WHERE id = $1 AND event_id = $2', [planId, eventId]);
  if (!rows[0]) throw new NotFoundError('الخطة غير موجودة');
}

export function updatePlan(db: Database, eventId: number, planId: number, input: LifePlanInput, today: IsoDate): Promise<LifeEventDetail> {
  return db.transaction(async (tx) => {
    const e = await eventRow(tx, eventId, true);
    await planOf(tx, eventId, planId);
    await checkSources(tx, e.currency.trim(), input.sources);
    await tx.query(`UPDATE life_event_plans SET name = $2, strategy = $3, postpone_months = $4, down_payment = $5, installment_months = $6, financing_rate = $7 WHERE id = $1`, [planId, ...planValues(input)]);
    await writeSources(tx, planId, e.currency.trim(), input.sources);
    return getEvent(tx, eventId, today);
  });
}

/** Make a plan the event's active one (the one its overview follows). */
export function activatePlan(db: Database, eventId: number, planId: number, today: IsoDate): Promise<LifeEventDetail> {
  return db.transaction(async (tx) => {
    await eventRow(tx, eventId, true);
    await planOf(tx, eventId, planId);
    await tx.query('UPDATE life_event_plans SET is_active = false WHERE event_id = $1 AND is_active AND id <> $2', [eventId, planId]);
    await tx.query('UPDATE life_event_plans SET is_active = true WHERE id = $1', [planId]);
    return getEvent(tx, eventId, today);
  });
}

export function deletePlan(db: Database, eventId: number, planId: number, today: IsoDate): Promise<LifeEventDetail> {
  return db.transaction(async (tx) => {
    await eventRow(tx, eventId, true);
    await planOf(tx, eventId, planId);
    await tx.query('DELETE FROM life_event_plans WHERE id = $1', [planId]);
    return getEvent(tx, eventId, today);
  });
}

// ---------------------------------------------------------------- entries (what actually happened)

/** Money on hand for the event: starting amount + contributions − withdrawals − payments from it. */
async function onHandOf(q: Queryable, eventId: number): Promise<Money> {
  const { rows } = await q.query<{ on_hand: string }>(
    `SELECT (e.initial_amount + coalesce((SELECT sum(CASE WHEN x.kind = 'contribution' THEN x.amount WHEN x.kind = 'withdrawal' OR x.from_savings THEN -x.amount ELSE 0 END)
                                     FROM life_event_entries x WHERE x.event_id = e.id), 0))::numeric(20,2)::text AS on_hand
       FROM life_events e WHERE e.id = $1`,
    [eventId],
  );
  return Money.of(rows[0]!.on_hand);
}

async function assertOnHand(q: Queryable, eventId: number, what: string): Promise<void> {
  const left = await onHandOf(q, eventId);
  if (left.isNegative()) throw new FinancialRuleError('OVERPAYMENT', `لا يكفي المدخر للمناسبة (${what}): سُحب أو دُفع منه أكثر مما فيه`, { field: 'amount' });
}

const currencyGuard = (w: { name: string; currency: string }, currency: string) => {
  if (w.currency !== currency) {
    throw new FinancialRuleError('CURRENCY_MISMATCH', `«${w.name}» بعملة ${w.currency} والمناسبة بعملة ${currency} — لا يُنقل مال بين عملتين هنا دون سعر صرف؛ حوّله أولاً من صفحة التحويلات`, {
      field: 'walletId',
    });
  }
};

export function addEntry(db: Database, eventId: number, input: LifeEntryInput, today: IsoDate): Promise<LifeEventDetail> {
  return db.transaction(async (tx) => {
    // A retry of a submission already recorded: nothing more happens.
    const { rows: done } = await tx.query<{ event_id: number }>('SELECT event_id FROM life_event_entries WHERE request_id = $1', [input.requestId]);
    if (done[0]) {
      if (done[0].event_id !== eventId) throw new FinancialRuleError('DUPLICATE', 'هذه العملية مسجلة بالفعل على مناسبة أخرى');
      return getEvent(tx, eventId, today);
    }
    const e = await eventRow(tx, eventId, true);
    const currency = e.currency.trim();
    if (input.date > today) throw new FinancialRuleError('INVALID_INPUT', 'لا يمكن تسجيل عملية فعلية بتاريخ في المستقبل — الخطط للمستقبل، والعمليات لما حدث', { field: 'date' });
    if (input.kind === 'contribution' && e.status !== 'active') {
      throw new FinancialRuleError('INVALID_STATE', e.status === 'paused' ? 'المناسبة متوقفة مؤقتاً — استأنفها أولاً لتدخر لها' : 'المناسبة مغلقة — أعد فتحها أولاً لتدخر لها');
    }
    if (input.kind === 'payment' && e.status === 'cancelled') throw new FinancialRuleError('INVALID_STATE', 'المناسبة ملغاة — أعد فتحها أولاً لتسجل دفعة');
    if (input.kind !== 'payment' && input.itemId !== null) throw new FinancialRuleError('INVALID_INPUT', 'البند للدفعات فقط', { field: 'itemId' });
    const item = input.kind === 'payment' && input.itemId !== null ? await itemOf(tx, eventId, input.itemId) : null;
    const fromSavings = input.kind === 'payment' ? input.fromSavings : false;
    if (input.kind === 'withdrawal' || fromSavings) {
      const onHand = await onHandOf(tx, eventId);
      if (Money.of(input.amount).gt(onHand)) {
        throw new FinancialRuleError('OVERPAYMENT', input.kind === 'withdrawal' ? 'المبلغ أكبر مما ادخرته للمناسبة' : 'المبلغ أكبر من المدخر للمناسبة — اختر «من مصدر آخر» أو ادخر أولاً', {
          field: 'amount',
          onHand: onHand.toString(),
        });
      }
    }

    let transferId: number | null = null;
    let expenseId: number | null = null;
    if (input.createTransaction) {
      // The schema already required confirm and a wallet; checked again here, the server's own rule.
      if (!input.confirm || input.walletId === null) throw new FinancialRuleError('INVALID_INPUT', 'أكّد إنشاء العملية الفعلية واختر المحفظة', { field: 'confirm' });
      if (input.kind === 'payment') {
        if (fromSavings && e.wallet_id !== null && input.walletId !== e.wallet_id) {
          throw new FinancialRuleError('INVALID_INPUT', `الدفع من مدخر المناسبة يكون من محفظتها «${e.wallet_name}»`, { field: 'walletId' });
        }
        const wallet = await requireWallet(tx, input.walletId, input.date, 'المحفظة', { currency: 'any' });
        currencyGuard(wallet, currency);
        await requireCategory(tx, input.categoryId!);
        await assertWalletCovers(tx, wallet, input.amount, 'المبلغ');
        const what = item ? `${item.name} — ${e.name}` : e.name;
        expenseId = (await createExpense(db, { date: input.date, amount: input.amount, walletId: wallet.id, categoryId: input.categoryId!, description: what.slice(0, 200), notes: input.notes, requestId: input.requestId })).id;
      } else {
        if (e.wallet_id === null) throw new FinancialRuleError('INVALID_INPUT', 'اربط المناسبة بمحفظة أولاً لتنقل المال إليها أو منها', { field: 'walletId' });
        if (input.walletId === e.wallet_id) throw new FinancialRuleError('SAME_WALLET_TRANSFER', 'اختر محفظة غير محفظة المناسبة', { field: 'walletId' });
        const eventWallet = await requireWallet(tx, e.wallet_id, input.date, 'محفظة المناسبة', { currency: 'any', incoming: input.kind === 'contribution' });
        const other = await requireWallet(tx, input.walletId, input.date, 'المحفظة', { currency: 'any', incoming: input.kind === 'withdrawal' });
        currencyGuard(eventWallet, currency);
        currencyGuard(other, currency);
        const [from, to] = input.kind === 'contribution' ? [other, eventWallet] : [eventWallet, other];
        await assertWalletCovers(tx, from, input.amount, 'المبلغ');
        const notes = `${input.kind === 'contribution' ? 'ادخار لمناسبة' : 'سحب من مدخر مناسبة'} «${e.name}»${input.notes ? ` — ${input.notes}` : ''}`;
        transferId = (await createTransfer(db, { date: input.date, amount: input.amount, fromWalletId: from.id, toWalletId: to.id, notes, applyFee: false })).id;
      }
    }
    await tx.query(
      `INSERT INTO life_event_entries (event_id, kind, amount, date, item_id, from_savings, notes, transfer_id, expense_id, request_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [eventId, input.kind, input.amount, input.date, item?.id ?? null, input.kind === 'payment' ? fromSavings : true, input.notes, transferId, expenseId, input.requestId],
    );
    return getEvent(tx, eventId, today);
  });
}

/**
 * Correct an entry in place: the same row (id, kind, created_at), with updated_at set and its old
 * and new values in the audit log. One that created a real transfer or expense keeps its amount,
 * date and occasion (those change by deleting it and recording it again); its item and notes may
 * change. The figures are worked out from the entries, so totals and progress follow. Money on hand
 * may not fall below zero in the occasion it leaves or the one it joins. Nothing else is created.
 */
export function updateEntry(db: Database, eventId: number, entryId: number, input: LifeEntryUpdate, today: IsoDate): Promise<LifeEventDetail> {
  return db.transaction(async (tx) => {
    const from = await eventRow(tx, eventId, true);
    const { rows } = await tx.query<{ kind: LifeEntryKind; amount: string; date: string; transfer_id: number | null; expense_id: number | null }>(
      'SELECT kind, amount, date::text AS date, transfer_id, expense_id FROM life_event_entries WHERE id = $1 AND event_id = $2 FOR UPDATE',
      [entryId, eventId],
    );
    const x = rows[0];
    if (!x) throw new NotFoundError('العملية غير موجودة');
    const moving = input.eventId !== eventId;
    if (x.transfer_id !== null || x.expense_id !== null) {
      const changed = !Money.of(input.amount).eq(x.amount) || input.date !== x.date || moving;
      if (changed) {
        throw new FinancialRuleError(
          'LINKED_RECORD',
          x.transfer_id !== null
            ? 'هذه العملية أنشأت تحويلاً فعلياً — مبلغها وتاريخها ومناسبتها تتغير بحذفها وتسجيلها من جديد. يمكنك تعديل البند والملاحظات'
            : 'هذه العملية أنشأت مصروفاً فعلياً — مبلغها وتاريخها ومناسبتها تتغير بحذفها وتسجيلها من جديد. يمكنك تعديل البند والملاحظات',
          { field: moving ? 'eventId' : 'amount' },
        );
      }
    }
    if (input.date > today) throw new FinancialRuleError('INVALID_INPUT', 'لا يمكن تسجيل عملية فعلية بتاريخ في المستقبل — الخطط للمستقبل، والعمليات لما حدث', { field: 'date' });
    const to = moving ? await eventRow(tx, input.eventId, true) : from;
    if (moving) {
      if (to.currency.trim() !== from.currency.trim()) {
        throw new FinancialRuleError('CURRENCY_MISMATCH', `«${to.name}» بعملة ${to.currency.trim()} وهذه العملية بعملة ${from.currency.trim()} — انقلها إلى مناسبة بالعملة نفسها`, { field: 'eventId' });
      }
      if (x.kind === 'contribution' && to.status !== 'active') throw new FinancialRuleError('INVALID_STATE', `«${to.name}» ليست نشطة — أعد فتحها أو استأنفها أولاً`, { field: 'eventId' });
      if (x.kind === 'payment' && to.status === 'cancelled') throw new FinancialRuleError('INVALID_STATE', `«${to.name}» ملغاة — أعد فتحها أولاً`, { field: 'eventId' });
    }
    if (x.kind !== 'payment' && input.itemId !== null) throw new FinancialRuleError('INVALID_INPUT', 'البند للدفعات فقط', { field: 'itemId' });
    const item = x.kind === 'payment' && input.itemId !== null ? await itemOf(tx, to.id, input.itemId) : null;
    await tx.query('UPDATE life_event_entries SET event_id = $2, amount = $3, date = $4, item_id = $5, notes = $6, updated_at = now() WHERE id = $1', [
      entryId,
      to.id,
      input.amount,
      input.date,
      item?.id ?? null,
      input.notes,
    ]);
    await assertOnHand(tx, from.id, from.name);
    if (moving) await assertOnHand(tx, to.id, to.name);
    return getEvent(tx, eventId, today);
  });
}

/**
 * Correct a mistaken entry: it goes, with the transfer or expense it created
 * (the wallets go back to where they were). Refused when what is left on hand
 * would fall below zero (a later withdrawal or payment relies on it).
 */
export function deleteEntry(db: Database, eventId: number, entryId: number, today: IsoDate): Promise<LifeEventDetail> {
  return db.transaction(async (tx) => {
    await eventRow(tx, eventId, true);
    const { rows } = await tx.query<{ kind: LifeEntryKind; amount: string; transfer_id: number | null; expense_id: number | null }>(
      'SELECT kind, amount, transfer_id, expense_id FROM life_event_entries WHERE id = $1 AND event_id = $2',
      [entryId, eventId],
    );
    const x = rows[0];
    if (!x) throw new NotFoundError('العملية غير موجودة');
    // The transaction's deletion removes the entry with it (foreign key); one recorded only is removed directly.
    if (x.transfer_id !== null) await deleteTransfer(db, x.transfer_id);
    else if (x.expense_id !== null) await deleteExpense(db, x.expense_id);
    else await tx.query('DELETE FROM life_event_entries WHERE id = $1', [entryId]);
    if (x.kind === 'contribution') {
      const left = await onHandOf(tx, eventId);
      if (left.isNegative()) throw new FinancialRuleError('LINKED_RECORD', 'لا يمكن حذف هذا الادخار لأن سحباً أو دفعة لاحقة تعتمد عليه — احذفها أولاً');
    }
    return getEvent(tx, eventId, today);
  });
}
