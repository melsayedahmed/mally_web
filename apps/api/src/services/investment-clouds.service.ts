/**
 * Savings clouds of investment portfolios.
 *
 * - Every figure comes from the shared engine (replayCloud / cloudProjection)
 *   over the cloud's live transactions and rate history; nothing derived is
 *   stored, so a day can never accrue twice.
 * - Each change locks the cloud, replays its whole history with the change
 *   and is refused if any withdrawal would exceed the balance of its day.
 * - A rate change applies from its date (today or later): earlier days keep
 *   their rate. Recorded returns (recorded mode) are at most one per day and
 *   are never rewritten — reversed with a reason.
 * - Where a deposit comes from / a withdrawal goes, explicitly, one of:
 *   the portfolio's cash (the investment wallet: a cloud_deposit /
 *   cloud_withdrawal entry in the portfolio's ledger moves it once, checked
 *   like a purchase — cash never below zero), a personal wallet of a linked
 *   portfolio (wallet_movements counts it once), or outside the app (a
 *   record only). Clouds are kept out of the stock figures of their
 *   portfolio (no double counting); the account figures add them beside.
 * - Locks: the portfolio first, then the cloud (as every portfolio write).
 */
import {
  type CloudCreateInput,
  type CloudDetail,
  type CloudRateInput,
  type CloudRecord,
  type CloudTransaction,
  type CloudTransactionInput,
  type CloudUpdateInput,
  type CloudView,
  type CloudsOverview,
  FinanceDecimal,
  FinancialRuleError,
  type IsoDate,
  Money,
  cloudProjection,
  replayCloud,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import * as repo from '../repositories/investment-clouds.repo';
import * as invRepo from '../repositories/investments.repo';
import { requireWallet } from './guards';
import { assertWalletCovers } from './wallet.service';
import { insertEntries, requirePortfolio, reverseChecked } from './investments.service';

const fmt = (v: string) => Money.of(v).toString();

async function requireCloud(q: Queryable, id: number, forUpdate = false): Promise<CloudRecord> {
  const c = await repo.getCloud(q, id, forUpdate);
  if (!c) throw new NotFoundError('السحابة غير موجودة');
  return c;
}

function view(cloud: CloudRecord, txs: readonly CloudTransaction[], rates: readonly { effectiveFrom: IsoDate; apy: string }[], today: IsoDate) {
  const r = replayCloud({ transactions: txs, rates, mode: cloud.returnMode, asOf: today });
  const projection = cloudProjection(r.balance, r.currentApy, today);
  const goalPercent = cloud.goalAmount ? new FinanceDecimal(r.balance).div(cloud.goalAmount).times(100).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP).toFixed(2) : null;
  const { series, violations, ...replay } = r;
  return { view: { cloud, replay, projection, goalPercent } satisfies CloudView, series, violations };
}

async function loadAll(q: Queryable, clouds: readonly CloudRecord[]) {
  const ids = clouds.map((c) => c.id);
  const [txs, rates] = await Promise.all([repo.listTransactions(q, ids), repo.listRates(q, ids)]);
  return {
    txs: (id: number) => txs.filter((t) => t.cloudId === id),
    rates: (id: number) => rates.filter((r) => r.cloudId === id),
  };
}

export async function getClouds(q: Queryable, today: IsoDate, portfolioId?: number): Promise<CloudsOverview> {
  if (portfolioId) await requirePortfolio(q, portfolioId);
  const clouds = await repo.listClouds(q, portfolioId);
  const data = await loadAll(q, clouds);
  const views = clouds.map((c) => view(c, data.txs(c.id), data.rates(c.id), today).view);
  const sum = (pick: (v: CloudView) => string) => views.reduce((s, v) => s.plus(pick(v)), Money.zero()).toString();
  return {
    clouds: views,
    totals: {
      count: views.filter((v) => v.cloud.status === 'active').length,
      balance: sum((v) => v.replay.balance),
      deposited: sum((v) => v.replay.deposited),
      netContributions: sum((v) => v.replay.netContributions),
      simulatedAccrued: sum((v) => v.replay.simulatedAccrued),
      recordedReturns: sum((v) => v.replay.recordedReturns),
      daily: sum((v) => v.projection.daily),
      month: sum((v) => v.projection.month),
    },
    asOf: today,
  };
}

export async function getCloud(q: Queryable, id: number, today: IsoDate): Promise<CloudDetail> {
  const cloud = await requireCloud(q, id);
  const [txs, rates] = await Promise.all([repo.listTransactions(q, [id]), repo.listRates(q, [id])]);
  const v = view(cloud, txs, rates, today);
  return {
    ...v.view,
    transactions: txs,
    rates: rates.map(({ cloudId: _, ...r }) => r),
    series: v.series,
    history: await repo.history(q, id, rates.map((r) => r.id)),
  };
}

