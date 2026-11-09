/**
 * Success messages after a financial record is saved or deleted, built from
 * the record the server confirmed (its type, amount and currency), in the
 * reader's language and with the app's amount formatter (masked in privacy
 * mode, like every amount on screen). Only called once the request succeeded.
 */
import { t } from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import type { TxKind } from './config';

/** A saved or deleted record: what it moved and in which currency. */
export interface SavedAmount {
  amount: string;
  currency?: string | null;
}

const amountOf = (r: SavedAmount) => formatMoney(r.amount, r.currency ? { currency: r.currency } : {});

/** "تم تسجيل مصروف 350.00 ج.م" / "تم تحديث الدخل بقيمة 5,000.00 ج.م". */
export function txSavedMessage(kind: TxKind, action: 'created' | 'updated', saved: SavedAmount): string {
  const amount = amountOf(saved);
  if (action === 'created') return kind === 'income' ? t('تم تسجيل دخل {0}', [amount]) : t('تم تسجيل مصروف {0}', [amount]);
  return kind === 'income' ? t('تم تحديث الدخل بقيمة {0}', [amount]) : t('تم تحديث المصروف بقيمة {0}', [amount]);
}

/** After a delete: the amount that was removed. */
export function txDeletedMessage(kind: TxKind, deleted: SavedAmount): string {
  const amount = amountOf(deleted);
  return kind === 'income' ? t('تم حذف دخل بقيمة {0}', [amount]) : t('تم حذف مصروف بقيمة {0}', [amount]);
}

/** A transfer: its amount in the source wallet's currency and both wallets. */
export interface SavedTransfer {
  amount: string;
  fromCurrency?: string | null;
  fromWalletName: string;
  toWalletName: string;
}

export function transferSavedMessage(action: 'created' | 'updated', saved: SavedTransfer): string {
  const amount = amountOf({ amount: saved.amount, currency: saved.fromCurrency });
  return action === 'created'
    ? t('تم تحويل {0} من «{1}» إلى «{2}»', [amount, saved.fromWalletName, saved.toWalletName])
    : t('تم تحديث التحويل بقيمة {0}', [amount]);
}

export function transferDeletedMessage(deleted: SavedTransfer): string {
  return t('تم حذف تحويل بقيمة {0} وإرجاع الأرصدة', [amountOf({ amount: deleted.amount, currency: deleted.fromCurrency })]);
}
