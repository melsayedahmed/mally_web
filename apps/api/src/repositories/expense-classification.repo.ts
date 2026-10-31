/**
 * What each expense is, from the records it is linked to — read only.
 *
 * An expense row is either ordinary spending or the expense side of a
 * financial movement or fee recorded elsewhere. The links (verified in the
 * schema) decide, most specific first; every expense gets exactly one kind:
 *
 *   1. transfer_fee             expense_transactions.transfer_id (a transfer's fee)
 *   2. expense_fee              expense_transactions.fee_for_expense_id (an expense's fee)
 *   3. debt_cost                debt_repayments.cost_expense_id (interest + fees of a repayment, 0069 on)
 *   4. installment_interest     credit_card_installment_plans.interest_expense_id
 *   5. installment_fees         credit_card_installment_plans.fees_expense_id
 *   6. installment_purchase     credit_card_installment_plans.purchase_expense_id (any plan status)
 *   7. association_contribution association_payments.expense_transaction_id (active payments
 *                               only — a reversed payment's expense is gone from the ledger)
 *   8. unknown                  no link, but in a system category only those movements use
 *                               (installment costs, transfer fees, associations): never guessed
 *   9. consumption              everything else
 *
 * `links` counts how many of the links 1–7 an expense has (more than one is
 * an overlap: the precedence above decides, overlaps() lists them). Nothing
 * here writes: records, dates, amounts and balances stay as they are.
 */
import { ASSOCIATIONS_CATEGORY_NAME, type DateRange, INSTALLMENT_COSTS_CATEGORY_NAME, TRANSFER_FEES_CATEGORY_NAME } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { type ReportView, viewJoin } from '../services/currency.service';

export const EXPENSE_KINDS = [
  'consumption',
  'association_contribution',
  'installment_purchase',
  'installment_interest',
  'installment_fees',
  'debt_cost',
  'transfer_fee',
  'expense_fee',
  'unknown',
] as const;
export type ExpenseKind = (typeof EXPENSE_KINDS)[number];

export interface ClassifiedExpense {
  id: number;
  date: string;
  amount: string;
  walletId: number;
  categoryId: number;
  kind: ExpenseKind;
  /** The linked record (table and id) the kind comes from; null for consumption and unknown. */
  sourceType: string | null;
  sourceId: number | null;
  /** Installment purchases: the plan's status (active / settled / cancelled). */
  planStatus: string | null;
  links: number;
}

/**
 * One row per expense ($1 = the system category names that mark a financial
 * movement). Every link is a scalar lookup, so a row can never multiply.
 */
const CLASSIFIED = /* sql */ `
  SELECT e.id, e.date::text AS date, e.amount::text AS amount, e.wallet_id, e.category_id, l.*,
         CASE WHEN l.transfer_id IS NOT NULL THEN 'transfer_fee'
              WHEN l.fee_parent_id IS NOT NULL THEN 'expense_fee'
              WHEN l.debt_repayment_id IS NOT NULL THEN 'debt_cost'
              WHEN l.interest_plan_id IS NOT NULL THEN 'installment_interest'
              WHEN l.fees_plan_id IS NOT NULL THEN 'installment_fees'
              WHEN l.purchase_plan_id IS NOT NULL THEN 'installment_purchase'
              WHEN l.association_payment_id IS NOT NULL THEN 'association_contribution'
              WHEN c.is_system AND c.name = ANY($1::text[]) THEN 'unknown'
              ELSE 'consumption' END AS kind
    FROM expense_transactions e
    JOIN expense_categories c ON c.id = e.category_id
    CROSS JOIN LATERAL (
      SELECT e.transfer_id,
             e.fee_for_expense_id AS fee_parent_id,
             (SELECT r.id FROM debt_repayments r WHERE r.cost_expense_id = e.id ORDER BY r.id LIMIT 1) AS debt_repayment_id,
             (SELECT p.id FROM credit_card_installment_plans p WHERE p.interest_expense_id = e.id ORDER BY p.id LIMIT 1) AS interest_plan_id,
             (SELECT p.id FROM credit_card_installment_plans p WHERE p.fees_expense_id = e.id ORDER BY p.id LIMIT 1) AS fees_plan_id,
             (SELECT p.id FROM credit_card_installment_plans p WHERE p.purchase_expense_id = e.id ORDER BY p.id LIMIT 1) AS purchase_plan_id,
             (SELECT p.status FROM credit_card_installment_plans p WHERE p.purchase_expense_id = e.id ORDER BY p.id LIMIT 1) AS plan_status,
             (SELECT a.id FROM association_payments a WHERE a.expense_transaction_id = e.id AND a.reversed_at IS NULL ORDER BY a.id LIMIT 1) AS association_payment_id,
             (SELECT count(*) FROM debt_repayments r WHERE r.cost_expense_id = e.id)::int
               + (SELECT count(*) FROM credit_card_installment_plans p WHERE e.id IN (p.interest_expense_id, p.fees_expense_id, p.purchase_expense_id))::int
               + (SELECT count(*) FROM association_payments a WHERE a.expense_transaction_id = e.id AND a.reversed_at IS NULL)::int
               + (e.transfer_id IS NOT NULL)::int + (e.fee_for_expense_id IS NOT NULL)::int AS links
    ) l`;

