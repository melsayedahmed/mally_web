/**
 * Permanent deletion of a credit card («حذف نهائي من النظام»): the card and
 * everything that belongs only to it are removed from the app's data, as if
 * the card had never been added. Run only by the primary administrator,
 * through the support tools (admin-support.service), as the card's owner.
 *
 * What belongs only to the card (deleted):
 * - the card row and, through its foreign keys, its statements, statement
 *   credits, charges, reversed-payment records and installment plans with
 *   their lines (paid, unpaid and scheduled), events and line payments —
 *   including payments recorded without a wallet;
 * - its own wallet (the card's ledger) and what is recorded only on it: its
 *   purchases, fees and interest (expenses) and refunds (income);
 * - recurring rules that create entries on that wallet or transfers into it
 *   (with their occurrences);
 * - its reminders and alerts in the user's notifications, and AI assistant
 *   actions still waiting to record a purchase or payment on it (cancelled).
 *
 * What is only pointed at it (unlinked): an association's or an installment
 * loan's preferred wallet, and a zakat payment's link to a card expense (the
 * zakat payment stays). Nothing financial changes with these.
 *
 * What is shared with another part of the app blocks the deletion (listed,
 * nothing changed): a transfer between the card's wallet and another wallet
 * (a card payment from a bank account, a cash withdrawal) is a real movement
 * of that other wallet too — deleting it would raise or lower that wallet's
 * balance, keeping it without the card would leave half a transfer. Likewise
 * debts, loans, associations, gold, investments, certificates, freelance,
 * salary and payday-plan records that used the card's wallet, and card
 * entries linked to one of them. Those must be resolved first (e.g. the card
 * payment undone by the user), then the card can be deleted.
 *
 * No money row is written: no refund, payment or adjustment. Balances follow
 * from what remains: the card's own ledger (its debt or credit) is gone with
 * it, and every other wallet keeps exactly its balance (nothing shared with
 * one is touched). One transaction with the card and its wallet locked; any
 * reference the scope missed makes the final wallet delete fail and rolls
 * everything back. The existing audit triggers keep copies of the deleted
 * card, wallet, expenses, income, plans and installments in audit_log.
 */
import { FinancialRuleError } from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { cardRow } from './credit-card.service';

/** Counts of what a permanent deletion removes, unlinks and is blocked by (never an amount). */
export interface CardPurgeScope {
  cardId: number;
  walletId: number;
  deletes: {
    purchases: number;
    incomes: number;
    statements: number;
    charges: number;
    statementCredits: number;
    plans: number;
    installments: number;
    unpaidInstallments: number;
    installmentPayments: number;
    reversedPayments: number;
    recurring: number;
    notifications: number;
    pendingAiActions: number;
  };
  unlinks: { preferredWallet: number; zakatPayments: number };
  shared: {
    transfers: number;
    linkedExpenses: number;
    linkedIncomes: number;
    debtsAndLoans: number;
    associations: number;
    metalsAndInvestments: number;
    certificates: number;
    freelanceAndSalary: number;
  };
}

/** The card's reminders and alerts (their dedupe keys, see cardNotifications) and links to its pages; $1 is the card id as text. */
const NOTIFICATIONS_WHERE = `(dedupe_key LIKE 'credit-card:' || $1::text || ':%'
     OR dedupe_key LIKE 'credit-card-utilization:' || $1::text || ':%'
     OR dedupe_key IN (SELECT 'installment-paid:' || l.id FROM credit_card_installments l JOIN credit_card_installment_plans p ON p.id = l.plan_id WHERE p.card_id::text = $1::text)
     OR action_url = '/credit-cards/' || $1::text
     OR action_url IN (SELECT '/credit-cards/installments/' || p.id FROM credit_card_installment_plans p WHERE p.card_id::text = $1::text))`;

const PENDING_AI_WHERE = `status = 'pending' AND tool IN ('record_card_purchase', 'record_card_repayment') AND payload->>'cardId' = $1::text`;

