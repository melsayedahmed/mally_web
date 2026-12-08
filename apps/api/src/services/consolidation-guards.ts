/**
 * What a merge of a wallet into an account (P1·S8) protects afterwards: the merged wallet, the transfer the merge
 * made, the wallets and the instrument its record names. Every check reads nothing on a database before migration
 * 0132 (the API tests build such databases), where there can be no merge.
 */
import { FinancialRuleError } from '@pfm/shared';
import type { Queryable } from '../db/client';

/** Tolerant of a database before 0132 (the API tests build such databases): no table, no merge. */
export async function hasConsolidations(q: Queryable): Promise<boolean> {
  const { rows } = await q.query<{ ok: boolean }>(`SELECT to_regclass('wallet_consolidations') IS NOT NULL AS ok`);
  return rows[0]!.ok;
}

/** A merged wallet comes back only by undoing its merge. */
export async function assertNotMergedWallet(q: Queryable, wallet: { id: number; name: string }): Promise<void> {
  if (!(await hasConsolidations(q))) return;
  const { rows } = await q.query<{ name: string }>(
    `SELECT w.name FROM wallet_consolidations c JOIN wallets w ON w.id = c.target_wallet_id WHERE c.source_wallet_id = $1 AND c.undone_at IS NULL`,
    [wallet.id],
  );
  if (rows[0]) {
    throw new FinancialRuleError('LINKED_RECORD', `«${wallet.name}» مدموجة في «${rows[0].name}» — لإرجاعها استخدم «تراجع عن الدمج» من صفحة الحساب`, { field: 'status' });
  }
}

/** A wallet a merge names (either side, undone or not) is never deleted: the merge's record points at it. */
export async function assertWalletNotInMerge(q: Queryable, wallet: { id: number; name: string }): Promise<void> {
  if (!(await hasConsolidations(q))) return;
  const { rows } = await q.query('SELECT 1 FROM wallet_consolidations WHERE source_wallet_id = $1 OR target_wallet_id = $1 LIMIT 1', [wallet.id]);
  if (rows.length) throw new FinancialRuleError('IN_USE', `لا يمكن حذف «${wallet.name}» لأن لها سجل دمج — أرشفها بدلاً من حذفها`);
}

/** The transfer a merge made is changed or removed only by undoing the merge. */
export function assertNotMergeTransfer(transfer: { consolidationId?: number | null }): void {
  if (transfer.consolidationId) {
    throw new FinancialRuleError('LINKED_RECORD', 'التحويل ده اتعمل بدمج محفظة في حساب — يتعدّل أو يتحذف بالتراجع عن الدمج فقط');
  }
}

/** An instrument a merge made stays (archived when unused) as the merge's record. */
export async function instrumentInMerge(q: Queryable, instrumentId: number): Promise<boolean> {
  if (!(await hasConsolidations(q))) return false;
  return (await q.query('SELECT 1 FROM wallet_consolidations WHERE instrument_id = $1 LIMIT 1', [instrumentId])).rows.length > 0;
}