// ---------------------------------------------------------------- checks

const notFuture = (date: IsoDate, today: IsoDate, field: string) => {
  if (date > today) throw new FinancialRuleError('INVALID_INPUT', 'التاريخ لا يمكن أن يكون في المستقبل', { field });
};

function activeOnly(c: Pick<CloudRecord, 'status' | 'portfolioStatus'>) {
  if (c.portfolioStatus !== 'active') throw new FinancialRuleError('INVALID_STATE', 'المحفظة الاستثمارية مؤرشفة؛ أعد تفعيلها أولاً');
  if (c.status !== 'active') throw new FinancialRuleError('INVALID_STATE', 'السحابة مؤرشفة؛ أعد تفعيلها أولاً');
}

/** The whole history with this change must hold: no withdrawal above the balance of its day. */
async function checkHistory(q: Queryable, cloud: CloudRecord, txs: readonly (CloudTransaction | { id: number; type: CloudTransaction['type']; date: IsoDate; amount: string; reversedAt: null })[], today: IsoDate, mode = cloud.returnMode) {
  const rates = await repo.listRates(q, [cloud.id]);
  const { violations } = replayCloud({ transactions: txs, rates, mode, asOf: today });
  const v = violations[0];
  if (v) {
    throw new FinancialRuleError('INSUFFICIENT_FUNDS', `رصيد السحابة في ${v.date} (${v.available} ج.م) لا يكفي للسحب`, { field: 'amount', available: v.available });
  }
}

async function checkWallet(q: Queryable, cloud: CloudRecord, walletId: number | null, date: IsoDate, deposit: string | null = null) {
  if (!walletId) return;
  if (cloud.fundingMode !== 'linked') {
    throw new FinancialRuleError('INVALID_STATE', 'هذه المحفظة الاستثمارية مستقلة عن محافظك؛ فعّل وضع «مرتبط بمحفظة» أولاً لربط عمليات السحابة بمحفظة', { field: 'walletId' });
  }
  const wallet = await requireWallet(q, walletId, date);
  if (wallet.type === 'card') throw new FinancialRuleError('INVALID_INPUT', 'لا يمكن تمويل السحابة من بطاقة ائتمان', { field: 'walletId' });
  // The money moves out of the wallet into the cloud: it must be there (never counted twice, never spent twice).
  if (deposit) await assertWalletCovers(q, wallet, deposit, 'إيداع في سحابة الادخار');
}

/**
 * The portfolio's side of a cloud deposit / withdrawal made with its cash: one
 * ledger entry pointing at the cloud transaction. The whole history is replayed
 * with it and a cash shortfall refuses it (inside the caller's transaction,
 * portfolio locked) — nothing is then recorded on either side.
 */
async function moveCash(tx: Queryable, portfolioId: number, cloud: Pick<CloudRecord, 'name'>, cloudTransactionId: number, type: 'deposit' | 'withdrawal', date: IsoDate, amount: string) {
  const portfolio = await requirePortfolio(tx, portfolioId, true);
  await insertEntries(tx, portfolio, [
    {
      portfolioId,
      assetId: null,
      type: type === 'deposit' ? 'cloud_deposit' : 'cloud_withdrawal',
      tradeDate: date,
      tradeTime: null,
      quantity: null,
      unitPrice: null,
      grossAmount: amount,
      fees: '0.00',
      taxes: '0.00',
      netAmount: amount,
      notes: `سحابة «${cloud.name}»`,
      walletId: null,
      requestId: null,
      correctsId: null,
      cloudTransactionId,
    },
  ]);
}

/** Lock the cloud's portfolio, then the cloud (the order every portfolio write uses). */
async function lockCloud(tx: Queryable, id: number): Promise<CloudRecord> {
  await requirePortfolio(tx, (await requireCloud(tx, id)).portfolioId, true);
  return requireCloud(tx, id, true);
}

// ---------------------------------------------------------------- writes

