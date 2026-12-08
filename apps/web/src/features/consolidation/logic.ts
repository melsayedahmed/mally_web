/**
 * Merging a wallet into an account (P1·S9), the web side: what the steps offer, worked out from the server's lists.
 * The server works out the preview and checks every rule again on confirmation; these only keep the screens from
 * offering what it would refuse and turn the user's balance choice into the two amounts it expects.
 */
import { CONSOLIDATION_SETTING_LABELS, type ConsolidationSettingItem, Money, type MoneyInput, type WalletConsolidation, t } from '@pfm/shared';

export interface MergeWallet {
  id: number;
  name: string;
  status: string;
  currency: string;
  isCreditCard?: boolean;
  balance: { balance: string };
}

export const MERGE_STEPS = ['source', 'target', 'preview', 'balance', 'confirm'] as const;
export type MergeStep = (typeof MERGE_STEPS)[number];
export const MERGE_STEP_LABELS: Readonly<Record<MergeStep, string>> = {
  source: t('المحفظة القديمة'),
  target: t('الحساب الأساسي'),
  preview: t('المعاينة'),
  balance: t('معالجة الرصيد'),
  confirm: t('التأكيد'),
};

/** A wallet that can be merged into another: not a credit card (a liability of its own), not archived. */
export const canMergeFrom = (w: Pick<MergeWallet, 'status' | 'isCreditCard'> | undefined): boolean => !!w && !w.isCreditCard && w.status !== 'archived';

/** Where it can be merged: an active account in the same currency, never a credit card or itself. */
export function mergeTargets<W extends MergeWallet>(wallets: readonly W[] | undefined, source: MergeWallet | undefined): W[] {
  if (!source) return [];
  return (wallets ?? []).filter((w) => w.id !== source.id && w.status === 'active' && !w.isCreditCard && w.currency === source.currency);
}

/** The user's answer about the old wallet's balance. */
export type TreatmentMode = 'transfer' | 'adjustment' | 'split';
export const TREATMENT_LABELS: Readonly<Record<TreatmentMode, { title: string; hint: string }>> = {
  transfer: { title: t('فلوس حقيقية مش متسجلة في الحساب الأساسي'), hint: t('تحويل عادي بكل الرصيد للحساب الأساسي — صافي الأصول لا يتغير') },
  adjustment: { title: t('نفس الفلوس متسجلة مرتين'), hint: t('تسوية دمج تصحح التكرار — صافي الأصول ينقص بقيمة الرصيد، والدخل والمصروف لا يتغيران') },
  split: { title: t('جزء حقيقي وجزء مكرر'), hint: t('حدد مبلغ التحويل، والباقي تسوية') },
};

/** The two amounts the server expects; null when a split's transfer is not a valid part of the balance. */
export function treatmentAmounts(mode: TreatmentMode, balance: MoneyInput, splitTransfer: string): { transferAmount: string; adjustmentAmount: string } | null {
  const b = Money.of(balance);
  if (b.isZero() || mode === 'transfer') return { transferAmount: b.isNegative() ? '0.00' : b.toString(), adjustmentAmount: '0.00' };
  if (mode === 'adjustment') return { transferAmount: '0.00', adjustmentAmount: b.toString() };
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(splitTransfer.trim())) return null;
  const part = Money.of(splitTransfer.trim());
  if (part.isNegative() || part.compare(b) > 0) return null;
  return { transferAmount: part.toString(), adjustmentAmount: b.minus(part).toString() };
}

/** The live merge an old wallet was merged by (it comes back only by undoing it). */
export const mergedInto = (list: readonly WalletConsolidation[] | undefined, walletId: number): WalletConsolidation | undefined =>
  (list ?? []).find((c) => c.sourceWalletId === walletId && !c.undoneAt);

/** The wallets merged into an account and still merged, newest first. */
export const mergedHere = (list: readonly WalletConsolidation[] | undefined, walletId: number): WalletConsolidation[] =>
  (list ?? []).filter((c) => c.targetWalletId === walletId && !c.undoneAt);

/** "Recurring record: Netflix" (a salary schedule has no name of its own). */
export const settingLine = (s: ConsolidationSettingItem): string => (s.name ? `${t(CONSOLIDATION_SETTING_LABELS[s.key])}: ${s.name}` : t(CONSOLIDATION_SETTING_LABELS[s.key]));

/** What undo will do, said before it happens. */
export function undoMessage(c: Pick<WalletConsolidation, 'sourceWalletName' | 'targetWalletName' | 'transferAmount' | 'adjustmentAmount' | 'instrumentName'>): string {
  return t('هترجع «{0}» زي ما كانت، والتحويل أو التسوية اللي عملهم الدمج هيتشالوا، والإعدادات اللي لسه على «{1}» هترجع لها، ووسيلة الدفع «{2}» هتتأرشف. العمليات اللي اتسجلت بالوسيلة بعد الدمج هتفضل على «{1}».', [
    c.sourceWalletName,
    c.targetWalletName,
    c.instrumentName,
  ]);
}
