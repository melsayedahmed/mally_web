/**
 * Financial reports (read only), beside the existing reports — which keep
 * their own totals unchanged:
 *
 * - consumption: real spending — consumption and installment purchases (the
 *   principal, on its own date), by category. Association contributions,
 *   interest, fees and unknown records are listed as excluded. Debt
 *   principal, transfers and investments are never expense records at all.
 *   A cancelled installment plan has no expenses left (cancelling removes its
 *   purchase, interest and fees: cancelPlan), so it adds nothing; payments
 *   already made to it stay card repayments in the cash flow.
 * - accrual: every expense record on its own date, by kind (expense
 *   classification); the kinds add up to the raw expense total.
 * - cashFlow: cash wallets only (a card's wallet is its ledger, not cash),
 *   each wallet_movements row on exactly one line — see CASH_LINE / lineOf.
 *   Transfers between two cash wallets are netted out; a transfer from cash
 *   to a card is a card repayment (the purchase itself never left cash);
 *   installments paid outside the app are listed, not cash. Reconciled: the
 *   lines' net equals the cash wallets' net from wallet_movements.
 * - savingsRate: income records against every expense (as today) and, corrected,
 *   income but association collections against every expense but association
 *   contributions — the contributions and the collection that returns them
 *   are both left out, so a collection month shows no false saving. A
 *   collection booked as income is on the association_payout cash-flow line,
 *   like one recorded before collections were income.
 * - financingCosts: debt interest and fees (their linked cost expense, split
 *   by the repayment's own figures), installment interest and fees (the plan's
 *   expenses), transfer fees, expense fees (expense records), and gold / silver
 *   sale fees — read from the sale (gold_transactions.sale_fees), never an
 *   expense: the proceeds were recorded net of them, so nothing deducts twice.
 *
 * Currencies: every figure is in a report view (currency.service) — by
 * default the account's currency on its own, exactly as before. Each row is
 * converted on its own (half-up to piasters) in a consolidated view, so the
 * lines still reconcile exactly; the features kept in the account's currency
 * (debt costs' split, gold sale fees) follow its factor in the view.
 */
