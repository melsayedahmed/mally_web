/** Loan/debt position for the dashboard. Associations live in associations.repo.ts. */
import type { IsoDate } from '@pfm/shared';
import type { Queryable } from '../db/client';

export interface PrincipalAndSettled {
  principal: string;
  settled: string;
}

/** Total principal and total repaid for loans or debts, as of a date. */
export async function settlementTotalsAsOf(
  q: Queryable,
  kind: 'loans' | 'debts',
  asOf: IsoDate,
): Promise<PrincipalAndSettled> {
  const repayments = kind === 'loans' ? 'loan_repayments' : 'debt_repayments';
  const { rows } = await q.query<PrincipalAndSettled>(
    `SELECT
       (SELECT coalesce(sum(principal), 0)::numeric(20,2) FROM ${kind} WHERE date <= $1) AS principal,
       (SELECT coalesce(sum(amount), 0)::numeric(20,2) FROM ${repayments} WHERE date <= $1) AS settled`,
    [asOf],
  );
  return rows[0]!;
}
