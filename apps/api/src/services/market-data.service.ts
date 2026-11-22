/**
 * EGX market data entered by hand, in bulk (phase 1 of the EGX upgrade): the price sheet of everything you hold or
 * held, bulk saves of end-of-day prices (typed, pasted from Excel or a CSV file), bulk index values, and the raw /
 * split-adjusted / total-return series of a stock with the jumps that look like unrecorded corporate actions.
 *
 * Price records only: transactions, quantities, cost basis and wallets are never touched. A bulk save is all or nothing:
 * every row is checked first, and one bad row saves none (the screen shows which and why).
 */
import {
  type AdjustedPoint,
  type AdjustmentNote,
  type BulkIndexClosesInput,
  type BulkPriceMethod,
  type BulkPriceRow,
  type BulkPriceSheetRow,
  type BulkPricesResult,
  type BulkRowIssue,
  type DividendEvent,
  FinanceDecimal,
  type InvestmentAssetType,
  type IsoDate,
  MARKET_BENCHMARKS,
  type SuspectedAction,
  adjustedSeries,
  bulkPriceRowSchema,
  eventPriceFactor,
  suspectedActions,
  t,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { awardWithSave } from '../gamification/engine';
import type { MarketData } from '../market-data/provider';
import * as insightsRepo from '../repositories/investment-insights.repo';
import * as repo from '../repositories/investments.repo';
import { evaluateAlerts, loadComputed, overviewWith, requireAsset, requirePortfolio } from './investments.service';

// ---------------------------------------------------------------- the sheet

/**
 * Everything priced by hand in your active portfolios, one row per symbol (the same stock in two portfolios is one row,
 * saved to both) or per asset without a symbol; open positions first, then closed ones (their prices feed the
 * "if I had held" review), each with its latest recorded price.
 */
export async function bulkPriceSheet(q: Queryable, market: MarketData, today: IsoDate): Promise<BulkPriceSheetRow[]> {
  const { items } = await overviewWith(q, market, today);
  const rows = new Map<string, BulkPriceSheetRow & { qty: FinanceDecimal }>();
  for (const { l, c } of items) {
    if (l.portfolio.status !== 'active') continue;
    for (const h of c.holdings) {
      const a = h.asset;
      const key = a.symbol ? `S:${a.symbol}` : `A:${a.id}`;
      const lastRec = l.manual.filter((p) => p.assetId === a.id && p.priceTime === null).at(-1) ?? null;
      const row = rows.get(key) ?? {
        key,
        symbol: a.symbol,
        name: a.name,
        assetIds: [],
        portfolios: [],
        assetType: a.assetType,
        quantity: '0',
        qty: new FinanceDecimal(0),
        last: null,
      };
      row.assetIds.push(a.id);
      if (!row.portfolios.some((p) => p.id === l.portfolio.id)) row.portfolios.push({ id: l.portfolio.id, name: l.portfolio.name });
      row.qty = row.qty.plus(h.quantity);
      if (lastRec && (!row.last || lastRec.priceDate > row.last.date)) {
        row.last = { date: lastRec.priceDate, price: lastRec.price, open: lastRec.open, high: lastRec.high, low: lastRec.low, volume: lastRec.volume };
      }
      rows.set(key, row);
    }
  }
  return [...rows.values()]
    .map(({ qty, ...r }) => ({ ...r, quantity: qty.toFixed(4).replace(/\.?0+$/, '') || '0' }))
    .sort((a, b) => Number(b.quantity !== '0') - Number(a.quantity !== '0') || (a.symbol ?? a.name).localeCompare(b.symbol ?? b.name));
}

// ---------------------------------------------------------------- bulk prices

interface Target {
  assetId: number;
  portfolioId: number;
}

/**
 * Check every row (and, unless `dryRun`, save them all in one transaction). A symbol is saved to every asset with that
 * symbol in your active portfolios; an asset id to that asset. Refused rows: unknown stock, a future day, a day that
 * already holds timed readings, the same stock and day twice, or values that do not form a valid bar.
 */
export async function bulkSetPrices(
  db: Database,
  market: MarketData,
  input: { method: BulkPriceMethod; rows: unknown[] },
  today: IsoDate,
  dryRun: boolean,
): Promise<BulkPricesResult> {
  const issues: BulkRowIssue[] = [];
  const parsed: { index: number; row: BulkPriceRow }[] = [];
  input.rows.forEach((raw, index) => {
    const p = bulkPriceRowSchema.safeParse(raw);
    if (!p.success) issues.push({ index, message: p.error.issues.map((i) => i.message).join(' • ') });
    else parsed.push({ index, row: p.data });
  });

  const run = async (tx: Queryable) => {
    const portfolios = new Map((await repo.listPortfolios(tx)).map((p) => [p.id, p]));
    const assets = (await repo.listAssets(tx)).filter((a) => portfolios.get(a.portfolioId)?.status === 'active');
    const bySymbol = new Map<string, Target[]>();
    for (const a of assets) if (a.symbol) bySymbol.set(a.symbol, [...(bySymbol.get(a.symbol) ?? []), { assetId: a.id, portfolioId: a.portfolioId }]);
    const byId = new Map(assets.map((a) => [a.id, { assetId: a.id, portfolioId: a.portfolioId }]));

    const writes: { index: number; target: Target; row: BulkPriceRow }[] = [];
    const seen = new Map<string, number>();
    for (const { index, row } of parsed) {
      if (row.date > today) {
        issues.push({ index, message: t('التاريخ لا يمكن أن يكون في المستقبل') });
        continue;
      }
      const targets = row.assetId ? (byId.has(row.assetId) ? [byId.get(row.assetId)!] : []) : (bySymbol.get(row.symbol!) ?? []);
      if (!targets.length) {
        issues.push({ index, message: row.assetId ? t('السهم غير موجود في محفظة نشطة') : t('لا يوجد سهم بالرمز {0} في محافظك النشطة', [row.symbol!]) });
        continue;
      }
      for (const target of targets) {
        const k = `${target.assetId}|${row.date}`;
        const first = seen.get(k);
        if (first !== undefined) {
          issues.push({ index, message: t('السهم نفسه في نفس اليوم مكرر (الصف {0})', [String(first + 1)]) });
          continue;
        }
        seen.set(k, index);
        writes.push({ index, target, row });
      }
    }
    const ids = [...new Set(writes.map((w) => w.target.assetId))];
    const dates = [...new Set(writes.map((w) => w.row.date))];
    const timed = await repo.timedReadingDays(tx, ids, dates);
    for (const w of writes) {
      if (timed.has(`${w.target.assetId}|${w.row.date}`)) issues.push({ index: w.index, message: t('لهذا السهم قراءات بأوقات في هذا التاريخ؛ أدخل السعر من صفحة السهم بوقت القراءة') });
    }
    const existing = await repo.dayPrices(tx, ids, dates);
    let created = 0;
    let updated = 0;
    let unchanged = 0;
    for (const w of writes) {
      const old = existing.get(`${w.target.assetId}|${w.row.date}`);
      if (old === undefined) created++;
      else if (new FinanceDecimal(old).eq(w.row.price)) unchanged++;
      else updated++;
    }
    const portfolioIds = [...new Set(writes.map((w) => w.target.portfolioId))].sort((a, b) => a - b);
    const result: BulkPricesResult = {
      dryRun: true,
      rows: parsed.length,
      records: writes.length,
      created,
      updated,
      unchanged,
      issues: issues.sort((a, b) => a.index - b.index),
      portfolioIds,
    };
    if (dryRun || issues.length) return result;

    // Every portfolio written to is locked once, in id order (no deadlock with another save), before any write.
    for (const id of portfolioIds) await requirePortfolio(tx, id, true);
    await repo.bulkUpsertPrices(
      tx,
      writes.map((w) => ({ assetId: w.target.assetId, date: w.row.date, price: w.row.price, open: w.row.open, high: w.row.high, low: w.row.low, volume: w.row.volume })),
      input.method,
    );
    // A changed stock price earns the day's XP once, however many were saved.
    if (created + updated > 0) await awardWithSave(tx, 'daily_stock_prices');
    // New current prices may meet price alerts.
    await evaluateAlerts(tx, market, today, ids);
    return { ...result, dryRun: false };
  };
  return dryRun ? run(db) : db.transaction(run);
}

// ---------------------------------------------------------------- bulk index values

const KNOWN_INDEX = new Set<string>(MARKET_BENCHMARKS.map((b) => b.id));

/** Save index values (all or nothing); each change is recorded in the index's update history, as one at a time. */
export async function bulkSetIndexCloses(db: Database, input: BulkIndexClosesInput, today: IsoDate, dryRun: boolean): Promise<BulkPricesResult> {
  const issues: BulkRowIssue[] = [];
  const seen = new Map<string, number>();
  input.rows.forEach((r, index) => {
    if (!KNOWN_INDEX.has(r.benchmark)) issues.push({ index, message: t('مؤشر غير معروف: {0}', [r.benchmark]) });
    else if (r.date > today) issues.push({ index, message: t('التاريخ لا يمكن أن يكون في المستقبل') });
    const k = `${r.benchmark}|${r.date}`;
    if (seen.has(k)) issues.push({ index, message: t('المؤشر نفسه في نفس اليوم مكرر (الصف {0})', [String(seen.get(k)! + 1)]) });
    else seen.set(k, index);
  });
  const result: BulkPricesResult = { dryRun: true, rows: input.rows.length, records: input.rows.length, created: 0, updated: 0, unchanged: 0, issues, portfolioIds: [] };
  if (issues.length || dryRun) return result;
  return db.transaction(async (tx) => {
    let changed = 0;
    for (const r of input.rows) if (await insightsRepo.setManualIndexClose(tx, r.benchmark, r.date, r.close)) changed++;
    return { ...result, dryRun: false, updated: changed, unchanged: input.rows.length - changed };
  });
}

// ---------------------------------------------------------------- adjusted series

export interface AssetAdjustedSeries {
  assetId: number;
  name: string;
  symbol: string | null;
  assetType: InvestmentAssetType;
  asOf: IsoDate;
  points: AdjustedPoint[];
  /** The day's recorded bar (raw), by date, for candles. */
  bars: { date: IsoDate; open: string | null; high: string | null; low: string | null; volume: string | null }[];
  actions: { date: IsoDate; kind: 'split' | 'bonus' | 'spinoff'; factor: string | null }[];
  dividends: DividendEvent[];
  notes: AdjustmentNote[];
  suspected: SuspectedAction[];
}

/** A stock's recorded daily prices as recorded, split-adjusted and total-return adjusted, with the evidence for each. */
export async function assetAdjustedSeries(q: Queryable, market: MarketData, assetId: number, today: IsoDate): Promise<AssetAdjustedSeries> {
  const asset = await requireAsset(q, assetId);
  const portfolio = await requirePortfolio(q, asset.portfolioId);
  const { l, c } = await loadComputed(q, market, portfolio, today);
  const series = (c.series.get(assetId) ?? []).map((p) => ({ date: p.date, price: p.price }));
  const dividends: DividendEvent[] = (await insightsRepo.listDividends(q, portfolio.id))
    .filter((d) => d.assetId === assetId && d.status !== 'cancelled' && d.status !== 'expected')
    .map((d) => ({ assetId, exDate: d.exDate ?? d.paymentDate, perShare: d.perShare, approximate: d.exDate === null }));
  const { points, notes } = adjustedSeries(series, l.events, dividends, assetId, today);
  const bars = l.manual
    .filter((p) => p.assetId === assetId && p.priceTime === null)
    .map((p) => ({ date: p.priceDate, open: p.open, high: p.high, low: p.low, volume: p.volume }));

  return {
    assetId,
    name: asset.name,
    symbol: asset.symbol,
    assetType: asset.assetType,
    asOf: today,
    points,
    bars,
    actions: l.events
      .filter((e) => e.assetId === assetId && e.date <= today)
      .map((e) => ({ date: e.date, kind: e.kind, factor: eventPriceFactor(e)?.toDecimalPlaces(6).toFixed() ?? null })),
    dividends,
    notes,
    suspected: asset.assetType === 'fund' ? [] : suspectedActions(series, l.events, assetId, today),
  };
}