/** What deleting the card would remove, unlink and be blocked by — read only. */
export async function purgeScope(q: Queryable, cardId: number): Promise<CardPurgeScope> {
  const card = await cardRow(q, cardId);
  const { rows } = await q.query<Record<string, number>>(
    `WITH lines AS (SELECT l.* FROM credit_card_installments l JOIN credit_card_installment_plans p ON p.id = l.plan_id WHERE p.card_id = $1),
          card_expenses AS (SELECT id, fee_for_expense_id, transfer_id FROM expense_transactions WHERE wallet_id = $2),
          card_incomes AS (SELECT id FROM income_transactions WHERE wallet_id = $2)
     SELECT
       (SELECT count(*)::int FROM card_expenses) AS purchases,
       (SELECT count(*)::int FROM card_incomes) AS incomes,
       (SELECT count(*)::int FROM credit_card_statements WHERE card_id = $1) AS statements,
       (SELECT count(*)::int FROM credit_card_charges WHERE card_id = $1) AS charges,
       (SELECT count(*)::int FROM credit_card_statement_credits c JOIN credit_card_statements s ON s.id = c.statement_id WHERE s.card_id = $1) AS statement_credits,
       (SELECT count(*)::int FROM credit_card_installment_plans WHERE card_id = $1) AS plans,
       (SELECT count(*)::int FROM lines WHERE status <> 'replaced') AS installments,
       (SELECT count(*)::int FROM lines l WHERE l.status = 'scheduled' AND NOT EXISTS (SELECT 1 FROM credit_card_installment_payments x WHERE x.line_id = l.id AND x.reversed_at IS NULL)) AS unpaid_installments,
       (SELECT count(*)::int FROM credit_card_installment_payments x JOIN lines l ON l.id = x.line_id) AS installment_payments,
       (SELECT count(*)::int FROM credit_card_repayment_reversals WHERE card_id = $1) AS reversed_payments,
       (SELECT count(*)::int FROM recurring_transactions WHERE wallet_id = $2 OR to_wallet_id = $2) AS recurring,
       (SELECT count(*)::int FROM associations WHERE default_wallet_id = $2) + (SELECT count(*)::int FROM debts WHERE repayment_wallet_id = $2 AND wallet_id IS DISTINCT FROM $2) AS preferred_wallet,
       (SELECT count(*)::int FROM zakat_payments WHERE expense_transaction_id IN (SELECT id FROM card_expenses)) AS zakat_payments,
       (SELECT count(*)::int FROM wallet_transfers WHERE from_wallet_id = $2 OR to_wallet_id = $2) AS transfers,
       (SELECT count(*)::int FROM card_expenses e
         WHERE e.transfer_id IS NOT NULL
            OR EXISTS (SELECT 1 FROM association_payments a WHERE a.expense_transaction_id = e.id)
            OR EXISTS (SELECT 1 FROM debt_repayments d WHERE d.cost_expense_id = e.id)
            OR EXISTS (SELECT 1 FROM salary_deduction_payments s WHERE s.expense_transaction_id = e.id)
            OR EXISTS (SELECT 1 FROM expense_transactions f WHERE f.fee_for_expense_id = e.id AND f.wallet_id <> $2)
            OR EXISTS (SELECT 1 FROM expense_transactions f WHERE f.id = e.fee_for_expense_id AND f.wallet_id <> $2)) AS linked_expenses,
       (SELECT count(*)::int FROM card_incomes i
         WHERE EXISTS (SELECT 1 FROM salary_receipts r WHERE r.income_transaction_id = i.id)
            OR EXISTS (SELECT 1 FROM freelance_receipts r WHERE r.income_transaction_id = i.id)
            OR EXISTS (SELECT 1 FROM certificate_returns r WHERE r.income_transaction_id = i.id)
            OR EXISTS (SELECT 1 FROM bank_certificates b WHERE b.maturity_income_transaction_id = i.id)) AS linked_incomes,
       (SELECT count(*)::int FROM debts WHERE wallet_id = $2) + (SELECT count(*)::int FROM debt_repayments WHERE wallet_id = $2)
         + (SELECT count(*)::int FROM loans WHERE wallet_id = $2) + (SELECT count(*)::int FROM loan_repayments WHERE wallet_id = $2) AS debts_and_loans,
       (SELECT count(*)::int FROM association_payments WHERE wallet_id = $2) + (SELECT count(*)::int FROM association_payouts WHERE wallet_id = $2) AS associations,
       (SELECT count(*)::int FROM gold_transactions WHERE wallet_id = $2) + (SELECT count(*)::int FROM investment_transactions WHERE wallet_id = $2)
         + (SELECT count(*)::int FROM investment_cloud_transactions WHERE wallet_id = $2) AS metals_and_investments,
       (SELECT count(*)::int FROM bank_certificates WHERE $2 IN (wallet_id, redemption_wallet_id, maturity_wallet_id, return_wallet_id))
         + (SELECT count(*)::int FROM certificate_returns WHERE destination_wallet_id = $2) AS certificates,
       (SELECT count(*)::int FROM freelance_receipts WHERE wallet_id = $2) + (SELECT count(*)::int FROM salary_schedules WHERE wallet_id = $2)
         + (SELECT count(*)::int FROM salary_deductions WHERE $2 IN (wallet_id, to_wallet_id)) + (SELECT count(*)::int FROM payday_plan_items WHERE wallet_id = $2) AS freelance_and_salary`,
    [cardId, card.wallet_id],
  );
  const r = rows[0]!;
  const id = String(cardId);
  const notifications = (await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM notifications WHERE ${NOTIFICATIONS_WHERE}`, [id])).rows[0]!.n;
  const pendingAiActions = (await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM ai_actions WHERE ${PENDING_AI_WHERE}`, [id])).rows[0]!.n;
  return {
    cardId,
    walletId: card.wallet_id,
    deletes: {
      purchases: r.purchases!,
      incomes: r.incomes!,
      statements: r.statements!,
      charges: r.charges!,
      statementCredits: r.statement_credits!,
      plans: r.plans!,
      installments: r.installments!,
      unpaidInstallments: r.unpaid_installments!,
      installmentPayments: r.installment_payments!,
      reversedPayments: r.reversed_payments!,
      recurring: r.recurring!,
      notifications,
      pendingAiActions,
    },
    unlinks: { preferredWallet: r.preferred_wallet!, zakatPayments: r.zakat_payments! },
    shared: {
      transfers: r.transfers!,
      linkedExpenses: r.linked_expenses!,
      linkedIncomes: r.linked_incomes!,
      debtsAndLoans: r.debts_and_loans!,
      associations: r.associations!,
      metalsAndInvestments: r.metals_and_investments!,
      certificates: r.certificates!,
      freelanceAndSalary: r.freelance_and_salary!,
    },
  };
}

