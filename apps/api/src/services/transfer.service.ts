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
 */
import {
  FinancialRuleError,
  Money,
  TRANSFER_FEES_CATEGORY_NAME,
  type TransferCreate,
  type TransferFeePayer,
  type TransferFeeRule,
  type TransferListItem,
  type TransferListQuery,
  type TransferUpdate,
  type Wallet,
  quoteTransferFee,
  resolveDateFilter,
  walletTransferFeeRule,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { assertNotOnClosedStatement } from './credit-card-guards';
import { NotFoundError } from '../lib/errors';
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
 * user already has with that name, else a new system category.
 */
async function transferFeesCategory(q: Queryable): Promise<number> {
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

function feeFor(source: Wallet, amount: string): AppliedFee {
  const rule = walletTransferFeeRule(source);
  const quote = quoteTransferFee(rule, amount);
  return Money.of(quote.fee).isPositive() ? { amount: quote.fee, payer: quote.payer, rule } : { amount: '0.00', payer: null, rule: null };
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

export function createTransfer(db: Database, input: TransferCreate): Promise<TransferListItem> {
  return db.transaction(async (tx) => {
    if (input.fromWalletId === input.toWalletId) throw SAME_WALLET();
    // A retry of a request already recorded returns that transfer as it is.
    if (input.requestId) {
      const existing = await repo.findByRequestId(tx, input.requestId);
      if (existing) return getTransfer(tx, existing);
    }
    const from = await requireWallet(tx, input.fromWalletId, input.date, 'المحفظة المحوَّل منها');
    const to = await requireWallet(tx, input.toWalletId, input.date, 'المحفظة المحوَّل إليها');
    const fee = feeFor(from, input.amount);
    const { id, created } = await repo.insertTransferOnce(tx, {
      date: input.date,
      amount: input.amount,
      fromWalletId: input.fromWalletId,
      toWalletId: input.toWalletId,
      notes: input.notes,
      feeAmount: fee.amount,
      feePayer: fee.payer,
      feeRule: fee.rule,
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

    const refigure = fromId !== existing.fromWalletId || !Money.of(amount).eq(existing.amount);
    const fee: AppliedFee = refigure ? feeFor(from, amount) : { amount: existing.feeAmount, payer: existing.feePayer, rule: existing.feeRule };
    if (fee.payer === 'destination' && Money.of(fee.amount).compare(amount) >= 0) {
      throw new FinancialRuleError('INVALID_INPUT', 'الرسوم المسجلة لا تقل عن مبلغ التحويل', { field: 'amount' });
    }
    await repo.updateTransfer(tx, id, {
      ...patch,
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
