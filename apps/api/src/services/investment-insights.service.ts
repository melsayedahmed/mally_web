/**
 * Investment insights on top of the portfolio engine.
 *
 * - Dividends: records move through expected → announced → confirmed →
 *   received. Only "received" is money, and it is exactly one dividend
 *   transaction of the portfolio (recorded here, or an existing one linked);
 *   income, cash and every figure come from that transaction alone, so a
 *   dividend is never counted twice. Pending records are never cash.
 * - Journal, what-if scenarios and rebalancing targets are notes and plans:
 *   they never create a transaction or touch a holding or a wallet.
 * - Performance, risk and reinvestment figures are computed from recorded
 *   values and prices only; benchmark closes and headlines come from the
 *   configured provider when it is active, and are otherwise unavailable
 *   with the reason — never filled in.
 */
import {
  type BenchmarkPoint,
  type BenchmarkStatus,
  type DashboardHolding,
  type DividendEntry,
  FinanceDecimal,
  FinancialRuleError,
  type InvestmentDashboard,
  type InvestmentDividendInput,
  type InvestmentDividendCorrect,
  type InvestmentDividendUpdate,
  type InvestmentDividendsView,
  type InvestmentJournalEntry,
  type InvestmentJournalInput,
  type InvestmentPerformanceAnalysis,
  type InvestmentPeriodComparison,
  type InvestmentPortfolio,
  type InvestmentRebalanceView,
  type InvestmentReinvestmentAnalysis,
  type InvestmentScenario,
  type InvestmentScenarioInput,
  type IsoDate,
  MARKET_BENCHMARKS,
  type MarketBenchmarkId,
  type MarketIndexHistory,
  type MarketIndexManualCloseInput,
  type MarketNewsView,
  Money,
  type PerformancePoint,
  type PricePoint,
  priceAdjustment,
  RETURN_PERIODS,
  type RebalancePlan,
  type ReturnPeriod,
  addDays,
  benchmarkDifference,
  benchmarkReturn,
  combineSeries,
  dayChange,
  dividendGross,
  dividendReinvestment,
  dividendSummary,
  performanceSeries,
  periodReturn,
  periodStart,
  priceSteps,
  rebalance,
  replayInvestments,
  riskFromSteps,
  volatilityAndDrawdown,
  stepsInPeriod,
  toPercentString,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { type MarketData, NO_NEWS } from '../market-data/provider';
import * as repo from '../repositories/investment-insights.repo';
import * as invRepo from '../repositories/investments.repo';
import { autoIndices } from '../repositories/stock-auto-prices.repo';
import { assertTypedIndexValue } from './auto-price-guards';
import {
  type PriceHistory, type Computed, type Loaded, eventsOf, insertDividendTransaction, loadComputed, overviewWith, requireAsset, requirePortfolio, reverseChecked } from './investments.service';

/** A stock's recorded prices expressed in shares as of `to` (splits / bonuses after each price), for returns across those actions. Stored prices are unchanged. */
const adjustedTo = (l: Loaded, assetId: number, points: readonly PricePoint[], to: IsoDate): PricePoint[] =>
  points.map((p) => {
    const f = priceAdjustment(l.events, assetId, p.date, to);
    return f.eq(1) ? p : { ...p, price: new FinanceDecimal(p.price).times(f).toDecimalPlaces(6, FinanceDecimal.ROUND_HALF_UP).toFixed() };
  });

const notFuture = (date: IsoDate, today: IsoDate, field: string) => {
  if (date > today) throw new FinancialRuleError('INVALID_INPUT', 'التاريخ لا يمكن أن يكون في المستقبل', { field });
};
const activeOnly = (p: InvestmentPortfolio) => {
  if (p.status !== 'active') throw new FinancialRuleError('INVALID_STATE', 'المحفظة الاستثمارية مؤرشفة؛ أعد تفعيلها أولاً');
};
const fullSeriesOf = new WeakMap<Computed, { l: Loaded; today: IsoDate; series: PerformancePoint[] }[]>();

/**
 * Every recorded value (the page's chart keeps the latest 240; the analysis needs them all). Built once per
 * computed portfolio and day: a request that reads it twice (the risk report reads it, and the performance
 * analysis it calls does too) gets the same points. Kept with those objects only — a new load is a new series.
 * Read it, never change it.
 */
export const fullSeries = (l: Loaded, c: Computed, today: IsoDate): PerformancePoint[] => {
  const known = fullSeriesOf.get(c);
  const hit = known?.find((e) => e.l === l && e.today === today);
  if (hit) return hit.series;
  const series = performanceSeries(
    l.portfolio.valuationMode,
    l.transactions,
    c.series,
    l.valuations.map((v) => ({ valuationDate: v.valuationDate, value: v.value })),
    today,
    100_000,
    l.events,
  );
  fullSeriesOf.set(c, [...(known ?? []), { l, today, series }]);
  return series;
};

// ---------------------------------------------------------------- dividends

async function requireDividend(q: Queryable, id: number) {
  const d = await repo.getDividend(q, id);
  if (!d) throw new NotFoundError('سجل التوزيع غير موجود');
  return d;
}

/** Shares held at the end of a date (replay of the recorded transactions). */
async function heldOn(q: Queryable, portfolioId: number, assetId: number, date: IsoDate): Promise<string> {
  const { state } = replayInvestments(await invRepo.listTransactions(q, portfolioId), { upTo: date, events: await eventsOf(q, portfolioId) });
  return state.holdings.get(assetId)?.quantity.toFixed() ?? '0';
}

/** With an ex-dividend date that has passed, the eligible shares cannot exceed the shares held the day before it. */
async function checkEligible(q: Queryable, portfolioId: number, v: { assetId: number; quantity: string; exDate: IsoDate | null }, today: IsoDate) {
  if (!v.exDate || v.exDate > today) return;
  const held = await heldOn(q, portfolioId, v.assetId, addDays(v.exDate, -1));
  if (new FinanceDecimal(v.quantity).gt(held)) {
    throw new FinancialRuleError('INVALID_INPUT', `عدد الأسهم المستحقة أكبر من رصيدك قبل تاريخ الاستحقاق (${held} سهم)`, { field: 'quantity', held });
  }
}

async function checkNotDuplicate(q: Queryable, v: { assetId: number; paymentDate: IsoDate; perShare: string }, exceptId?: number) {
  if (await repo.findSameDividend(q, v, exceptId)) {
    throw new FinancialRuleError('DUPLICATE', 'هذا التوزيع مسجل بالفعل لنفس السهم وتاريخ الصرف وقيمة السهم', { field: 'paymentDate' });
  }
}

/** A dividend transaction of this stock on this date that no record uses yet would be counted twice by a new one. */
async function checkNoDirectDividend(q: Queryable, portfolioId: number, assetId: number, date: IsoDate) {
  const linked = await repo.linkedDividendTransactions(q, portfolioId);
  const direct = (await invRepo.listTransactions(q, portfolioId)).find((t) => t.type === 'dividend' && !t.reversedAt && t.assetId === assetId && t.tradeDate === date && !linked.has(t.id));
  if (direct) {
    throw new FinancialRuleError('DUPLICATE', `يوجد توزيع مسجل لهذا السهم بتاريخ ${date} (عملية رقم ${direct.id}). اربط السجل بهذه العملية بدلاً من تسجيل توزيع جديد.`, {
      field: 'paymentDate',
      transactionId: direct.id,
    });
  }
}

const values = (v: InvestmentDividendUpdate | InvestmentDividendInput | InvestmentDividendCorrect) => {
  const gross = dividendGross(v.perShare, v.quantity);
  return { perShare: v.perShare, quantity: v.quantity, gross, fees: v.fees, taxes: v.taxes, net: Money.of(gross).minus(v.fees).minus(v.taxes).toString(), exDate: v.exDate, recordDate: v.recordDate, paymentDate: v.paymentDate, notes: v.notes, sourceReference: v.sourceReference, verification: v.verification };
};
const dividendNote = (perShare: string, quantity: string) => `توزيع ${perShare.replace(/\.?0+$/, '')} ج.م للسهم × ${quantity.replace(/\.?0+$/, '')} سهم`;

export async function getDividends(q: Queryable, portfolioId: number): Promise<InvestmentDividendsView> {
  await requirePortfolio(q, portfolioId);
  const [records, txs, assets] = await Promise.all([repo.listDividends(q, portfolioId), invRepo.listTransactions(q, portfolioId), invRepo.listAssets(q, portfolioId)]);
  const txById = new Map(txs.map((t) => [t.id, t]));
  const asset = new Map(assets.map((a) => [a.id, a]));
  const linked = new Set(records.map((r) => r.transactionId).filter((id): id is number => id !== null));
  const direct = txs.filter((t) => t.type === 'dividend' && !t.reversedAt && !linked.has(t.id));
  const entries: InvestmentDividendsView['entries'] = [
    ...records.map((r) => {
      // Received: the amounts are the transaction's (what the figures count).
      const t = r.transactionId ? txById.get(r.transactionId) : undefined;
      return {
        key: `r${r.id}`,
        recordId: r.id,
        transactionId: r.transactionId,
        assetId: r.assetId,
        status: r.status,
        perShare: r.perShare,
        quantity: r.quantity,
        gross: t?.grossAmount ?? r.gross,
        fees: t?.fees ?? r.fees,
        taxes: t?.taxes ?? r.taxes,
        net: t?.netAmount ?? r.net,
        exDate: r.exDate,
        paymentDate: t?.tradeDate ?? r.paymentDate,
        notes: r.notes,
        assetName: r.assetName,
        symbol: r.symbol,
      };
    }),
    ...direct.map((t) => ({
      key: `t${t.id}`,
      recordId: null,
      transactionId: t.id,
      assetId: t.assetId,
      status: 'received' as const,
      perShare: null,
      quantity: null,
      gross: t.grossAmount,
      fees: t.fees,
      taxes: t.taxes,
      net: t.netAmount,
      exDate: null,
      paymentDate: t.tradeDate,
      notes: t.notes,
      assetName: t.assetId ? (asset.get(t.assetId)?.name ?? t.assetName ?? '') : '',
      symbol: t.assetId ? (asset.get(t.assetId)?.symbol ?? null) : null,
    })),
  ].sort((a, b) => b.paymentDate.localeCompare(a.paymentDate) || b.key.localeCompare(a.key));
  return {
    portfolioId,
    records,
    entries,
    summary: dividendSummary(entries as DividendEntry[]),
    figuresDividends: replayInvestments(txs).state.dividends.toString(),
    unlinkedTransactions: direct.filter((t) => t.assetId !== null).map((t) => ({ id: t.id, assetId: t.assetId!, date: t.tradeDate, net: t.netAmount })),
    unassigned: direct.filter((t) => t.assetId === null).map((t) => ({ id: t.id, date: t.tradeDate, gross: t.grossAmount, fees: t.fees, taxes: t.taxes, net: t.netAmount, notes: t.notes })),
  };
}

export async function createDividend(db: Database, input: InvestmentDividendInput, today: IsoDate): Promise<{ id: number; portfolioId: number; created: boolean }> {
  return db.transaction(async (tx) => {
    if (input.requestId) {
      const existing = await repo.findDividendByRequest(tx, input.requestId);
      if (existing) return { id: existing.id, portfolioId: existing.portfolioId, created: false };
    }
    const a = await requireAsset(tx, input.assetId);
    const portfolio = await requirePortfolio(tx, a.portfolioId, true);
    activeOnly(portfolio);
    await checkNotDuplicate(tx, input);
    await checkEligible(tx, portfolio.id, input, today);
    const v = values(input);
    let transactionId: number | null = null;
    if (input.status === 'received') {
      notFuture(input.paymentDate, today, 'paymentDate');
      await checkNoDirectDividend(tx, portfolio.id, a.id, input.paymentDate);
      transactionId = (
        await insertDividendTransaction(tx, portfolio, {
          assetId: a.id,
          date: input.paymentDate,
          amount: v.gross,
          fees: v.fees,
          taxes: v.taxes,
          notes: dividendNote(v.perShare, v.quantity),
          requestId: input.requestId ?? null,
        })
      ).id;
    }
    const id = await repo.insertDividend(tx, { ...v, assetId: a.id, status: input.status, transactionId, requestId: input.requestId ?? null });
    return { id, portfolioId: portfolio.id, created: true };
  });
}

export async function updateDividend(db: Database, id: number, input: InvestmentDividendUpdate, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    const d = await requireDividend(tx, id);
    await requirePortfolio(tx, d.portfolioId, true);
    if (d.transactionId) throw new FinancialRuleError('INVALID_STATE', 'التوزيع مستلم؛ ألغِ الاستلام أولاً لتعديل المبالغ أو التواريخ', { field: 'status' });
    if (d.status === 'cancelled') throw new FinancialRuleError('INVALID_STATE', 'التوزيع ملغى ولا يُعدَّل؛ سجّل توزيعاً جديداً إن لزم');
    await checkNotDuplicate(tx, { assetId: d.assetId, paymentDate: input.paymentDate, perShare: input.perShare }, id);
    await checkEligible(tx, d.portfolioId, { assetId: d.assetId, quantity: input.quantity, exDate: input.exDate }, today);
    await repo.updateDividend(tx, id, { ...values(input), status: input.status });
    return d.portfolioId;
  });
}

