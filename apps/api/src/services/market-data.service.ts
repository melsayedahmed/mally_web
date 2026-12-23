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
  DAILY_MOVE_LIMIT_PERCENT,
  type DividendEvent,
  FinanceDecimal,
  FinancialRuleError,
  type InvestmentAssetType,
  type IsoDate,
  MARKET_BENCHMARKS,
  INTRADAY_MAX_DAYS,
  type IntradaySession,
  MARKET_CLOSE_TIME,
  MARKET_OPEN_TIME,
  addDays,
  intradaySessions,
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
import { autoIndices } from '../repositories/stock-auto-prices.repo';
import { NotFoundError } from '../lib/errors';
import { autoCovers, autoIndexMessage, autoStockMessage } from './auto-price-guards';
import { evaluateAlerts, eventsOf, loadComputed, overviewWith, requireAsset, requirePortfolio } from './investments.service';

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
        autoPrices: a.autoPrices ?? null,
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

/** "HH:MM:SS" now in Cairo (the app's timezone); compares as text with "HH:MM" and "HH:MM:SS" times. */
const cairoTime = (now: Date) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(now);
/** Calendar days between two ISO dates. */
const dayGap = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;

/**
 * Check every row (and, unless `dryRun`, save them all in one transaction). A symbol is saved to every asset with that
 * symbol in your active portfolios; an asset id to that asset. A row without a time (or timed at the 14:30 close) is
 * the day's close; a row with a time is an intraday reading. Refused rows: unknown stock, a future day or time, the
 * same stock and timestamp twice, a reading at or after the close of a day that has (or gets) a close, or values that
 * do not form a valid bar. Warnings (saved anyway): a move beyond the 20% daily limit from the previous close within a
 * week, or a reading outside the day's recorded high–low.
 */
