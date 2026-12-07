/**
 * Payment instruments (P1·S4): how a wallet's money is reached — a debit card, InstaPay, a banking app. An instrument
 * holds no balance: the wallet it draws on is the only thing with one, and wallet_movements never reads instruments,
 * so no figure anywhere changes when instruments are added, changed, relinked or removed.
 *
 * Rules:
 * - It draws on one of the account's own wallets (row-level security): never a credit card's ledger (a liability of
 *   its own), never an archived wallet while the instrument is in use (active or inactive).
 * - Its name is unique within its wallet among the instruments not archived.
 * - Relinking it to another wallet changes only where its future records go; records already made keep their own
 *   wallet and amounts (they are never touched here).
 * - Removing one that records were made with archives it (its history stays readable); an unused one is deleted.
 */
import { FinancialRuleError, type InstrumentCreate, type InstrumentListQuery, type InstrumentUpdate, type MasterStatus, type PaymentInstrument, type Wallet } from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import * as repo from '../repositories/instruments.repo';
import { getWallet } from '../repositories/reference.repo';

export function listInstruments(q: Queryable, query: InstrumentListQuery): Promise<PaymentInstrument[]> {
  return repo.listInstruments(q, query);
}

export async function getInstrument(q: Queryable, id: number): Promise<PaymentInstrument> {
  const instrument = await repo.getInstrument(q, id);
  if (!instrument) throw new NotFoundError('وسيلة الدفع غير موجودة');
  return instrument;
}

/** The wallet an instrument draws on: the account's own, not a credit card, not archived while the instrument is in use. */
async function walletFor(q: Queryable, walletId: number, status: MasterStatus): Promise<Wallet> {
  const wallet = await getWallet(q, walletId);
  if (!wallet) throw new FinancialRuleError('INVALID_REFERENCE', 'المحفظة المحددة غير موجودة', { field: 'walletId' });
  if (wallet.isCreditCard) {
    throw new FinancialRuleError('INVALID_INPUT', `«${wallet.name}» بطاقة ائتمان — حسابها التزام قائم بذاته ولا تُربط به وسائل دفع`, { field: 'walletId' });
  }
  if (status !== 'archived' && wallet.status === 'archived') {
    throw new FinancialRuleError('INVALID_STATE', `المحفظة «${wallet.name}» مؤرشفة — أعد تفعيلها أو اختر محفظة أخرى`, { field: 'walletId' });
  }
  return wallet;
}

async function assertNameFree(q: Queryable, walletId: number, name: string, excludeId: number | null, walletName: string): Promise<void> {
  if (await repo.nameTakenInWallet(q, walletId, name, excludeId)) {
    throw new FinancialRuleError('DUPLICATE', `توجد وسيلة دفع أخرى بنفس الاسم «${name}» على «${walletName}»`, { field: 'name' });
  }
}

export function createInstrument(db: Database, input: InstrumentCreate): Promise<PaymentInstrument> {
  return db.transaction(async (tx) => {
    const wallet = await walletFor(tx, input.walletId, input.status);
    if (input.status !== 'archived') await assertNameFree(tx, wallet.id, input.name, null, wallet.name);
    return getInstrument(tx, await repo.insertInstrument(tx, input));
  });
}

/** Edit or relink: only the instrument changes — every record made with it keeps its own wallet and amounts. */
export function updateInstrument(db: Database, id: number, patch: InstrumentUpdate): Promise<PaymentInstrument> {
  return db.transaction(async (tx) => {
    const existing = await getInstrument(tx, id);
    const walletId = patch.walletId ?? existing.walletId;
    const status = patch.status ?? existing.status;
    const name = patch.name ?? existing.name;
    const wallet = await walletFor(tx, walletId, status);
    if (status !== 'archived') await assertNameFree(tx, walletId, name, id, wallet.name);
    await repo.updateInstrument(tx, id, patch);
    return getInstrument(tx, id);
  });
}

/** Remove: one records were made with is archived (never deleted, its history stays); an unused one is deleted. */
export function removeInstrument(db: Database, id: number): Promise<{ deleted: boolean; instrument: PaymentInstrument | null }> {
  return db.transaction(async (tx) => {
    const existing = await getInstrument(tx, id);
    if (existing.usageCount > 0) {
      await repo.updateInstrument(tx, id, { status: 'archived' });
      return { deleted: false, instrument: await getInstrument(tx, id) };
    }
    await repo.deleteInstrument(tx, id);
    return { deleted: true, instrument: null };
  });
}

/** A wallet with active instruments isn't archived: they are moved or archived first (never silently). */
export async function assertWalletArchivableWithInstruments(q: Queryable, wallet: Pick<Wallet, 'id' | 'name'>): Promise<void> {
  const { active } = await repo.walletInstrumentCounts(q, wallet.id);
  if (active > 0) {
    throw new FinancialRuleError(
      'LINKED_RECORD',
      `لا يمكن أرشفة «${wallet.name}» وعليها ${active} من وسائل الدفع النشطة — انقلها إلى محفظة أخرى أو أرشفها أولاً`,
      { field: 'status', activeInstruments: active },
    );
  }
}

/** A wallet any instrument draws on (archived ones included) is never deleted: its instruments' history points to it. */
export async function assertWalletDeletableWithInstruments(q: Queryable, wallet: Pick<Wallet, 'id' | 'name'>): Promise<void> {
  const { all } = await repo.walletInstrumentCounts(q, wallet.id);
  if (all > 0) {
    throw new FinancialRuleError(
      'IN_USE',
      `لا يمكن حذف «${wallet.name}» لأن عليها ${all} من وسائل الدفع — انقلها إلى محفظة أخرى أو احذفها أولاً، أو أرشف المحفظة بدلاً من حذفها`,
      { instruments: all },
    );
  }
}