/**
 * Correct a received dividend in one step. When the money changes (amounts,
 * payment date, per-share or eligible shares) its dividend transaction is
 * reversed — kept with the reason — and the corrected one is recorded in its
 * place and linked to the record, so income and cash are counted once, from
 * the corrected values; the whole history is re-checked. Other fields (dates
 * before payment, source, verification, notes) change on the record only.
 */
export async function correctReceivedDividend(db: Database, id: number, input: InvestmentDividendCorrect, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    const d = await requireDividend(tx, id);
    const portfolio = await requirePortfolio(tx, d.portfolioId, true);
    if (!d.transactionId || d.status !== 'received') throw new FinancialRuleError('INVALID_STATE', 'هذا التوزيع غير مستلم؛ عدّله مباشرة');
    const t = await invRepo.getTransaction(tx, d.transactionId);
    if (!t || t.reversedAt) throw new NotFoundError('عملية التوزيع غير موجودة');
    notFuture(input.paymentDate, today, 'paymentDate');
    await checkNotDuplicate(tx, { assetId: d.assetId, paymentDate: input.paymentDate, perShare: input.perShare }, id);
    await checkEligible(tx, d.portfolioId, { assetId: d.assetId, quantity: input.quantity, exDate: input.exDate }, today);
    const v = values(input);
    const same = (a: string, b: string) => new FinanceDecimal(a).eq(b);
    const moneyChanged =
      !Money.of(t.grossAmount).eq(v.gross) || !Money.of(t.fees).eq(v.fees) || !Money.of(t.taxes).eq(v.taxes) || t.tradeDate !== v.paymentDate || !same(d.perShare, v.perShare) || !same(d.quantity, v.quantity);
    let transactionId = t.id;
    if (moneyChanged) {
      if (!input.reason) throw new FinancialRuleError('INVALID_INPUT', 'اكتب سبب التصحيح: تُعكس عملية التوزيع الأصلية وتُسجَّل المصححة بدلاً منها', { field: 'reason' });
      activeOnly(portfolio);
      if (v.paymentDate !== t.tradeDate) await checkNoDirectDividend(tx, d.portfolioId, d.assetId, v.paymentDate);
      // Reverse, then record the corrected transaction; the corrected history as a whole must hold.
      await invRepo.reverseTransaction(tx, t.id, input.reason);
      transactionId = (
        await insertDividendTransaction(
          tx,
          portfolio,
          { assetId: d.assetId, date: v.paymentDate, amount: v.gross, fees: v.fees, taxes: v.taxes, notes: dividendNote(v.perShare, v.quantity), requestId: null },
          t.id,
        )
      ).id;
    }
    if (!(await repo.updateReceivedDividend(tx, id, transactionId, v))) throw new FinancialRuleError('INVALID_STATE', 'هذا التوزيع غير مستلم');
    return d.portfolioId;
  });
}

