/**
 * Expense management. An expense decreases the wallet balance and counts
 * toward monthly/annual spending, category actuals, budget usage, daily
 * spending, the dashboard and reports — all derived at read time, so every
 * create / edit / delete is reflected immediately.
 *
 * Fees ("تطبيق رسوم العملية"): an expense paid from a wallet that has a fee
 * rule (the wallet's transfer-fee settings) carries that fee when asked for
 * (applyFee). The server works it out with engine/transfer-fee.ts — never
 * from a client figure — and records it on the expense (applied, amount,
 * rule) plus one linked expense under "رسوم التحويل" on the same wallet, in
 * the same transaction: the wallet loses amount + fee, and spending counts
 * the expense and the fee once each. Skipping the fee leaves the wallet's
 * settings alone. A retried create with the same requestId returns the first
 * expense. Editing the amount, the wallet or the choice works the fee out
 * again with the wallet's current rule; other edits keep the recorded fee.
 * Association installments use the same rule and fee row (associations.service);
 * other expenses created elsewhere (imports, recurring, cards, salary) never ask for a fee.
 *
 * Another currency («الشراء كان بعملة تانية», 0142): an expense paid in another currency than its wallet's ($20
 * on an EGP card) keeps what was paid, its currency and the bank's rate; its amount — what the wallet loses and
 * every figure counts — is their conversion into the wallet's currency, worked out here (never a client figure).
 */
