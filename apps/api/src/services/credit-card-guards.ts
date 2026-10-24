/**
 * Credit-card rules the rest of the app must respect (kept apart from the
 * card service, which itself uses the expense and transfer services).
 */
import { FinancialRuleError, type WalletMovementKind } from '@pfm/shared';
import type { Queryable } from '../db/client';

/**
 * A record billed on a closed card statement is history: it can't be edited
 * or deleted. Applies to every movement out of a card's ledger, whichever
 * module recorded it (expenses, transfers, association installments, gold
 * purchases, loans given, debt repayments, certificate purchases), so a
 * statement never bills money its card's ledger no longer shows.
 */
export async function assertNotOnClosedStatement(q: Queryable, kind: WalletMovementKind, sourceIds: number | readonly number[]): Promise<void> {
  const ids = typeof sourceIds === 'number' ? [sourceIds] : [...sourceIds];
  if (!ids.length) return;
  const { rows } = await q.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM credit_card_charges WHERE movement_kind = $1 AND source_id = ANY($2::int[]) AND statement_id IS NOT NULL',
    [kind, ids],
  );
  if (rows[0]!.n > 0) throw new FinancialRuleError('LINKED_RECORD', 'هذه العملية ضمن كشف حساب بطاقة ائتمان مغلق ولا يمكن تعديلها أو حذفها');
}

/**
 * A deleted card's wallet takes no new records from any screen (a purchase, a
 * cash withdrawal, a payment out of it); it still takes money in — a payment
 * of what the card owes, an installment paid — until its debt is settled.
 */
export async function assertCardWalletOpen(q: Queryable, walletId: number): Promise<void> {
  const { rows } = await q.query<{ name: string }>('SELECT name FROM credit_cards WHERE wallet_id = $1 AND deleted_at IS NOT NULL', [walletId]);
  if (rows[0]) {
    throw new FinancialRuleError('INVALID_STATE', `البطاقة «${rows[0].name}» محذوفة — لا يمكن تسجيل عمليات جديدة عليها، ويمكن سداد المتبقي عليها من صفحتها`, { walletId });
  }
}

/** The card a wallet belongs to (a card's wallet is managed from the card). */
export async function cardOfWallet(q: Queryable, walletId: number): Promise<{ id: number; name: string } | null> {
  const { rows } = await q.query<{ id: number; name: string }>('SELECT id, name FROM credit_cards WHERE wallet_id = $1', [walletId]);
  return rows[0] ?? null;
}
