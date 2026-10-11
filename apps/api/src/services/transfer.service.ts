/**
 * Wallet transfers. A transfer is one row that the wallet_movements view
 * reads as transfer_out from the source and transfer_in to the destination,
 * so both sides change together by construction: the total across wallets
 * is unchanged and nothing is counted as income or expense. Create, edit and
 * delete each run in one database transaction.
 *
 * Transfer fees: when the source wallet has fees enabled, the fee is worked
 * out by engine/transfer-fee.ts and recorded with the transfer (amount, payer
 * and the rule used) plus one linked expense under "رسوم التحويل" on the
 * paying wallet — in the same transaction. The source pays amount + fee, or
 * (when configured) the destination receives amount − fee. A retried create
 * with the same requestId returns the first transfer and charges nothing
 * again. Editing the amount or the source wallet works the fee out again with
 * the source wallet's current settings; other edits keep the recorded fee.
 *
 * applyFee ("تطبيق رسوم التحويل", default true): false makes this one
 * transfer without the fee — zero fee, no fee expense — and never touches the
 * wallet's settings. The fee is always worked out here, never taken from the
 * client. When the source pays a fee it must cover everything that leaves
 * it (amount + fee); a card's ledger draws on its credit line instead.
 * Transfers without a fee keep the long-standing rule: a wallet may go
 * below zero (history entered out of order).
 */