import {
  type ExpenseCreate,
  type ExpenseListItem,
  Money,
  type TransferFeeRule,
  type Wallet,
  quoteTransferFee,
  paymentFeeRule,
  type PaymentInstrument,
  type ExpenseListQuery,
  type ExpenseSummary,
  type ExpenseUpdate,
  FinancialRuleError,
  type ForeignPayment,
  convertAmount,
  type Period,
  buildExpenseSummary,
  periodRange,
  resolveDateFilter,
  yearRange,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { readMemo } from '../lib/read-memo';
import { getSubcategory, hasSubcategories } from '../repositories/reference.repo';
import * as repo from '../repositories/transactions.repo';
import { assertCardAcceptsSpending, assertNotOnClosedStatement } from './credit-card-guards';
import { requireCategory, requireWallet, requireWalletForEdit } from './guards';
import { type ReportView, currencyOnly, isAccountView } from './currency.service';
import { checkEditedInstrument, instrumentOrNull, requireInstrumentFor } from './instruments.service';
import { assertNotLifeEventMoney } from './life-event-links';
import { assertExpenseKeepsRefunds } from './refund.service';
import { transferFeesCategory } from './transfer.service';

interface StoredForeign {
  amount: string;
  currency: string;
  rate: string;
}

/** A payment in another currency, in the wallet's: what is stored and the expense's amount. */
export function foreignPayment(walletCurrency: string, f: ForeignPayment): { stored: StoredForeign; amount: string } {
  const currency = walletCurrency.trim();
  if (f.currency === currency) {
    throw new FinancialRuleError('CURRENCY_MISMATCH', 'هذه عملة المحفظة نفسها — اكتب المبلغ مباشرة', { field: 'foreign.currency' });
  }
  const amount = convertAmount(f.amount, f.currency, currency, f.rate);
  if (!amount.isPositive()) throw new FinancialRuleError('INVALID_INPUT', 'المبلغ بعد التحويل أقل من أن يُسجّل', { field: 'foreign.amount' });
  return { stored: { amount: f.amount, currency: f.currency, rate: f.rate }, amount: amount.toString() };
}

function assertEditable(row: ExpenseListItem): void {
  if (row.linkedTo === 'association') {
    throw new FinancialRuleError('LINKED_RECORD', 'هذا المصروف ناتج عن قسط جمعية ويُدار من شاشة الجمعيات');
  }
  if (row.linkedTo === 'transfer') {
    throw new FinancialRuleError('LINKED_RECORD', 'هذا المصروف رسوم تحويل ويُدار من شاشة التحويلات (يتغير أو يُحذف مع التحويل)');
  }
  if (row.linkedTo === 'expense_fee') {
    throw new FinancialRuleError('LINKED_RECORD', 'هذه رسوم عملية على مصروف وتُدار مع المصروف الأصلي (تتغير أو تُحذف معه)');
  }
  if (row.linkedTo === 'debt') {
    throw new FinancialRuleError('LINKED_RECORD', 'هذا المصروف فوائد ورسوم دفعة قرض بالتقسيط ويُدار من صفحة الديون (يتغير أو يُحذف مع الدفعة)');
  }
  if (row.linkedTo === 'asset') {
    throw new FinancialRuleError('LINKED_RECORD', 'هذا المصروف صيانة أو رسوم سداد على أصل ويُدار من صفحة الأصل (يُلغى مع السداد)');
  }
  if (row.linkedTo === 'installment_plan') {
    throw new FinancialRuleError('LINKED_RECORD', 'هذا المصروف جزء من خطة تقسيط على بطاقة ائتمان ويُدار من صفحة الخطة (تعديل أو إعادة جدولة أو إلغاء)');
  }
}

export interface ExpenseFee {
  amount: string;
  rule: TransferFeeRule | null;
}

export const NO_FEE: ExpenseFee = { amount: '0.00', rule: null };

/**
 * The fee on an expense of `amount` — paid by its wallet itself — or none when skipped or not set: the payment
 * method's own rule when it has one turned on (InstaPay's fee), otherwise the wallet's (paymentFeeRule).
 */
export function expenseFeeFor(wallet: Wallet, amount: string, apply: boolean, instrument?: PaymentInstrument | null): ExpenseFee {
  if (!apply) return NO_FEE;
  const rule: TransferFeeRule = { ...paymentFeeRule(wallet, instrument), payer: 'source' };
  const quote = quoteTransferFee(rule, amount);
  return Money.of(quote.fee).isPositive() ? { amount: quote.fee, rule } : NO_FEE;
}

/** Keep the fee row equal to the expense's recorded fee (same wallet and date). */
export async function syncFee(q: Queryable, id: number, e: { walletId: number; date: string; label: string }, fee: ExpenseFee): Promise<void> {
  if (!Money.of(fee.amount).isPositive()) return repo.syncExpenseFeeRow(q, id, null);
  await repo.syncExpenseFeeRow(q, id, {
    amount: fee.amount,
    walletId: e.walletId,
    date: e.date,
    categoryId: await transferFeesCategory(q),
    description: `رسوم عملية — ${e.label}`,
  });
}

/** An expense (or its fee) billed on a closed card statement is history. */
async function assertNotBilled(q: Queryable, row: ExpenseListItem): Promise<void> {
  await assertNotOnClosedStatement(q, 'expense', row.id);
  if (row.feeExpenseId) await assertNotOnClosedStatement(q, 'expense', row.feeExpenseId);
}

export function listExpenses(q: Queryable, query: ExpenseListQuery) {
  return repo.listExpenses(q, {
    bounds: resolveDateFilter(query),
    walletId: query.walletId,
    currency: query.currency,
    refId: query.categoryId,
    subcategoryId: query.subcategoryId,
    instrumentId: query.instrumentId,
    search: query.search,
    tagIds: query.tagIds,
    sortBy: query.sortBy,
    sortDir: query.sortDir,
    page: query.page,
    pageSize: query.pageSize,
  });
}

export async function getExpense(q: Queryable, id: number): Promise<ExpenseListItem> {
  const row = await repo.getExpense(q, id);
  if (!row) throw new NotFoundError('المصروف غير موجود');
  return row;
}

/**
 * `cardRulesChecked`: only the card services pass it — they record a card's own purchases, plans and
 * their costs after applying the card's pause and limit rules themselves. Every other caller (the
 * expenses screen, recurring, quick entry, import, AI, life events, salary) gets them here.
 */
export function createExpense(db: Database, input: ExpenseCreate, { cardRulesChecked = false }: { cardRulesChecked?: boolean } = {}): Promise<ExpenseListItem> {
  return db.transaction(async (tx) => {
    // A retry of a request already recorded returns that expense as it is.
    if (input.requestId) {
      const existing = await repo.findExpenseByRequestId(tx, input.requestId);
      if (existing) return getExpense(tx, existing);
    }
    // Any wallet: the expense is in the wallet's currency (a card's purchase in the card's).
    const wallet = await requireWallet(tx, input.walletId, input.date, undefined, { currency: 'any' });
    const category = await requireCategory(tx, input.categoryId);
    const subcategoryId = await checkSubcategory(tx, input.subcategoryId ?? null, input.categoryId);
    // The instrument says how it was paid; the wallet loses the same amount with or without it.
    const instrument = input.instrumentId ? await requireInstrumentFor(tx, input.instrumentId, wallet) : null;
    // Paid in another currency: the amount is its conversion into the wallet's.
    const foreign = input.foreign ? foreignPayment(wallet.currency, input.foreign) : null;
    const amount = foreign?.amount ?? input.amount;
    const applyFee = input.applyFee ?? false;
    const fee = expenseFeeFor(wallet, amount, applyFee, instrument);
    if (wallet.isCreditCard && !cardRulesChecked) await assertCardAcceptsSpending(tx, wallet.id, Money.of(amount).plus(fee.amount).toString());
    const { id, created } = await repo.insertExpenseOnce(tx, {
      date: input.date,
      amount,
      walletId: input.walletId,
      categoryId: input.categoryId,
      subcategoryId,
      description: input.description ?? null,
      notes: input.notes ?? null,
      applyFee,
      feeAmount: fee.amount,
      feeRule: fee.rule,
      requestId: input.requestId ?? null,
      instrumentId: input.instrumentId ?? null,
      foreign: foreign?.stored ?? null,
    });
    if (created) await syncFee(tx, id, { walletId: input.walletId, date: input.date, label: input.description || category.name }, fee);
    return getExpense(tx, id);
  });
}

/** A subcategory must be one of the expense's category (null: the category alone). */
async function checkSubcategory(q: Queryable, subcategoryId: number | null, categoryId: number): Promise<number | null> {
  if (subcategoryId === null) return null;
  const sub = await getSubcategory(q, subcategoryId);
  if (!sub) throw new FinancialRuleError('INVALID_REFERENCE', 'التصنيف الفرعي غير موجود', { field: 'subcategoryId' });
  if (sub.categoryId !== categoryId) throw new FinancialRuleError('INVALID_REFERENCE', 'التصنيف الفرعي ليس من هذا التصنيف', { field: 'subcategoryId' });
  return sub.id;
}

export function updateExpense(db: Database, id: number, edit: ExpenseUpdate): Promise<ExpenseListItem> {
  return db.transaction(async (tx) => {
    const existing = await repo.getExpense(tx, id, true);
    if (!existing) throw new NotFoundError('المصروف غير موجود');
    assertEditable(existing);
    await assertNotBilled(tx, existing);

    // Another currency: given, the amount is worked out from it (in the expense's currency, which an edit never
    // changes); null, dropped; omitted, kept — unless a new amount is typed, in the wallet's currency.
    const { foreign: foreignEdit, ...patch } = edit;
    let foreign: StoredForeign | null | undefined;
    if (foreignEdit) {
      const f = foreignPayment(existing.currency, foreignEdit);
      foreign = f.stored;
      patch.amount = f.amount;
    } else if (existing.originalAmount && (foreignEdit === null || (patch.amount !== undefined && !Money.of(patch.amount).eq(existing.amount)))) {
      foreign = null;
    }

    const walletId = patch.walletId ?? existing.walletId;
    const date = patch.date ?? existing.date;
    const amount = patch.amount ?? existing.amount;
    // Its refunds (P1·S10): never more than the expense, never before it, never onto a credit card.
    await assertExpenseKeepsRefunds(tx, existing, {
      amount: patch.amount,
      date: patch.date,
      walletId: patch.walletId !== undefined && patch.walletId !== existing.walletId ? patch.walletId : undefined,
    });
    await assertNotLifeEventMoney(
      tx,
      'expense',
      id,
      !Money.of(amount).eq(existing.amount) || date !== existing.date || walletId !== existing.walletId || (patch.applyFee !== undefined && patch.applyFee !== existing.applyFee),
    );
    // Another wallet must be in the expense's currency: its amount never changes currency.
    const wallet = await requireWalletForEdit(tx, walletId, date, walletId !== existing.walletId, existing.currency);
    const categoryChanged = patch.categoryId !== undefined && patch.categoryId !== existing.categoryId;
    if (categoryChanged) await requireCategory(tx, patch.categoryId!);
    // A new category drops the old subcategory unless one of the new category is given.
    const subcategoryId =
      patch.subcategoryId !== undefined ? await checkSubcategory(tx, patch.subcategoryId, patch.categoryId ?? existing.categoryId) : categoryChanged && (await hasSubcategories(tx)) ? null : undefined;
    const instrumentId = await checkEditedInstrument(tx, { patch: patch.instrumentId, existing: existing.instrumentId, wallet, walletChanged: walletId !== existing.walletId });

    const applyFee = patch.applyFee ?? existing.applyFee;
    // Another payment method may carry its own fee: the fee is worked out again with it.
    const refigure = walletId !== existing.walletId || !Money.of(amount).eq(existing.amount) || applyFee !== existing.applyFee || instrumentId !== existing.instrumentId;
    const fee: ExpenseFee = refigure ? expenseFeeFor(wallet, amount, applyFee, await instrumentOrNull(tx, instrumentId)) : { amount: existing.feeAmount, rule: existing.feeRule };
    // More money out of a card (a larger amount, or moved onto a card): the card's pause and limit rules.
    if (refigure && wallet.isCreditCard) {
      const released = walletId === existing.walletId ? Money.of(existing.amount).plus(existing.feeAmount ?? '0').toString() : '0';
      await assertCardAcceptsSpending(tx, wallet.id, Money.of(amount).plus(fee.amount).toString(), released);
    }
    await repo.updateExpense(
      tx,
      id,
      {
        ...patch,
        subcategoryId,
        applyFee,
        ...(refigure ? { feeAmount: fee.amount, feeRule: fee.rule === null ? null : JSON.stringify(fee.rule) } : {}),
      },
      foreign,
    );
    const updated = await getExpense(tx, id);
    await syncFee(tx, id, { walletId, date, label: updated.description || updated.categoryName }, fee);
    return getExpense(tx, id);
  });
}

/**
 * `closedStatementsCredited`: only the card service passes it, after recording a credit on every closed
 * statement that billed this expense (the statements stay as printed; credit_card_statement_credits).
 */
export function deleteExpense(db: Database, id: number, opts: { closedStatementsCredited?: boolean } = {}): Promise<void> {
  return db.transaction(async (tx) => {
    const existing = await repo.getExpense(tx, id, true);
    if (!existing) throw new NotFoundError('المصروف غير موجود');
    assertEditable(existing);
    if (!opts.closedStatementsCredited) await assertNotBilled(tx, existing);
    // Its refunds are removed first (P1·S10), never silently with it.
    await assertExpenseKeepsRefunds(tx, existing, { delete: true });
    // Its fee row goes with it (fee_for_expense_id cascades).
    await repo.deleteExpense(tx, id);
  });
}

/**
 * The month's expenses in a report view (default: the account's currency on
 * its own). Budgets are amounts in the account's currency, so they are
 * evaluated in its own view only.
 */
export async function getExpenseSummary(q: Queryable, period: Period, view?: ReportView): Promise<ExpenseSummary> {
  return readMemo(`expenseSummary:${JSON.stringify([period, view ?? null])}`, () => readExpenseSummary(q, period, view));
}

async function readExpenseSummary(q: Queryable, period: Period, view?: ReportView): Promise<ExpenseSummary> {
  const v = view ?? (await currencyOnly(q));
  const range = periodRange(period);
  const [cats, subs, wallets, daily, annualTotal, expenses] = await Promise.all([
    repo.categoryTotalsForPeriod(q, range, period, v),
    repo.subcategoryTotalsForPeriod(q, range, v),
    repo.walletTotalsInRange(q, 'expense_transactions', range, v),
    repo.dailyInRange(q, 'expense_transactions', range, v),
    repo.sumInRange(q, 'expense_transactions', yearRange(period.year), v),
    repo.expensesForRanking(q, range, v),
  ]);
  const categories = cats.map((c) => ({ ...c, subcategories: subs.filter((x) => x.categoryId === c.id).map((x) => ({ id: x.id, name: x.name, amount: x.amount, count: x.count })) }));
  const budgeted = isAccountView(v) ? categories : categories.map((c) => ({ ...c, monthlyBudget: null, periodBudget: null }));
  return buildExpenseSummary({ period, categories: budgeted, wallets, daily, annualTotal, expenses });
}
