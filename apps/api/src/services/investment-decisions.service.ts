/**
 * Investment Decision Intelligence: one current decision per held stock, its
 * price targets, stops and partial-exit quantities, and the portfolio summary.
 *
 * The report reuses the Risk & Exit Manager's own run (replay figures,
 * concentration, performance volatility, scanner signals, restated daily bars),
 * so both pages read the same numbers. Reading it writes nothing.
 *
 * Monitoring (after a price is saved, and in the daily refresh with an active
 * provider) stores each held stock's last decision and sends an in-app
 * notification only when the decision changes materially, a target is
 * touched or a stop is triggered — each once (dedupe key). It never records a
 * trade, quantity, price, balance or XP.
 */
import {
  type DecisionReport,
  DECISION_LABELS,
  DEFAULT_EXIT_RULES,
  type ExitRules,
  type HoldingDecision,
  type InvestmentPortfolio,
  type IsoDate,
  decisionSummary,
  holdingDecision,
  materialChange,
  stockIndicators,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { runAsTenant } from '../db/tenant';
import type { MarketData } from '../market-data/provider';
import * as repo from '../repositories/investment-decisions.repo';
import { decisionPrices, riskWithPerformance } from './investment-intelligence.service';
import { type PriceHistory, joinWindows, requirePortfolio, withComputedMemo } from './investments.service';

/**
 * `priceHistory`: what to load — the decision window (decisionPrices; every decision, target, stop and summary is
 * exactly the whole history's), possibly joined with a window the caller computes next from the same load.
 * The records are loaded once for the whole run (the risk report and the performance analysis share them).
 */
async function build(
  q: Queryable,
  market: MarketData,
  portfolioId: number,
  today: IsoDate,
  now: Date,
  priceHistory: PriceHistory = decisionPrices(today),
): Promise<{ report: Omit<DecisionReport, 'holdings'>; rows: HoldingDecision[] }> {
  const run = await withComputedMemo(() => riskWithPerformance(q, market, portfolioId, today, now, priceHistory));
  const rules: ExitRules = (await repo.getExitRules(q, portfolioId)) ?? DEFAULT_EXIT_RULES;
  const decidedAt = now.toISOString();
  const rows = run.report.holdings.map((h) => {
    const bars = run.bars.get(h.assetId) ?? [];
    const engineHolding = run.c.holdings.find((x) => x.asset.id === h.assetId);
    const opened = run.l.transactions.filter((t) => t.assetId === h.assetId).map((t) => t.tradeDate).sort()[0] ?? null;
    return holdingDecision({
      assetId: h.assetId,
      name: h.name,
      symbol: h.symbol,
      quantity: h.quantity,
      averageCost: h.averageCost,
      unrealized: h.unrealized,
      unrealizedPercent: h.unrealizedPercent,
      weight: h.weight,
      concentration: h.level,
      concentrationHigh: run.report.concentration.settings.stockHigh,
      price: h.priced ? h.price : null,
      priceDate: engineHolding?.price?.date ?? null,
      priceTime: engineHolding?.price?.time ?? null,
      provenance: h.provenance,
      bars,
      indicators: stockIndicators(bars),
      bullishSignals: run.bullish.get(h.assetId) ?? [],
      bearishSignals: h.bearishSignals,
      stepStdev: h.volatility.available ? h.volatility.stepStdev : null,
      annualVolatility: h.volatility.available ? h.volatility.annualized : null,
      openedOn: opened,
      rules,
      decidedAt,
    });
  });
  return {
    rows,
    report: {
      portfolioId,
      name: run.report.name,
      calculatedAt: decidedAt,
      rules,
      summary: decisionSummary(rows, run.report.stocksValue, run.report.value),
      risk: { score: run.report.score.score, level: run.report.score.level, coverage: run.report.score.coverage },
    },
  };
}

/**
 * The decision report of one portfolio (read-only: the stored states only say what changed and when).
 * `priceHistory` 'all': the same report from the whole price history (the equivalence tests compare the two).
 */
export async function decisionReport(q: Queryable, market: MarketData, portfolioId: number, today: IsoDate, now: Date = new Date(), priceHistory?: 'all'): Promise<DecisionReport> {
  await requirePortfolio(q, portfolioId);
  const [{ report, rows }, states] = await Promise.all([build(q, market, portfolioId, today, now, priceHistory), repo.listStates(q, portfolioId)]);
  return {
    ...report,
    holdings: rows
      .map((r) => ({ ...r, previous: states.get(r.assetId)?.decision ?? null, changedAt: states.get(r.assetId)?.changedAt ?? null }))
      .sort((a, b) => b.urgency - a.urgency || a.name.localeCompare(b.name)),
  };
}

export async function setExitRules(db: Database, portfolioId: number, rules: ExitRules): Promise<void> {
  await db.transaction(async (tx) => {
    await requirePortfolio(tx, portfolioId, true);
    await repo.setExitRules(tx, portfolioId, rules);
  });
}

/** An exact share price (trailing zeros dropped) in EGP. */
const priceText = (p: string) => `${p.includes('.') ? p.replace(/0+$/, '').replace(/\.$/, '') : p} ج.م`;
const stockName = (r: HoldingDecision) => `«${r.name}»${r.symbol ? ` (${r.symbol})` : ''}`;
const priceLine = (r: HoldingDecision) => `السعر ${priceText(r.price ?? '0')} بتاريخ ${r.priceDate ?? '—'}${r.priceTime ? ` ${r.priceTime}` : ''} (${r.provenance?.source === 'provider' ? 'مزود الأسعار' : 'سعر أدخلته'})`;
const NOTE = 'هذا تحليل لبياناتك المسجلة وليس توصية مؤكدة، ولا يُنفَّذ أي بيع تلقائيًا.';

/**
 * `monitorDecisions` after a price write committed on its own: in its own transaction (savepoint), under the
 * portfolio's lock and reading only once it holds it, so checks for the same portfolio run one at a time and
 * the last one sees every saved price (two overlapping checks can never leave an older evaluation in place).
 * `next`: the prices of what the caller computes right after from the same load (the portfolio page): the one
 * load, made under the lock, then holds both.
 */
export function monitorDecisionsLocked(
  db: Database,
  market: MarketData,
  portfolioId: number,
  today: IsoDate,
  next?: (p: InvestmentPortfolio) => PriceHistory,
): Promise<{ evaluated: number; notified: number }> {
  return db.transaction(async (tx) => {
    const p = await requirePortfolio(tx, portfolioId, true);
    return monitorDecisions(tx, market, portfolioId, today, new Date(), next ? joinWindows(decisionPrices(today), next(p)) : undefined);
  });
}

/**
 * Re-evaluate a portfolio's held stocks and notify what changed. Returns how
 * many notifications were created. Safe to run repeatedly: an unchanged
 * decision, target or stop notifies nothing new.
 */
export async function monitorDecisions(
  q: Queryable,
  market: MarketData,
  portfolioId: number,
  today: IsoDate,
  now: Date = new Date(),
  priceHistory?: PriceHistory,
): Promise<{ evaluated: number; notified: number }> {
  const portfolio = await requirePortfolio(q, portfolioId);
  if (portfolio.status !== 'active') return { evaluated: 0, notified: 0 };
  const { rows } = await build(q, market, portfolioId, today, now, priceHistory);
  const before = await repo.listStates(q, portfolioId);
  let notified = 0;
  for (const r of rows) {
    const prev = before.get(r.assetId) ?? null;
    const state = await repo.saveState(q, { portfolioId, assetId: r.assetId, decision: r.decision, price: r.price, priceDate: r.priceDate });
    if (materialChange(prev?.decision ?? null, r.decision)) {
      const created = await repo.notifyDecision(
        q,
        r.assetId,
        `change:${state.episode}`,
        `قرار ${stockName(r)}: ${DECISION_LABELS[r.decision]}`,
        `تغيّر القرار من «${DECISION_LABELS[prev!.decision]}» إلى «${DECISION_LABELS[r.decision]}». ${priceLine(r)}. ${r.action.kind !== 'none' ? `الكمية المقترحة ${r.action.quantity} سهم من ${r.quantity}. ` : ''}${NOTE}`,
      );
      if (created) notified++;
    }
    if (r.price === null || r.provenance?.freshness === 'stale') continue;
    for (const t of r.targets.filter((x) => x.reached)) {
      const created = await repo.notifyDecision(
        q,
        r.assetId,
        `target:${t.n}:${t.price}`,
        `${stockName(r)} لمس الهدف ${t.n}`,
        `${priceLine(r)} عند الهدف ${t.n} (${priceText(t.price)}) أو أعلى. لمس السعر للهدف ليس تنفيذًا لبيع ولم تُسجَّل أي عملية. قاعدتك: بيع ${t.exitPercent}% (${t.exitQuantity} سهم). ${NOTE}`,
      );
      if (created) notified++;
    }
    // One stop notice per event: the level that set the decision (your maximum loss, then the trailing stop, then support).
    const stops = [r.maxLossStop, r.trailing?.active ? r.trailing : null, r.decision === 'stop_loss' ? r.stop : null].filter((s) => s?.triggered).slice(0, 1);
    for (const s of stops) {
      const created = await repo.notifyDecision(
        q,
        r.assetId,
        `stop:${s!.method}:${s!.price}`,
        `${stockName(r)}: وصل إلى مستوى وقف ${s!.method === 'max_loss' ? 'أقصى خسارة' : s!.method === 'trailing' ? 'متحرك' : 'الخسارة'}`,
        `${priceLine(r)} عند مستوى الوقف ${priceText(s!.price)} أو أقل. لم يُنفَّذ أي بيع؛ القرار لك. ${NOTE}`,
      );
      if (created) notified++;
    }
  }
  await repo.deleteStatesExcept(q, portfolioId, rows.map((r) => r.assetId));
  return { evaluated: rows.length, notified };
}

/**
 * Daily job (after the market-data refresh): re-evaluate the active portfolios
 * that hold provider-priced stocks, each in its own user scope. Without an
 * active provider nothing new arrives; manual prices are evaluated when saved.
 */
export async function evaluateAllDecisions(db: Database, market: MarketData, today: IsoDate, onError?: (userId: number, err: unknown) => void): Promise<{ portfolios: number; notified: number }> {
  const out = { portfolios: 0, notified: 0 };
  if (market.state !== 'active') return out;
  const { rows } = await db.query<{ user_id: number; portfolio_id: number }>(
    `SELECT DISTINCT p.user_id, p.id AS portfolio_id FROM investment_portfolios p JOIN investment_assets a ON a.portfolio_id = p.id
      WHERE p.status = 'active' AND a.price_source = 'provider' AND a.security_id IS NOT NULL ORDER BY p.user_id, p.id`,
  );
  for (const { user_id, portfolio_id } of rows) {
    try {
      const r = await runAsTenant(db, user_id, (t) => monitorDecisions(t, market, portfolio_id, today));
      out.portfolios++;
      out.notified += r.notified;
    } catch (err) {
      onError?.(user_id, err);
    }
  }
  return out;
}