/**
 * Confirm receipt: the dividend transaction is recorded on `date` (net cash
 * into the portfolio) — or an existing dividend transaction of the same
 * stock and amounts is linked instead, so it is not counted twice.
 */
export async function receiveDividend(db: Database, id: number, input: { date: IsoDate; linkTransactionId: number | null; requestId?: string | undefined }, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    const d = await requireDividend(tx, id);
    const portfolio = await requirePortfolio(tx, d.portfolioId, true);
    if (d.transactionId) {
      // A retried request finds its own result.
      const again = input.requestId ? await invRepo.findTransactionByRequestId(tx, input.requestId) : null;
      if (again && again.id === d.transactionId) return d.portfolioId;
      if (input.linkTransactionId && input.linkTransactionId === d.transactionId) return d.portfolioId;
      throw new FinancialRuleError('INVALID_STATE', 'هذا التوزيع مستلم بالفعل');
    }
    if (d.status === 'cancelled') throw new FinancialRuleError('INVALID_STATE', 'التوزيع ملغى؛ لا يمكن تسجيل استلامه');
    activeOnly(portfolio);
    if (input.linkTransactionId) {
      const t = await invRepo.getTransaction(tx, input.linkTransactionId);
      if (!t || t.portfolioId !== d.portfolioId || t.type !== 'dividend' || t.assetId !== d.assetId || t.reversedAt) {
        throw new FinancialRuleError('INVALID_REFERENCE', 'اختر عملية توزيع غير معكوسة لنفس السهم في نفس المحفظة', { field: 'linkTransactionId' });
      }
      if (await repo.dividendForTransaction(tx, t.id)) throw new FinancialRuleError('DUPLICATE', 'هذه العملية مرتبطة بسجل توزيع آخر', { field: 'linkTransactionId' });
      if (!Money.of(t.grossAmount).eq(d.gross) || !Money.of(t.fees).eq(d.fees) || !Money.of(t.taxes).eq(d.taxes)) {
        throw new FinancialRuleError(
          'INVALID_INPUT',
          `مبالغ العملية (إجمالي ${t.grossAmount}، رسوم ${t.fees}، ضرائب ${t.taxes}) تختلف عن السجل (إجمالي ${d.gross}، رسوم ${d.fees}، ضرائب ${d.taxes}). عدّل السجل ليطابقها أولاً.`,
          { field: 'linkTransactionId' },
        );
      }
      await repo.markDividendReceived(tx, id, t.id, t.tradeDate);
      return d.portfolioId;
    }
    notFuture(input.date, today, 'date');
    if (d.exDate && d.exDate > input.date) throw new FinancialRuleError('INVALID_INPUT', 'تاريخ الاستلام قبل تاريخ الاستحقاق', { field: 'date' });
    if (input.date !== d.paymentDate) await checkNotDuplicate(tx, { assetId: d.assetId, paymentDate: input.date, perShare: d.perShare }, id);
    await checkNoDirectDividend(tx, d.portfolioId, d.assetId, input.date);
    const t = await insertDividendTransaction(tx, portfolio, {
      assetId: d.assetId,
      date: input.date,
      amount: d.gross,
      fees: d.fees,
      taxes: d.taxes,
      notes: dividendNote(d.perShare, d.quantity),
      requestId: input.requestId ?? null,
    });
    if (!(await repo.markDividendReceived(tx, id, t.id, input.date))) throw new FinancialRuleError('INVALID_STATE', 'هذا التوزيع مستلم بالفعل');
    return d.portfolioId;
  });
}

