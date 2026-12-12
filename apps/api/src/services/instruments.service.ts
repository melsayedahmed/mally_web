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
import { FinancialRuleError, transferFeeRuleProblem, walletTransferFeeRule, type InstrumentCreate, type InstrumentListQuery, type InstrumentUpdate, type MasterStatus, type PaymentInstrument, type Wallet } from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import * as repo from '../repositories/instruments.repo';
import { getWallet } from '../repositories/reference.repo';
import { instrumentInMerge } from './consolidation-guards';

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
    // Its own fee rule as the patch leaves it must be complete when turned on (it applies to future payments only).
    const merged = { ...existing, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as PaymentInstrument;
    const feeProblem = transferFeeRuleProblem(walletTransferFeeRule(merged));
    if (feeProblem) throw new FinancialRuleError('INVALID_INPUT', feeProblem.message, { field: feeProblem.field });
    await repo.updateInstrument(tx, id, patch);
    return getInstrument(tx, id);
  });
}

/** Remove: one records were made with is archived (never deleted, its history stays); an unused one is deleted. */
export function removeInstrument(db: Database, id: number): Promise<{ deleted: boolean; instrument: PaymentInstrument | null }> {
  return db.transaction(async (tx) => {
    const existing = await getInstrument(tx, id);
    // One records were made with, or a merge made (P1·S8), stays as their history.
    if (existing.usageCount > 0 || (await instrumentInMerge(tx, id))) {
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

// ---------------------------------------------------------------- records made with an instrument (P1·S5)

/**
 * The instrument a record is made with: the account's own (row-level security), active, and of the record's own
 * wallet, which is neither a credit card (a liability of its own) nor archived. It only says how the money was
 * reached: the record's amount moves its wallet exactly as without it.
 */
export async function requireInstrumentFor(
  q: Queryable,
  instrumentId: number,
  wallet: Pick<Wallet, 'id' | 'name' | 'status' | 'isCreditCard'>,
  field = 'instrumentId',
): Promise<PaymentInstrument> {
  const instrument = await repo.getInstrument(q, instrumentId);
  if (!instrument) throw new FinancialRuleError('INVALID_REFERENCE', 'وسيلة الدفع المحددة غير موجودة', { field });
  if (wallet.isCreditCard) {
    throw new FinancialRuleError('INVALID_INPUT', `«${wallet.name}» بطاقة ائتمان — حسابها التزام قائم بذاته ولا تُستخدم معه وسائل دفع`, { field });
  }
  if (wallet.status === 'archived') {
    throw new FinancialRuleError('INVALID_STATE', `المحفظة «${wallet.name}» مؤرشفة — لا تُربط عملياتها بوسيلة دفع`, { field });
  }
  if (instrument.walletId !== wallet.id) {
    throw new FinancialRuleError(
      'INVALID_INPUT',
      `وسيلة الدفع «${instrument.name}» مربوطة بـ«${instrument.walletName}» وليست بـ«${wallet.name}» — اختر وسيلة من نفس المحفظة أو أزلها`,
      { field, instrumentWalletId: instrument.walletId },
    );
  }
  if (instrument.status !== 'active') {
    const state = instrument.status === 'archived' ? 'مؤرشفة' : 'غير نشطة';
    throw new FinancialRuleError('INVALID_STATE', `وسيلة الدفع «${instrument.name}» ${state} — فعّلها أو اختر وسيلة أخرى`, { field });
  }
  return instrument;
}

/** The instrument a record ends with, as it is now (its fee rule), or null: none, or one that no longer exists. */
export async function instrumentOrNull(q: Queryable, id: number | null | undefined): Promise<PaymentInstrument | null> {
  return id ? repo.getInstrument(q, id) : null;
}

/**
 * On an edit: the instrument the record ends with is checked only when it changes or its wallet does. A record
 * saved again as it is keeps its instrument even if that one was archived or relinked since (its history stays).
 * Returns the instrument id the record ends with (null = none).
 */
export async function checkEditedInstrument(
  q: Queryable,
  edited: { patch: number | null | undefined; existing: number | null; wallet: Pick<Wallet, 'id' | 'name' | 'status' | 'isCreditCard'>; walletChanged: boolean },
  field = 'instrumentId',
): Promise<number | null> {
  const next = edited.patch === undefined ? edited.existing : edited.patch;
  if (next !== null && (next !== edited.existing || edited.walletChanged)) await requireInstrumentFor(q, next, edited.wallet, field);
  return next;
}
