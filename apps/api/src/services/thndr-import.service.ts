/**
 * Thndr statement import into one portfolio: a preview of exactly what would be recorded, then the import itself.
 *
 * - Each statement row gets a request id derived from the portfolio and the row's content (and its occurrence), so
 *   importing the same statement again — or a newer one that repeats older rows — never records a row twice.
 * - A row that is already in the portfolio as a record you entered by hand (same type, date, stock, quantity and
 *   price; or same type, date and amount) is shown as "already recorded" and not imported again.
 * - The whole history is replayed with the new rows before anything is written, the same check every transaction
 *   passes: selling more shares than recorded (a bonus share or split not entered yet) or cash going below zero
 *   refuses the import, with the reason, and nothing is written.
 * - Stocks of the statement not in the portfolio are added (named from the EGX list where the symbol is known).
 * Nothing is sent anywhere; the file is read in memory and not stored.
 */
import { createHash } from 'node:crypto';
import {
  FinanceDecimal,
  FinancialRuleError,
  type InvestmentTransaction,
  type IsoDate,
  Money,
  egxCompanyName,
  type CorporateEvent,
  type ThndrBonus,
  type ThndrEntry,
  addDays,
  assertNoViolations,
  corporateActionSchema,
  type ThndrImportResult,
  type ThndrPlan,
  type ThndrPlanEntry,
  parseThndr,
  replayInvestments,
  thndrCashEffect,
  transactionNet,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import * as repo from '../repositories/investments.repo';
import * as actionsRepo from '../repositories/investment-actions.repo';
import { eventsOf, requirePortfolio } from './investments.service';

export interface ThndrTables {
  orders: string[][];
  transactions: string[][];
}

/** The most rows one import takes (a few years of an active account is well under it). */
export const THNDR_MAX_ROWS = 5000;
const SYMBOL = /^[A-Z0-9.]{1,20}$/;

/** A UUID-shaped id from a hash: the same row of the same portfolio always gets the same one. */
const requestIdOf = (text: string) => {
  const h = createHash('sha256').update(text).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const same = (a: string | null, b: string | null) => a !== null && b !== null && new FinanceDecimal(a).eq(b);

interface Prepared {
  plan: ThndrPlan;
  /** The entries to record, each with its request id and the stock key it belongs to. */
  toRecord: { entry: ThndrPlanEntry; requestId: string; stockKey: string | null }[];
  /** Stock key (symbol, or the statement's name when it isn't a valid symbol) → existing asset id. */
  assetOf: Map<string, number>;
}

/** A statement symbol → how the stock is found / added: a valid ticker as its symbol, anything else (KORA_r1 — a
 *  rights line) as its name. */
const stockKey = (s: string | null) => (s ? s.toUpperCase() : null);

async function prepare(q: Queryable, portfolioId: number, tables: ThndrTables, today: IsoDate, bonuses: readonly ThndrBonus[]): Promise<Prepared> {
  await requirePortfolio(q, portfolioId);
  if (tables.orders.length + tables.transactions.length > THNDR_MAX_ROWS) throw new FinancialRuleError('INVALID_INPUT', `الحد ${THNDR_MAX_ROWS} صف في الاستيراد الواحد؛ قسّم الكشف على فترات`);
  const parsed = parseThndr(tables.orders, tables.transactions);
  const issues = [...parsed.issues];
  const future = parsed.entries.filter((e) => e.date > today);
  for (const e of future) issues.push({ sheet: e.sheet, row: e.row, message: 'تاريخ في المستقبل — لم يُستورد', level: 'skipped' });
  const entries = parsed.entries.filter((e) => e.date <= today);

  const assets = await repo.listAssets(q, portfolioId);
  const assetOf = new Map<string, number>();
  for (const a of assets) {
    if (a.symbol) assetOf.set(a.symbol.toUpperCase(), a.id);
    if (!assetOf.has(a.name.toUpperCase())) assetOf.set(a.name.toUpperCase(), a.id);
  }
  const history = (await repo.listTransactions(q, portfolioId)).filter((t) => !t.reversedAt);
  const { rows: ids } = await q.query<{ id: number; request_id: string }>(
    'SELECT id, request_id::text AS request_id FROM investment_transactions WHERE portfolio_id = $1 AND request_id IS NOT NULL AND reversed_at IS NULL',
    [portfolioId],
  );
  const byRequest = new Set(ids.map((r) => r.request_id));
  // Each row's id: its content and its occurrence (two identical orders on the same day are two rows).
  const occurrences = new Map<string, number>();
  const requestIds = entries.map((e) => {
    const n = (occurrences.get(e.signature) ?? 0) + 1;
    occurrences.set(e.signature, n);
    return requestIdOf(`thndr:${portfolioId}:${e.signature}:${n}`);
  });
  const planIds = new Set(requestIds);
  // Records you entered by hand, each matched to one statement row at most; rows this statement imported before are
  // never taken for one.
  const used = new Set<number>(ids.filter((r) => planIds.has(r.request_id)).map((r) => r.id));
  const findManual = (e: ThndrEntry, assetId: number | null): InvestmentTransaction | undefined =>
    history.find((t) => {
      if (used.has(t.id) || t.type !== e.type || t.tradeDate !== e.date) return false;
      if (e.type === 'buy' || e.type === 'sell') return t.assetId === assetId && same(t.quantity, e.quantity) && same(t.unitPrice, e.unitPrice);
      if (e.type === 'dividend' && e.symbol && assetId !== null && t.assetId !== null && t.assetId !== assetId) return false;
      return same(t.grossAmount, e.amount);
    });

  const planned: ThndrPlanEntry[] = [];
  const toRecord: Prepared['toRecord'] = [];
  for (const [i, e] of entries.entries()) {
    const requestId = requestIds[i]!;
    const key = stockKey(e.symbol);
    const assetId = key ? (assetOf.get(key) ?? null) : null;
    let status: ThndrPlanEntry['status'] = 'new';
    if (byRequest.has(requestId)) status = 'imported';
    else {
      const m = findManual(e, assetId);
      if (m) {
        used.add(m.id);
        status = 'existing';
      }
    }
    const p = { ...e, status };
    planned.push(p);
    if (status === 'new') toRecord.push({ entry: p, requestId, stockKey: key });
  }

  // Stocks to add: every statement stock of a new row that isn't in the portfolio.
  const newKeys = [...new Set(toRecord.map((r) => r.stockKey).filter((k): k is string => k !== null && !assetOf.has(k)))].sort();
  const newStocks = newKeys.map((k) => ({ symbol: k, name: SYMBOL.test(k) ? (egxCompanyName(k) ?? k) : k }));

  // Replay the whole history with the new rows (new stocks under temporary ids) — the check every transaction passes.
  const temp = new Map(newKeys.map((k, i) => [k, -(i + 1)]));
  const idOf = (k: string | null) => (k === null ? null : (assetOf.get(k) ?? temp.get(k)!));
  const candidates = toRecord.map((r, i) => ({ ...valuesOf(portfolioId, r.entry, idOf(r.stockKey), r.requestId), id: Number.MAX_SAFE_INTEGER - toRecord.length + i, createdAt: '', reversedAt: null, reversalReason: null })) as unknown as InvestmentTransaction[];
  const events = await eventsOf(q, portfolioId);
  const before = replayInvestments(history, { events }).state;
  const nameOf = (id: number) => assets.find((a) => a.id === id)?.name ?? newKeys.find((k) => temp.get(k) === id) ?? `#${id}`;
  const violations: ThndrPlan['violations'] = [];

  // Bonus shares the statement leaves out (Thndr lists the orders only): each as free shares received on its date,
  // applied like a recorded bonus — the eligible shares are the ones held at the end of the day before.
  const bonusEvents: CorporateEvent[] = [];
  const bonusPlans: ThndrPlan['bonuses'] = [];
  for (const [i, b] of [...bonuses].sort((x, y) => x.date.localeCompare(y.date)).entries()) {
    const key = stockKey(b.symbol)!;
    const assetId = assetOf.get(key) ?? temp.get(key);
    if (assetId === undefined) {
      violations.push({ date: b.date, symbol: key, message: `منحة «${key}»: السهم غير موجود في الكشف ولا في المحفظة` });
      continue;
    }
    const held = replayInvestments([...history, ...candidates], { upTo: addDays(b.date, -1), events: [...events, ...bonusEvents] }).state.holdings.get(assetId)?.quantity ?? new FinanceDecimal(0);
    if (!held.gt(0)) {
      violations.push({ date: b.date, symbol: key, message: `منحة «${key}» بتاريخ ${b.date}: لا أسهم مسجلة قبل هذا التاريخ` });
      continue;
    }
    const eligible = held.toFixed();
    bonusEvents.push({ id: -1000 - i, kind: 'bonus', date: b.date, assetId, eligible, ratioNew: b.shares, ratioBase: eligible, fraction: 'round_down', cashInLieu: '0.00' });
    bonusPlans.push({ symbol: key, date: b.date, shares: b.shares, eligible });
  }
  const after = replayInvestments([...history, ...candidates], { events: [...events, ...bonusEvents] });
  const seenShares = new Set<number>();
  for (const v of after.violations) {
    if (v.code === 'INSUFFICIENT_SHARES') {
      if (seenShares.has(v.assetId)) continue; // the first sale that fails says it; later ones follow from it
      seenShares.add(v.assetId);
      violations.push({ date: v.date, symbol: nameOf(v.assetId), message: `بيع ${v.requested} سهم من «${nameOf(v.assetId)}» بتاريخ ${v.date} والمسجل وقتها ${v.held} فقط: سجّل أولاً الأسهم المجانية أو التجزئة اللي ناقصة من الكشف (من «الإجراءات المؤسسية»)، ثم استورد تاني.` });
    } else if (v.code === 'NEGATIVE_CASH') {
      if (violations.some((x) => x.symbol === null)) continue;
      const after = seenShares.size ? ' — غالبًا نتيجة البيع المرفوض أعلاه (حصيلته لم تدخل النقدية)؛ يُحل معه' : ': الكشف ناقص إيداعات قبل هذا التاريخ، أو المحفظة فيها عمليات مسجلة يدويًا تختلف عن الكشف';
      violations.push({ date: v.date, symbol: null, message: `نقدية المحفظة تصبح ${v.cash} بتاريخ ${v.date}${after}.` });
    } else violations.push({ date: 'date' in v ? (v as { date: IsoDate }).date : today, symbol: null, message: 'قاعدة مالية لا تتحقق مع هذه العمليات' });
  }
  const counts: ThndrPlan['counts'] = { new: 0, existing: 0, imported: 0, byType: {} };
  for (const p of planned) {
    counts[p.status]++;
    if (p.status === 'new') counts.byType[p.type] = (counts.byType[p.type] ?? 0) + 1;
  }
  return {
    plan: {
      portfolioId,
      entries: planned,
      counts,
      newStocks,
      issues,
      checks: parsed.checks,
      matchedCashRows: parsed.matchedCashRows,
      violations,
      bonuses: bonusPlans,
      cashBefore: Money.of(before.cash.toString()).toString(),
      cashAfter: violations.length ? null : Money.of(before.cash.toString()).plus(thndrCashEffect(toRecord.map((r) => r.entry))).toString(),
      firstDate: parsed.firstDate,
      lastDate: parsed.lastDate,
    },
    toRecord,
    assetOf,
  };
}

function valuesOf(portfolioId: number, e: ThndrEntry, assetId: number | null, requestId: string): repo.TransactionValues {
  const trade = e.type === 'buy' || e.type === 'sell';
  const gross = Money.of(e.amount).toString();
  const fees = trade ? Money.of(e.fees).toString() : '0.00';
  return {
    portfolioId,
    assetId: trade || e.type === 'dividend' ? assetId : null,
    type: e.type,
    tradeDate: e.date,
    tradeTime: e.time,
    quantity: trade ? e.quantity : null,
    unitPrice: trade ? e.unitPrice : null,
    grossAmount: gross,
    fees,
    taxes: '0.00',
    netAmount: transactionNet(e.type, gross, fees, '0.00'),
    notes: `ثاندر: ${e.label}`,
    feeCategory: e.type === 'fee' ? (e.feeCategory ?? null) : null,
    walletId: null,
    requestId,
    correctsId: null,
  };
}

export async function previewThndr(q: Queryable, portfolioId: number, tables: ThndrTables, today: IsoDate, bonuses: readonly ThndrBonus[] = []): Promise<ThndrPlan> {
  return (await prepare(q, portfolioId, tables, today, bonuses)).plan;
}

/**
 * Record the new rows, add the new stocks and apply the bonus shares you entered — in one database transaction:
 * all of them, or nothing. The rows are written first, then the bonuses (a bonus needs the shares it is given on),
 * and the whole history is replayed once more before the transaction commits; any broken rule rolls it all back.
 */
export async function importThndr(db: Database, portfolioId: number, tables: ThndrTables, today: IsoDate, bonuses: readonly ThndrBonus[] = []): Promise<ThndrImportResult> {
  const result = await db.transaction(async (tx) => {
    const portfolio = await requirePortfolio(tx, portfolioId, true);
    if (portfolio.status !== 'active') throw new FinancialRuleError('INVALID_STATE', 'المحفظة الاستثمارية مؤرشفة؛ أعد تفعيلها أولاً');
    const { plan, toRecord, assetOf } = await prepare(tx, portfolioId, tables, today, bonuses);
    if (plan.violations.length) throw new FinancialRuleError('INVALID_STATE', plan.violations[0]!.message, { violations: plan.violations.length });
    if (!toRecord.length && !plan.bonuses.length) return { recorded: 0, stocksAdded: 0, bonusesAdded: 0 };
    for (const s of plan.newStocks) {
      const valid = SYMBOL.test(s.symbol);
      const id = await repo.insertAsset(tx, { portfolioId, name: s.name.slice(0, 120), symbol: valid ? s.symbol : null, securityId: null, priceSource: 'manual', sector: null });
      assetOf.set(s.symbol, id);
    }
    const values = toRecord.map((r) => valuesOf(portfolioId, r.entry, r.stockKey ? assetOf.get(r.stockKey)! : null, r.requestId));
    values.sort((a, b) => a.tradeDate.localeCompare(b.tradeDate) || (a.tradeTime ?? '').localeCompare(b.tradeTime ?? ''));
    for (const v of values) await repo.insertTransactionOnce(tx, v);
    for (const b of plan.bonuses) {
      const input = corporateActionSchema.parse({
        actionType: 'bonus',
        assetId: assetOf.get(b.symbol),
        effectiveDate: b.date,
        ratioNew: b.shares,
        ratioBase: b.eligible,
        eligibleQuantity: b.eligible,
        notes: 'أسهم مجانية أُدخلت مع استيراد كشف ثاندر',
        requestId: requestIdOf(`thndr-bonus:${portfolioId}:${b.symbol}:${b.date}:${b.shares}`),
      });
      if (await actionsRepo.findByRequest(tx, input.requestId!)) continue;
      const id = await actionsRepo.insertAction(tx, portfolioId, input);
      await actionsRepo.setStatus(tx, id, 'announced', 'applied');
    }
    // The same check every transaction passes, over the whole history as it is now written.
    const names = new Map((await repo.listAssets(tx, portfolioId)).map((a) => [a.id, a.name]));
    assertNoViolations(replayInvestments(await repo.listTransactions(tx, portfolioId), { events: await eventsOf(tx, portfolioId) }).violations, (id) => names.get(id) ?? `#${id}`);
    return { recorded: values.length, stocksAdded: plan.newStocks.length, bonusesAdded: plan.bonuses.length };
  });
  return { ...result, plan: await previewThndr(db, portfolioId, tables, today) };
}