/** Undo a receipt: the dividend transaction is reversed (kept with the reason) and the record is confirmed again. */
export async function undoDividendReceipt(db: Database, id: number, reason: string): Promise<number> {
  return db.transaction(async (tx) => {
    const d = await requireDividend(tx, id);
    await requirePortfolio(tx, d.portfolioId, true);
    if (!d.transactionId) throw new FinancialRuleError('INVALID_STATE', 'هذا التوزيع غير مستلم');
    const t = await invRepo.getTransaction(tx, d.transactionId);
    if (!t) throw new NotFoundError('العملية غير موجودة');
    await reverseChecked(tx, t, reason);
    return d.portfolioId;
  });
}

/** Cancel a dividend that was not received (withdrawn, or recorded by mistake): kept with the reason, never counted. */
export async function cancelDividend(db: Database, id: number, reason: string): Promise<number> {
  return db.transaction(async (tx) => {
    const d = await requireDividend(tx, id);
    await requirePortfolio(tx, d.portfolioId, true);
    if (d.transactionId) throw new FinancialRuleError('INVALID_STATE', 'التوزيع مستلم؛ ألغِ الاستلام أولاً (تُحفظ العملية معكوسة مع السبب)');
    if (!(await repo.cancelDividend(tx, id, reason))) throw new FinancialRuleError('INVALID_STATE', 'التوزيع ملغى بالفعل');
    return d.portfolioId;
  });
}

export async function deleteDividend(db: Database, id: number): Promise<number> {
  return db.transaction(async (tx) => {
    const d = await requireDividend(tx, id);
    await requirePortfolio(tx, d.portfolioId, true);
    if (d.transactionId) throw new FinancialRuleError('INVALID_STATE', 'التوزيع مستلم ومسجل كعملية؛ ألغِ الاستلام أولاً (تُحفظ العملية معكوسة مع السبب)');
    await repo.deleteDividend(tx, id);
    return d.portfolioId;
  });
}

// ---------------------------------------------------------------- journal

/** The stock and transaction must be of the same portfolio; a transaction's stock is the entry's stock. */
async function checkedJournal(q: Queryable, portfolioId: number, input: InvestmentJournalInput): Promise<InvestmentJournalInput> {
  let assetId = input.assetId;
  if (assetId) {
    const a = await invRepo.getAsset(q, assetId);
    if (!a || a.portfolioId !== portfolioId) throw new FinancialRuleError('INVALID_REFERENCE', 'السهم لا يخص هذه المحفظة', { field: 'assetId' });
  }
  if (input.transactionId) {
    const t = await invRepo.getTransaction(q, input.transactionId);
    if (!t || t.portfolioId !== portfolioId) throw new FinancialRuleError('INVALID_REFERENCE', 'العملية لا تخص هذه المحفظة', { field: 'transactionId' });
    if (t.assetId && assetId && t.assetId !== assetId) throw new FinancialRuleError('INVALID_REFERENCE', 'العملية تخص سهماً آخر', { field: 'transactionId' });
    assetId = assetId ?? t.assetId;
  }
  return { ...input, assetId };
}

async function requireJournal(q: Queryable, id: number): Promise<InvestmentJournalEntry> {
  const j = await repo.getJournal(q, id);
  if (!j) throw new NotFoundError('الملاحظة غير موجودة');
  return j;
}

export async function listJournal(q: Queryable, portfolioId: number): Promise<InvestmentJournalEntry[]> {
  await requirePortfolio(q, portfolioId);
  return repo.listJournal(q, portfolioId);
}

const MAX_JOURNAL = 1000;

export async function createJournal(db: Database, portfolioId: number, input: InvestmentJournalInput): Promise<number> {
  return db.transaction(async (tx) => {
    await requirePortfolio(tx, portfolioId, true);
    if ((await repo.listJournal(tx, portfolioId)).length >= MAX_JOURNAL) throw new FinancialRuleError('INVALID_STATE', `الحد الأقصى ${MAX_JOURNAL} ملاحظة لكل محفظة`);
    return repo.insertJournal(tx, portfolioId, await checkedJournal(tx, portfolioId, input));
  });
}

