import {
  FinancialRuleError,
  assertWalletArchivable,
  type IsoDate,
  type MasterListQuery,
  type Period,
  type WalletStatementResponse,
  type WalletTrend,
  WALLET_TREND_DAYS,
  buildWalletStatement,
  buildWalletTrend,
  walletTrendRange,
  periodLabel,
  periodRange,
  type WalletCreate,
  type WalletListItem,
  type WalletMovementTotals,
  type WalletOrder,
  type WalletOrderInput,
  type WalletSortMode,
  type WalletUpdate,
  type WalletWithBalance,
  computeWalletBalance,
  formatMoney,
  Money,
  type MoneyInput,
  type Wallet,
  openingBalanceMessage,
  openingBalanceProblem,
  transferFeeRuleProblem,
  walletTransferFeeRule,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { readMemo } from '../lib/read-memo';
import { dailyMovementTotals, movementTotals, walletMovementsDetailed } from '../repositories/ledger.repo';
import * as ref from '../repositories/reference.repo';
import { assertCardAcceptsSpending, cardOfWallet } from './credit-card-guards';
import { assertWalletArchivableWithInstruments, assertWalletDeletableWithInstruments } from './instruments.service';
import { assertWalletCurrency } from './currency.service';
import { assertNotMergedWallet, assertWalletNotInMerge } from './consolidation-guards';
import { assertDeletable, assertNameAvailable } from './master-data.service';

/**
 * Wallets with their derived balances. Balances are never stored: the
 * database supplies exact per-kind sums and the engine applies the sign rules.
 * With `asOf`, only movements up to that date count and wallets opened later
 * are left out.
 */
export async function listWalletsWithBalances(
  q: Queryable,
  { asOf, status = 'all' }: { asOf?: IsoDate; status?: MasterListQuery['status'] } = {},
): Promise<WalletListItem[]> {
  return readMemo(`walletsWithBalances:${asOf ?? ''}:${status}`, () => readWalletsWithBalances(q, asOf, status));
}

async function readWalletsWithBalances(q: Queryable, asOf: IsoDate | undefined, status: MasterListQuery['status']): Promise<WalletListItem[]> {
  const [wallets, totals] = await Promise.all([ref.listWallets(q, status), movementTotals(q, { asOf })]);
  const byWallet = new Map<number, WalletMovementTotals>();
  for (const t of totals) {
    const entry = byWallet.get(t.walletId) ?? {};
    entry[t.kind] = t.total;
    byWallet.set(t.walletId, entry);
  }
  return wallets
    .filter((w) => !asOf || w.openingDate <= asOf)
    .map((w) => ({ ...w, balance: computeWalletBalance(w.openingBalance, byWallet.get(w.id) ?? {}) }));
}

export async function getWalletWithBalance(q: Queryable, id: number, asOf?: IsoDate): Promise<WalletListItem> {
  const wallet = await ref.getWallet(q, id);
  if (!wallet) throw new NotFoundError('المحفظة غير موجودة');
  const totals: WalletMovementTotals = {};
  for (const t of await movementTotals(q, { walletId: id, asOf })) totals[t.kind] = t.total;
  return {
    ...wallet,
    balance: computeWalletBalance(wallet.openingBalance, totals),
    usageCount: await ref.getWalletUsage(q, id),
  };
}

/**
 * Money leaving a wallet for something that keeps it apart (a transfer paying
 * a fee, a savings cloud, a stock portfolio, a subscription payment) must be in
 * the wallet: its current balance (every movement recorded), plus `released`
 * (what the record being edited already took out). The wallet row is locked
 * for the rest of the database transaction, so two submissions at the same
 * time can't both spend the same money. A credit card's ledger spends its
 * credit line and is not checked here: it is recognised by its card link, read
 * from the database (never the wallet type), so a "card" wallet without a
 * credit card is checked like any other wallet.
 */
export async function assertWalletCovers(q: Queryable, wallet: Pick<Wallet, 'id' | 'name' | 'openingBalance' | 'currency'>, debit: MoneyInput, what: string, released: MoneyInput = '0'): Promise<void> {
  // A credit card spends its credit line: its own pause and limit rules apply instead of a balance.
  if (await cardOfWallet(q, wallet.id)) return assertCardAcceptsSpending(q, wallet.id, Money.of(debit).toString(), Money.of(released).toString());
  await q.query('SELECT id FROM wallets WHERE id = $1 FOR UPDATE', [wallet.id]);
  const totals: WalletMovementTotals = {};
  for (const t of await movementTotals(q, { walletId: wallet.id })) totals[t.kind] = t.total;
  const available = Money.of(computeWalletBalance(wallet.openingBalance, totals).balance).plus(released);
  if (available.compare(debit) < 0) {
    const money = (v: MoneyInput) => formatMoney(Money.of(v).toString(), { currency: wallet.currency });
    throw new FinancialRuleError('INSUFFICIENT_FUNDS', `رصيد «${wallet.name}» (${money(available)}) لا يكفي لخصم ${money(debit)} (${what})`, {
      field: 'amount',
      walletId: wallet.id,
      available: available.toString(),
      required: Money.of(debit).toString(),
    });
  }
}

/**
 * Monthly statement for one wallet: balance carried into the month, every
 * movement in it with a running balance, and the closing balance.
 */
export async function getWalletStatement(q: Queryable, id: number, period: Period): Promise<WalletStatementResponse> {
  const [wallet, movements] = await Promise.all([getWalletWithBalance(q, id), walletMovementsDetailed(q, id)]);
  const range = periodRange(period);
  return {
    wallet,
    label: periodLabel(period),
    range: { start: range.start, end: range.end },
    statement: buildWalletStatement(wallet.openingBalance, movements, range),
  };
}

/**
 * Every wallet's balance trend over the last WALLET_TREND_DAYS days ending
 * `end` (today in the app's timezone), for the wallet cards: three queries
 * for all wallets together (the wallets, their totals up to the start, and
 * their per-day totals since), then the engine rebuilds each day's balance
 * with the current balance's own rules. Read-only.
 */
export async function getWalletTrends(q: Queryable, end: IsoDate, days = WALLET_TREND_DAYS): Promise<WalletTrend[]> {
  const { start } = walletTrendRange(end, days);
  const [wallets, baseline, daily] = await Promise.all([ref.listWallets(q, 'all'), movementTotals(q, { asOf: start }), dailyMovementTotals(q, start, end)]);
  const baselineOf = new Map<number, WalletMovementTotals>();
  for (const t of baseline) baselineOf.set(t.walletId, { ...baselineOf.get(t.walletId), [t.kind]: t.total });
  const dailyOf = new Map<number, typeof daily>();
  for (const d of daily) dailyOf.set(d.walletId, [...(dailyOf.get(d.walletId) ?? []), d]);
  return wallets.map((w) =>
    buildWalletTrend({ walletId: w.id, currency: w.currency, openingBalance: w.openingBalance, openingDate: w.openingDate, baseline: baselineOf.get(w.id) ?? {}, daily: dailyOf.get(w.id) ?? [], end, days }),
  );
}

// ---------------------------------------------------------------- display order

export async function getWalletOrder(q: Queryable): Promise<WalletOrder> {
  const { rows } = await q.query<{ mode: WalletSortMode }>('SELECT wallet_sort AS mode FROM settings');
  const { rows: ids } = await q.query<{ id: number }>(`SELECT w.id FROM wallets w ORDER BY ${ref.WALLET_ORDER}`);
  return { mode: rows[0]?.mode ?? 'custom', ids: ids.map((r) => r.id) };
}

/**
 * Save the sort mode and, with `ids`, the custom order: the given wallets
 * first, then every other wallet in its current order. Only the account's
 * settings row changes — no wallet row, balance or transaction is touched.
 */
export function saveWalletOrder(db: Database, input: WalletOrderInput): Promise<WalletOrder> {
  return db.transaction(async (tx) => {
    // One save at a time per account (the settings row is the lock).
    const { rows: own } = await tx.query<{ wallet_order: number[] }>('SELECT wallet_order FROM settings FOR UPDATE');
    if (!own[0]) throw new NotFoundError('الإعدادات غير موجودة');
    if (input.ids) {
      // Row Level Security: another account's wallet is simply not found.
      const { rows: found } = await tx.query<{ id: number }>('SELECT id FROM wallets WHERE id = ANY($1::int[])', [input.ids]);
      if (found.length !== input.ids.length) throw new NotFoundError('المحفظة غير موجودة');
      const given = new Set(input.ids);
      const { rows: rest } = await tx.query<{ id: number }>(`SELECT w.id FROM wallets w ORDER BY ${ref.WALLET_ORDER}`);
      const order = [...input.ids, ...rest.map((r) => r.id).filter((id) => !given.has(id))];
      await tx.query('UPDATE settings SET wallet_order = $1::int[], wallet_sort = $2', [order, input.mode]);
    } else {
      await tx.query('UPDATE settings SET wallet_sort = $1', [input.mode]);
    }
    return getWalletOrder(tx);
  });
}

/**
 * The currency a new wallet or card is kept in: the one chosen (the account's
 * own, or a supported one), checked; undefined when none is chosen — the
 * database then gives it the account's currency (wallets.currency DEFAULT).
 */
export async function newWalletCurrency(q: Queryable, currency: string | undefined): Promise<string | undefined> {
  if (currency === undefined) return undefined;
  await assertWalletCurrency(q, currency);
  return currency;
}

export function createWallet(db: Database, input: WalletCreate): Promise<WalletWithBalance> {
  return db.transaction(async (tx) => {
    await assertNameAvailable(tx, 'wallets', input.name, { effectiveStatus: input.status });
    // A new wallet never starts below zero (a credit card's ledger is made by the card itself, never here).
    const problem = openingBalanceProblem({ openingBalance: input.openingBalance, type: input.type, isCreditCard: false });
    if (problem) throw new FinancialRuleError('INVALID_INPUT', openingBalanceMessage(problem), { field: 'openingBalance' });
    if (input.status === 'archived') assertWalletArchivable(input.openingBalance);
    const wallet = await ref.insertWallet(tx, { ...input, currency: await newWalletCurrency(tx, input.currency) });
    return getWalletWithBalance(tx, wallet.id);
  });
}

/**
 * A wallet's currency can change only while nothing refers to it (no
 * movement, card, plan, schedule or certificate destination): every amount
 * it holds is a number in its currency, so changing it would silently turn
 * 1,000 EGP into 1,000 USD. A card's wallet changes with its card.
 */
async function assertCurrencyChangeable(q: Queryable, wallet: Wallet, currency: string): Promise<void> {
  await assertWalletCurrency(q, currency);
  if ((await ref.getWalletUsage(q, wallet.id)) > 0) {
    throw new FinancialRuleError(
      'INVALID_STATE',
      `لا يمكن تغيير عملة «${wallet.name}» بعد تسجيل عمليات عليها — كل مبالغها بعملة ${wallet.currency}، وتغييرها سيغيّر معناها دون تحويل. أنشئ محفظة جديدة بعملة ${currency}`,
      { field: 'currency' },
    );
  }
}

/**
 * Edit a wallet. Renaming never touches transactions — they reference the
 * wallet by id — and every change is captured in audit_log.
 */
export function updateWallet(db: Database, id: number, patch: WalletUpdate): Promise<WalletListItem> {
  return db.transaction(async (tx) => {
    const existing = await ref.getWallet(tx, id);
    if (!existing) throw new NotFoundError('المحفظة غير موجودة');
    const card = await cardOfWallet(tx, id);
    const currencyChanges = patch.currency !== undefined && patch.currency !== existing.currency;
    if (card && ((patch.type !== undefined && patch.type !== 'card') || (patch.status !== undefined && patch.status !== existing.status) || (patch.name !== undefined && patch.name !== existing.name) || currencyChanges)) {
      throw new FinancialRuleError('LINKED_RECORD', `هذه محفظة البطاقة الائتمانية «${card.name}» — عدّل الاسم أو الحالة أو العملة من صفحة البطاقات`);
    }
    if (currencyChanges) await assertCurrencyChangeable(tx, existing, patch.currency!);
    // A wallet merged into an account (P1·S8) comes back only by undoing the merge.
    if (existing.status === 'archived' && patch.status !== undefined && patch.status !== 'archived') await assertNotMergedWallet(tx, existing);

    const name = patch.name ?? existing.name;
    if (name !== existing.name) await assertNameAvailable(tx, 'wallets', name, { excludeId: id, effectiveStatus: 'active' });

    const openingBalance = patch.openingBalance ?? existing.openingBalance;
    const type = patch.type ?? existing.type;
    // Below zero only for a credit card's ledger (its card link, never the type); a wallet kept from before the rule
    // keeps its own negative opening balance unchanged — never another negative value, never another type.
    const problem = openingBalanceProblem({ openingBalance, type, isCreditCard: card !== null, previous: existing });
    if (problem) {
      throw new FinancialRuleError('INVALID_INPUT', openingBalanceMessage(problem), { field: problem === 'type_change' ? 'type' : 'openingBalance' });
    }

    if (patch.openingDate && patch.openingDate !== existing.openingDate) {
      const earliest = await ref.earliestMovementDate(tx, id);
      if (earliest && patch.openingDate > earliest) {
        throw new FinancialRuleError(
          'INVALID_INPUT',
          `لا يمكن جعل تاريخ الرصيد الافتتاحي بعد أول عملية مسجلة على المحفظة (${earliest})`,
          { field: 'openingDate' },
        );
      }
    }
    // The fee rule that results from the patch must be complete when enabled (applies to future transfers only).
    const merged = { ...existing, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as typeof existing;
    const feeProblem = transferFeeRuleProblem(walletTransferFeeRule(merged));
    if (feeProblem) throw new FinancialRuleError('INVALID_INPUT', feeProblem.message, { field: feeProblem.field });
    await ref.updateWallet(tx, id, patch);
    const updated = await getWalletWithBalance(tx, id);
    // Checked on the resulting balance (after any opening-balance change); a refusal rolls back the patch.
    if (patch.status === 'archived' && existing.status !== 'archived') {
      assertWalletArchivable(updated.balance.balance);
      // Its active payment instruments are moved or archived first, never silently with it.
      await assertWalletArchivableWithInstruments(tx, existing);
    }
    return updated;
  });
}

export function deleteWallet(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    const existing = await ref.getWallet(tx, id);
    if (!existing) throw new NotFoundError('المحفظة غير موجودة');
    assertDeletable(existing, await ref.getWalletUsage(tx, id), 'wallets');
    await assertWalletDeletableWithInstruments(tx, existing);
    await assertWalletNotInMerge(tx, existing);
    await ref.deleteWallet(tx, id);
  });
}
