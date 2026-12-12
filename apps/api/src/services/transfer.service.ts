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
 *
 * Between wallets of different currencies (a conversion): the rate is the
 * one chosen, else the settings wallet's own rate, else the saved rate in
 * effect on the date — never assumed — and it is recorded with the transfer
 * together with what reached the destination in its currency
 * (currency.service resolveConversion); the source loses `amount` in its
 * currency, the destination gains `toAmount` in its own. The wallet's
 * transfer-fee rule (for transfers within its currency) is not applied: the
 * conversion fee is the one entered for it (the source's, in its currency),
 * or the settings wallet's conversion fee (percent + fixed, paid by that
 * wallet in its currency), booked like any transfer fee; the rule applied is
 * kept with the transfer. Editing a conversion keeps its recorded rate and
 * fee rule unless new ones are given (so a later change of a saved rate or of
 * a wallet's settings never changes it).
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
  quoteTransferFee,
  resolveDateFilter,
  paymentFeeRule,
  type PaymentInstrument,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { assertNotOnClosedStatement } from './credit-card-guards';
import { NotFoundError } from '../lib/errors';
import { findNameConflict, getSystemCategory } from '../repositories/reference.repo';
import * as repo from '../repositories/transfers.repo';
import { type Conversion, conversionAt, feeChoiceOf, listConversionSettings, recordedFee, resolveConversion } from './currency.service';
import { requireWallet, requireWalletForEdit } from './guards';
import { checkEditedInstrument, instrumentOrNull, requireInstrumentFor } from './instruments.service';
import { assertNotMergeTransfer } from './consolidation-guards';
import { assertNotLifeEventMoney } from './life-event-links';
import { assertWalletCovers } from './wallet.service';

const SAME_WALLET = () =>
  new FinancialRuleError('SAME_WALLET_TRANSFER', 'لا يمكن التحويل إلى نفس المحفظة', { field: 'toWalletId' });

export function listTransfers(q: Queryable, query: TransferListQuery) {
  return repo.listTransfers(q, {
    bounds: resolveDateFilter(query),
    walletId: query.walletId,
    instrumentId: query.instrumentId,
    currency: query.currency,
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

/** The source's fee: its payment method's own rule when that one is turned on (InstaPay), otherwise the wallet's. */
function feeFor(source: Wallet, amount: string, apply: boolean, instrument?: PaymentInstrument | null): AppliedFee {
  const rule = paymentFeeRule(source, instrument);
  const quote: TransferFeeQuote = quoteTransferFee(rule, amount, apply);
  return Money.of(quote.fee).isPositive() ? { amount: quote.fee, payer: quote.payer, rule } : { amount: '0.00', payer: null, rule: null };
}

/** A conversion's fee: the one entered for it (the source's), or the settings wallet's — paid by that wallet, in its currency. */
const conversionFee = (c: Conversion): AppliedFee => (c.fee ? { amount: c.fee.amount, payer: c.fee.payer, rule: c.fee.rule } : { amount: '0.00', payer: null, rule: null });
/** A conversion's apply_fee: whether it has a fee (a transfer recorded without applying a fee has none — chk_wallet_transfers_apply_fee). */
const feeApplied = (fee: AppliedFee) => Money.of(fee.amount).isPositive();

/** The conversion columns of a transfer (all null within one currency). */
const conversionColumns = (c: Conversion | null): repo.ConversionColumns =>
  c
    ? { toAmount: c.toAmount, exchangeRate: c.exchangeRate, rateBase: c.rateBase, rateQuote: c.rateQuote, rateSide: c.rateSide, exchangeRateId: c.exchangeRateId, rateWalletId: c.rateWalletId }
    : { toAmount: null, exchangeRate: null, rateBase: null, rateQuote: null, rateSide: null, exchangeRateId: null, rateWalletId: null };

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
  await assertWalletCovers(q, from, debit, 'مبلغ التحويل + الرسوم', released);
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
    // Any two wallets: within one currency as always, or a conversion with its rate.
    const from = await requireWallet(tx, input.fromWalletId, input.date, 'المحفظة المحوَّل منها', { currency: 'any' });
    const to = await requireWallet(tx, input.toWalletId, input.date, 'المحفظة المحوَّل إليها', { incoming: true, currency: 'any' });
    // Each side's instrument is of that side's own wallet, checked on its own; neither moves any money.
    const fromInstrument = input.fromInstrumentId ? await requireInstrumentFor(tx, input.fromInstrumentId, from, 'fromInstrumentId') : null;
    if (input.toInstrumentId) await requireInstrumentFor(tx, input.toInstrumentId, to, 'toInstrumentId');
    const conversion = await resolveConversion(tx, from, to, input, input.date, { history });
    // A conversion doesn't apply the wallet's transfer-fee rule (it is for transfers in the wallet's currency): its fee is the conversion's.
    const fee = conversion ? conversionFee(conversion) : feeFor(from, input.amount, input.applyFee ?? true, fromInstrument);
    const applyFee = conversion ? feeApplied(fee) : (input.applyFee ?? true);
    // A credit card source (its card link, never the wallet type) always follows its pause and limit rules (SEC-11), with or without a fee.
    if (!history && (fee.payer === 'source' || from.isCreditCard)) await assertCovers(tx, from, sourceDebit(input.amount, fee));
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
      fromInstrumentId: input.fromInstrumentId ?? null,
      toInstrumentId: input.toInstrumentId ?? null,
      ...conversionColumns(conversion),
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

/**
 * The conversion an edit leads to (null within one currency). Without a new
 * rate, a conversion between the same two currencies keeps the rate it
 * recorded — its received amount follows the amount, or stays as recorded
 * when neither changes; a new rate (or a new pair) is checked like a new
 * transfer's. Its fee keeps the rule it recorded (worked out again on the
 * new amount) unless the edit enters one or drops it.
 */
async function conversionAfterEdit(q: Queryable, existing: TransferListItem, from: Wallet, to: Wallet, amount: string, date: string, patch: TransferUpdate): Promise<Conversion | null> {
  const recorded = existing.toAmount !== null && existing.rateBase !== null && existing.rateQuote !== null && existing.exchangeRate !== null && existing.rateSide !== null;
  const samePair = recorded && from.currency !== to.currency && new Set([from.currency, to.currency, existing.rateBase, existing.rateQuote]).size === 2;
  const fee = feeChoiceOf(patch, recorded ? recordedFee(existing) : undefined);
  if (samePair && patch.exchangeRate === undefined && !patch.rateWalletId && !patch.exchangeRateId) {
    const unchanged = from.id === existing.fromWalletId && to.id === existing.toWalletId && Money.of(amount).eq(existing.amount);
    const rate = { exchangeRate: existing.exchangeRate!, rateBase: existing.rateBase!, rateQuote: existing.rateQuote!, rateSide: existing.rateSide!, exchangeRateId: existing.exchangeRateId, rateWalletId: existing.rateWalletId };
    // Wallets swapped (same two currencies, other direction): the recorded rate still quotes their pair.
    const settings = fee.kind === 'settings' ? await listConversionSettings(q, [from.id, to.id]) : [];
    return conversionAt(from, to, amount, rate, patch.toAmount ?? (unchanged ? existing.toAmount! : undefined), fee, patch, settings);
  }
  const request = {
    amount,
    toAmount: patch.toAmount,
    exchangeRate: patch.exchangeRate,
    rateSide: patch.rateSide,
    exchangeRateId: patch.exchangeRateId,
    rateWalletId: patch.rateWalletId,
    conversionFee: patch.conversionFee,
    expectedFee: patch.expectedFee,
  };
  return resolveConversion(q, from, to, request, date, from.currency === to.currency ? {} : { fee });
}

export function updateTransfer(db: Database, id: number, patch: TransferUpdate): Promise<TransferListItem> {
  return db.transaction(async (tx) => {
    const existing = await repo.getTransfer(tx, id, true);
    if (!existing) throw new NotFoundError('التحويل غير موجود');
    assertNotMergeTransfer(existing);
    await assertNotBilled(tx, id);
    const fromId = patch.fromWalletId ?? existing.fromWalletId;
    const toId = patch.toWalletId ?? existing.toWalletId;
    const date = patch.date ?? existing.date;
    const amount = patch.amount ?? existing.amount;
    if (fromId === toId) throw SAME_WALLET();
    await assertNotLifeEventMoney(
      tx,
      'transfer',
      id,
      !Money.of(amount).eq(existing.amount) || date !== existing.date || fromId !== existing.fromWalletId || toId !== existing.toWalletId || (patch.applyFee !== undefined && patch.applyFee !== existing.applyFee),
    );
    const from = await requireWalletForEdit(tx, fromId, date, fromId !== existing.fromWalletId, 'any');
    const to = await requireWalletForEdit(tx, toId, date, toId !== existing.toWalletId, 'any');
    const fromInstrumentId = await checkEditedInstrument(tx, { patch: patch.fromInstrumentId, existing: existing.fromInstrumentId, wallet: from, walletChanged: fromId !== existing.fromWalletId }, 'fromInstrumentId');
    await checkEditedInstrument(tx, { patch: patch.toInstrumentId, existing: existing.toInstrumentId, wallet: to, walletChanged: toId !== existing.toWalletId }, 'toInstrumentId');
    const conversion = await conversionAfterEdit(tx, existing, from, to, amount, date, patch);
    const wasConversion = existing.toAmount !== null;

    let applyFee: boolean;
    let fee: AppliedFee;
    let refigure: boolean;
    const recorded: AppliedFee = { amount: existing.feeAmount, payer: existing.feePayer, rule: existing.feeRule };
    if (conversion) {
      fee = conversionFee(conversion);
      applyFee = feeApplied(fee);
      refigure = true;
    } else {
      // Back within one currency: the wallet's rule applies again (on, unless this edit turns it off).
      applyFee = patch.applyFee ?? (wasConversion ? true : existing.applyFee);
      // Another payment method on the source may carry its own fee: worked out again with it.
      refigure = wasConversion || fromId !== existing.fromWalletId || !Money.of(amount).eq(existing.amount) || applyFee !== existing.applyFee || fromInstrumentId !== existing.fromInstrumentId;
      fee = refigure ? feeFor(from, amount, applyFee, await instrumentOrNull(tx, fromInstrumentId)) : recorded;
      if (fee.payer === 'destination' && Money.of(fee.amount).compare(amount) >= 0) {
        throw new FinancialRuleError('INVALID_INPUT', 'الرسوم المسجلة لا تقل عن مبلغ التحويل', { field: 'amount' });
      }
    }
    // Only a larger take from the source needs the money: correcting an old transfer never does.
    const before = existing.fromWalletId === fromId ? sourceDebit(existing.amount, recorded) : Money.zero();
    const debit = sourceDebit(amount, fee);
    if ((fee.payer === 'source' || from.isCreditCard) && debit.compare(before) > 0) {
      // The old transfer comes off first: it gave back its take (same source) or its credit (old destination).
      const received = Money.of(existing.toAmount ?? existing.amount).minus(existing.feePayer === 'destination' ? existing.feeAmount : '0');
      const released = existing.fromWalletId === fromId ? before : existing.toWalletId === fromId ? received.negated() : Money.zero();
      await assertCovers(tx, from, debit, released);
    }
    const { conversionFee: _fee, expectedFee: _expected, exchangeRate: _rate, rateSide: _side, exchangeRateId: _entry, rateWalletId: _rateWallet, toAmount: _to, ...plain } = patch;
    await repo.updateTransfer(tx, id, {
      ...plain,
      applyFee,
      // The conversion columns when it is (or was) one: a transfer within one currency is updated as before.
      ...(conversion || wasConversion ? conversionColumns(conversion) : {}),
      ...(refigure ? { feeAmount: fee.amount, feePayer: fee.payer, feeRule: fee.rule === null ? null : JSON.stringify(fee.rule) } : {}),
    });
    await syncFee(tx, id, { date, fromWalletId: fromId, toWalletId: toId, fromName: from.name, toName: to.name }, fee);
    return getTransfer(tx, id);
  });
}

export function deleteTransfer(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    const existing = await repo.getTransfer(tx, id, true);
    if (!existing) throw new NotFoundError('التحويل غير موجود');
    assertNotMergeTransfer(existing);
    await assertNotBilled(tx, id);
    await repo.deleteTransfer(tx, id);
  });
}