export async function updateJournal(db: Database, id: number, input: InvestmentJournalInput): Promise<number> {
  return db.transaction(async (tx) => {
    const j = await requireJournal(tx, id);
    await requirePortfolio(tx, j.portfolioId, true);
    await repo.updateJournal(tx, id, await checkedJournal(tx, j.portfolioId, input));
    return j.portfolioId;
  });
}

export async function deleteJournal(db: Database, id: number): Promise<number> {
  return db.transaction(async (tx) => {
    const j = await requireJournal(tx, id);
    await repo.deleteJournal(tx, id);
    return j.portfolioId;
  });
}

// ---------------------------------------------------------------- what-if scenarios

const MAX_SCENARIOS = 20;

async function checkedScenario(q: Queryable, portfolioId: number, input: InvestmentScenarioInput, exceptId?: number) {
  const ids = new Set((await invRepo.listAssets(q, portfolioId)).map((a) => a.id));
  input.items.forEach((it, i) => {
    if (!ids.has(it.assetId)) throw new FinancialRuleError('INVALID_REFERENCE', 'السهم لا يخص هذه المحفظة', { field: `items.${i}.assetId` });
  });
  if (await repo.scenarioNameTaken(q, portfolioId, input.name, exceptId)) throw new FinancialRuleError('DUPLICATE', 'يوجد سيناريو بنفس الاسم', { field: 'name' });
}

export async function listScenarios(q: Queryable, portfolioId: number): Promise<InvestmentScenario[]> {
  await requirePortfolio(q, portfolioId);
  return repo.listScenarios(q, portfolioId);
}

/** Saves the scenario's price changes only — nothing is traded, valued or recorded. */
export async function createScenario(db: Database, portfolioId: number, input: InvestmentScenarioInput): Promise<number> {
  return db.transaction(async (tx) => {
    await requirePortfolio(tx, portfolioId, true);
    if ((await repo.countScenarios(tx, portfolioId)) >= MAX_SCENARIOS) throw new FinancialRuleError('INVALID_STATE', `الحد الأقصى ${MAX_SCENARIOS} سيناريو لكل محفظة`);
    await checkedScenario(tx, portfolioId, input);
    return repo.insertScenario(tx, portfolioId, input);
  });
}

async function requireScenario(q: Queryable, id: number) {
  const s = await repo.getScenario(q, id);
  if (!s) throw new NotFoundError('السيناريو غير موجود');
  return s;
}

export async function updateScenario(db: Database, id: number, input: InvestmentScenarioInput): Promise<number> {
  return db.transaction(async (tx) => {
    const s = await requireScenario(tx, id);
    await requirePortfolio(tx, s.portfolioId, true);
    await checkedScenario(tx, s.portfolioId, input, id);
    await repo.updateScenario(tx, id, input);
    return s.portfolioId;
  });
}

export async function deleteScenario(db: Database, id: number): Promise<number> {
  return db.transaction(async (tx) => {
    const s = await requireScenario(tx, id);
    await repo.deleteScenario(tx, id);
    return s.portfolioId;
  });
}

// ---------------------------------------------------------------- rebalancing

/** Every stock of the portfolio with the shares held and the price that values it (none: null). */
function rebalanceHoldings(l: Loaded, c: Computed) {
  const held = new Map(c.holdings.map((h) => [h.asset.id, h]));
  return l.assets.map((a) => {
    const h = held.get(a.id);
    const last = c.series.get(a.id)?.at(-1);
    return { assetId: a.id, name: a.name, symbol: a.symbol, quantity: h?.quantity ?? '0', price: h?.open ? (h.price?.price ?? null) : (last?.price ?? null) };
  });
}

export async function getRebalance(q: Queryable, market: MarketData, portfolioId: number, today: IsoDate): Promise<InvestmentRebalanceView> {
  const portfolio = await requirePortfolio(q, portfolioId);
  const row = await repo.getPlan(q, portfolioId);
  if (!row) return { portfolioId, plan: null, result: null };
  const { l, c } = await loadComputed(q, market, portfolio, today, 'latest');
  const ids = new Set(l.assets.map((a) => a.id));
  // A stock removed since is dropped from the saved targets.
  const plan: RebalancePlan & { updatedAt: string } = { ...row, targets: row.targets.filter((t) => ids.has(t.assetId)) };
  return { portfolioId, plan, result: rebalance(rebalanceHoldings(l, c), c.figures.cash, plan) };
}

export async function savePlan(db: Database, portfolioId: number, plan: RebalancePlan): Promise<void> {
  await db.transaction(async (tx) => {
    await requirePortfolio(tx, portfolioId, true);
    const ids = new Set((await invRepo.listAssets(tx, portfolioId)).map((a) => a.id));
    plan.targets.forEach((t, i) => {
      if (!ids.has(t.assetId)) throw new FinancialRuleError('INVALID_REFERENCE', 'السهم لا يخص هذه المحفظة', { field: `targets.${i}.assetId` });
    });
    await repo.upsertPlan(tx, portfolioId, { targets: [...plan.targets], cashPercent: plan.cashPercent, remainderToCash: plan.remainderToCash, wholeShares: plan.wholeShares });
  });
}

export async function deletePlan(db: Database, portfolioId: number): Promise<void> {
  await db.transaction(async (tx) => {
    await requirePortfolio(tx, portfolioId, true);
    await repo.deletePlan(tx, portfolioId);
  });
}

// ---------------------------------------------------------------- benchmarks

