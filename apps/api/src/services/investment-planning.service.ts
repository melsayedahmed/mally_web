/**
 * Investment goals, the realized profit / loss report and concentration
 * alerts. Every figure comes from the same loaded portfolios and engine
 * replay as the investments pages (overviewWith / loadComputed), so a goal,
 * the report and a portfolio page always agree. Nothing here records a
 * transaction, moves a wallet or changes a holding.
 */
import {
  CONCENTRATION_LEVEL_LABELS,
  FinanceDecimal,
  type ConcentrationReport,
  DIVIDEND_GOAL_PERIOD_LABELS,
  FinancialRuleError,
  type InvestmentConcentrationAlert,
  type InvestmentConcentrationView,
  type InvestmentGoal,
  type InvestmentGoalAction,
  type InvestmentGoalInput,
  type InvestmentPortfolio,
  type InvestmentRealizedQuery,
  type InvestmentRealizedReport,
  type IsoDate,
  MAX_INVESTMENT_GOALS,
  Money,
  type MoneyString,
  type RealizedSale,
  addDays,
  concentrationMessage,
  dividendGoalAmount,
  dividendWindowStart,
  filterRealized,
  goalProgress,
  goalState,
  planConcentrationAlerts,
  realizedCsvRows,
  realizedSummary,
  toCsv,
  toPercentString,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { runAsTenant } from '../db/tenant';
import { NotFoundError } from '../lib/errors';
import type { MarketData } from '../market-data/provider';
import * as repo from '../repositories/investment-planning.repo';
import * as investmentsRepo from '../repositories/investments.repo';
import { type Computed, type Loaded, loadComputed, overviewWith, requirePortfolio } from './investments.service';

type Item = { l: Loaded; c: Computed };

// ---------------------------------------------------------------- sales and dividends from the replay

/** Every completed (non-reversed) sale of the given portfolios, with its realized result from the engine. */
/** Every realized sale (and cash paid for fractions) of the given portfolios — the realized report's rows. */
export function salesOf(items: readonly Item[]): RealizedSale[] {
  const out: RealizedSale[] = [];
  for (const { l, c } of items) {
    const txs = new Map(l.transactions.map((t) => [t.id, t]));
    const assets = new Map(l.assets.map((a) => [a.id, a]));
    for (const s of c.state.sales.values()) {
      const t = txs.get(s.transactionId)!;
      const a = assets.get(s.assetId);
      out.push({
        kind: 'sale',
        provisional: s.provisional,
        transactionId: s.transactionId,
        portfolioId: l.portfolio.id,
        portfolioName: l.portfolio.name,
        portfolioArchived: l.portfolio.status === 'archived',
        assetId: s.assetId,
        assetName: a?.name ?? `#${s.assetId}`,
        symbol: a?.security?.symbol ?? a?.symbol ?? null,
        symbolVerified: Boolean(a?.security),
        date: t.tradeDate,
        quantity: s.quantity,
        unitPrice: t.unitPrice!,
        gross: t.grossAmount,
        fees: t.fees,
        taxes: t.taxes,
        proceeds: s.proceeds,
        costOfSold: s.costOfSold,
        averageCost: s.averageCost,
        realized: s.realized,
        returnPercent: toPercentString(Money.of(s.realized).ratioTo(s.costOfSold)),
      });
    }
    // Cash paid for fractions of shares by corporate actions: realized like a sale of the fraction.
    for (const f of c.state.cashInLieu.values()) {
      const a = assets.get(f.assetId);
      out.push({
        kind: 'cash_in_lieu',
        provisional: f.provisional,
        transactionId: -f.eventId,
        portfolioId: l.portfolio.id,
        portfolioName: l.portfolio.name,
        portfolioArchived: l.portfolio.status === 'archived',
        assetId: f.assetId,
        assetName: a?.name ?? `#${f.assetId}`,
        symbol: a?.security?.symbol ?? a?.symbol ?? null,
        symbolVerified: Boolean(a?.security),
        date: f.date,
        quantity: f.fraction,
        unitPrice: new FinanceDecimal(f.fraction).gt(0) ? new FinanceDecimal(f.proceeds).dividedBy(f.fraction).toDecimalPlaces(4, FinanceDecimal.ROUND_HALF_UP).toFixed(4) : '0.0000',
        gross: f.proceeds,
        fees: '0.00',
        taxes: '0.00',
        proceeds: f.proceeds,
        costOfSold: f.costOfSold,
        averageCost: '0.0000',
        realized: f.realized,
        returnPercent: toPercentString(Money.of(f.realized).ratioTo(f.costOfSold)),
      });
    }
    // Subscription rights sold: they carry no cost, so the net proceeds are realized in full.
    for (const r of c.state.rightsSales.values()) {
      const t = txs.get(r.transactionId)!;
      const a = assets.get(r.assetId);
      out.push({
        kind: 'rights_sale',
        provisional: false,
        transactionId: r.transactionId,
        portfolioId: l.portfolio.id,
        portfolioName: l.portfolio.name,
        portfolioArchived: l.portfolio.status === 'archived',
        assetId: r.assetId,
        assetName: a?.name ?? `#${r.assetId}`,
        symbol: a?.security?.symbol ?? a?.symbol ?? null,
        symbolVerified: Boolean(a?.security),
        date: t.tradeDate,
        quantity: r.quantity,
        unitPrice: t.unitPrice!,
        gross: t.grossAmount,
        fees: t.fees,
        taxes: t.taxes,
        proceeds: r.proceeds,
        costOfSold: '0.00',
        averageCost: '0.0000',
        realized: r.proceeds,
        returnPercent: null,
      });
    }
  }
  return out;
}

/** Received dividends (dividend transactions that were not reversed): net of fees and withheld taxes. */
export function dividendsOf(items: readonly Item[]) {
  return items.flatMap(({ l }) =>
    l.transactions
      .filter((t) => t.type === 'dividend' && !t.reversedAt)
      .map((t) => ({ portfolioId: l.portfolio.id, portfolioName: l.portfolio.name, assetId: t.assetId, date: t.tradeDate, gross: t.grossAmount, fees: t.fees, taxes: t.taxes, net: t.netAmount })),
  );
}

// ---------------------------------------------------------------- goals

const BASIS: Record<InvestmentGoal['goalType'], string> = {
  portfolio_value: 'القيمة الحالية للمحفظة كما في صفحتها: الأسهم بأحدث سعر مسجل + النقدية داخل المحفظة.',
  combined_value: 'مجموع القيم الحالية للمحافظ، كل سهم محسوب مرة واحدة في محفظته.',
  realized_profit: 'صافي نتائج البيع: صافي المتحصل (بعد الرسوم والضرائب) ناقص متوسط تكلفة الأسهم المباعة. لا يشمل التوزيعات ولا الأرباح غير المحققة.',
  dividend_income: 'التوزيعات المستلمة فعلاً (المسجلة كعمليات توزيع) بعد الرسوم والضرائب.',
};

function measureGoal(g: repo.GoalRow, items: readonly Item[], today: IsoDate): { current: MoneyString | null; caveats: string[]; basis: string; portfolios: readonly Item[] } {
  const caveats: string[] = [];
  const linked = g.portfolioIds.length > 0;
  const byId = new Map(items.map((i) => [i.l.portfolio.id, i]));
  const selected = g.portfolioIds.map((id) => byId.get(id)).filter((i): i is Item => Boolean(i));
  let basis = BASIS[g.goalType];

  if (g.goalType === 'portfolio_value' || g.goalType === 'combined_value') {
    const scope = linked ? selected : items.filter((i) => i.l.portfolio.status === 'active');
    if (g.goalType === 'portfolio_value' && !scope.length) return { current: null, caveats: ['المحفظة المرتبطة بهذا الهدف لم تعد موجودة. عدّل الهدف واختر محفظة.'], basis, portfolios: [] };
    const valued = scope.filter((i) => i.c.figures.value !== null);
    const unvalued = scope.length - valued.length;
    if (unvalued) caveats.push(`${unvalued === 1 ? 'محفظة واحدة' : `${unvalued} محافظ`} بتقييم يدوي بدون قيمة مسجلة بعد — غير محسوبة.`);
    const unpriced = scope.reduce((n, i) => n + i.c.figures.unpricedHoldings, 0);
    const stale = scope.reduce((n, i) => n + i.c.figures.staleHoldings, 0);
    if (unpriced) caveats.push(`${unpriced} سهم بدون سعر مسجل محسوب بتكلفته في القيمة.`);
    if (stale) caveats.push(`${stale} سعر قديم — القيمة قد لا تعكس السوق الآن.`);
    for (const i of valued) if (i.c.figures.valueSource === 'manual_valuation') caveats.push(`«${i.l.portfolio.name}»: من التقييم اليدوي بتاريخ ${i.c.figures.valuationDate}.`);
    return { current: valued.length ? Money.sum(valued.map((i) => i.c.figures.value!)).toString() : null, caveats, basis, portfolios: scope };
  }

  const scope = linked ? selected : items;
  if (g.goalType === 'realized_profit') {
    const sales = salesOf(scope).filter((s) => !g.startDate || s.date >= g.startDate);
    basis += g.startDate ? ` المبيعات من ${g.startDate}.` : ' كل المبيعات المسجلة.';
    if (!sales.length) caveats.push('لا توجد عمليات بيع في النطاق بعد.');
    return { current: Money.sum(sales.map((s) => s.realized)).toString(), caveats, basis, portfolios: scope };
  }

  const period = g.dividendPeriod!;
  const from = dividendWindowStart(period, today, g.startDate);
  basis += ` الفترة: ${DIVIDEND_GOAL_PERIOD_LABELS[period]}${from ? ` (من ${from} حتى ${today})` : ''}.`;
  if (period === 'monthly_average') {
    const first = scope.flatMap((i) => i.l.transactions.filter((t) => !t.reversedAt)).reduce<IsoDate | null>((m, t) => (m === null || t.tradeDate < m ? t.tradeDate : m), null);
    if (first && first > from!) caveats.push('عمر المحافظ أقل من 12 شهراً، فالمتوسط الشهري مقسوم على 12 وقد يكون أقل من الفعلي.');
  }
  const received = dividendsOf(scope).map((d) => ({ date: d.date, net: d.net }));
  return { current: dividendGoalAmount(received, period, today, g.startDate), caveats, basis, portfolios: scope };
}

function toGoal(g: repo.GoalRow, items: readonly Item[], today: IsoDate): InvestmentGoal {
  const m = measureGoal(g, items, today);
  const progress = goalProgress(m.current, g.targetAmount, today, g.targetDate);
  const names = new Map(items.map((i) => [i.l.portfolio.id, i.l.portfolio]));
  return {
    id: g.id,
    name: g.name,
    goalType: g.goalType,
    targetAmount: g.targetAmount,
    targetDate: g.targetDate,
    startDate: g.startDate,
    dividendPeriod: g.dividendPeriod,
    notes: g.notes,
    status: g.status,
    state: goalState(g.status, progress.reached),
    lockedAt: g.lockedAt,
    lockedAmount: g.lockedAmount,
    portfolios: g.portfolioIds.flatMap((id) => {
      const p = names.get(id);
      return p ? [{ id, name: p.name, archived: p.status === 'archived' }] : [];
    }),
    allPortfolios: g.portfolioIds.length === 0 && g.goalType !== 'portfolio_value',
    progress,
    basis: m.basis,
    caveats: m.caveats,
    measuredAt: today,
    createdAt: g.createdAt,
    updatedAt: g.updatedAt,
  };
}

export async function listGoals(q: Queryable, market: MarketData, today: IsoDate): Promise<InvestmentGoal[]> {
  const rows = await repo.listGoals(q);
  if (!rows.length) return [];
  const { items } = await overviewWith(q, market, today, 'latest');
  return rows.map((g) => toGoal(g, items, today));
}

async function requireGoal(q: Queryable, id: number, forUpdate = false): Promise<repo.GoalRow> {
  const g = await repo.getGoal(q, id, forUpdate);
  if (!g) throw new NotFoundError('الهدف غير موجود');
  return g;
}

async function checkPortfolios(q: Queryable, ids: readonly number[]): Promise<void> {
  for (const id of ids) {
    try {
      await requirePortfolio(q, id);
    } catch (err) {
      if (err instanceof NotFoundError) throw new FinancialRuleError('INVALID_REFERENCE', 'المحفظة المختارة غير موجودة', { field: 'portfolioIds' });
      throw err;
    }
  }
}

export async function createGoal(db: Database, input: InvestmentGoalInput): Promise<number> {
  return db.transaction(async (tx) => {
    if ((await repo.countGoals(tx)) >= MAX_INVESTMENT_GOALS) throw new FinancialRuleError('INVALID_STATE', `الحد الأقصى ${MAX_INVESTMENT_GOALS} هدفاً`);
    await checkPortfolios(tx, input.portfolioIds);
    const id = await repo.insertGoal(tx, input);
    await repo.setGoalPortfolios(tx, id, input.portfolioIds);
    return id;
  });
}

/** Changing what a locked goal measures (type, target, portfolios, period, start) returns it to active. */
export async function updateGoal(db: Database, id: number, input: InvestmentGoalInput): Promise<void> {
  await db.transaction(async (tx) => {
    const g = await requireGoal(tx, id, true);
    await checkPortfolios(tx, input.portfolioIds);
    const sameIds = [...input.portfolioIds].sort((a, b) => a - b).join(',') === g.portfolioIds.join(',');
    const measureChanged =
      g.goalType !== input.goalType || !Money.of(g.targetAmount).eq(input.targetAmount) || !sameIds || g.dividendPeriod !== input.dividendPeriod || g.startDate !== input.startDate;
    await repo.updateGoal(tx, id, input, measureChanged);
    if (!sameIds) await repo.setGoalPortfolios(tx, id, input.portfolioIds);
  });
}

export async function goalAction(db: Database, market: MarketData, id: number, action: InvestmentGoalAction, today: IsoDate): Promise<void> {
  await db.transaction(async (tx) => {
    const g = await requireGoal(tx, id, true);
    if (action === 'lock') {
      if (g.status !== 'active') throw new FinancialRuleError('INVALID_STATE', 'يمكن تثبيت هدف نشط فقط');
      const { items } = await overviewWith(tx, market, today, 'latest');
      const goal = toGoal(g, items, today);
      if (!goal.progress.reached || goal.progress.current === null) throw new FinancialRuleError('INVALID_STATE', 'الهدف لم يتحقق بعد؛ يمكن تثبيته كمُنجز عند الوصول إلى المستهدف');
      return repo.setGoalStatus(tx, id, 'locked', { amount: goal.progress.current });
    }
    if (action === 'unlock') {
      if (g.status !== 'locked') throw new FinancialRuleError('INVALID_STATE', 'الهدف غير مثبت');
      return repo.setGoalStatus(tx, id, 'active', null);
    }
    if (action === 'archive') {
      if (g.status === 'archived') throw new FinancialRuleError('INVALID_STATE', 'الهدف مؤرشف بالفعل');
      return repo.setGoalStatus(tx, id, 'archived');
    }
    if (g.status !== 'archived') throw new FinancialRuleError('INVALID_STATE', 'الهدف غير مؤرشف');
    return repo.setGoalStatus(tx, id, g.lockedAt ? 'locked' : 'active');
  });
}

export async function deleteGoal(db: Database, id: number): Promise<void> {
  await db.transaction(async (tx) => {
    await requireGoal(tx, id, true);
    await repo.deleteGoal(tx, id);
  });
}

// ---------------------------------------------------------------- realized report

async function realizedRows(q: Queryable, market: MarketData, today: IsoDate) {
  const { items } = await overviewWith(q, market, today, 'latest');
  return { items, all: salesOf(items) };
}

export async function realizedReport(q: Queryable, market: MarketData, today: IsoDate, f: InvestmentRealizedQuery): Promise<InvestmentRealizedReport> {
  const { items, all } = await realizedRows(q, market, today);
  const rows = filterRealized(all, f);
  const divs = dividendsOf(items).filter((d) => (!f.portfolioId || d.portfolioId === f.portfolioId) && (!f.assetId || d.assetId === f.assetId) && (!f.from || d.date >= f.from) && (!f.to || d.date <= f.to));
  const byPortfolio = new Map<number, { portfolioId: number; portfolioName: string; net: Money }>();
  for (const d of divs) {
    const e = byPortfolio.get(d.portfolioId) ?? { portfolioId: d.portfolioId, portfolioName: d.portfolioName, net: Money.zero() };
    e.net = e.net.plus(d.net);
    byPortfolio.set(d.portfolioId, e);
  }
  const sold = new Map<string, InvestmentRealizedReport['assets'][number]>();
  for (const s of all) sold.set(`${s.portfolioId}:${s.assetId}`, { id: s.assetId, portfolioId: s.portfolioId, name: s.assetName, symbol: s.symbol });
  const dates = all.map((s) => s.date).sort();
  return {
    filters: f,
    rows,
    summary: realizedSummary(rows),
    dividends: {
      count: divs.length,
      gross: Money.sum(divs.map((d) => d.gross)).toString(),
      fees: Money.sum(divs.map((d) => d.fees)).toString(),
      taxes: Money.sum(divs.map((d) => d.taxes)).toString(),
      net: Money.sum(divs.map((d) => d.net)).toString(),
      byPortfolio: [...byPortfolio.values()].map((e) => ({ portfolioId: e.portfolioId, portfolioName: e.portfolioName, net: e.net.toString() })),
    },
    portfolios: items.map((i) => ({ id: i.l.portfolio.id, name: i.l.portfolio.name, archived: i.l.portfolio.status === 'archived' })),
    assets: [...sold.values()].sort((a, b) => a.name.localeCompare(b.name, 'ar')),
    firstSaleDate: dates[0] ?? null,
    lastSaleDate: dates.at(-1) ?? null,
  };
}

/** CSV of exactly the rows (and totals) the report shows for the same filters. */
export async function realizedCsv(q: Queryable, market: MarketData, today: IsoDate, f: InvestmentRealizedQuery): Promise<string> {
  const { all } = await realizedRows(q, market, today);
  return toCsv(realizedCsvRows(filterRealized(all, f)));
}

// ---------------------------------------------------------------- concentration

const RESOLVED_SHOWN_DAYS = 30;

function toAlert(r: repo.ConcentrationAlertRow): InvestmentConcentrationAlert {
  return {
    id: r.id,
    portfolioId: r.portfolioId,
    portfolioName: r.portfolioName,
    scope: r.scope,
    key: r.subjectKey,
    label: r.label,
    level: r.level,
    weight: r.weight,
    threshold: r.threshold,
    state: r.state,
    priceDate: r.priceDate,
    stale: r.stale,
    complete: r.complete,
    message: concentrationMessage({ scope: r.scope, label: r.label, weight: r.weight, threshold: r.threshold }, r.portfolioName),
    detectedAt: r.detectedAt,
    checkedAt: r.checkedAt,
    acknowledgedAt: r.acknowledgedAt,
    resolvedAt: r.resolvedAt,
  };
}

function notificationText(p: InvestmentPortfolio, b: ConcentrationReport['breaches'][number], report: ConcentrationReport) {
  const parts = [concentrationMessage(b, p.name)];
  if (b.priceDate) parts.push(`التقييم بأسعار حتى ${b.priceDate}${b.stale ? ' (يشمل سعراً قديماً)' : ''}.`);
  if (!report.complete) parts.push('بعض الأسهم بلا سعر حالي موثوق، فالنسب غير مكتملة.');
  parts.push('تنبيه للتوعية بالتركّز فقط، وليس حكماً على السهم أو توصية بالبيع أو الشراء.');
  return { title: `${CONCENTRATION_LEVEL_LABELS[b.level]}: تركّز في «${p.name}»`, message: parts.join(' ') };
}

/**
 * Bring the stored alerts of one portfolio in line with its current
 * breaches (portfolio locked by the caller). New and reopened alerts notify
 * once per episode; the same figures again change nothing that notifies.
 */
async function applyConcentration(tx: Queryable, p: InvestmentPortfolio, report: ConcentrationReport): Promise<{ notified: number }> {
  const stored = await repo.listConcentrationAlerts(tx, p.id);
  const changes = planConcentrationAlerts(
    stored.map((s) => ({ id: s.id, scope: s.scope, key: s.subjectKey, state: s.state, level: s.level, weight: s.weight, acknowledgedWeight: s.acknowledgedWeight, acknowledgedLevel: s.acknowledgedLevel })),
    report.breaches,
  );
  let notified = 0;
  for (const ch of changes) {
    if (ch.kind === 'resolve') {
      await repo.resolveConcentrationAlert(tx, ch.id);
      continue;
    }
    if (ch.kind === 'update') {
      await repo.refreshConcentrationAlert(tx, ch.id, ch.breach, report.complete);
      continue;
    }
    const id = ch.kind === 'create' ? await repo.insertConcentrationAlert(tx, p.id, ch.breach, report.complete) : (await repo.reopenConcentrationAlert(tx, ch.id, ch.breach, report.complete), ch.id);
    if (id === null) continue;
    const { title, message } = notificationText(p, ch.breach, report);
    if (await repo.notifyConcentrationAlert(tx, id, title, message)) notified++;
  }
  return { notified };
}

/** One portfolio's concentration and its alerts (checked against the current figures first; archived portfolios are not checked). */
export async function concentrationView(db: Database, market: MarketData, portfolioId: number, today: IsoDate): Promise<InvestmentConcentrationView> {
  return db.transaction(async (tx) => {
    const p = await requirePortfolio(tx, portfolioId, true);
    const { c } = await loadComputed(tx, market, p, today, 'latest');
    const checked = p.status === 'active';
    if (checked) await applyConcentration(tx, p, c.concentration);
    const since = addDays(today, -RESOLVED_SHOWN_DAYS);
    const rows = (await repo.listConcentrationAlerts(tx, portfolioId)).filter((r) => r.state !== 'resolved' || (r.resolvedAt ?? '').slice(0, 10) >= since);
    const order = { open: 0, acknowledged: 1, resolved: 2 } as const;
    rows.sort((a, b) => order[a.state] - order[b.state] || Number(b.weight) - Number(a.weight));
    return { portfolioId, report: c.concentration, alerts: rows.map(toAlert), checked };
  });
}

export async function acknowledgeConcentration(db: Database, id: number): Promise<number> {
  return db.transaction(async (tx) => {
    const a = await repo.getConcentrationAlert(tx, id);
    if (!a) throw new NotFoundError('التنبيه غير موجود');
    await requirePortfolio(tx, a.portfolioId, true);
    if (!(await repo.acknowledgeConcentrationAlert(tx, id))) throw new FinancialRuleError('INVALID_STATE', 'هذا التنبيه ليس نشطاً');
    return a.portfolioId;
  });
}

export async function setConcentrationSettings(db: Database, id: number, s: { stockWarning: string; stockHigh: string; sectorWarning: string }): Promise<void> {
  await db.transaction(async (tx) => {
    await requirePortfolio(tx, id, true);
    await investmentsRepo.updatePortfolio(tx, id, { concentration_limit: s.stockWarning, concentration_high_limit: s.stockHigh, sector_limit: s.sectorWarning });
  });
}

/**
 * Daily job (after the market-data refresh): re-check concentration of
 * active portfolios that hold provider-priced stocks, each in its own user
 * scope. Manual prices are checked when the portfolio is opened.
 */
export async function evaluateAllConcentration(db: Database, market: MarketData, today: IsoDate, onError?: (userId: number, err: unknown) => void): Promise<{ portfolios: number; notified: number }> {
  const out = { portfolios: 0, notified: 0 };
  if (market.state !== 'active') return out;
  const { rows } = await db.query<{ user_id: number; portfolio_id: number }>(
    `SELECT DISTINCT p.user_id, p.id AS portfolio_id FROM investment_portfolios p JOIN investment_assets a ON a.portfolio_id = p.id
      WHERE p.status = 'active' AND a.price_source = 'provider' ORDER BY 1, 2`,
  );
  for (const { user_id, portfolio_id } of rows) {
    try {
      const r = await runAsTenant(db, user_id, async (t) => {
        const p = await requirePortfolio(t, portfolio_id, true);
        const { c } = await loadComputed(t, market, p, today, 'latest');
        return applyConcentration(t, p, c.concentration);
      });
      out.portfolios++;
      out.notified += r.notified;
    } catch (err) {
      onError?.(user_id, err);
    }
  }
  return out;
}