export async function createCloud(db: Database, input: CloudCreateInput, today: IsoDate): Promise<{ id: number; created: boolean }> {
  return db.transaction(async (tx) => {
    if (input.requestId) {
      const existing = await repo.findByRequest(tx, input.requestId);
      if (existing) return { id: existing, created: false };
    }
    const portfolio = await requirePortfolio(tx, input.portfolioId, true);
    if (portfolio.status !== 'active') throw new FinancialRuleError('INVALID_STATE', 'المحفظة الاستثمارية مؤرشفة؛ أعد تفعيلها أولاً');
    notFuture(input.startDate, today, 'startDate');
    if (input.walletId && !input.startingBalance) throw new FinancialRuleError('INVALID_INPUT', 'حدد الرصيد الابتدائي الذي سيُخصم من المحفظة', { field: 'startingBalance' });
    if (await repo.nameTaken(tx, input.portfolioId, input.name)) throw new FinancialRuleError('DUPLICATE', 'يوجد سحابة نشطة بنفس الاسم في هذه المحفظة', { field: 'name' });
    const id = await repo.insertCloud(tx, input);
    await repo.upsertRate(tx, id, input.startDate, input.apy);
    if (input.startingBalance) {
      const cloud = (await repo.getCloud(tx, id))!;
      await checkWallet(tx, cloud, input.walletId, input.startDate, input.startingBalance);
      const deposit = await repo.insertTransaction(tx, id, {
        type: 'deposit',
        amount: input.startingBalance,
        date: input.startDate,
        walletId: input.walletId,
        fromPortfolioCash: input.fromPortfolioCash,
        notes: 'الرصيد الابتدائي',
        requestId: null,
      });
      if (input.fromPortfolioCash) await moveCash(tx, input.portfolioId, cloud, deposit, 'deposit', input.startDate, input.startingBalance);
    }
    return { id, created: true };
  });
}

export async function updateCloud(db: Database, id: number, input: CloudUpdateInput, today: IsoDate): Promise<void> {
  await db.transaction(async (tx) => {
    const c = await requireCloud(tx, id, true);
    if (c.status === 'active' && (await repo.nameTaken(tx, c.portfolioId, input.name, id))) throw new FinancialRuleError('DUPLICATE', 'يوجد سحابة نشطة بنفس الاسم في هذه المحفظة', { field: 'name' });
    if (input.returnMode !== c.returnMode) {
      const txs = await repo.listTransactions(tx, [id]);
      // Recorded returns would be counted on top of the simulation: switch only without them.
      if (input.returnMode === 'simulated' && txs.some((t) => t.type === 'return' && !t.reversedAt)) {
        throw new FinancialRuleError('INVALID_STATE', 'لهذه السحابة عوائد فعلية مسجلة؛ لا يمكن إضافة عائد تقديري فوقها. اعكس العوائد المسجلة أولاً', { field: 'returnMode' });
      }
      // Without the simulation, earlier withdrawals of estimated return may exceed the balance.
      await checkHistory(tx, c, txs, today, input.returnMode);
    }
    await repo.updateCloud(tx, id, input);
  });
}

/** A new APY from a date (today by default, never earlier): earlier days keep their rate. */
export async function setRate(db: Database, id: number, input: CloudRateInput, today: IsoDate): Promise<void> {
  await db.transaction(async (tx) => {
    const c = await requireCloud(tx, id, true);
    activeOnly(c);
    const from = input.effectiveFrom ?? today;
    if (from < today) throw new FinancialRuleError('INVALID_INPUT', 'النسبة الجديدة تسري من اليوم أو بعده؛ العوائد السابقة لا تُعاد كتابتها', { field: 'effectiveFrom' });
    await repo.upsertRate(tx, id, from < c.startDate ? c.startDate : from, input.apy);
  });
}

export async function addTransaction(db: Database, id: number, input: CloudTransactionInput, today: IsoDate): Promise<{ transactionId: number; created: boolean }> {
  return db.transaction(async (tx) => {
    if (input.requestId) {
      const existing = await repo.findTransactionByRequest(tx, input.requestId);
      if (existing) {
        if (existing.cloudId !== id) throw new FinancialRuleError('DUPLICATE', 'معرّف الطلب مستخدم لعملية أخرى');
        return { transactionId: existing.id, created: false };
      }
    }
    const c = await lockCloud(tx, id);
    activeOnly(c);
    notFuture(input.date, today, 'date');
    if (input.date < c.startDate) throw new FinancialRuleError('INVALID_INPUT', `التاريخ قبل بداية السحابة (${c.startDate})`, { field: 'date' });
    if (input.type === 'return' && c.returnMode !== 'recorded') {
      throw new FinancialRuleError('INVALID_STATE', 'هذه السحابة تحسب عائداً تقديرياً؛ تسجيل عائد فعلي فوقه يحسبه مرتين. غيّر طريقة العائد إلى «أسجّل العائد الفعلي» أولاً', { field: 'type' });
    }
    const txs = await repo.listTransactions(tx, [id]);
    if (input.type === 'return' && txs.some((t) => t.type === 'return' && !t.reversedAt && t.date === input.date)) {
      throw new FinancialRuleError('DUPLICATE', 'يوجد عائد مسجل لهذه السحابة في نفس اليوم؛ اعكسه أولاً إن كان خطأ', { field: 'date' });
    }
    await checkWallet(tx, c, input.walletId, input.date, input.type === 'deposit' ? input.amount : null);
    await checkHistory(tx, c, [...txs, { id: Number.MAX_SAFE_INTEGER, type: input.type, date: input.date, amount: input.amount, reversedAt: null }], today);
    const transactionId = await repo.insertTransaction(tx, id, { ...input, requestId: input.requestId ?? null });
    if (input.fromPortfolioCash && input.type !== 'return') await moveCash(tx, c.portfolioId, c, transactionId, input.type, input.date, input.amount);
    return { transactionId, created: true };
  });
}