export async function benchmarkStatuses(q: Queryable, market: MarketData): Promise<BenchmarkStatus[]> {
  const out: BenchmarkStatus[] = [];
  const manual = await repo.latestManualIndexCloses(q);
  for (const b of MARKET_BENCHMARKS) {
    const symbol = market.benchmarks?.find((x) => x.id === b.id);
    const base: BenchmarkStatus = {
      id: b.id,
      name: b.name,
      currency: b.currency,
      kind: b.kind,
      group: b.group,
      description: b.description,
      manualLast: manual.get(b.id) ?? null,
      state: market.state,
      provider: market.providerId,
      providerName: market.providerName,
      dataType: market.dataType,
      last: null,
      previous: null,
      change: null,
      changePercent: null,
      retrievedAt: null,
    };
    if (market.state !== 'active' || !market.providerId) {
      out.push(base);
      continue;
    }
    if (!symbol) {
      out.push({ ...base, state: 'no_symbol' });
      continue;
    }
    const closes = await repo.latestBenchmarkCloses(q, b.id, market.providerId);
    const last = closes.at(-1);
    const prev = closes.length > 1 ? closes[0]! : null;
    if (!last) {
      out.push({ ...base, state: 'no_data' });
      continue;
    }
    const change = prev ? new FinanceDecimal(last.close).minus(prev.close) : null;
    out.push({
      ...base,
      dataType: last.dataType,
      last: { date: last.date, close: last.close },
      previous: prev ? { date: prev.date, close: prev.close } : null,
      change: change ? change.toDecimalPlaces(4, FinanceDecimal.ROUND_HALF_UP).toFixed(4) : null,
      changePercent: prev && change ? toPercentString(change.dividedBy(prev.close)) : null,
      retrievedAt: last.retrievedAt,
    });
  }
  return out;
}

/**
 * An index's closes since a date, for comparisons: the provider's when one is active and supplies the index, otherwise
 * the values you entered yourself. Never mixed within one series (two sources can differ in level); never filled in.
 */
export async function benchmarkPoints(q: Queryable, market: MarketData, id: MarketBenchmarkId, since: IsoDate): Promise<BenchmarkPoint[]> {
  if (market.state === 'active' && market.providerId && market.benchmarks?.some((b) => b.id === id)) {
    const provider = (await repo.benchmarkCloses(q, id, market.providerId, since)).map((r) => ({ date: r.date, close: r.close }));
    if (provider.length) return provider;
  }
  return repo.manualIndexPoints(q, id, since);
}

/**
 * An index's history for its chart: every stored close (index points),
 * oldest first — trading days only, nothing filled in — with the status that
 * explains an empty chart. Shown only while the provider is active and
 * licensed, like every other provider figure.
 */
export async function indexHistory(q: Queryable, market: MarketData, id: MarketBenchmarkId): Promise<MarketIndexHistory> {
  const status = (await benchmarkStatuses(q, market)).find((b) => b.id === id)!;
  const points = status.state === 'active' && market.providerId ? await repo.indexObservations(q, id, market.providerId) : [];
  return { status, unit: 'points', points, manual: await repo.manualIndexCloses(q, id) };
}

/** Enter or correct your own value of an index for a day (index points); the change is recorded. */
export async function setManualIndexClose(db: Database, market: MarketData, id: MarketBenchmarkId, input: MarketIndexManualCloseInput, today: IsoDate): Promise<MarketIndexHistory> {
  notFuture(input.date, today, 'date');
  return db.transaction(async (tx) => {
    assertTypedIndexValue((await autoIndices(tx)).get(id), input.date);
    await repo.setManualIndexClose(tx, id, input.date, input.close);
    return indexHistory(tx, market, id);
  });
}

/** Remove your value of an index for a day; the removal is recorded. */
export async function removeManualIndexClose(db: Database, market: MarketData, id: MarketBenchmarkId, date: IsoDate): Promise<MarketIndexHistory> {
  return db.transaction(async (tx) => {
    assertTypedIndexValue((await autoIndices(tx)).get(id), date);
    if (!(await repo.removeManualIndexClose(tx, id, date))) throw new NotFoundError('لا توجد قيمة مسجلة لهذا اليوم');
    return indexHistory(tx, market, id);
  });
}

// ---------------------------------------------------------------- performance and risk

/**
 * `priceHistory`: the whole history (the page, the reports). The decision check passes its window
 * (decisionPrices): then the risk figures (portfolio and each stock, from the one-year start on) and the
 * periods that start inside the window are exactly the whole history's; the "since inception" period and the
 * number of recorded values are not, and the decision check reads neither.
 */
export async function performanceAnalysis(
  q: Queryable,
  market: MarketData,
  portfolioId: number,
  today: IsoDate,
  custom: { from?: IsoDate | undefined; to?: IsoDate | undefined },
  priceHistory: PriceHistory = 'all',
): Promise<InvestmentPerformanceAnalysis> {
  const portfolio = await requirePortfolio(q, portfolioId);
  const { l, c } = await loadComputed(q, market, portfolio, today, priceHistory);
  const series = fullSeries(l, c, today);
  const benchmark = (await benchmarkStatuses(q, market)).find((b) => b.id === 'EGX30')!;
  const firstDate = series.find((p) => p.value !== null)?.date ?? null;
  const closes = firstDate ? await benchmarkPoints(q, market, 'EGX30', addDays(firstDate, -30)) : [];
  const compare = (period: ReturnPeriod | 'custom', from: IsoDate | null, to: IsoDate): InvestmentPeriodComparison => {
    const r = periodReturn(series, from, to, { minStart: portfolio.performanceMinStart });
    const bm = r.available && closes.length ? benchmarkReturn(closes, r.baselineDate!, r.endDate!) : null;
    return { ...r, period, benchmark: bm, difference: bm?.available ? benchmarkDifference(r.twr, bm.percent) : null };
  };
  const customTo = custom.to && custom.to < today ? custom.to : today;
  const riskFrom = custom.from ?? periodStart('1y', today);
  const riskTo = custom.from || custom.to ? customTo : today;
  const { steps, baselineDate } = stepsInPeriod(series, riskFrom, riskTo);
  const open = c.holdings.filter((h) => h.open);
  const weight = new Map(c.allocation.items.map((i) => [i.assetId, i.weight]));
  const lastUpdate = open.map((h) => (h.price?.source === 'provider' ? h.price.retrievedAt : (h.manualPrice?.updatedAt ?? null))).filter((x): x is string => x !== null).sort().at(-1) ?? null;
  return {
    portfolioId,
    currency: 'EGP',
    asOf: today,
    valuationMode: portfolio.valuationMode,
    periods: RETURN_PERIODS.map((p) => compare(p, periodStart(p, today), today)),
    custom: custom.from || custom.to ? compare('custom', custom.from ?? null, customTo) : null,
    benchmark,
    risk: riskFromSteps(steps, baselineDate, riskFrom, riskTo),
    stocks: open.map((h) => {
      const s = priceSteps(adjustedTo(l, h.asset.id, c.series.get(h.asset.id) ?? [], riskTo), riskFrom, riskTo);
      // Only these two figures are read per stock (the same computation, without the index series and months).
      const r = volatilityAndDrawdown(s.steps, s.baselineDate);
      return {
        assetId: h.asset.id,
        name: h.asset.name,
        symbol: h.asset.symbol,
        weight: weight.get(h.asset.id) ?? null,
        priceSource: h.price?.source ?? 'manual',
        observations: s.steps.length,
        volatility: r.volatility,
        maxDrawdown: r.maxDrawdown,
      };
    }),
    coverage: {
      firstDate,
      lastDate: series.filter((p) => p.value !== null).at(-1)?.date ?? null,
      points: series.filter((p) => p.value !== null).length,
      openHoldings: open.length,
      unpricedHoldings: c.figures.unpricedHoldings,
      staleHoldings: c.figures.staleHoldings,
      manualPrices: open.some((h) => h.price?.source === 'manual'),
      lastUpdate,
    },
  };
}

