/**
 * Reference guards. Every financial mutation validates the entities it points
 * at inside the same transaction, so missing, inactive or archived references
 * are rejected with a clear Arabic message instead of a raw FK error.
 */
import {
  type ExpenseCategory,
  FinancialRuleError,
  type IncomeSource,
  type IsoDate,
  type MasterStatus,
  type Wallet,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import { getCategory, getIncomeSource, getWallet } from '../repositories/reference.repo';
import { assertCardWalletOpen } from './credit-card-guards';

/** Only active master data may be used in new financial records. */
export function assertUsable(status: MasterStatus, what: string, details: Record<string, unknown>): void {
  if (status === 'archived') {
    throw new FinancialRuleError('ARCHIVED_REFERENCE', `${what} مؤرشف ولا يمكن استخدامه في عمليات جديدة`, details);
  }
  if (status === 'inactive') {
    throw new FinancialRuleError('INACTIVE_REFERENCE', `${what} موقوف ولا يمكن استخدامه في عمليات جديدة`, details);
  }
}

export async function requireWallet(
  q: Queryable,
  walletId: number,
  operationDate?: IsoDate,
  label = 'المحفظة',
  /** Money coming in (a payment to a card): a deleted card that still owes accepts it. */
  { incoming = false }: { incoming?: boolean } = {},
): Promise<Wallet> {
  const wallet = await getWallet(q, walletId);
  if (!wallet) throw new FinancialRuleError('INVALID_REFERENCE', `${label} المحددة غير موجودة`, { walletId });
  assertWalletUsable(wallet, operationDate);
  if (wallet.type === 'card' && !incoming) await assertCardWalletOpen(q, walletId);
  return wallet;
}

/** A wallet may take a new operation: active, and the date is not before its opening date. */
export function assertWalletUsable(wallet: Pick<Wallet, 'id' | 'name' | 'status' | 'openingDate'>, operationDate?: IsoDate): void {
  const walletId = wallet.id;
  assertUsable(wallet.status, `حساب "${wallet.name}"`, { walletId });
  if (operationDate && operationDate < wallet.openingDate) {
    throw new FinancialRuleError(
      'INVALID_INPUT',
      `لا يمكن تسجيل عملية على "${wallet.name}" قبل تاريخ رصيدها الافتتاحي (${wallet.openingDate})`,
      { walletId },
    );
  }
}

/**
 * Wallet check for editing an existing transaction. A newly chosen wallet
 * must be active; the wallet the record already had may since have been
 * deactivated or archived — correcting history is still allowed. The date
 * must never precede the wallet's opening date.
 */
export async function requireWalletForEdit(q: Queryable, walletId: number, date: IsoDate, changed: boolean): Promise<Wallet> {
  if (changed) return requireWallet(q, walletId, date);
  const wallet = await getWallet(q, walletId);
  if (!wallet) throw new FinancialRuleError('INVALID_REFERENCE', 'المحفظة المحددة غير موجودة', { walletId });
  if (date < wallet.openingDate) {
    throw new FinancialRuleError(
      'INVALID_INPUT',
      `لا يمكن تسجيل عملية على "${wallet.name}" قبل تاريخ رصيدها الافتتاحي (${wallet.openingDate})`,
      { walletId, field: 'date' },
    );
  }
  return wallet;
}

export async function requireCategory(q: Queryable, categoryId: number): Promise<ExpenseCategory> {
  const category = await getCategory(q, categoryId);
  if (!category) throw new FinancialRuleError('INVALID_REFERENCE', 'التصنيف المحدد غير موجود', { categoryId });
  assertUsable(category.status, `التصنيف "${category.name}"`, { categoryId });
  return category;
}

export async function requireIncomeSource(q: Queryable, incomeSourceId: number): Promise<IncomeSource> {
  const source = await getIncomeSource(q, incomeSourceId);
  if (!source) throw new FinancialRuleError('INVALID_REFERENCE', 'مصدر الدخل المحدد غير موجود', { incomeSourceId });
  assertUsable(source.status, `مصدر الدخل "${source.name}"`, { incomeSourceId });
  return source;
}