/** Why the card can't be deleted for good: each kind of shared record, with its count (fixed text, translatable). */
export function purgeBlockers(s: CardPurgeScope): string[] {
  const out: string[] = [];
  const add = (n: number, text: string) => n > 0 && out.push(text.replace('{0}', String(n)));
  add(s.shared.transfers, 'تحويلات بين محفظة البطاقة ومحافظ أخرى (مثل سداد البطاقة من حساب بنكي أو سحب نقدي): {0} — حذفها يغيّر رصيد المحفظة الأخرى، فيجب التراجع عنها أولاً');
  add(s.shared.linkedExpenses, 'مصروفات على البطاقة مرتبطة بسجل آخر (جمعية أو دين أو استقطاع راتب أو رسوم تحويل): {0}');
  add(s.shared.linkedIncomes, 'دخل على محفظة البطاقة مرتبط بسجل آخر (راتب أو فريلانس أو شهادة): {0}');
  add(s.shared.debtsAndLoans, 'ديون أو سلف أو سداداتها مسجلة على محفظة البطاقة: {0}');
  add(s.shared.associations, 'أقساط أو قبض جمعيات مسجلة على محفظة البطاقة: {0}');
  add(s.shared.metalsAndInvestments, 'عمليات ذهب أو فضة أو استثمار مدفوعة من محفظة البطاقة: {0}');
  add(s.shared.certificates, 'شهادات بنكية أو عوائدها مرتبطة بمحفظة البطاقة: {0}');
  add(s.shared.freelanceAndSalary, 'سجلات فريلانس أو راتب أو خطة يوم القبض تستخدم محفظة البطاقة: {0}');
  return out;
}

/**
 * Delete the card for good. In one transaction: the card and its wallet
 * locked, the scope computed again (refused if anything is shared), then
 * unlink, delete, and finally the wallet itself — which fails, rolling
 * everything back, if any record still refers to it. Returns the scope that
 * was removed. A second call finds no card (not found): nothing else happens.
 */
export function purgeCard(db: Database, cardId: number): Promise<CardPurgeScope> {
  return db.transaction(async (tx) => {
    const card = await cardRow(tx, cardId, true);
    await tx.query('SELECT id FROM wallets WHERE id = $1 FOR UPDATE', [card.wallet_id]);
    const scope = await purgeScope(tx, cardId);
    const blockers = purgeBlockers(scope);
    if (blockers.length) throw new FinancialRuleError('LINKED_RECORD', `لا يمكن حذف البطاقة نهائياً: ${blockers.join('؛ ')}`);
    const w = card.wallet_id;
    const id = String(cardId);
    // Only pointed at the card: the pointer goes, the record stays.
    await tx.query('UPDATE associations SET default_wallet_id = NULL WHERE default_wallet_id = $1', [w]);
    await tx.query('UPDATE debts SET repayment_wallet_id = NULL WHERE repayment_wallet_id = $1', [w]);
    // Nothing left to remind about or to record later.
    await tx.query(`DELETE FROM notifications WHERE ${NOTIFICATIONS_WHERE}`, [id]);
    await tx.query(`UPDATE ai_actions SET status = 'cancelled', decided_at = now(), error = 'البطاقة حُذفت نهائياً' WHERE ${PENDING_AI_WHERE}`, [id]);
    await tx.query('DELETE FROM recurring_transactions WHERE wallet_id = $1 OR to_wallet_id = $1', [w]);
    // Plans first (their lines, events and payments go with them) and charges: both refer to the statements.
    await tx.query('DELETE FROM credit_card_installment_plans WHERE card_id = $1', [cardId]);
    await tx.query('DELETE FROM credit_card_charges WHERE card_id = $1', [cardId]);
    // The card: its statements (with their credits) and reversal records go with it.
    await tx.query('DELETE FROM credit_cards WHERE id = $1', [cardId]);
    // Its ledger: what is recorded only on its wallet (a zakat payment's link to one of these is cleared by its key).
    await tx.query('DELETE FROM expense_transactions WHERE wallet_id = $1 AND fee_for_expense_id IS NOT NULL', [w]);
    await tx.query('DELETE FROM expense_transactions WHERE wallet_id = $1', [w]);
    await tx.query('DELETE FROM income_transactions WHERE wallet_id = $1', [w]);
    await tx.query('DELETE FROM wallets WHERE id = $1', [w]);
    return scope;
  });
}