import {
  FinancialRuleError,
  Money,
  TRANSFER_FEES_CATEGORY_NAME,
  type TransferFeeQuote,
  type TransferCreate,
  type TransferFeePayer,
  type TransferFeeRule,
  type TransferListItem,
  type TransferListQuery,
  type TransferUpdate,
  type Wallet,
  type WalletMovementTotals,
  computeWalletBalance,
  formatMoney,
  quoteTransferFee,
  resolveDateFilter,
  walletTransferFeeRule,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { assertNotOnClosedStatement } from './credit-card-guards';
import { NotFoundError } from '../lib/errors';
import { movementTotals } from '../repositories/ledger.repo';
import { findNameConflict, getSystemCategory } from '../repositories/reference.repo';
import * as repo from '../repositories/transfers.repo';
import { requireWallet, requireWalletForEdit } from './guards';

const SAME_WALLET = () =>
  new FinancialRuleError('SAME_WALLET_TRANSFER', 'لا يمكن التحويل إلى نفس المحفظة', { field: 'toWalletId' });

export function listTransfers(q: Queryable, query: TransferListQuery) {
  return repo.listTransfers(q, {
    bounds: resolveDateFilter(query),
    walletId: query.walletId,
    search: query.search,
    sortBy: query.sortBy,
    sortDir: query.sortDir,
    page: query.page,
    pageSize: query.pageSize,
  });
}

export async function getTransfer(q: Queryable, id: number): Promise<TransferListItem> {
  const row = await repo.getTransfer(q, id);
  if (!row) throw new NotFoundError('التحويل غير موجود');
  return row;
}

/**
 * The "رسوم التحويل" expense category: the system one, else a category the
 * user already has with that name, else a new system category. Fees on
 * expenses are booked under it too.
 */
export async function transferFeesCategory(q: Queryable): Promise<number> {
  const system = await getSystemCategory(q, TRANSFER_FEES_CATEGORY_NAME);
  if (system) return system.id;
  const existing = await findNameConflict(q, 'expense_categories', TRANSFER_FEES_CATEGORY_NAME, { includeArchived: false });
  if (existing) return existing.id;
  await q.query(
    `INSERT INTO expense_categories (name, kind, color, is_system, sort_order) VALUES ($1, 'other', '#64748b', true, 900) ON CONFLICT DO NOTHING`,
    [TRANSFER_FEES_CATEGORY_NAME],
  );
  return (await getSystemCategory(q, TRANSFER_FEES_CATEGORY_NAME))!.id;
}

interface AppliedFee {
  amount: string;
  payer: TransferFeePayer | null;
  rule: TransferFeeRule | null;
}

function feeFor(source: Wallet, amount: string, apply: boolean): AppliedFee {
  const rule = walletTransferFeeRule(source);
  const quote: TransferFeeQuote = quoteTransferFee(rule, amount, apply);
  return Money.of(quote.fee).isPositive() ? { amount: quote.fee, payer: quote.payer, rule } : { amount: '0.00', payer: null, rule: null };
}

/** What leaves the source wallet: the amount, plus the fee when the source pays it. */
function sourceDebit(amount: string, fee: AppliedFee): Money {
  return fee.payer === 'source' ? Money.of(amount).plus(fee.amount) : Money.of(amount);
}

/**
 * A source paying a fee must hold everything that leaves it (amount + fee).
 * `released` is what the transfer being edited already takes out of this
 * wallet (it comes back before the new figures apply). A card's ledger
 * spends its credit line.
 */
async function assertCovers(q: Queryable, from: Wallet, debit: Money, released: Money = Money.zero()): Promise<void> {
  if (from.type === 'card') return;
  const totals: WalletMovementTotals = {};
  for (const t of await movementTotals(q, { walletId: from.id })) totals[t.kind] = t.total;
  const available = Money.of(computeWalletBalance(from.openingBalance, totals).balance).plus(released);
  if (available.compare(debit) < 0) {
    throw new FinancialRuleError(
      'INSUFFICIENT_FUNDS',
      `رصيد «${from.name}» (${formatMoney(available.toString())}) لا يكفي لخصم ${formatMoney(debit.toString())} (مبلغ التحويل + الرسوم)`,
      { field: 'amount', walletId: from.id, available: available.toString(), required: debit.toString() },
    );
  }
}

/** Keep the linked fee expense equal to the transfer's recorded fee. */
async function syncFee(
  q: Queryable,
  transferId: number,
  t: { date: string; fromWalletId: number; toWalletId: number; fromName: string; toName: string },
  fee: AppliedFee,
): Promise<void> {
  if (!Money.of(fee.amount).isPositive()) return repo.syncFeeExpense(q, transferId, null);
  await repo.syncFeeExpense(q, transferId, {
    amount: fee.amount,
    walletId: fee.payer === 'destination' ? t.toWalletId : t.fromWalletId,
    date: t.date,
    categoryId: await transferFeesCategory(q),
    description: `رسوم تحويل من ${t.fromName} إلى ${t.toName}`,
  });
}

/** `history`: an imported past transfer — recorded as it was, with no funds check (as the bulk import). */
export function createTransfer(db: Database, input: TransferCreate, { history = false }: { history?: boolean } = {}): Promise<TransferListItem> {
  return db.transaction(async (tx) => {
    if (input.fromWalletId === input.toWalletId) throw SAME_WALLET();
    // A retry of a request already recorded returns that transfer as it is.
    if (input.requestId) {
      const existing = await repo.findByRequestId(tx, input.requestId);
      if (existing) return getTransfer(tx, existing);
    }
    const from = await requireWallet(tx, input.fromWalletId, input.date, 'المحفظة المحوَّل منها');
    const to = await requireWallet(tx, input.toWalletId, input.date, 'المحفظة المحوَّل إليها');
    const applyFee = input.applyFee ?? true;
    const fee = feeFor(from, input.amount, applyFee);
    if (!history && fee.payer === 'source') await assertCovers(tx, from, sourceDebit(input.amount, fee));
    const { id, created } = await repo.insertTransferOnce(tx, {
      date: input.date,
      amount: input.amount,
      fromWalletId: input.fromWalletId,
      toWalletId: input.toWalletId,
      notes: input.notes,
      feeAmount: fee.amount,
      feePayer: fee.payer,
      feeRule: fee.rule,
      applyFee,
      requestId: input.requestId ?? null,
    });
    if (created) await syncFee(tx, id, { ...input, fromName: from.name, toName: to.name }, fee);
    return getTransfer(tx, id);
  });
}

/** A transfer out of a card (or its fee) billed on a closed card statement is history. */
async function assertNotBilled(q: Queryable, id: number): Promise<void> {
  await assertNotOnClosedStatement(q, 'transfer_out', id);
  const { rows } = await q.query<{ id: number }>('SELECT id FROM expense_transactions WHERE transfer_id = $1', [id]);
  for (const r of rows) await assertNotOnClosedStatement(q, 'expense', r.id);
}

export function updateTransfer(db: Database, id: number, patch: TransferUpdate): Promise<TransferListItem> {
  return db.transaction(async (tx) => {
    const existing = await repo.getTransfer(tx, id, true);
    if (!existing) throw new NotFoundError('التحويل غير موجود');
    await assertNotBilled(tx, id);
    const fromId = patch.fromWalletId ?? existing.fromWalletId;
    const toId = patch.toWalletId ?? existing.toWalletId;
    const date = patch.date ?? existing.date;
    const amount = patch.amount ?? existing.amount;
    if (fromId === toId) throw SAME_WALLET();
    const from = await requireWalletForEdit(tx, fromId, date, fromId !== existing.fromWalletId);
    const to = await requireWalletForEdit(tx, toId, date, toId !== existing.toWalletId);

    const applyFee = patch.applyFee ?? existing.applyFee;
    const refigure = fromId !== existing.fromWalletId || !Money.of(amount).eq(existing.amount) || applyFee !== existing.applyFee;
    const recorded: AppliedFee = { amount: existing.feeAmount, payer: existing.feePayer, rule: existing.feeRule };
    const fee: AppliedFee = refigure ? feeFor(from, amount, applyFee) : recorded;
    if (fee.payer === 'destination' && Money.of(fee.amount).compare(amount) >= 0) {
      throw new FinancialRuleError('INVALID_INPUT', 'الرسوم المسجلة لا تقل عن مبلغ التحويل', { field: 'amount' });
    }
    // Only a larger take from the source needs the money: correcting an old transfer never does.
    const before = existing.fromWalletId === fromId ? sourceDebit(existing.amount, recorded) : Money.zero();
    const debit = sourceDebit(amount, fee);
    if (fee.payer === 'source' && debit.compare(before) > 0) {
      // The old transfer comes off first: it gave back its take (same source) or its credit (old destination).
      const received = Money.of(existing.amount).minus(existing.feePayer === 'destination' ? existing.feeAmount : '0');
      const released = existing.fromWalletId === fromId ? before : existing.toWalletId === fromId ? received.negated() : Money.zero();
      await assertCovers(tx, from, debit, released);
    }
    await repo.updateTransfer(tx, id, {
      ...patch,
      applyFee,
      ...(refigure ? { feeAmount: fee.amount, feePayer: fee.payer, feeRule: fee.rule === null ? null : JSON.stringify(fee.rule) } : {}),
    });
    await syncFee(tx, id, { date, fromWalletId: fromId, toWalletId: toId, fromName: from.name, toName: to.name }, fee);
    return getTransfer(tx, id);
  });
}

export function deleteTransfer(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    if (!(await repo.getTransfer(tx, id, true))) throw new NotFoundError('التحويل غير موجود');
    await assertNotBilled(tx, id);
    await repo.deleteTransfer(tx, id);
  });
}
