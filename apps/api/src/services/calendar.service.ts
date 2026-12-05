/**
 * The financial calendar (packages/shared/src/calendar.ts has the rules).
 *
 * Read only: every event comes from the service or table that already owns
 * its schedule — recurring rules and their occurrences, the payday plan, the
 * card dues, the association timeline, the certificate returns, the loan
 * installments, debts and loans, freelance obligations and life events — plus the
 * account's own tasks (tasks.service), the one thing kept for the calendar itself — so the
 * calendar always agrees with each feature's own page. Each event is keyed
 * by its record and date; a key seen twice is kept once.
 */
import {
  CALENDAR_OVERDUE_LOOKBACK_DAYS,
  CALENDAR_SOURCE_FLOW,
  CALENDAR_SOURCE_TYPE,
  type CalendarCurrencySummary,
  type CalendarEvent,
  type CalendarQuery,
  type CalendarResponse,
  type CalendarSource,
  type CalendarStatus,
  type IsoDate,
  Money,
  type MoneyString,
  type OccurrenceStatus,
  type RecurringFrequency,
  type RecurringKind,
  addDays,
  calendarStatusOf,
  currentTime,
  firstIndexOnOrAfter,
  obligationState,
  occurrenceDate,
  withinLimits,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import { getAssociation, listAssociations } from './associations.service';
import { allCardDues } from './credit-card.service';
import { accountCurrency } from './currency.service';
import { paymentsBetween } from './salary.service';
import { taskCalendarItems } from './tasks.service';

interface Wallets {
  get(id: number | null): { name: string; currency: string } | undefined;
}

type Draft = Omit<CalendarEvent, 'key' | 'type' | 'flow' | 'currency' | 'walletName' | 'status'> & {
  record: number | string;
  /** The amount's currency when the event has its own (else its wallet's, else the account's). */
  currency?: string;
  /** done / skipped, or null to work it out from the date. */
  state: 'done' | 'skipped' | 'overdue' | null;
  /** The status as its owner works it out (tasks: a deadline or a time of day), used as it is. */
  status?: CalendarStatus;
};

const money = (v: string | null | undefined): MoneyString | null => (v === null || v === undefined ? null : Money.of(v).toString());

// ---------------------------------------------------------------- sources

async function recurringEvents(q: Queryable, from: IsoDate, to: IsoDate): Promise<Draft[]> {
  const [{ rows: rules }, { rows: records }] = await Promise.all([
    q.query<{
      id: number;
      name: string;
      kind: RecurringKind;
      amount: string;
      status: string;
      start_date: string;
      frequency: RecurringFrequency;
      interval_count: number;
      end_date: string | null;
      max_occurrences: number | null;
      next_index: number;
      wallet_id: number;
    }>(
      `SELECT id, name, kind, amount, status, start_date::text AS start_date, frequency, interval_count, end_date::text AS end_date,
              max_occurrences, next_index, wallet_id
         FROM recurring_transactions ORDER BY id`,
    ),
    q.query<{ recurring_id: number; occurrence_date: string; status: OccurrenceStatus; amount: string | null }>(
      `SELECT o.recurring_id, o.occurrence_date::text AS occurrence_date, o.status, coalesce(i.amount, e.amount, t.amount) AS amount
         FROM recurring_occurrences o
         JOIN recurring_transactions r ON r.id = o.recurring_id AND r.user_id = o.user_id
         LEFT JOIN income_transactions i ON r.kind = 'income' AND i.id = o.transaction_id AND i.user_id = o.user_id
         LEFT JOIN expense_transactions e ON r.kind = 'expense' AND e.id = o.transaction_id AND e.user_id = o.user_id
         LEFT JOIN wallet_transfers t ON r.kind = 'transfer' AND t.id = o.transaction_id AND t.user_id = o.user_id
        WHERE o.occurrence_date BETWEEN $1 AND $2`,
      [from, to],
    ),
  ]);
  const out: Draft[] = [];
  for (const r of rules) {
    const source: CalendarSource = `recurring_${r.kind}`;
    const base = { source, record: r.id, name: r.name, number: null, count: r.max_occurrences, total: null, walletId: r.wallet_id, url: `/recurring-transactions?id=${r.id}` };
    // What already happened keeps its record: recorded → done, skipped, waiting for confirmation or failed → still due.
    const recorded = new Set<IsoDate>();
    for (const o of records.filter((x) => x.recurring_id === r.id)) {
      recorded.add(o.occurrence_date);
      out.push({ ...base, date: o.occurrence_date, amount: money(o.amount ?? r.amount), state: o.status === 'created' ? 'done' : o.status === 'skipped' ? 'skipped' : null });
    }
    // What is still ahead of an active rule: from its position on, by its own schedule.
    if (r.status !== 'active') continue;
    const rule = { startDate: r.start_date, frequency: r.frequency, interval: r.interval_count, endDate: r.end_date, maxOccurrences: r.max_occurrences };
    for (let i = Math.max(r.next_index, firstIndexOnOrAfter(rule, from)); withinLimits(rule, i); i++) {
      const date = occurrenceDate(rule, i);
      if (date > to) break;
      if (!recorded.has(date)) out.push({ ...base, date, number: i + 1, amount: money(r.amount), state: null });
    }
  }
  return out;
}

async function salaryEvents(q: Queryable, from: IsoDate, to: IsoDate, today: IsoDate): Promise<Draft[]> {
  const { schedule, payments } = await paymentsBetween(q, from, to, today);
  return payments.map((p) => {
    const left = p.expectedAmount === null ? null : Money.max('0', Money.of(p.expectedAmount).minus(p.received));
    const partial = p.status === 'partial' && p.expectedAmount !== null;
    return {
      source: 'salary',
      record: p.scheduledDate,
      date: p.expectedDate,
      name: schedule.incomeSourceName ?? '',
      number: null,
      count: null,
      amount: p.status === 'received' ? money(p.received) : left ? left.toString() : null,
      total: partial ? money(p.expectedAmount) : null,
      walletId: schedule.walletId,
      url: '/payday',
      state: p.status === 'received' ? 'done' : null,
    };
  });
}

async function loanInstallmentEvents(q: Queryable, from: IsoDate, to: IsoDate): Promise<Draft[]> {
  const { rows } = await q.query<{ id: number; debt_id: number; lender_name: string; number: number; count: number; due_date: string; amount: string; remaining: string; wallet_id: number | null }>(
    `SELECT i.id, i.debt_id, d.lender_name, i.number, (SELECT count(*)::int FROM debt_installments x WHERE x.debt_id = i.debt_id) AS count,
            i.due_date::text AS due_date, (i.principal + i.interest + i.fees)::numeric(20,2)::text AS amount,
            greatest(i.principal + i.interest + i.fees - coalesce(a.paid, 0), 0)::numeric(20,2)::text AS remaining,
            coalesce(d.repayment_wallet_id, d.wallet_id) AS wallet_id
       FROM debt_installments i
       JOIN debts d ON d.id = i.debt_id AND d.user_id = i.user_id
       LEFT JOIN (SELECT installment_id, sum(principal + interest + fees) AS paid FROM debt_repayment_allocations GROUP BY installment_id) a ON a.installment_id = i.id
      WHERE d.debt_type = 'installment' AND i.due_date BETWEEN $1 AND $2`,
    [from, to],
  );
  return rows.map((r) => {
    const left = Money.of(r.remaining);
    const partial = left.isPositive() && left.lt(r.amount);
    return {
      source: 'debt_installment',
      record: r.id,
      date: r.due_date,
      name: r.lender_name,
      number: r.number,
      count: r.count,
      amount: left.isPositive() ? left.toString() : money(r.amount),
      total: partial ? money(r.amount) : null,
      walletId: r.wallet_id,
      url: `/debts?id=${r.debt_id}`,
      state: left.isPositive() ? null : 'done',
    };
  });
}

async function cardEvents(q: Queryable, from: IsoDate, to: IsoDate, today: IsoDate): Promise<Draft[]> {
  const dues = (await allCardDues(q, today)).filter((d) => d.dueDate >= from && d.dueDate <= to);
  if (!dues.length) return [];
  const { rows } = await q.query<{ id: number; wallet_id: number }>('SELECT id, wallet_id FROM credit_cards WHERE id = ANY($1::int[])', [[...new Set(dues.map((d) => d.cardId))]]);
  const wallet = new Map(rows.map((r) => [r.id, r.wallet_id]));
  return dues.map((d) => {
    const paid = d.status === 'paid';
    const partial = !paid && Money.of(d.remaining).lt(d.amount);
    return {
      source: 'card_payment',
      // A card's billed payment and what isn't billed yet can fall on one date: two events.
      record: `${d.cardId}${d.kind === 'unbilled' ? 'u' : ''}`,
      date: d.dueDate,
      name: d.cardName,
      number: null,
      count: null,
      amount: paid ? money(d.amount) : money(d.remaining),
      total: partial ? money(d.amount) : null,
      currency: d.currency,
      walletId: wallet.get(d.cardId) ?? null,
      url: `/credit-cards/${d.cardId}`,
      state: paid ? 'done' : d.status === 'overdue' ? 'overdue' : null,
    };
  });
}

async function associationEvents(q: Queryable, from: IsoDate, to: IsoDate): Promise<Draft[]> {
  const out: Draft[] = [];
  for (const a of await listAssociations(q)) {
    // Only an association with a period in the range is read in full.
    if (a.startDate > to) continue;
    const detail = await getAssociation(q, a.id);
    const base = { name: a.name, count: a.installmentsCount, walletId: a.defaultWalletId, url: `/associations?association=${a.id}` };
    for (const p of detail.timeline) {
      if (p.start < from || p.start > to) continue;
      const left = Money.of(p.remainingAmount);
      out.push({
        ...base,
        source: 'association_payment',
        record: `${a.id}:${p.number}`,
        date: p.start,
        number: p.number,
        amount: p.paid ? money(a.installmentAmount) : left.toString(),
        total: !p.paid && Money.of(p.paidAmount).isPositive() ? money(a.installmentAmount) : null,
        state: p.paid ? 'done' : null,
      });
    }
    for (const turn of a.turns) {
      if (turn.date < from || turn.date > to) continue;
      const done = turn.status === 'collected';
      const left = Money.of(turn.remainingAmount);
      out.push({
        ...base,
        source: 'association_collection',
        record: `${a.id}:${turn.id}`,
        date: turn.date,
        number: turn.periodNumber,
        amount: done ? money(turn.amount) : left.toString(),
        total: !done && left.lt(turn.amount) ? money(turn.amount) : null,
        state: done ? 'done' : null,
      });
    }
  }
  return out;
}

async function certificateEvents(q: Queryable, from: IsoDate, to: IsoDate): Promise<Draft[]> {
  const [{ rows: returns }, { rows: maturities }] = await Promise.all([
    q.query<{ id: number; certificate_id: number; certificate_number: string; bank_name: string | null; sequence: number; count: number; due_date: string; amount: string; received: boolean; wallet_id: number | null }>(
      `SELECT r.id, r.certificate_id, c.certificate_number, c.bank_name, r.sequence,
              (SELECT count(*)::int FROM certificate_returns x WHERE x.certificate_id = r.certificate_id) AS count,
              r.due_date::text AS due_date, coalesce(r.actual_amount, r.amount) AS amount, r.status = 'received' AS received,
              coalesce(r.destination_wallet_id, c.return_wallet_id, c.wallet_id) AS wallet_id
         FROM certificate_returns r
         JOIN bank_certificates c ON c.id = r.certificate_id AND c.user_id = r.user_id
        WHERE r.due_date BETWEEN $1 AND $2
          -- A certificate redeemed early pays none of the returns it didn't reach (certificateReturnOutstanding).
          AND (r.status = 'received' OR c.redeemed_date IS NULL OR r.due_date <= c.redeemed_date)`,
      [from, to],
    ),
    q.query<{ id: number; certificate_number: string; bank_name: string | null; date: string; principal: string; redeemed: boolean; wallet_id: number | null }>(
      `SELECT c.id, c.certificate_number, c.bank_name, coalesce(c.redeemed_date, c.maturity_date)::text AS date, c.principal,
              c.redeemed_date IS NOT NULL AS redeemed, coalesce(c.redemption_wallet_id, c.maturity_wallet_id, c.wallet_id) AS wallet_id
         FROM bank_certificates c
        WHERE coalesce(c.redeemed_date, c.maturity_date) BETWEEN $1 AND $2`,
      [from, to],
    ),
  ]);
  const name = (c: { certificate_number: string; bank_name: string | null }) => (c.bank_name?.trim() ? `${c.certificate_number} — ${c.bank_name.trim()}` : c.certificate_number);
  return [
    ...returns.map(
      (r): Draft => ({
        source: 'certificate_return',
        record: r.id,
        date: r.due_date,
        name: name(r),
        number: r.sequence,
        count: r.count,
        amount: money(r.amount),
        total: null,
        walletId: r.wallet_id,
        url: `/certificates?certificate=${r.certificate_id}`,
        state: r.received ? 'done' : null,
      }),
    ),
    ...maturities.map(
      (c): Draft => ({
        source: 'certificate_maturity',
        record: c.id,
        date: c.date,
        name: name(c),
        number: null,
        count: null,
        amount: money(c.principal),
        total: null,
        walletId: c.wallet_id,
        url: `/certificates?certificate=${c.id}`,
        state: c.redeemed ? 'done' : null,
      }),
    ),
  ];
}

/** Debts (other than installment loans, whose installments are listed) and loans with a due date. */
async function dueDateEvents(q: Queryable, from: IsoDate, to: IsoDate): Promise<Draft[]> {
  const [{ rows: debts }, { rows: loans }] = await Promise.all([
    q.query<{ id: number; name: string; date: string; principal: string; remaining: string; settled: boolean; wallet_id: number | null }>(
      `SELECT d.id, d.lender_name AS name, d.due_date::text AS date, d.principal,
              greatest(d.principal - coalesce((SELECT sum(r.amount) FROM debt_repayments r WHERE r.debt_id = d.id), 0), 0)::numeric(20,2)::text AS remaining,
              d.status = 'settled' AS settled, coalesce(d.repayment_wallet_id, d.wallet_id) AS wallet_id
         FROM debts d
        WHERE d.debt_type <> 'installment' AND d.due_date BETWEEN $1 AND $2`,
      [from, to],
    ),
    q.query<{ id: number; name: string; date: string; principal: string; remaining: string; settled: boolean; wallet_id: number | null }>(
      `SELECT l.id, l.borrower_name AS name, l.due_date::text AS date, l.principal,
              greatest(l.principal - coalesce((SELECT sum(r.amount) FROM loan_repayments r WHERE r.loan_id = l.id), 0), 0)::numeric(20,2)::text AS remaining,
              l.status = 'settled' AS settled, l.wallet_id
         FROM loans l
        WHERE l.due_date BETWEEN $1 AND $2`,
      [from, to],
    ),
  ]);
  const event = (source: CalendarSource, path: string) => (r: (typeof debts)[number]): Draft => {
    const done = r.settled || !Money.of(r.remaining).isPositive();
    return {
      source,
      record: r.id,
      date: r.date,
      name: r.name,
      number: null,
      count: null,
      amount: done ? money(r.principal) : money(r.remaining),
      total: !done && Money.of(r.remaining).lt(r.principal) ? money(r.principal) : null,
      walletId: r.wallet_id,
      url: `${path}?id=${r.id}`,
      state: done ? 'done' : null,
    };
  };
  return [...debts.map(event('debt_due', '/debts')), ...loans.map(event('loan_due', '/loans'))];
}

async function freelanceEvents(q: Queryable, from: IsoDate, to: IsoDate, today: IsoDate): Promise<Draft[]> {
  const { rows } = await q.query<{ id: number; project_id: number; project_name: string; description: string; amount: string; currency: string; due_date: string; collected: string }>(
    `SELECT o.id, o.project_id, p.name AS project_name, o.description, o.amount, o.currency, o.due_date::text AS due_date,
            coalesce((SELECT sum(r.amount) FROM freelance_receipts r WHERE r.obligation_id = o.id AND r.reversed_at IS NULL), 0)::numeric(20,2)::text AS collected
       FROM freelance_obligations o
       JOIN freelance_projects p ON p.id = o.project_id AND p.user_id = o.user_id
      WHERE o.cancelled_at IS NULL AND o.due_date BETWEEN $1 AND $2`,
    [from, to],
  );
  return rows.map((o) => {
    const s = obligationState({ amount: o.amount, dueDate: o.due_date, cancelled: false, collected: o.collected }, today);
    const done = s.status === 'paid';
    return {
      source: 'freelance_payment',
      record: o.id,
      date: o.due_date,
      name: `${o.project_name} — ${o.description}`,
      number: null,
      count: null,
      amount: done ? money(o.amount) : s.remaining,
      total: !done && Money.of(s.collected).isPositive() ? money(o.amount) : null,
      currency: o.currency.trim(),
      walletId: null,
      url: `/freelance/projects/${o.project_id}`,
      state: done ? 'done' : null,
    };
  });
}

/**
 * Life events (Pro): each unpaid cost item on its expected date and each open
 * event on its target date — what is still to pay, at today's prices. Planned
 * amounts only: their flow is neutral, so they are never added to the
 * expected income or expenses.
 */
async function lifeEventEvents(q: Queryable, from: IsoDate, to: IsoDate): Promise<Draft[]> {
  const [{ rows: items }, { rows: events }] = await Promise.all([
    q.query<{ id: number; event_id: number; name: string; event_name: string; date: string; planned: string; paid: string; currency: string; wallet_id: number | null }>(
      `SELECT i.id, i.event_id, i.name, e.name AS event_name, coalesce(i.due_date, e.target_date)::text AS date, i.planned_amount AS planned,
              coalesce((SELECT sum(x.amount) FROM life_event_entries x WHERE x.item_id = i.id AND x.kind = 'payment'), 0)::numeric(20,2)::text AS paid,
              e.currency, e.wallet_id
         FROM life_event_items i JOIN life_events e ON e.id = i.event_id AND e.user_id = i.user_id
        WHERE e.status IN ('active', 'paused') AND e.mode = 'advanced' AND coalesce(i.due_date, e.target_date) BETWEEN $1 AND $2`,
      [from, to],
    ),
    q.query<{ id: number; name: string; date: string; target_amount: string; currency: string; wallet_id: number | null }>(
      `SELECT id, name, target_date::text AS date, target_amount, currency, wallet_id FROM life_events WHERE status IN ('active', 'paused') AND target_date BETWEEN $1 AND $2`,
      [from, to],
    ),
  ]);
  return [
    ...items.map((i): Draft => {
      const left = Money.of(i.planned).minus(i.paid);
      return {
        source: 'life_event_payment',
        record: i.id,
        date: i.date,
        name: `${i.event_name} — ${i.name}`,
        number: null,
        count: null,
        amount: left.isPositive() ? left.toString() : money(i.planned),
        total: left.isPositive() && Money.of(i.paid).isPositive() ? money(i.planned) : null,
        currency: i.currency.trim(),
        walletId: i.wallet_id,
        url: `/life-events?event=${i.event_id}`,
        state: left.isPositive() ? null : 'done',
      };
    }),
    ...events.map(
      (e): Draft => ({
        source: 'life_event_target',
        record: e.id,
        date: e.date,
        name: e.name,
        number: null,
        count: null,
        amount: money(e.target_amount),
        total: null,
        currency: e.currency.trim(),
        walletId: e.wallet_id,
        url: `/life-events?event=${e.id}`,
        state: null,
      }),
    ),
  ];
}

/** Tasks (calls, meetings, follow-ups…): no amount and no wallet; their state is the task's own (tasks.service). */
async function taskEvents(q: Queryable, from: IsoDate, to: IsoDate, today: IsoDate): Promise<Draft[]> {
  return (await taskCalendarItems(q, from, to, today, currentTime())).map((i) => ({
    source: 'task',
    record: i.record,
    date: i.date,
    name: i.name,
    number: null,
    count: null,
    amount: null,
    total: null,
    walletId: null,
    url: i.url,
    state: null,
    status: i.status,
  }));
}

// ---------------------------------------------------------------- assembling

async function walletsOf(q: Queryable): Promise<Wallets> {
  const { rows } = await q.query<{ id: number; name: string; currency: string }>('SELECT id, name, currency FROM wallets');
  const map = new Map(rows.map((w) => [w.id, { name: w.name, currency: w.currency.trim() }]));
  return { get: (id) => (id === null ? undefined : map.get(id)) };
}

function finish(d: Draft, wallets: Wallets, account: string, today: IsoDate): CalendarEvent {
  const wallet = wallets.get(d.walletId);
  const status: CalendarStatus =
    d.status ?? (d.state === 'done' || d.state === 'skipped' ? d.state : d.state === 'overdue' && d.date < today ? 'overdue' : calendarStatusOf(d.date, today));
  return {
    key: `${d.source}:${d.record}:${d.date}`,
    type: CALENDAR_SOURCE_TYPE[d.source],
    source: d.source,
    flow: CALENDAR_SOURCE_FLOW[d.source],
    date: d.date,
    name: d.name,
    number: d.number,
    count: d.count,
    amount: d.amount,
    total: d.total,
    currency: d.currency ?? wallet?.currency ?? account,
    walletId: d.walletId,
    walletName: wallet?.name ?? null,
    status,
    url: d.url,
  };
}

const matches = (q: CalendarQuery) => (e: CalendarEvent) =>
  (!q.types.length || q.types.includes(e.type)) &&
  (q.walletId === undefined || e.walletId === q.walletId) &&
  (q.status === 'all' ||
    (q.status === 'done' && e.status === 'done') ||
    (q.status === 'overdue' && e.status === 'overdue') ||
    (q.status === 'upcoming' && (e.status === 'today' || e.status === 'soon' || e.status === 'scheduled')));

const byDate = (a: CalendarEvent, b: CalendarEvent) => (a.date === b.date ? (a.key < b.key ? -1 : 1) : a.date < b.date ? -1 : 1);

function summarize(events: CalendarEvent[]): CalendarCurrencySummary[] {
  const out = new Map<string, CalendarCurrencySummary>();
  for (const e of events) {
    if (e.status === 'skipped') continue;
    const s = out.get(e.currency) ?? { currency: e.currency, income: '0.00', expense: '0.00', incomeLeft: '0.00', expenseLeft: '0.00', overdue: 0 };
    if (e.status === 'overdue') s.overdue++;
    if (e.amount !== null && e.flow !== 'neutral') {
      const open = e.status !== 'done';
      if (e.flow === 'income') {
        s.income = Money.of(s.income).plus(e.amount).toString();
        if (open) s.incomeLeft = Money.of(s.incomeLeft).plus(e.amount).toString();
      } else {
        s.expense = Money.of(s.expense).plus(e.amount).toString();
        if (open) s.expenseLeft = Money.of(s.expenseLeft).plus(e.amount).toString();
      }
    }
    out.set(e.currency, s);
  }
  return [...out.values()];
}

/** `lifeEvents`: include the Life Events Planner's dates (a Pro feature — the route says whether the account has it). */
export async function getCalendar(q: Queryable, query: CalendarQuery, today: IsoDate, { lifeEvents = false }: { lifeEvents?: boolean } = {}): Promise<CalendarResponse> {
  // One pass over the range and the lookback before it (for what is overdue there).
  const start = query.from <= today ? addDays(query.from, -CALENDAR_OVERDUE_LOOKBACK_DAYS) : query.from;
  const end = query.to;
  const [wallets, account, ...lists] = await Promise.all([
    walletsOf(q),
    accountCurrency(q),
    recurringEvents(q, start, end),
    salaryEvents(q, start, end, today),
    loanInstallmentEvents(q, start, end),
    cardEvents(q, start, end, today),
    associationEvents(q, start, end),
    certificateEvents(q, start, end),
    dueDateEvents(q, start, end),
    freelanceEvents(q, start, end, today),
    lifeEvents ? lifeEventEvents(q, start, end) : Promise.resolve([]),
    taskEvents(q, start, end, today),
  ]);
  const seen = new Map<string, CalendarEvent>();
  for (const d of lists.flat()) {
    const e = finish(d, wallets, account, today);
    if (!seen.has(e.key)) seen.set(e.key, e);
  }
  const all = [...seen.values()].filter(matches(query)).sort(byDate);
  const events = all.filter((e) => e.date >= query.from && e.date <= query.to);
  return {
    today,
    from: query.from,
    to: query.to,
    events,
    summary: summarize(events),
    overdueBefore: all.filter((e) => e.date < query.from && e.status === 'overdue'),
  };
}