const SOURCES: Partial<Record<ExpenseKind, [string, string]>> = {
  transfer_fee: ['wallet_transfers', 'transfer_id'],
  expense_fee: ['expense_transactions', 'fee_parent_id'],
  debt_cost: ['debt_repayments', 'debt_repayment_id'],
  installment_interest: ['credit_card_installment_plans', 'interest_plan_id'],
  installment_fees: ['credit_card_installment_plans', 'fees_plan_id'],
  installment_purchase: ['credit_card_installment_plans', 'purchase_plan_id'],
  association_contribution: ['association_payments', 'association_payment_id'],
};

const financialCategories = () => [INSTALLMENT_COSTS_CATEGORY_NAME, TRANSFER_FEES_CATEGORY_NAME, ASSOCIATIONS_CATEGORY_NAME];

type Row = Record<string, unknown> & { id: number; date: string; amount: string; view_amount?: string; wallet_id: number; category_id: number; kind: ExpenseKind; plan_status: string | null; links: number };

const toClassified = (r: Row): ClassifiedExpense => {
  const source = SOURCES[r.kind];
  return {
    id: r.id,
    date: r.date,
    amount: r.view_amount ?? r.amount,
    walletId: r.wallet_id,
    categoryId: r.category_id,
    kind: r.kind,
    sourceType: source?.[0] ?? null,
    sourceId: source ? (r[source[1]] as number) : null,
    planStatus: r.kind === 'installment_purchase' ? r.plan_status : null,
    links: r.links,
  };
};

/**
 * Every expense (in a date range, when given) with its kind, oldest first.
 * With a report view: only the expenses of the currencies it counts, `amount`
 * in its currency (each row converted, half-up to piasters).
 */
export async function classifiedExpenses(q: Queryable, range?: DateRange, view?: ReportView): Promise<ClassifiedExpense[]> {
  const inView = view ? `, round(x.amount::numeric * fx.factor, 2)::text AS view_amount FROM (${CLASSIFIED}) x JOIN wallets w ON w.id = x.wallet_id ${viewJoin(view, 'w')}` : ` FROM (${CLASSIFIED}) x`;
  const { rows } = await q.query<Row>(
    `SELECT x.*${inView} ${range ? 'WHERE x.date >= $2 AND x.date < $3' : ''} ORDER BY x.date, x.id`,
    range ? [financialCategories(), range.start, range.endExclusive] : [financialCategories()],
  );
  return rows.map(toClassified);
}

/** Exact NUMERIC totals per kind (kinds with no expense are left out), per currency — amounts of two currencies are never added. */
export async function expenseTotalsByKind(q: Queryable, range: DateRange): Promise<{ kind: ExpenseKind; currency: string; count: number; amount: string }[]> {
  const { rows } = await q.query<{ kind: ExpenseKind; currency: string; count: number; amount: string }>(
    `SELECT x.kind, btrim(w.currency) AS currency, count(*)::int AS count, sum(x.amount::numeric)::numeric(20,2)::text AS amount
       FROM (${CLASSIFIED}) x JOIN wallets w ON w.id = x.wallet_id
      WHERE x.date >= $2 AND x.date < $3 GROUP BY x.kind, w.currency ORDER BY x.kind, w.currency`,
    [financialCategories(), range.start, range.endExclusive],
  );
  return rows;
}

/** Expenses linked to more than one record (the precedence decided their kind): for review. */
export async function overlaps(q: Queryable): Promise<ClassifiedExpense[]> {
  const { rows } = await q.query<Row>(`SELECT * FROM (${CLASSIFIED}) x WHERE x.links > 1 ORDER BY x.id`, [financialCategories()]);
  return rows.map(toClassified);
}