// ---------------------------------------------------------------- dividend reinvestment

export async function reinvestmentAnalysis(
  q: Queryable,
  market: MarketData,
  portfolioId: number,
  today: IsoDate,
  f: { from?: IsoDate | undefined; to?: IsoDate | undefined; wholeShares: boolean },
): Promise<InvestmentReinvestmentAnalysis> {
  const portfolio = await requirePortfolio(q, portfolioId);
  const { l, c } = await loadComputed(q, market, portfolio, today);
  const to = f.to && f.to < today ? f.to : today;
  const from = f.from ?? null;
  const records = await repo.listDividends(q, portfolioId);
  const eligibleByTx = new Map(records.filter((r) => r.transactionId).map((r) => [r.transactionId!, r.quantity]));
  const dividends = l.transactions.filter((t) => t.type === 'dividend' && !t.reversedAt && t.tradeDate <= to && (!from || t.tradeDate > from));
  const atEnd = replayInvestments(l.transactions, { upTo: to, events: l.events }).state;
  const stocks: InvestmentReinvestmentAnalysis['stocks'] = [];
  for (const a of l.assets) {
    const own = dividends.filter((t) => t.assetId === a.id);
    if (!own.length) continue;
    const prices = adjustedTo(l, a.id, (c.series.get(a.id) ?? []).filter((p) => p.date <= to), to);
    const end = prices.at(-1);
    const result = dividendReinvestment({
      dividends: own.map((t) => {
        const eligible = eligibleByTx.get(t.id) ?? replayInvestments(l.transactions, { upTo: addDays(t.tradeDate, -1), events: l.events }).state.holdings.get(a.id)?.quantity.toFixed() ?? null;
        return { transactionId: t.id, date: t.tradeDate, net: t.netAmount, eligibleQuantity: eligible && new FinanceDecimal(eligible).gt(0) ? eligible : null };
      }),
      prices,
      quantityAtEnd: atEnd.holdings.get(a.id)?.quantity.toFixed() ?? '0',
      endPrice: end ? { price: end.price, date: end.date } : null,
      wholeShares: f.wholeShares,
    });
    stocks.push({ ...result, assetId: a.id, name: a.name, symbol: a.symbol });
  }
  const ok = stocks.filter((s) => s.available);
  const retained = Money.sum(ok.map((s) => s.retained.value));
  const reinvested = Money.sum(ok.map((s) => s.reinvested.value));
  return {
    portfolioId,
    from,
    to,
    wholeShares: f.wholeShares,
    stocks,
    totals: { retained: retained.toString(), reinvested: reinvested.toString(), difference: reinvested.minus(retained).toString(), stocks: ok.length },
  };
}

// ---------------------------------------------------------------- news

export async function getNews(q: Queryable, market: MarketData, f: { portfolioId?: number | undefined; symbol?: string | undefined; from?: IsoDate | undefined; to?: IsoDate | undefined }, limit = 50): Promise<MarketNewsView> {
  const news = market.news ?? NO_NEWS;
  const [assets, portfolios] = await Promise.all([invRepo.listAssets(q), invRepo.listPortfolios(q)]);
  const names = new Map(portfolios.map((p) => [p.id, p.name]));
  // Only verified tickers (from the provider's symbol list) can be matched to articles.
  const tracked = assets.filter((a) => a.securityId !== null && a.symbol && (!f.portfolioId || a.portfolioId === f.portfolioId) && (!f.symbol || a.symbol === f.symbol));
  const symbols = [...new Set(tracked.map((a) => a.symbol!))];
  const view: MarketNewsView = { state: news.state, provider: news.providerId, providerName: news.providerName, lastRun: null, trackedSymbols: symbols.length, articles: [] };
  if (news.state !== 'active' || !news.providerId) return view;
  const [rows, lastRun] = await Promise.all([repo.newsFor(q, news.providerId, symbols, { from: f.from, to: f.to, limit }), repo.lastRunOf(q, news.providerId, 'news')]);
  return {
    ...view,
    lastRun,
    articles: rows.map((r) => ({
      id: r.id,
      headline: r.headline,
      source: r.sourceName,
      url: r.url,
      publishedAt: r.publishedAt,
      retrievedAt: r.retrievedAt,
      symbols: r.symbols,
      related: tracked
        .filter((a) => r.symbols.includes(a.symbol!))
        .map((a) => ({ assetId: a.id, name: a.name, symbol: a.symbol!, portfolioId: a.portfolioId, portfolioName: names.get(a.portfolioId) ?? '' })),
    })),
  };
}

