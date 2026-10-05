/**
 * Wallet transfers. A transfer is one row that the wallet_movements view
 * reads as transfer_out from the source and transfer_in to the destination,
 * so both sides change together by construction: the total across wallets
 * is unchanged and nothing is counted as income or expense. Create, edit and
 * delete each run in one database transaction.
 */
import {
  FinancialRuleError,
  type TransferCreate,
  type TransferListItem,
  type TransferListQuery,
  type TransferUpdate,
  resolveDateFilter,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { insertTransfer } from '../repositories/ledger.repo';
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

export function createTransfer(db: Database, input: TransferCreate): Promise<TransferListItem> {
  return db.transaction(async (tx) => {
    if (input.fromWalletId === input.toWalletId) throw SAME_WALLET();
    await requireWallet(tx, input.fromWalletId, input.date, 'المحفظة المحوَّل منها');
    await requireWallet(tx, input.toWalletId, input.date, 'المحفظة المحوَّل إليها');
    const created = await insertTransfer(tx, input);
    return getTransfer(tx, created.id);
  });
}

export function updateTransfer(db: Database, id: number, patch: TransferUpdate): Promise<TransferListItem> {
  return db.transaction(async (tx) => {
    const existing = await repo.getTransfer(tx, id, true);
    if (!existing) throw new NotFoundError('التحويل غير موجود');
    const from = patch.fromWalletId ?? existing.fromWalletId;
    const to = patch.toWalletId ?? existing.toWalletId;
    const date = patch.date ?? existing.date;
    if (from === to) throw SAME_WALLET();
    await requireWalletForEdit(tx, from, date, from !== existing.fromWalletId);
    await requireWalletForEdit(tx, to, date, to !== existing.toWalletId);
    await repo.updateTransfer(tx, id, patch);
    return getTransfer(tx, id);
  });
}

export function deleteTransfer(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    if (!(await repo.getTransfer(tx, id, true))) throw new NotFoundError('التحويل غير موجود');
    await repo.deleteTransfer(tx, id);
  });
}
