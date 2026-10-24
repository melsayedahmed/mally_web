/**
 * Installment loans' rows: the schedule (debt_installments), what each payment
 * paid of each installment (debt_repayment_allocations) and the payment's
 * interest / fees expense. Paid amounts are always derived from the
 * allocations — never stored on the installment.
 */
import type { IsoDate, LoanAllocation, LoanLineState, LoanScheduleLine } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { mapRows } from '../lib/rows';

type Row = Record<string, unknown>;

export interface LineRow extends LoanLineState {
  id: number;
  debtId: number;
  /** Payments touched it: its amounts are history. */
  allocated: boolean;
}

const LINES = `
  SELECT i.id, i.debt_id, i.number, i.due_date, i.principal, i.interest, i.fees,
         coalesce(a.principal, 0)::numeric(20,2) AS principal_paid,
         coalesce(a.interest, 0)::numeric(20,2) AS interest_paid,
         coalesce(a.fees, 0)::numeric(20,2) AS fees_paid,
         (a.installment_id IS NOT NULL) AS allocated
    FROM debt_installments i
    LEFT JOIN (
      SELECT installment_id, sum(principal) AS principal, sum(interest) AS interest, sum(fees) AS fees
        FROM debt_repayment_allocations GROUP BY installment_id
    ) a ON a.installment_id = i.id`;

/** The schedules of the given loans (all loans when `debtIds` is null), in order. */
export async function lines(q: Queryable, debtIds: number[] | null, lock = false): Promise<LineRow[]> {
  const { rows } = await q.query<Row>(
    `${LINES} WHERE ($1::int[] IS NULL OR i.debt_id = ANY($1::int[])) ORDER BY i.debt_id, i.number${lock ? ' FOR UPDATE OF i' : ''}`,
    [debtIds],
  );
  return mapRows<LineRow>(rows);
}

export async function insertLines(q: Queryable, debtId: number, schedule: readonly LoanScheduleLine[]): Promise<void> {
  for (const l of schedule) {
    await q.query('INSERT INTO debt_installments (debt_id, number, due_date, principal, interest, fees) VALUES ($1, $2, $3, $4, $5, $6)', [
      debtId,
      l.number,
      l.dueDate,
      l.principal,
      l.interest,
      l.fees,
    ]);
  }
}

export async function deleteLines(q: Queryable, debtId: number): Promise<void> {
  await q.query('DELETE FROM debt_installments WHERE debt_id = $1', [debtId]);
}

export async function updateLine(q: Queryable, id: number, v: { dueDate: IsoDate; interest: string; fees: string }): Promise<void> {
  await q.query('UPDATE debt_installments SET due_date = $2, interest = $3, fees = $4 WHERE id = $1', [id, v.dueDate, v.interest, v.fees]);
}

/** The loan's expected repayment date follows its last installment. */
export async function syncDueDate(q: Queryable, debtId: number): Promise<void> {
  await q.query('UPDATE debts SET due_date = (SELECT max(due_date) FROM debt_installments WHERE debt_id = $1) WHERE id = $1', [debtId]);
}

export async function insertAllocations(q: Queryable, repaymentId: number, allocations: readonly LoanAllocation[]): Promise<void> {
  for (const a of allocations) {
    await q.query('INSERT INTO debt_repayment_allocations (repayment_id, installment_id, principal, interest, fees) VALUES ($1, $2, $3, $4, $5)', [
      repaymentId,
      a.installmentId,
      a.principal,
      a.interest,
      a.fees,
    ]);
  }
}

export async function deleteAllocations(q: Queryable, repaymentId: number): Promise<void> {
  await q.query('DELETE FROM debt_repayment_allocations WHERE repayment_id = $1', [repaymentId]);
}

export async function repaymentByRequestId(q: Queryable, requestId: string): Promise<{ id: number; debtId: number } | null> {
  const { rows } = await q.query<{ id: number; debt_id: number }>('SELECT id, debt_id FROM debt_repayments WHERE request_id = $1', [requestId]);
  return rows[0] ? { id: rows[0].id, debtId: rows[0].debt_id } : null;
}

/** A payment's loan parts and its interest / fees expense. */
export async function repaymentCosts(q: Queryable, id: number): Promise<{ interestPaid: string; feesPaid: string; costExpenseId: number | null }> {
  const { rows } = await q.query<{ interest_paid: string; fees_paid: string; cost_expense_id: number | null }>(
    'SELECT interest_paid, fees_paid, cost_expense_id FROM debt_repayments WHERE id = $1',
    [id],
  );
  return { interestPaid: rows[0]!.interest_paid, feesPaid: rows[0]!.fees_paid, costExpenseId: rows[0]!.cost_expense_id };
}

export async function setRepaymentParts(q: Queryable, id: number, v: { amount: string; interestPaid: string; feesPaid: string; costExpenseId: number | null }): Promise<void> {
  await q.query('UPDATE debt_repayments SET amount = $2, interest_paid = $3, fees_paid = $4, cost_expense_id = $5 WHERE id = $1', [id, v.amount, v.interestPaid, v.feesPaid, v.costExpenseId]);
}

/** Every payment's interest / fees expense of a debt (removed with the debt). */
export async function costExpenseIds(q: Queryable, debtId: number): Promise<number[]> {
  const { rows } = await q.query<{ id: number }>('SELECT cost_expense_id AS id FROM debt_repayments WHERE debt_id = $1 AND cost_expense_id IS NOT NULL', [debtId]);
  return rows.map((r) => r.id);
}

/** Installment numbers each payment of a debt paid. */
export async function allocationNumbers(q: Queryable, debtId: number): Promise<Map<number, number[]>> {
  const { rows } = await q.query<{ repayment_id: number; numbers: number[] }>(
    `SELECT a.repayment_id, array_agg(i.number ORDER BY i.number) AS numbers
       FROM debt_repayment_allocations a JOIN debt_installments i ON i.id = a.installment_id
      WHERE i.debt_id = $1 GROUP BY a.repayment_id`,
    [debtId],
  );
  return new Map(rows.map((r) => [r.repayment_id, r.numbers]));
}

/** Interest and fees paid in a date range (all debts). */
export async function periodCosts(q: Queryable, start: IsoDate, endExclusive: IsoDate): Promise<string> {
  const { rows } = await q.query<{ total: string }>(
    'SELECT coalesce(sum(interest_paid + fees_paid), 0)::numeric(20,2) AS total FROM debt_repayments WHERE date >= $1 AND date < $2',
    [start, endExclusive],
  );
  return rows[0]!.total;
}