export async function bulkSetPrices(
  db: Database,
  market: MarketData,
  input: { method: BulkPriceMethod; rows: unknown[] },
  today: IsoDate,
  dryRun: boolean,
  now: Date = new Date(),
): Promise<BulkPricesResult> {
  const issues: BulkRowIssue[] = [];
  const warnings: BulkRowIssue[] = [];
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
    const autoOf = new Map(assets.map((a) => [a.id, a.autoPrices ?? null]));

    const writes: { index: number; target: Target; row: BulkPriceRow }[] = [];
    const seen = new Map<string, number>();
    const nowTime = cairoTime(now);
    for (const { index, row } of parsed) {
      if (row.date > today) {
        issues.push({ index, message: t('التاريخ لا يمكن أن يكون في المستقبل') });
        continue;
      }
      if (row.time !== null && row.date === today && row.time > nowTime) {
        issues.push({ index, message: t('الوقت لا يمكن أن يكون في المستقبل') });
        continue;
      }
      const targets = row.assetId ? (byId.has(row.assetId) ? [byId.get(row.assetId)!] : []) : (bySymbol.get(row.symbol!) ?? []);
      if (!targets.length) {
        issues.push({ index, message: row.assetId ? t('السهم غير موجود في محفظة نشطة') : t('لا يوجد سهم بالرمز {0} في محافظك النشطة', [row.symbol!]) });
        continue;
      }
      // A listed stock priced automatically takes no typed price from its first automatic day on.
      const auto = targets.map((x) => autoOf.get(x.assetId)).find((info) => autoCovers(info, row.date));
      if (auto) {
        issues.push({ index, message: autoStockMessage(auto) });
        continue;
      }
      for (const target of targets) {
        const k = `${target.assetId}|${row.date}|${row.time ?? 'close'}`;
        const first = seen.get(k);
        if (first !== undefined) {
          issues.push({
            index,
            message: row.time === null ? t('سعر إغلاق السهم نفسه في نفس اليوم مكرر (الصف {0})', [String(first + 1)]) : t('السهم نفسه في نفس اليوم والوقت مكرر (الصف {0})', [String(first + 1)]),
          });
          continue;
        }
        seen.set(k, index);
        writes.push({ index, target, row });
      }
    }
    const ids = [...new Set(writes.map((w) => w.target.assetId))];
    const dates = writes.map((w) => w.row.date).sort();
    // What is stored around these days: the closes and readings they replace or sit beside, and the closes before
    // them (a week back) for the daily-limit check.
    const stored = dates.length ? await repo.pricesBetween(tx, ids, addDays(dates[0]!, -10), dates.at(-1)!) : [];
    const storedAt = new Map(stored.map((p) => [`${p.assetId}|${p.date}|${p.time ?? 'close'}`, p]));
    // After this save, per stock and day: its close (stored or new) and its latest reading time (stored or new).
    const closeOf = new Map<string, { price: string; high: string | null; low: string | null; index: number | null }>();
    const lastReading = new Map<string, { time: string; index: number | null }>();
    for (const p of stored) {
      const k = `${p.assetId}|${p.date}`;
      if (p.time === null) closeOf.set(k, { price: p.price, high: p.high, low: p.low, index: null });
      else if (!lastReading.has(k) || lastReading.get(k)!.time < p.time) lastReading.set(k, { time: p.time, index: null });
    }
    for (const w of writes) {
      const k = `${w.target.assetId}|${w.row.date}`;
      if (w.row.time === null) {
        const old = closeOf.get(k);
        // The bar the day keeps: the new one, or the stored one when no new bar is given (as the save does).
        const keep = w.row.open ?? w.row.high ?? w.row.low ?? w.row.volume;
        closeOf.set(k, { price: w.row.price, high: keep !== null ? w.row.high : (old?.high ?? null), low: keep !== null ? w.row.low : (old?.low ?? null), index: w.index });
      } else if (!lastReading.has(k) || lastReading.get(k)!.time < w.row.time) lastReading.set(k, { time: w.row.time, index: w.index });
    }
    // The close is the day's last price: no reading at or after 14:30 on a day with a close.
    const refused = new Set<number>();
    for (const [k, r] of lastReading) {
      const close = closeOf.get(k);
      if (!close || r.time < MARKET_CLOSE_TIME) continue;
      const late = writes.filter((w) => `${w.target.assetId}|${w.row.date}` === k && w.row.time !== null && w.row.time >= MARKET_CLOSE_TIME);
      const blamed = late.length ? late.map((w) => w.index) : close.index !== null ? [close.index] : [];
      for (const index of blamed) {
        if (refused.has(index)) continue;
        refused.add(index);
        issues.push({
          index,
          message: late.length
            ? t('قراءة بعد الإغلاق الرسمي (14:30) في يوم له سعر إغلاق؛ سعر الإغلاق هو آخر سعر في اليوم')
            : t('لهذا السهم قراءة مسجلة الساعة {0} أو بعد الإغلاق الرسمي (14:30) في هذا اليوم؛ عدّل وقتها أو احذفها قبل إضافة سعر الإغلاق', [r.time]),
        });
      }
    }
    // Accuracy checks (warnings): a reading outside the day's high–low; a move beyond the daily limit.
    const closesByAsset = new Map<number, { date: string; price: string }[]>();
    for (const [k, c] of closeOf) {
      const [a, d] = k.split('|');
      const list = closesByAsset.get(Number(a)) ?? [];
      list.push({ date: d!, price: c.price });
      closesByAsset.set(Number(a), list);
    }
    for (const list of closesByAsset.values()) list.sort((x, y) => x.date.localeCompare(y.date));
    const limit = new FinanceDecimal(DAILY_MOVE_LIMIT_PERCENT).dividedBy(100);
    const warned = new Set<number>();
    for (const w of writes) {
      if (warned.has(w.index) || refused.has(w.index)) continue;
      const k = `${w.target.assetId}|${w.row.date}`;
      const close = closeOf.get(k);
      const price = new FinanceDecimal(w.row.price);
      if (w.row.time !== null && close && ((close.high !== null && price.gt(close.high)) || (close.low !== null && price.lt(close.low)))) {
        warned.add(w.index);
        warnings.push({ index: w.index, message: t('القراءة {0} خارج مدى اليوم المسجل ({1} – {2})', [w.row.price, close.low ?? '—', close.high ?? '—']) });
        continue;
      }
      const prev = (closesByAsset.get(w.target.assetId) ?? []).filter((c) => c.date < w.row.date).at(-1);
      if (prev && dayGap(prev.date, w.row.date) <= 7) {
        const move = price.dividedBy(prev.price).minus(1);
        if (move.abs().gt(limit)) {
          warned.add(w.index);
          warnings.push({
            index: w.index,
            message: t('تغير {0}% عن إغلاق {1} ({2}) — أكبر من حد التغير اليومي؛ راجع السعر أو سجّل الإجراء المؤسسي', [move.times(100).toDecimalPlaces(1).toFixed(1), prev.date, prev.price]),
          });
        }
      }
    }

    let created = 0;
    let updated = 0;
    let unchanged = 0;
    for (const w of writes) {
      const old = storedAt.get(`${w.target.assetId}|${w.row.date}|${w.row.time ?? 'close'}`);
      if (old === undefined) created++;
      else if (new FinanceDecimal(old.price).eq(w.row.price)) unchanged++;
      else updated++;
    }
    const portfolioIds = [...new Set(writes.map((w) => w.target.portfolioId))].sort((a, b) => a - b);
    const readings = writes.filter((w) => w.row.time !== null);
    const result: BulkPricesResult = {
      dryRun: true,
      rows: parsed.length,
      records: writes.length,
      readings: readings.length,
      closes: writes.length - readings.length,
      created,
      updated,
      unchanged,
      issues: issues.sort((a, b) => a.index - b.index),
      warnings: warnings.sort((a, b) => a.index - b.index),
      portfolioIds,
    };
    if (dryRun || issues.length) return result;

    // Every portfolio written to is locked once, in id order (no deadlock with another save), before any write.
    for (const id of portfolioIds) await requirePortfolio(tx, id, true);
    await repo.bulkUpsertPrices(
      tx,
      writes
        .filter((w) => w.row.time === null)
        .map((w) => ({ assetId: w.target.assetId, date: w.row.date, price: w.row.price, open: w.row.open, high: w.row.high, low: w.row.low, volume: w.row.volume })),
      input.method,
    );
    await repo.bulkUpsertReadings(
      tx,
      readings.map((w) => ({ assetId: w.target.assetId, date: w.row.date, time: w.row.time!, price: w.row.price })),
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

/**
 * Save index values (all or nothing). A row without a time (or at the 14:30 close) is the day's value, each change
 * recorded in the index's update history as one at a time; a row with a time ("HH:MM" or "HH:MM:SS", Cairo) is a
 * reading during that session. Refused: an unknown index, a future day or time, the same index and time twice, and a
 * reading after the close.
 */
export async function bulkSetIndexCloses(db: Database, input: BulkIndexClosesInput, today: IsoDate, dryRun: boolean, now: Date = new Date()): Promise<BulkPricesResult> {
  const issues: BulkRowIssue[] = [];
  const seen = new Map<string, number>();
  const nowTime = cairoTime(now);
  const auto = await autoIndices(db);
  input.rows.forEach((r, index) => {
    if (!KNOWN_INDEX.has(r.benchmark)) issues.push({ index, message: t('مؤشر غير معروف: {0}', [r.benchmark]) });
    else if (autoCovers(auto.get(r.benchmark), r.date)) issues.push({ index, message: autoIndexMessage(auto.get(r.benchmark)!) });
    else if (r.date > today) issues.push({ index, message: t('التاريخ لا يمكن أن يكون في المستقبل') });
    else if (r.time !== null && r.date === today && r.time > nowTime) issues.push({ index, message: t('الوقت لا يمكن أن يكون في المستقبل') });
    else if (r.time !== null && r.time > MARKET_CLOSE_TIME) issues.push({ index, message: t('قراءات المؤشر خلال الجلسة فقط (حتى {0})', [MARKET_CLOSE_TIME]) });
    const k = `${r.benchmark}|${r.date}|${r.time ?? ''}`;
    if (seen.has(k)) issues.push({ index, message: t(r.time === null ? 'المؤشر نفسه في نفس اليوم مكرر (الصف {0})' : 'المؤشر نفسه في نفس اليوم والوقت مكرر (الصف {0})', [String(seen.get(k)! + 1)]) });
    else seen.set(k, index);
  });
  const result: BulkPricesResult = { dryRun: true, rows: input.rows.length, records: input.rows.length, created: 0, updated: 0, unchanged: 0, issues, portfolioIds: [] };
  if (issues.length || dryRun) return result;
  return db.transaction(async (tx) => {
    let changed = 0;
    for (const r of input.rows) if (r.time === null && (await insightsRepo.setManualIndexClose(tx, r.benchmark, r.date, r.close))) changed++;
    const readings = input.rows.filter((r) => r.time !== null).map((r) => ({ benchmark: r.benchmark, date: r.date, time: r.time!, value: r.close }));
    changed += await insightsRepo.upsertIndexReadings(tx, readings, input.method);
    return { ...result, dryRun: false, updated: changed, unchanged: input.rows.length - changed };
  });
}

/** One index's readings and day values over the last `days` calendar days (at most three months), by session. */
export interface IndexIntraday {
  benchmark: string;
  from: IsoDate;
  to: IsoDate;
  timezone: 'Africa/Cairo';
  openTime: string;
  closeTime: string;
  sessions: IntradaySession[];
  intradayDays: number;
  closeOnlyDays: number;
}

export async function indexIntraday(q: Queryable, market: MarketData, benchmark: string, today: IsoDate, days: number): Promise<IndexIntraday> {
  const span = Math.max(1, Math.min(INTRADAY_MAX_DAYS, Math.floor(days)));
  const from = addDays(today, -(span - 1));
  // A day's value: yours when entered, otherwise the provider's stored close (when a provider is on).
  const closes = new Map<IsoDate, string>();
  if (market.providerId) for (const o of await insightsRepo.indexObservations(q, benchmark, market.providerId)) if (o.date >= from && o.date <= today) closes.set(o.date, o.close);
  for (const m of await insightsRepo.manualIndexPoints(q, benchmark, from)) if (m.date <= today) closes.set(m.date, m.close);
  const readings = await insightsRepo.indexReadingsBetween(q, benchmark, from, today);
  const sessions = intradaySessions([
    ...[...closes].map(([date, price]) => ({ date, time: null, price })),
    ...readings.map((r) => ({ date: r.date, time: r.time, price: r.value })),
  ]);
  return {
    benchmark,
    from,
    to: today,
    timezone: 'Africa/Cairo',
    openTime: MARKET_OPEN_TIME,
    closeTime: MARKET_CLOSE_TIME,
    sessions,
    intradayDays: sessions.filter((s) => !s.closeOnly).length,
    closeOnlyDays: sessions.filter((s) => s.closeOnly).length,
  };
}

/** Remove an index's readings of one day (its day value stays). */
export async function removeIndexDayReadings(db: Database, benchmark: string, date: IsoDate): Promise<{ removed: number }> {
  const auto = (await autoIndices(db)).get(benchmark);
  if (autoCovers(auto, date)) throw new FinancialRuleError('INVALID_STATE', autoIndexMessage(auto));
  const removed = await db.transaction((tx) => insightsRepo.removeIndexReadings(tx, benchmark, date));
  if (!removed) throw new NotFoundError(t('لا توجد قراءات لهذا المؤشر في هذا اليوم'));
  return { removed };
}

// ---------------------------------------------------------------- intraday (hourly) chart

export interface AssetIntraday {
  assetId: number;
  name: string;
  symbol: string | null;
  from: IsoDate;
  to: IsoDate;
  /** Times are Cairo local; a day's untimed price is its close at this time. */
  timezone: 'Africa/Cairo';
  closeTime: string;
  sessions: IntradaySession[];
  /** Days with intraday readings, and days with only a close. */
  intradayDays: number;
  closeOnlyDays: number;
  /** Splits / bonus shares in the window: prices are shown as recorded (not restated), so a jump there is the action. */
  actions: { date: IsoDate; kind: 'split' | 'bonus' | 'spinoff' }[];
}

/** One stock's recorded readings and closes over the last `days` calendar days (at most three months), by session. */
export async function assetIntraday(q: Queryable, assetId: number, today: IsoDate, days: number): Promise<AssetIntraday> {
  const asset = await requireAsset(q, assetId);
  const span = Math.max(1, Math.min(INTRADAY_MAX_DAYS, Math.floor(days)));
  const from = addDays(today, -(span - 1));
  const points = await repo.pricesBetween(q, [assetId], from, today);
  const sessions = intradaySessions(points.map((p) => ({ date: p.date as IsoDate, time: p.time, price: p.price })));
  const events = await eventsOf(q, asset.portfolioId);
  return {
    assetId,
    name: asset.name,
    symbol: asset.symbol,
    from,
    to: today,
    timezone: 'Africa/Cairo',
    closeTime: MARKET_CLOSE_TIME,
    sessions,
    intradayDays: sessions.filter((s) => !s.closeOnly).length,
    closeOnlyDays: sessions.filter((s) => s.closeOnly).length,
    actions: events.filter((e) => e.assetId === assetId && e.date >= from && e.date <= today).map((e) => ({ date: e.date, kind: e.kind })),
  };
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
  const { l, c } = await loadComputed(q, market, portfolio, today, { stock: assetId });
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