import {
  CASH_FLOW_LINE_SECTION,
  CASH_FLOW_LINES,
  CASH_FLOW_SECTIONS,
  type CashFlowLine,
  type DateRange,
  FINANCIAL_EXPENSE_KINDS,
  FINANCING_COST_KINDS,
  type FinancialExpenseKind,
  type FinancialReports,
  type FinancingCostKind,
  type FinancialHeadline,
  Money,
  OBLIGATION_LINES,
  type Period,
  WALLET_MOVEMENT_EFFECT,
  WALLET_MOVEMENT_KINDS,
  type WalletMovementKind,
  periodRange,
  previousPeriod,
  toPercentString,
  yearRange,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import { type ClassifiedExpense, classifiedExpenses } from '../repositories/expense-classification.repo';
import { hasRefunds } from '../repositories/spending.repo';
import { type ReportView, accountFactor, currencyOnly, viewInfo, viewJoin } from './currency.service';

export type ReportScope = 'month' | 'year';

export function reportRange(period: Period, scope: ReportScope): DateRange {
  return scope === 'year' ? yearRange(period.year) : periodRange(period);
}

/** The reports of a month or year, with the headline of the period before it (in the same view). */
export async function getFinancialReportsFor(q: Queryable, period: Period, scope: ReportScope, view?: ReportView): Promise<FinancialReports & { view: ReturnType<typeof viewInfo> }> {
  const v = view ?? (await currencyOnly(q));
  const prior = scope === 'year' ? { year: period.year - 1, month: 1 } : previousPeriod(period);
  const [current, before] = await Promise.all([getFinancialReports(q, reportRange(period, scope), v), prior.year >= 1900 ? getFinancialReports(q, reportRange(prior, scope), v) : null]);
  return { ...current, previous: before?.headline ?? null, view: viewInfo(v) };
}

/** A cash-wallet movement's line; expenses go by their classification, transfers by the other wallet. */
const CASH_LINE: Readonly<Partial<Record<WalletMovementKind, CashFlowLine>>> = {
  income: 'income',
  gold_purchase: 'gold_purchase',
  gold_sale: 'gold_sale',
  certificate_purchase: 'certificate_purchase',
  certificate_redemption: 'certificate_redemption',
  investment_funding: 'investment_funding',
  investment_return: 'investment_return',
  cloud_funding: 'cloud_funding',
  cloud_return: 'cloud_return',
  asset_payment: 'asset_payment',
  debt_received: 'debt_received',
  debt_repayment: 'debt_principal_repayment',
  loan_given: 'loan_given',
  loan_repayment_received: 'loan_repayment_received',
  association_payout: 'association_payout',
  // A merge's correction of money recorded twice (P1·S8): its own line, never income or spending.
  consolidation_adjustment_out: 'consolidation_adjustment',
  consolidation_adjustment_in: 'consolidation_adjustment',
};

const EXPENSE_LINE: Readonly<Record<FinancialExpenseKind, CashFlowLine>> = {
  consumption: 'consumption',
  transfer_fee: 'fees',
  expense_fee: 'fees',
  debt_cost: 'debt_costs',
  association_contribution: 'association_contribution',
  // Never expected on a cash wallet (an installment's expenses are on the card): not guessed.
  installment_purchase: 'unclassified_expense',
  installment_interest: 'unclassified_expense',
  installment_fees: 'unclassified_expense',
  unknown: 'unclassified_expense',
};

interface MovementRow {
  kind: WalletMovementKind;
  source_id: number;
  amount: string;
  card_wallet: boolean;
  other_card: boolean | null;
  /** An income record that is an association collection. */
  association_income: boolean | null;
}

const acc = () => ({ amount: Money.zero(), count: 0 });
type Acc = ReturnType<typeof acc>;
const add = (a: Acc, amount: string) => {
  a.amount = a.amount.plus(amount);
  a.count++;
};
const out = (a: Acc) => ({ amount: a.amount.toString(), count: a.count });
const rate = (income: Money, expenses: Money) => (income.isPositive() ? toPercentString(income.minus(expenses).ratioTo(income)) : null);

export async function getFinancialReports(q: Queryable, range: DateRange, view?: ReportView): Promise<FinancialReports> {
  const v = view ?? (await currencyOnly(q));
  const accountIn = accountFactor(v);
  const args = [range.start, range.endExclusive];
  const [expenses, categories, movements, net, income, debtCosts, goldFees] = await Promise.all([
    classifiedExpenses(q, range, v),
    q.query<{ id: number; name: string }>('SELECT id, name FROM expense_categories'),
    q.query<MovementRow>(
      `SELECT m.kind, m.source_id, round(m.amount * fx.factor, 2)::text AS amount,
              EXISTS (SELECT 1 FROM credit_cards c WHERE c.wallet_id = m.wallet_id) AS card_wallet,
              CASE WHEN m.kind IN ('transfer_in', 'transfer_out') THEN
                EXISTS (SELECT 1 FROM wallet_transfers t JOIN credit_cards c ON c.wallet_id = CASE WHEN m.kind = 'transfer_in' THEN t.from_wallet_id ELSE t.to_wallet_id END
                         WHERE t.id = m.source_id) END AS other_card,
              CASE WHEN m.kind = 'income' THEN EXISTS (SELECT 1 FROM association_payouts ap WHERE ap.income_transaction_id = m.source_id) END AS association_income
         FROM wallet_movements m JOIN wallets mw ON mw.id = m.wallet_id ${viewJoin(v, 'mw')}
        WHERE m.date >= $1 AND m.date < $2`,
      args,
    ),
    // The cash wallets' net, straight from wallet_movements and the sign rules (the reconciliation's other side).
    q.query<{ net: string }>(
      `SELECT coalesce(sum(CASE WHEN m.kind = ANY($3::text[]) THEN round(m.amount * fx.factor, 2) ELSE -round(m.amount * fx.factor, 2) END), 0)::numeric(20,2)::text AS net
         FROM wallet_movements m JOIN wallets mw ON mw.id = m.wallet_id ${viewJoin(v, 'mw')}
        WHERE m.date >= $1 AND m.date < $2 AND NOT EXISTS (SELECT 1 FROM credit_cards c WHERE c.wallet_id = m.wallet_id)`,
      [...args, WALLET_MOVEMENT_KINDS.filter((k) => WALLET_MOVEMENT_EFFECT[k] === 1)],
    ),
    q.query<{ total: string; associations: string }>(
      `SELECT coalesce(sum(round(t.amount * fx.factor, 2)), 0)::numeric(20,2)::text AS total,
              coalesce(sum(round(t.amount * fx.factor, 2)) FILTER (WHERE EXISTS (SELECT 1 FROM association_payouts ap WHERE ap.income_transaction_id = t.id)), 0)::numeric(20,2)::text AS associations
         FROM income_transactions t JOIN wallets w ON w.id = t.wallet_id ${viewJoin(v, 'w')}
        WHERE t.date >= $1 AND t.date < $2`,
      args,
    ),
    q.query<{ expense_id: number; interest_paid: string; fees_paid: string }>(
      'SELECT cost_expense_id AS expense_id, interest_paid::text, fees_paid::text FROM debt_repayments WHERE cost_expense_id IS NOT NULL',
    ),
    // Gold and silver are in the account's currency: in the view by its factor (none when the view leaves it out).
    q.query<{ n: number; total: string }>(
      `SELECT count(*)::int AS n, coalesce(sum(round(sale_fees * $3::numeric, 2)), 0)::numeric(20,2)::text AS total FROM gold_transactions
        WHERE type = 'sell' AND sale_fees > 0 AND date >= $1 AND date < $2 AND $3::numeric IS NOT NULL`,
      [...args, accountIn ? accountIn.toSignificantDigits(30).toFixed() : null],
    ),
  ]);
  const names = new Map(categories.rows.map((c) => [c.id, c.name]));
  const byId = new Map(expenses.map((e) => [e.id, e]));
  // Refunds (P1·S10) give back ordinary spending (consumption) in their expense's category, in their own month.
  const refunds = (await hasRefunds(q))
    ? (
        await q.query<{ category_id: number; amount: string }>(
          `SELECT e.category_id, round(r.amount * fx.factor, 2)::text AS amount
             FROM expense_refunds r JOIN expense_transactions e ON e.id = r.expense_id JOIN wallets w ON w.id = r.wallet_id ${viewJoin(v, 'w')}
            WHERE r.date >= $1 AND r.date < $2`,
          args,
        )
      ).rows
    : [];

  // ---------------------------------------------------------------- accrual and consumption
  const kinds = new Map<FinancialExpenseKind, Acc>(FINANCIAL_EXPENSE_KINDS.map((k) => [k, acc()]));
  const cats = new Map<number, { consumption: Money; installmentPrincipal: Money }>();
  for (const e of expenses) {
    add(kinds.get(e.kind)!, e.amount);
    if (e.kind === 'consumption' || e.kind === 'installment_purchase') {
      const c = cats.get(e.categoryId) ?? { consumption: Money.zero(), installmentPrincipal: Money.zero() };
      if (e.kind === 'consumption') c.consumption = c.consumption.plus(e.amount);
      else c.installmentPrincipal = c.installmentPrincipal.plus(e.amount);
      cats.set(e.categoryId, c);
    }
  }
  for (const r of refunds) {
    const k = kinds.get('consumption')!;
    k.amount = k.amount.minus(r.amount);
    const c = cats.get(r.category_id) ?? { consumption: Money.zero(), installmentPrincipal: Money.zero() };
    c.consumption = c.consumption.minus(r.amount);
    cats.set(r.category_id, c);
  }
  const totalExpenses = Money.sum(expenses.map((e) => e.amount)).minus(Money.sum(refunds.map((r) => r.amount)));
  const kindRows = FINANCIAL_EXPENSE_KINDS.map((kind) => ({ kind, ...out(kinds.get(kind)!) }));
  const consumption = kinds.get('consumption')!.amount;
  const installmentPrincipal = kinds.get('installment_purchase')!.amount;

  // ---------------------------------------------------------------- cash flow
  const lines = new Map<CashFlowLine, { inflow: Money; outflow: Money; count: number }>(CASH_FLOW_LINES.map((l) => [l, { inflow: Money.zero(), outflow: Money.zero(), count: 0 }]));
  const internal = acc();
  const card = acc();
  const external = acc();
  let internalNet = Money.zero();
  for (const m of movements.rows) {
    if (m.card_wallet) {
      add(m.kind === 'card_external_payment' ? external : card, m.amount);
      continue;
    }
    let line: CashFlowLine | undefined;
    if (m.kind === 'expense') {
      const e: ClassifiedExpense | undefined = byId.get(m.source_id);
      line = e ? EXPENSE_LINE[e.kind] : 'unclassified_expense';
    } else if (m.kind === 'transfer_in' || m.kind === 'transfer_out') {
      if (!m.other_card) {
        add(internal, m.amount);
        internalNet = WALLET_MOVEMENT_EFFECT[m.kind] === 1 ? internalNet.plus(m.amount) : internalNet.minus(m.amount);
        continue;
      }
      line = m.kind === 'transfer_out' ? 'card_repayment' : 'card_cash_advance';
    } else if (m.kind === 'expense_refund') {
      // Money given back for a purchase: consumption, coming in.
      line = 'consumption';
    } else if (m.kind === 'income' && m.association_income) {
      line = CASH_LINE.association_payout;
    } else {
      line = CASH_LINE[m.kind];
    }
    // Every kind of a cash wallet is mapped above; an unmapped one would be a new kind: kept visible, never dropped.
    const l = lines.get(line ?? 'unclassified_expense')!;
    if (WALLET_MOVEMENT_EFFECT[m.kind] === 1) l.inflow = l.inflow.plus(m.amount);
    else l.outflow = l.outflow.plus(m.amount);
    l.count++;
  }
  const lineRows = CASH_FLOW_LINES.map((line) => {
    const l = lines.get(line)!;
    return { line, section: CASH_FLOW_LINE_SECTION[line], inflow: l.inflow.toString(), outflow: l.outflow.toString(), count: l.count };
  });
  const sections = CASH_FLOW_SECTIONS.map((section) => {
    const own = lineRows.filter((l) => l.section === section);
    const inflow = Money.sum(own.map((l) => l.inflow));
    const outflow = Money.sum(own.map((l) => l.outflow));
    return { section, inflow: inflow.toString(), outflow: outflow.toString(), net: inflow.minus(outflow).toString() };
  });
  const cashNet = Money.sum(sections.map((s) => s.net));
  const reportNet = cashNet.plus(internalNet);
  const walletNet = Money.of(net.rows[0]!.net);

  // ---------------------------------------------------------------- financing costs
  const costs = new Map<FinancingCostKind, Acc>(FINANCING_COST_KINDS.map((k) => [k, acc()]));
  const debtSplit = new Map(debtCosts.rows.map((r) => [r.expense_id, r]));
  for (const e of expenses) {
    if (e.kind === 'debt_cost') {
      // The expense is what was charged; its fees part is the repayment's fees (at most the expense), the rest interest.
      // Debts are in the account's currency: the repayment's fees follow the view's factor like the expense did.
      const r = debtSplit.get(e.id);
      const amount = Money.of(e.amount);
      const fees = r && accountIn ? Money.min(Money.of(r.fees_paid).times(accountIn), amount) : Money.zero();
      if (fees.isPositive()) add(costs.get('debt_fees')!, fees.toString());
      if (amount.minus(fees).isPositive()) add(costs.get('debt_interest')!, amount.minus(fees).toString());
    } else if (e.kind === 'installment_interest') add(costs.get('installment_interest')!, e.amount);
    else if (e.kind === 'installment_fees') add(costs.get('installment_fees')!, e.amount);
    else if (e.kind === 'transfer_fee') add(costs.get('transfer_fees')!, e.amount);
    else if (e.kind === 'expense_fee') add(costs.get('expense_fees')!, e.amount);
  }
  costs.set('gold_sale_fees', { amount: Money.of(goldFees.rows[0]!.total), count: goldFees.rows[0]!.n });
  const costRows = FINANCING_COST_KINDS.map((kind) => ({ kind, ...out(costs.get(kind)!) }));

  const incomeTotal = Money.of(income.rows[0]!.total);
  const correctedIncome = incomeTotal.minus(income.rows[0]!.associations);
  const corrected = totalExpenses.minus(kinds.get('association_contribution')!.amount);

  const headline: FinancialHeadline = {
    income: incomeTotal.toString(),
    consumption: consumption.plus(installmentPrincipal).toString(),
    obligations: Money.sum(lineRows.filter((l) => (OBLIGATION_LINES as readonly string[]).includes(l.line)).map((l) => l.outflow)).toString(),
    investingNet: sections.find((x) => x.section === 'investing')!.net,
    cashNet: cashNet.toString(),
    correctedSavingsPercent: rate(correctedIncome, corrected),
  };

  return {
    headline,
    previous: null,
    range: { start: range.start, end: range.end },
    consumption: {
      consumption: consumption.toString(),
      installmentPrincipal: installmentPrincipal.toString(),
      total: consumption.plus(installmentPrincipal).toString(),
      byCategory: [...cats.entries()]
        .map(([categoryId, c]) => ({
          categoryId,
          name: names.get(categoryId) ?? '',
          consumption: c.consumption.toString(),
          installmentPrincipal: c.installmentPrincipal.toString(),
          total: c.consumption.plus(c.installmentPrincipal),
        }))
        .sort((a, b) => b.total.compare(a.total))
        .map((c) => ({ ...c, total: c.total.toString() })),
      excluded: kindRows.filter((k) => k.kind !== 'consumption' && k.kind !== 'installment_purchase' && k.count > 0),
    },
    accrual: { kinds: kindRows, total: totalExpenses.toString(), unknown: out(kinds.get('unknown')!) },
    cashFlow: {
      lines: lineRows,
      sections,
      net: cashNet.toString(),
      internalTransfers: out(internal),
      cardLedger: out(card),
      externalCardPayments: out(external),
      reconciliation: { walletMovementsNet: walletNet.toString(), reportNet: reportNet.toString(), difference: walletNet.minus(reportNet).toString() },
    },
    savingsRate: {
      income: incomeTotal.toString(),
      currentExpenses: totalExpenses.toString(),
      currentPercent: rate(incomeTotal, totalExpenses),
      correctedIncome: correctedIncome.toString(),
      correctedExpenses: corrected.toString(),
      correctedPercent: rate(correctedIncome, corrected),
      incomplete: kinds.get('unknown')!.count > 0,
    },
    financingCosts: { kinds: costRows, total: Money.sum(costRows.map((c) => c.amount)).toString() },
  };
}