/** Reverse a transaction (kept with the reason, ignored by every figure; a linked wallet gets its effect back). */
export async function reverseTransaction(db: Database, transactionId: number, reason: string, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    const t = await repo.getTransaction(tx, transactionId);
    if (!t) throw new NotFoundError('العملية غير موجودة');
    const c = await lockCloud(tx, t.cloudId);
    if (t.reversedAt) throw new FinancialRuleError('INVALID_STATE', 'هذه العملية معكوسة بالفعل');
    const rest = (await repo.listTransactions(tx, [c.id])).filter((x) => x.id !== t.id);
    try {
      await checkHistory(tx, c, rest, today);
    } catch (err) {
      if (!(err instanceof FinancialRuleError)) throw err;
      throw new FinancialRuleError(err.code, `لا يمكن عكس العملية لأن سحباً لاحقاً يعتمد عليها. ${err.message}`, err.details);
    }
    // Moved with the portfolio's cash: its ledger entry is reversed with it (refused if later operations used that cash).
    const ledgerId = t.fromPortfolioCash ? await invRepo.transactionForCloudTransaction(tx, t.id) : null;
    const ledger = ledgerId ? await invRepo.getTransaction(tx, ledgerId) : null;
    if (ledger && !ledger.reversedAt) await reverseChecked(tx, ledger, reason);
    if (!(await repo.reverseTransaction(tx, t.id, reason))) throw new FinancialRuleError('INVALID_STATE', 'هذه العملية معكوسة بالفعل');
    return c.id;
  });
}

/** Archive an empty cloud (withdraw its balance first) or restore one. */
export async function setStatus(db: Database, id: number, status: 'active' | 'archived', today: IsoDate): Promise<void> {
  await db.transaction(async (tx) => {
    const c = await requireCloud(tx, id, true);
    if (c.status === status) return;
    if (status === 'archived') {
      const [txs, rates] = await Promise.all([repo.listTransactions(tx, [id]), repo.listRates(tx, [id])]);
      const { balance } = replayCloud({ transactions: txs, rates, mode: c.returnMode, asOf: today });
      if (!Money.of(balance).isZero()) throw new FinancialRuleError('INVALID_STATE', `في السحابة ${fmt(balance)} ج.م؛ اسحب الرصيد أولاً ثم أرشفها`);
    } else if (await repo.nameTaken(tx, c.portfolioId, c.name, id)) {
      throw new FinancialRuleError('DUPLICATE', 'يوجد سحابة نشطة بنفس الاسم؛ غيّر الاسم أولاً');
    }
    await repo.setStatus(tx, id, status);
  });
}

/** Delete a cloud with its history; refused while money moved to / from a wallet is on record. */
export async function deleteCloud(db: Database, id: number): Promise<number> {
  return db.transaction(async (tx) => {
    const c = await lockCloud(tx, id);
    if (await repo.hasLinkedWalletMoves(tx, id)) {
      throw new FinancialRuleError('LINKED_RECORD', 'لهذه السحابة إيداعات أو سحوبات مرتبطة بمحافظك؛ اعكسها أولاً أو أرشف السحابة بدلاً من حذفها');
    }
    // Its transfers stay in the portfolio's ledger (reversed ones too): the cloud is kept for them.
    if (await repo.hasPortfolioCashMoves(tx, id)) {
      throw new FinancialRuleError('LINKED_RECORD', 'لهذه السحابة تحويلات مع نقدية المحفظة الاستثمارية مسجلة في سجلها؛ أرشف السحابة بدلاً من حذفها');
    }
    await repo.deleteCloud(tx, id);
    return c.portfolioId;
  });
}