// ---------------------------------------------------------------- dashboard

/**
 * The dashboard's investment widget: the overview totals (the very numbers
 * of GET /api/investments), the largest holdings, received dividends, the
 * combined time-weighted performance, indices and headlines.
 */
/** The periods of the dashboard's combined return. */
const DASHBOARD_PERIODS = ['1m', '3m', 'ytd', '1y'] as const;

/**
 * The prices the dashboard needs from a portfolio. Valued by holdings: from the latest day with a price on or
 * before the earliest period start. Each period's return starts at the last point on or before its start, which
 * is that day or later, so every point a return uses is in the window (and "since inception" is decided the
 * same way: a real point on or before the start exists in both). Valued by statements: its series uses no
 * price — the latest values the holdings.
 */
const dashboardPrices =
  (today: IsoDate) =>
  (p: InvestmentPortfolio): PriceHistory => {
    if (p.valuationMode !== 'holdings') return 'latest';
    const earliest = DASHBOARD_PERIODS.map((x) => periodStart(x, today)!).sort()[0]!;
    return { window: { upTo: earliest, dates: 1 } };
  };

/**
 * A portfolio's value series as the dashboard needs it: the whole series, or — with a price window — exactly its
 * points from the window's start on (each point is computed from that day's holdings and prices alone, so these
 * are the very points of the whole series; the engine is asked for that many latest points).
 */
function dashboardSeries(l: Loaded, c: Computed, today: IsoDate): PerformancePoint[] {
  const since = typeof l.priceHistory === 'object' && 'since' in l.priceHistory ? l.priceHistory.since : null;
  if (!since) return fullSeries(l, c, today);
  // The series' days from `since` on, by performanceSeries' own rule (transactions, events, prices; holdings mode).
  const days = new Set<IsoDate>();
  for (const t of l.transactions) if (!t.reversedAt && t.tradeDate <= today && t.tradeDate >= since) days.add(t.tradeDate);
  for (const e of l.events) if (e.date <= today && e.date >= since) days.add(e.date);
  for (const list of c.series.values()) for (const p of list) if (p.date <= today && p.date >= since) days.add(p.date);
  const points = performanceSeries(
    l.portfolio.valuationMode,
    l.transactions,
    c.series,
    l.valuations.map((v) => ({ valuationDate: v.valuationDate, value: v.value })),
    today,
    Math.max(days.size, 1),
    l.events,
  );
  return points.filter((p) => p.date >= since);
}

/** `priceHistory` 'all': the same dashboard from the whole price history (the equivalence tests compare the two). */
export async function dashboard(q: Queryable, market: MarketData, today: IsoDate, priceHistory?: 'all'): Promise<InvestmentDashboard> {
  const { overview, items } = await overviewWith(q, market, today, priceHistory ?? dashboardPrices(today));
  const active = items.filter((i) => i.l.portfolio.status === 'active');
  const holdings: DashboardHolding[] = active
    .flatMap(({ l, c }) =>
      c.holdings
        .filter((h) => h.open)
        .map((h) => {
          const dc = dayChange([{ quantity: h.quantity, points: c.series.get(h.asset.id) ?? [] }], today);
          return {
            portfolioId: l.portfolio.id,
            portfolioName: l.portfolio.name,
            assetId: h.asset.id,
            name: h.asset.name,
            symbol: h.asset.symbol,
            quantity: h.quantity,
            price: h.price ? { price: h.price.price, date: h.price.date, source: h.price.source, dataType: h.price.dataType, stale: h.price.stale } : null,
            dayChange: dc.available ? { value: dc.value!, percent: dc.percent, previousDate: dc.previousDate! } : null,
            marketValue: h.marketValue,
            priced: !!h.price,
            unrealized: h.price ? h.unrealized : null,
            unrealizedPercent: h.price ? h.unrealizedPercent : null,
          };
        }),
    )
    .sort((a, b) => Money.of(b.marketValue).compare(a.marketValue) || a.name.localeCompare(b.name, 'ar'));
  const dividendTxs = active.flatMap(({ l }) => l.transactions.filter((t) => t.type === 'dividend' && !t.reversedAt));
  const sumSince = (from: IsoDate | null) => Money.sum(dividendTxs.filter((t) => !from || t.tradeDate >= from).map((t) => t.netAmount)).toString();
  const seriesList = active.map(({ l, c }) => dashboardSeries(l, c, today));
  const combinable = seriesList.filter((s) => s.every((p) => p.value !== null));
  const combined = combineSeries(combinable);
  const open = holdings;
  return {
    asOf: today,
    totals: overview.totals,
    holdings: holdings.slice(0, 6),
    dividends: { ytd: sumSince(`${today.slice(0, 4)}-01-01`), last12m: sumSince(addDays(today, -364)), all: sumSince(null) },
    performance: DASHBOARD_PERIODS.map((period) => {
      const r = periodReturn(combined, periodStart(period, today), today);
      return { period, twr: r.twr, available: r.available, startsAtInception: r.startsAtInception, endDate: r.endDate, capitalReturn: r.capitalReturn ?? null, gain: r.gain, smallStart: r.smallStart ?? null };
    }),
    performanceExcluded: seriesList.length - combinable.length,
    indices: await benchmarkStatuses(q, market),
    news: { ...(await getNews(q, market, {}, 4)) },
    market: overview.market,
    prices: {
      latestDate: open.map((h) => h.price?.date ?? '').sort().at(-1) || null,
      manual: open.filter((h) => h.price?.source === 'manual').length,
      provider: open.filter((h) => h.price?.source === 'provider').length,
      stale: open.filter((h) => h.price?.stale).length,
      unpriced: open.filter((h) => !h.price).length,
    },
  };
}
