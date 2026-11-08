/**
 * Strategy Lab (Step G): imported historical prices, strategies and saved
 * backtests. Runs as the signed-in user (Row Level Security); every table is
 * per account. Nothing here writes manual prices, provider prices,
 * transactions, valuations, notifications, interactions or XP, and imported
 * bars feed no portfolio figure.
 */
import { createHash } from 'node:crypto';
import {
  ADJUSTMENT_RULE_VERSION,
  type AppliedAdjustment,
  BACKTEST_ENGINE_VERSION,
  type BacktestInstrument,
  type BacktestOutcome,
  type ComparisonDifference,
  type CorporateEvent,
  DATA_RULES_VERSION,
  DEFAULT_TRADING_WEEKDAYS,
  EGX_REFERENCE_NAMES,
  type Experiment,
  type ExperimentComparison,
  type ExperimentRunInput,
  type ExperimentSummary,
  type ExperimentVerification,
  type ImportForResolution,
  type InstrumentDecision,
  type InstrumentRecord,
  type InsufficientDataDetail,
  type IsoDate,
  PRICE_CSV_LIMITS,
  PRICE_CSV_RULES_VERSION,
  type ParsedBar,
  type PreviewInstrument,
  type PriceAdjustmentDeclaration,
  type PriceImportConfirm,
  type PriceImportItem,
  type PriceImportPreview,
  type PriceImportPreviewQuery,
  type PriceImportResult,
  type PriceInstrument,
  type PriceRowError,
  type PriceSource,
  type PriceSourceInput,
  RESOLUTION_RULE_VERSION,
  RUNNABLE_ENGINE_VERSIONS,
  type RejectedRow,
  STRATEGY_DEFINITION_VERSION,
  STRATEGY_LAB_CAPS,
  type SeriesView,
  type StoredBar,
  type Strategy,
  type StrategyInput,
  type TradingCalendar,
  adjustmentsFor,
  applyAdjustments,
  barsFingerprintText,
  canonicalJson,
  classifyIdentity,
  corporateEvent,
  crossSourceSummary,
  diffAgainstSeries,
  inPeriod,
  parsePriceCsv,
  periodsOverlap,
  priceRowErrorText,
  resolveSeries,
  runBacktest,
  seriesCoverage,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { HttpError, NotFoundError } from '../lib/errors';
import { mapRow, mapRows } from '../lib/rows';
import * as actionsRepo from '../repositories/investment-actions.repo';

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const conflict = (message: string) => new HttpError(409, 'CONFLICT', message);
const rule = (message: string) => new HttpError(422, 'BUSINESS_RULE', message);

// ---------------------------------------------------------------- calendar

/** EGX trading weekdays from the market settings; Sunday–Thursday when none are set. Public holidays aren't known. */
export async function tradingCalendar(q: Queryable): Promise<TradingCalendar> {
  const { rows } = await q.query<{ trading_days: number[] | null }>(`SELECT trading_days FROM market_exchanges WHERE code = 'EGX'`);
  const days = (rows[0]?.trading_days ?? []).map(Number).sort((a, b) => a - b);
  return { version: 1, tradingWeekdays: days.length ? days : [...DEFAULT_TRADING_WEEKDAYS], holidays: [] };
}

// ---------------------------------------------------------------- sources

export async function listSources(q: Queryable): Promise<PriceSource[]> {
  const { rows } = await q.query<Record<string, unknown>>(
    `SELECT s.id, s.name, s.kind, s.url, s.notes, s.archived_at, s.created_at,
            (SELECT count(*)::int FROM price_imports i JOIN import_batches b ON b.id = i.import_batch_id AND b.user_id = i.user_id WHERE i.source_id = s.id AND b.status <> 'undone') AS imports,
            (SELECT count(*)::int FROM strategy_experiments e WHERE e.source_id = s.id) AS experiments
       FROM price_sources s ORDER BY s.archived_at NULLS FIRST, lower(s.name), s.id`,
  );
  return mapRows<PriceSource>(rows);
}

async function getSource(q: Queryable, id: number): Promise<PriceSource> {
  const s = (await listSources(q)).find((x) => x.id === id);
  if (!s) throw new NotFoundError('مصدر الأسعار غير موجود');
  return s;
}

export async function createSource(q: Queryable, v: PriceSourceInput): Promise<PriceSource> {
  const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM price_sources');
  if (rows[0]!.n >= STRATEGY_LAB_CAPS.sources) throw rule(`الحد الأقصى ${STRATEGY_LAB_CAPS.sources} مصدرًا للأسعار`);
  await uniqueSourceName(q, v.name, null);
  const ins = await q.query<{ id: number }>('INSERT INTO price_sources (name, kind, url, notes) VALUES ($1, $2, $3, $4) RETURNING id', [v.name, v.kind, v.url, v.notes]);
  return getSource(q, ins.rows[0]!.id);
}

async function uniqueSourceName(q: Queryable, name: string, exceptId: number | null) {
  const { rows } = await q.query<{ id: number }>('SELECT id FROM price_sources WHERE lower(btrim(name)) = lower(btrim($1)) AND id IS DISTINCT FROM $2', [name, exceptId]);
  if (rows[0]) throw new HttpError(409, 'CONFLICT', 'يوجد مصدر آخر بنفس الاسم', { name: 'يوجد مصدر آخر بنفس الاسم' });
}

export async function updateSource(q: Queryable, id: number, v: PriceSourceInput & { archived: boolean }): Promise<PriceSource> {
  await getSource(q, id);
  await uniqueSourceName(q, v.name, id);
  await q.query(`UPDATE price_sources SET name = $2, kind = $3, url = $4, notes = $5, archived_at = CASE WHEN $6 THEN COALESCE(archived_at, now()) ELSE NULL END WHERE id = $1`, [id, v.name, v.kind, v.url, v.notes, v.archived]);
  return getSource(q, id);
}

export async function deleteSource(q: Queryable, id: number): Promise<void> {
  const s = await getSource(q, id);
  const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM price_imports WHERE source_id = $1', [id]);
  if (rows[0]!.n || s.experiments) throw conflict('لا يمكن حذف مصدر له استيرادات أو تجارب؛ يمكنك أرشفته');
  await q.query('DELETE FROM price_sources WHERE id = $1', [id]);
}

// ---------------------------------------------------------------- instruments

const INSTRUMENT_COLS = `id, symbol, name, isin, listed_on, delisted_on, status, identity_basis, identity_evidence, identity_confirmed_at, notes, created_at`;

async function loadInstruments(q: Queryable): Promise<(InstrumentRecord & { identityConfirmedAt: string; notes: string | null; createdAt: string })[]> {
  const { rows } = await q.query<Record<string, unknown>>(`SELECT ${INSTRUMENT_COLS} FROM price_instruments ORDER BY symbol, listed_on NULLS FIRST, id`);
  return mapRows(rows);
}

export async function listInstruments(q: Queryable): Promise<PriceInstrument[]> {
  const [instruments, series] = await Promise.all([
    loadInstruments(q),
    q.query<Record<string, unknown>>(
      `SELECT p.instrument_id, p.source_id, s.name AS source_name, i.adjustment, count(DISTINCT p.bar_date)::int AS bars, min(p.bar_date) AS first_date, max(p.bar_date) AS last_date
         FROM imported_price_bars p
         JOIN price_imports i ON i.import_batch_id = p.import_batch_id AND i.user_id = p.user_id
         JOIN import_batches b ON b.id = p.import_batch_id AND b.user_id = p.user_id
         JOIN price_sources s ON s.id = p.source_id AND s.user_id = p.user_id
        WHERE b.status <> 'undone'
        GROUP BY p.instrument_id, p.source_id, s.name, i.adjustment
        ORDER BY s.name, p.source_id`,
    ),
  ]);
  const bySeries = new Map<number, PriceInstrument['series']>();
  for (const r of mapRows<{ instrumentId: number } & PriceInstrument['series'][number]>(series.rows)) bySeries.set(r.instrumentId, [...(bySeries.get(r.instrumentId) ?? []), { sourceId: r.sourceId, sourceName: r.sourceName, adjustment: r.adjustment, bars: r.bars, firstDate: r.firstDate, lastDate: r.lastDate }]);
  return instruments.map((i) => ({ ...i, series: bySeries.get(i.id) ?? [] }));
}

export async function deleteInstrument(q: Queryable, id: number): Promise<void> {
  const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM imported_price_bars WHERE instrument_id = $1', [id]);
  if (rows[0]!.n) throw conflict('لا يمكن حذف سهم له أسعار مستوردة؛ تراجع عن استيراداته أولًا');
  const del = await q.query<{ id: number }>('DELETE FROM price_instruments WHERE id = $1 RETURNING id', [id]);
  if (!del.rows[0]) throw new NotFoundError('السهم غير موجود');
}

// ---------------------------------------------------------------- series

interface ImportRow extends ImportForResolution {
  sourceId: number;
  adjustment: PriceAdjustmentDeclaration;
}

/** This source's imports that aren't undone (optionally only the listed ones). */
async function sourceImports(q: Queryable, sourceId: number, only?: readonly number[]): Promise<ImportRow[]> {
  const { rows } = await q.query<Record<string, unknown>>(
    `SELECT i.import_batch_id, i.mode, i.created_at, i.source_id, i.adjustment
       FROM price_imports i JOIN import_batches b ON b.id = i.import_batch_id AND b.user_id = i.user_id
      WHERE i.source_id = $1 AND b.status <> 'undone' AND ($2::int[] IS NULL OR i.import_batch_id = ANY($2::int[]))`,
    [sourceId, only ? [...only] : null],
  );
  return mapRows<ImportRow>(rows);
}

async function barsOf(q: Queryable, importIds: readonly number[], instrumentIds: readonly number[]): Promise<Map<number, Map<number, StoredBar[]>>> {
  const out = new Map<number, Map<number, StoredBar[]>>();
  if (!importIds.length || !instrumentIds.length) return out;
  const { rows } = await q.query<Record<string, unknown>>(
    `SELECT instrument_id, import_batch_id, bar_date AS date, open::text, high::text, low::text, close::text, volume::text
       FROM imported_price_bars WHERE import_batch_id = ANY($1::int[]) AND instrument_id = ANY($2::int[])
      ORDER BY instrument_id, import_batch_id, bar_date`,
    [[...importIds], [...instrumentIds]],
  );
  for (const r of mapRows<StoredBar & { instrumentId: number; importBatchId: number }>(rows)) {
    const byImport = out.get(r.instrumentId) ?? new Map<number, StoredBar[]>();
    byImport.set(r.importBatchId, [...(byImport.get(r.importBatchId) ?? []), { date: r.date, open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume }]);
    out.set(r.instrumentId, byImport);
  }
  return out;
}

/** Resolved series per instrument from one source, the imports used, and each series' declared basis. */
async function resolveMany(q: Queryable, sourceId: number, instrumentIds: readonly number[], only?: readonly number[]) {
  const imports = await sourceImports(q, sourceId, only);
  const bars = await barsOf(
    q,
    imports.map((i) => i.importBatchId),
    instrumentIds,
  );
  const result = new Map<number, { bars: ReturnType<typeof resolveSeries>['bars']; superseded: number; importIds: number[]; adjustment: PriceAdjustmentDeclaration | null }>();
  for (const id of instrumentIds) {
    const byImport = bars.get(id) ?? new Map();
    const used = imports.filter((i) => byImport.has(i.importBatchId));
    const r = resolveSeries(used, byImport);
    result.set(id, { bars: r.bars, superseded: r.superseded.length, importIds: used.map((i) => i.importBatchId).sort((a, b) => a - b), adjustment: used[0]?.adjustment ?? null });
  }
  return result;
}

export async function seriesView(q: Queryable, instrumentId: number, sourceId: number): Promise<SeriesView> {
  const instrument = (await listInstruments(q)).find((i) => i.id === instrumentId);
  if (!instrument) throw new NotFoundError('السهم غير موجود');
  await getSource(q, sourceId);
  const r = (await resolveMany(q, sourceId, [instrumentId])).get(instrumentId)!;
  if (!r.adjustment) throw new NotFoundError('لا توجد أسعار لهذا السهم من هذا المصدر');
  return { instrument, sourceId, adjustment: r.adjustment, bars: r.bars, superseded: r.superseded, coverage: seriesCoverage(r.bars, await tradingCalendar(q)) };
}

// ---------------------------------------------------------------- import: preview

function decodeUtf8(buf: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}

async function sameFileImport(q: Queryable, hash: string, sourceId: number) {
  const { rows } = await q.query<Record<string, unknown>>(
    `SELECT b.id AS import_batch_id, b.created_at FROM import_batches b JOIN price_imports i ON i.import_batch_id = b.id AND i.user_id = b.user_id
      WHERE b.file_hash = $1 AND i.source_id = $2 AND b.status <> 'undone' ORDER BY b.created_at DESC LIMIT 1`,
    [hash, sourceId],
  );
  return rows[0] ? mapRow<{ importBatchId: number; createdAt: string }>(rows[0]) : null;
}

/** Other sources' series of an instrument (for the cross-source comparison). */
async function otherSourceSeries(q: Queryable, instrumentId: number, exceptSourceId: number) {
  const { rows } = await q.query<{ source_id: number; name: string }>(
    `SELECT DISTINCT p.source_id, s.name FROM imported_price_bars p JOIN price_sources s ON s.id = p.source_id AND s.user_id = p.user_id
       JOIN import_batches b ON b.id = p.import_batch_id AND b.user_id = p.user_id
      WHERE p.instrument_id = $1 AND p.source_id <> $2 AND b.status <> 'undone' ORDER BY p.source_id`,
    [instrumentId, exceptSourceId],
  );
  const out: { sourceId: number; sourceName: string; bars: StoredBar[] }[] = [];
  for (const r of rows) out.push({ sourceId: r.source_id, sourceName: r.name, bars: (await resolveMany(q, r.source_id, [instrumentId])).get(instrumentId)!.bars });
  return out;
}

const groupBySymbol = (bars: readonly ParsedBar[]) => {
  const m = new Map<string, ParsedBar[]>();
  for (const b of bars) m.set(b.symbol, [...(m.get(b.symbol) ?? []), b]);
  return m;
};
const stored = (b: ParsedBar): StoredBar => ({ date: b.date, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
const matchedId = (c: PreviewInstrument['identity']) => (c.kind === 'isin_match' || c.kind === 'confirm' ? c.instrumentId : null);

export async function previewImport(q: Queryable, file: Buffer, opts: PriceImportPreviewQuery, todayDate: IsoDate): Promise<PriceImportPreview> {
  const fileHash = sha256(file);
  const base = { fileName: opts.fileName, fileSize: file.length, fileHash };
  const source = await getSource(q, opts.sourceId);
  if (source.archivedAt) throw conflict('هذا المصدر مؤرشف؛ أعده للاستخدام أولًا');
  const text = decodeUtf8(file);
  if (text === null) return { ok: false, error: 'not_utf8', ...base };
  const calendar = await tradingCalendar(q);
  const parsed = parsePriceCsv(text, file.length, { dateFormat: opts.dateFormat, symbol: opts.symbol, priceIsClose: opts.priceIsClose, calendar, today: todayDate });
  if (!parsed.ok) return { ok: false, error: parsed.error, ...base };
  const f = parsed.file;
  const instruments = await loadInstruments(q);
  const resolved = await resolveMany(
    q,
    opts.sourceId,
    instruments.map((i) => i.id),
  );
  const out: PreviewInstrument[] = [];
  for (const [symbol, rows] of groupBySymbol(f.bars)) {
    const identity = classifyIdentity(symbol, rows, instruments, EGX_REFERENCE_NAMES);
    const candidateIds = identity.kind === 'ambiguous' ? identity.candidateIds : identity.kind === 'conflict' && identity.instrumentId ? [identity.instrumentId] : [];
    const id = matchedId(identity);
    const matched = id ? instruments.find((i) => i.id === id)! : null;
    const current = id ? resolved.get(id)! : null;
    const fileBars = rows.map(stored);
    const diff = current && current.bars.length ? diffAgainstSeries(current.bars, fileBars) : null;
    out.push({
      symbol,
      rows: rows.length,
      identity,
      candidates: instruments.filter((i) => candidateIds.includes(i.id) || i.id === id),
      coverage: seriesCoverage(fileBars, calendar),
      diff: diff ? { ...diff, changed: diff.changed.slice(0, 50), changedTotal: diff.changed.length, added: diff.added.slice(0, 50), missingFromFile: diff.missingFromFile.slice(0, 50) } : null,
      crossSource: id ? (await otherSourceSeries(q, id, opts.sourceId)).map((o) => ({ sourceId: o.sourceId, sourceName: o.sourceName, summary: crossSourceSummary(fileBars, o.bars) })) : [],
      basisConflict: !!current?.adjustment && current.adjustment !== opts.adjustment,
      outsidePeriod: matched ? rows.filter((r) => !inPeriod(matched, r.date)).length : 0,
    });
  }
  const rejectedCounts: Partial<Record<PriceRowError, number>> = {};
  for (const r of f.rejected) for (const reason of r.reasons) rejectedCounts[reason] = (rejectedCounts[reason] ?? 0) + 1;
  const sameFile = await sameFileImport(q, fileHash, opts.sourceId);
  return {
    ok: true,
    ...base,
    sameFile,
    separator: f.separator === '\t' ? 'tab' : f.separator,
    columns: { mapped: f.columns.mapped as Record<string, string>, ignored: f.columns.ignored, refused: f.columns.refused },
    dateFormat: f.dateFormat,
    calendar,
    totalRows: f.totalRows,
    accepted: f.bars.length,
    duplicates: f.duplicates,
    rejectedTotal: f.rejected.length,
    rejected: f.rejected.slice(0, 500),
    rejectedCounts,
    instruments: out,
    modeRequired: out.some((i) => (i.diff?.changedTotal ?? 0) > 0),
    canConfirm: !sameFile && f.bars.length > 0,
  };
}

// ---------------------------------------------------------------- import: confirm

async function totalBars(q: Queryable): Promise<number> {
  return (await q.query<{ n: number }>('SELECT count(*)::int AS n FROM imported_price_bars')).rows[0]!.n;
}

async function insertInstrument(q: Queryable, v: Omit<InstrumentRecord, 'id'>): Promise<number> {
  const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM price_instruments');
  if (rows[0]!.n >= STRATEGY_LAB_CAPS.instruments) throw rule(`الحد الأقصى ${STRATEGY_LAB_CAPS.instruments} سهمًا`);
  const same = (await loadInstruments(q)).filter((i) => i.symbol === v.symbol);
  if (same.some((i) => periodsOverlap(i, v))) throw conflict(`الرمز ${v.symbol} مسجل لسهم آخر في فترة إدراج متداخلة؛ حدد تواريخ إدراج لا تتداخل أو اختر السهم الموجود`);
  if (v.isin && (await q.query('SELECT 1 FROM price_instruments WHERE isin = $1', [v.isin])).rows[0]) throw conflict(`رقم ISIN ${v.isin} مسجل لسهم آخر`);
  const ins = await q.query<{ id: number }>(
    `INSERT INTO price_instruments (symbol, name, isin, listed_on, delisted_on, status, identity_basis, identity_evidence, identity_confirmed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now()) RETURNING id`,
    [v.symbol, v.name, v.isin, v.listedOn, v.delistedOn, v.status, v.identityBasis, v.identityEvidence],
  );
  return ins.rows[0]!.id;
}

export async function confirmImport(db: Database, input: PriceImportConfirm, todayDate: IsoDate): Promise<PriceImportResult> {
  const file = Buffer.from(input.content, 'base64');
  if (file.length > PRICE_CSV_LIMITS.maxFileBytes) throw rule('حجم الملف أكبر من 5 ميجابايت');
  return db.transaction(async (q) => {
    // A repeated confirm (double click, retry) returns the first import.
    const again = await q.query<Record<string, unknown>>(`SELECT id, rows_imported, rows_skipped, rows_failed FROM import_batches WHERE dataset = 'price_history' AND options->>'requestId' = $1`, [input.requestId]);
    if (again.rows[0]) {
      const r = mapRow<{ id: number; rowsImported: number; rowsSkipped: number; rowsFailed: number }>(again.rows[0]);
      return { importBatchId: r.id, bars: r.rowsImported, skipped: r.rowsSkipped, rejected: r.rowsFailed, instrumentsCreated: 0, repeated: true };
    }
    const fileHash = sha256(file);
    const source = await getSource(q, input.sourceId);
    if (source.archivedAt) throw conflict('هذا المصدر مؤرشف؛ أعده للاستخدام أولًا');
    if (await sameFileImport(q, fileHash, input.sourceId)) throw conflict('هذا الملف مستورد بالفعل من نفس المصدر؛ تراجع عن الاستيراد السابق أولًا إن أردت إعادة تحميله');
    const text = decodeUtf8(file);
    if (text === null) throw rule('الملف ليس بترميز UTF-8');
    const calendar = await tradingCalendar(q);
    const parsed = parsePriceCsv(text, file.length, { dateFormat: input.dateFormat, symbol: input.symbol, priceIsClose: input.priceIsClose, calendar, today: todayDate });
    if (!parsed.ok) throw rule('تعذرت قراءة الملف؛ اعرض المعاينة لمعرفة السبب');
    const f = parsed.file;
    const decisions = new Map<string, InstrumentDecision>(input.decisions.map((d) => [d.symbol.toUpperCase(), d]));
    const groups = groupBySymbol(f.bars);
    const missing = [...groups.keys()].filter((s) => !decisions.has(s));
    if (missing.length) throw rule(`حدد ما يتم مع الرموز: ${missing.join('، ')}`);

    const instruments = await loadInstruments(q);
    const rejected: RejectedRow[] = [...f.rejected];
    const toStore: { instrumentId: number; bar: StoredBar }[] = [];
    let skipped = f.duplicates;
    let created = 0;
    const touched: number[] = [];
    for (const [symbol, rows] of groups) {
      const d = decisions.get(symbol)!;
      const identity = classifyIdentity(symbol, rows, instruments, EGX_REFERENCE_NAMES);
      const reject = (r: ParsedBar, reason: PriceRowError) => rejected.push({ line: r.line, symbol, date: r.date, reasons: [reason] });
      if (d.action === 'skip') {
        rows.forEach((r) => reject(r, 'instrument_skipped'));
        continue;
      }
      if (identity.kind === 'conflict') throw conflict(`تعارض في هوية ${symbol} (رقم ISIN)؛ صحح الملف أو تخطَّ هذا الرمز`);
      let instrumentId: number;
      const fileIsin = rows.find((r) => r.isin)?.isin ?? null;
      if (d.action === 'existing') {
        const allowed = identity.kind === 'isin_match' || identity.kind === 'confirm' ? [identity.instrumentId] : identity.kind === 'ambiguous' ? identity.candidateIds : [];
        if (!allowed.includes(d.instrumentId)) throw conflict(`السهم المختار لا يطابق ${symbol} في هذا الملف`);
        instrumentId = d.instrumentId;
      } else if (d.action === 'create_reference') {
        if (identity.kind !== 'reference') throw conflict(`${symbol} ليس في القائمة الحالية أو مسجل بالفعل لديك`);
        instrumentId = await insertInstrument(q, { symbol, name: identity.name, isin: fileIsin, listedOn: null, delistedOn: null, status: 'listed', identityBasis: 'reference_list', identityEvidence: fileIsin ? 'isin' : 'symbol_only_confirmed' });
        created++;
      } else {
        if (identity.kind !== 'declare' && identity.kind !== 'reference' && identity.kind !== 'ambiguous') throw conflict(`${symbol} مطابق لسهم مسجل؛ اختره بدل تعريف سهم جديد`);
        if (d.listedOn && d.delistedOn && d.delistedOn <= d.listedOn) throw rule('تاريخ الشطب يجب أن يكون بعد تاريخ الإدراج');
        const isin = d.isin ?? fileIsin;
        if (d.isin && fileIsin && d.isin !== fileIsin) throw conflict(`رقم ISIN المدخل لـ ${symbol} يختلف عن رقم الملف`);
        instrumentId = await insertInstrument(q, { symbol, name: d.name, isin, listedOn: d.listedOn, delistedOn: d.delistedOn, status: d.delistedOn ? 'delisted' : 'unknown', identityBasis: 'user_declared', identityEvidence: isin ? 'isin' : 'symbol_only_confirmed' });
        created++;
      }
      const ins = (await loadInstruments(q)).find((i) => i.id === instrumentId)!;
      const current = (await resolveMany(q, input.sourceId, [instrumentId])).get(instrumentId)!;
      if (current.adjustment && current.adjustment !== input.adjustment) throw conflict(`أسعار ${symbol} من هذا المصدر مسجلة بأساس تسعير آخر؛ لا يُخلط الأساسان في سلسلة واحدة (سجّل الملف كمصدر منفصل)`);
      const series = new Map(current.bars.map((b) => [b.date, b]));
      for (const r of rows) {
        if (!inPeriod(ins, r.date)) {
          reject(r, 'outside_listing_period');
          continue;
        }
        const prev = series.get(r.date);
        const bar = stored(r);
        if (!prev) toStore.push({ instrumentId, bar });
        else if (prev.open === bar.open && prev.high === bar.high && prev.low === bar.low && prev.close === bar.close && prev.volume === bar.volume) skipped++;
        else if (input.mode === 'correction') toStore.push({ instrumentId, bar });
        else skipped++;
      }
      touched.push(instrumentId);
    }
    if (!toStore.length) throw rule('لا توجد أسعار جديدة لاستيرادها: كل الصفوف موجودة بالفعل أو مرفوضة');
    if ((await totalBars(q)) + toStore.length > STRATEGY_LAB_CAPS.bars) throw rule(`الحد الأقصى ${STRATEGY_LAB_CAPS.bars.toLocaleString('en')} سعرًا مخزنًا`);
    const dates = toStore.map((s) => s.bar.date).sort();
    rejected.sort((a, b) => a.line - b.line);
    const batch = await q.query<{ id: number }>(
      `INSERT INTO import_batches (dataset, file_name, file_type, file_size, file_hash, rows_total, rows_imported, rows_skipped, rows_failed, status, options, error_rows)
       VALUES ('price_history', $1, 'csv', $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        input.fileName,
        file.length,
        fileHash,
        f.totalRows,
        toStore.length,
        skipped,
        rejected.length,
        rejected.length ? 'partial' : 'completed',
        JSON.stringify({ requestId: input.requestId, sourceId: input.sourceId, adjustment: input.adjustment, mode: input.mode, dateFormat: f.dateFormat, symbol: input.symbol }),
        JSON.stringify(rejected.slice(0, 1000).map((r) => ({ row: r.line, messages: r.reasons.map(priceRowErrorText) }))),
      ],
    );
    const batchId = batch.rows[0]!.id;
    await q.query(
      `INSERT INTO price_imports (import_batch_id, source_id, mode, adjustment, date_format, rules_version, calendar, first_date, last_date, bars)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [batchId, input.sourceId, input.mode, input.adjustment, f.dateFormat, PRICE_CSV_RULES_VERSION, JSON.stringify(calendar), dates[0], dates.at(-1), toStore.length],
    );
    for (let i = 0; i < toStore.length; i += 500) {
      const chunk = toStore.slice(i, i + 500);
      const params: unknown[] = [];
      const values = chunk.map(({ instrumentId, bar }, k) => {
        params.push(batchId, input.sourceId, instrumentId, bar.date, bar.open, bar.high, bar.low, bar.close, bar.volume);
        const o = k * 9;
        return `($${o + 1}, $${o + 2}, $${o + 3}, $${o + 4}, $${o + 5}, $${o + 6}, $${o + 7}, $${o + 8}, $${o + 9})`;
      });
      await q.query(`INSERT INTO imported_price_bars (import_batch_id, source_id, instrument_id, bar_date, open, high, low, close, volume) VALUES ${values.join(', ')}`, params);
    }
    return { importBatchId: batchId, bars: toStore.length, skipped, rejected: rejected.length, instrumentsCreated: created, repeated: false };
  });
}

// ---------------------------------------------------------------- import: history and undo

export async function listImports(q: Queryable): Promise<PriceImportItem[]> {
  const { rows } = await q.query<Record<string, unknown>>(
    `SELECT i.import_batch_id, b.file_name, b.file_size, b.file_hash, i.source_id, s.name AS source_name, i.mode, i.adjustment, i.date_format, i.rules_version,
            i.first_date, i.last_date, i.bars, b.rows_total, b.rows_skipped, b.rows_failed, b.status, b.created_at, b.undone_at,
            COALESCE((SELECT json_agg(json_build_object('id', x.id, 'symbol', x.symbol) ORDER BY x.symbol) FROM price_instruments x
                       WHERE x.id IN (SELECT DISTINCT instrument_id FROM imported_price_bars p WHERE p.import_batch_id = i.import_batch_id)), '[]') AS instruments,
            COALESCE((SELECT json_agg(json_build_object('id', e.id, 'name', e.name) ORDER BY e.id) FROM strategy_experiment_sources es JOIN strategy_experiments e ON e.id = es.experiment_id
                       WHERE es.import_batch_id = i.import_batch_id), '[]') AS used_by
       FROM price_imports i JOIN import_batches b ON b.id = i.import_batch_id AND b.user_id = i.user_id
       JOIN price_sources s ON s.id = i.source_id AND s.user_id = i.user_id
      ORDER BY b.created_at DESC, b.id DESC LIMIT 200`,
  );
  return mapRows<PriceImportItem>(rows);
}

/** Removes exactly this import's bars and marks it undone; refused while a saved experiment used it. */
export async function undoPriceImport(db: Database, id: number): Promise<void> {
  await db.transaction(async (q) => {
    const { rows } = await q.query<{ status: string; dataset: string }>('SELECT status, dataset FROM import_batches WHERE id = $1 FOR UPDATE', [id]);
    if (!rows[0] || rows[0].dataset !== 'price_history') throw new NotFoundError('عملية الاستيراد غير موجودة');
    if (rows[0].status === 'undone') throw conflict('تم التراجع عن هذا الاستيراد من قبل');
    const used = await q.query<{ id: number; name: string | null }>(
      'SELECT e.id, e.name FROM strategy_experiment_sources es JOIN strategy_experiments e ON e.id = es.experiment_id WHERE es.import_batch_id = $1 ORDER BY e.id',
      [id],
    );
    if (used.rows.length) throw conflict(`لا يمكن التراجع: تجارب محفوظة تستخدم هذه الأسعار (${used.rows.map((e) => e.name ?? `#${e.id}`).join('، ')}). احذفها أولًا.`);
    await q.query('DELETE FROM imported_price_bars WHERE import_batch_id = $1', [id]);
    await q.query(`UPDATE import_batches SET status = 'undone', undone_at = now() WHERE id = $1`, [id]);
  });
}

// ---------------------------------------------------------------- strategies

const STRATEGY_COLS = `s.id, s.name, s.description, s.definition, s.definition_version, s.revision, s.archived_at, s.created_at, s.updated_at,
  (SELECT count(*)::int FROM strategy_experiments e WHERE e.strategy_id = s.id) AS experiments`;

export async function listStrategies(q: Queryable): Promise<Strategy[]> {
  const { rows } = await q.query<Record<string, unknown>>(`SELECT ${STRATEGY_COLS} FROM strategies s ORDER BY s.archived_at NULLS FIRST, s.updated_at DESC, s.id DESC`);
  return mapRows<Strategy>(rows);
}

async function getStrategy(q: Queryable, id: number): Promise<Strategy> {
  const { rows } = await q.query<Record<string, unknown>>(`SELECT ${STRATEGY_COLS} FROM strategies s WHERE s.id = $1`, [id]);
  if (!rows[0]) throw new NotFoundError('الاستراتيجية غير موجودة');
  return mapRow<Strategy>(rows[0]);
}

async function uniqueStrategyName(q: Queryable, name: string, exceptId: number | null) {
  const { rows } = await q.query('SELECT 1 FROM strategies WHERE archived_at IS NULL AND lower(btrim(name)) = lower(btrim($1)) AND id IS DISTINCT FROM $2', [name, exceptId]);
  if (rows[0]) throw new HttpError(409, 'CONFLICT', 'توجد استراتيجية أخرى بنفس الاسم', { name: 'توجد استراتيجية أخرى بنفس الاسم' });
}

export async function createStrategy(q: Queryable, v: StrategyInput): Promise<Strategy> {
  const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM strategies WHERE archived_at IS NULL');
  if (rows[0]!.n >= STRATEGY_LAB_CAPS.strategies) throw rule(`الحد الأقصى ${STRATEGY_LAB_CAPS.strategies} استراتيجية نشطة`);
  await uniqueStrategyName(q, v.name, null);
  const ins = await q.query<{ id: number }>('INSERT INTO strategies (name, description, definition, definition_version) VALUES ($1, $2, $3, $4) RETURNING id', [v.name, v.description, JSON.stringify(v.definition), STRATEGY_DEFINITION_VERSION]);
  return getStrategy(q, ins.rows[0]!.id);
}

/** A changed rule makes a new revision; saved experiments keep their own copy. */
export async function updateStrategy(q: Queryable, id: number, v: StrategyInput): Promise<Strategy> {
  const s = await getStrategy(q, id);
  if (s.archivedAt) throw conflict('الاستراتيجية مؤرشفة؛ أعدها أولًا');
  await uniqueStrategyName(q, v.name, id);
  const changed = canonicalJson(s.definition) !== canonicalJson(v.definition);
  await q.query(`UPDATE strategies SET name = $2, description = $3, definition = $4, revision = revision + $5, updated_at = now() WHERE id = $1`, [id, v.name, v.description, JSON.stringify(v.definition), changed ? 1 : 0]);
  return getStrategy(q, id);
}

export async function archiveStrategy(q: Queryable, id: number, archived: boolean): Promise<Strategy> {
  const s = await getStrategy(q, id);
  if (!archived) await uniqueStrategyName(q, s.name, id);
  await q.query('UPDATE strategies SET archived_at = CASE WHEN $2 THEN COALESCE(archived_at, now()) ELSE NULL END, updated_at = now() WHERE id = $1', [id, archived]);
  return getStrategy(q, id);
}

export async function deleteStrategy(q: Queryable, id: number): Promise<void> {
  const s = await getStrategy(q, id);
  if (s.experiments) throw conflict('لا يمكن حذف استراتيجية لها تجارب محفوظة؛ يمكنك أرشفتها');
  await q.query('DELETE FROM strategies WHERE id = $1', [id]);
}

// ---------------------------------------------------------------- experiments

const basisOf = (a: PriceAdjustmentDeclaration) => (a === 'as_traded' ? 'as_traded_app_adjusted' : 'source_adjusted');

async function eventsBySymbol(q: Queryable): Promise<Map<string, CorporateEvent[]>> {
  const out = new Map<string, CorporateEvent[]>();
  for (const a of await actionsRepo.listActions(q, {})) {
    const e = corporateEvent(a);
    if (e && a.symbol) out.set(a.symbol.toUpperCase(), [...(out.get(a.symbol.toUpperCase()) ?? []), e]);
  }
  return out;
}

interface Prepared {
  backtest: { instruments: BacktestInstrument[]; benchmark: { instrumentId: number; symbol: string; bars: StoredBar[] } | null };
  rawSeries: { instrumentId: number; bars: StoredBar[] }[];
  importIds: number[];
  coverage: Experiment['dataCoverage'];
}

/** Resolves, restates and screens the run's data: the same steps for a new run and for a re-run of a saved one. */
async function prepareData(
  q: Queryable,
  args: {
    sourceId: number;
    priceBasis: Experiment['priceBasis'];
    instruments: readonly (InstrumentRecord & { identityConfirmedAt: string })[];
    benchmark: InstrumentRecord | null;
    periodTo: IsoDate;
    calendar: TradingCalendar;
    unexplainedJumps: 'exclude' | 'include';
    /** A new run computes the adjustments from your corporate actions; a re-run uses the stored ones. */
    adjustments: AppliedAdjustment[] | ((ins: InstrumentRecord) => AppliedAdjustment[]);
    onlyImports?: readonly number[];
  },
): Promise<Prepared & { adjustments: AppliedAdjustment[] }> {
  const ids = [...new Set([...args.instruments.map((i) => i.id), ...(args.benchmark ? [args.benchmark.id] : [])])];
  const resolved = await resolveMany(q, args.sourceId, ids, args.onlyImports);
  const coverage: Experiment['dataCoverage'] = { instruments: [], excludedByBasis: [], excludedForJumps: [], jumpWarnings: [] };
  const adjustments: AppliedAdjustment[] = [];
  const restate = (ins: InstrumentRecord, bars: StoredBar[]) => {
    if (args.priceBasis !== 'as_traded_app_adjusted') return bars;
    const adj = (typeof args.adjustments === 'function' ? args.adjustments(ins) : args.adjustments.filter((a) => a.instrumentId === ins.id)).filter((a) => a.date <= args.periodTo);
    adjustments.push(...adj);
    return applyAdjustments(bars, adj);
  };
  const instruments: BacktestInstrument[] = [];
  const rawSeries: Prepared['rawSeries'] = [];
  const importIds = new Set<number>();
  for (const ins of args.instruments) {
    const r = resolved.get(ins.id)!;
    const raw = r.bars.filter((b) => b.date <= args.periodTo).map(({ importBatchId: _, ...b }) => b);
    if (r.adjustment && basisOf(r.adjustment) !== args.priceBasis) {
      coverage.excludedByBasis.push({ instrumentId: ins.id, symbol: ins.symbol });
      continue;
    }
    rawSeries.push({ instrumentId: ins.id, bars: raw });
    r.importIds.forEach((i) => importIds.add(i));
    const bars = restate(ins, raw);
    coverage.instruments.push({ instrumentId: ins.id, bars: bars.length, firstDate: bars[0]?.date ?? null, lastDate: bars.at(-1)?.date ?? null });
    const jumps = seriesCoverage(bars, args.calendar).largeMoves.map((m) => m.date);
    if (jumps.length && args.unexplainedJumps === 'exclude') {
      coverage.excludedForJumps.push({ instrumentId: ins.id, symbol: ins.symbol, dates: jumps });
      continue;
    }
    if (jumps.length) coverage.jumpWarnings.push({ instrumentId: ins.id, symbol: ins.symbol, dates: jumps });
    instruments.push({ id: ins.id, symbol: ins.symbol, name: ins.name, delistedOn: ins.delistedOn, bars });
  }
  let benchmark: Prepared['backtest']['benchmark'] = null;
  const b = args.benchmark;
  if (b) {
    const r = resolved.get(b.id)!;
    if (r.adjustment && basisOf(r.adjustment) === args.priceBasis) {
      const raw = r.bars.filter((x) => x.date <= args.periodTo).map(({ importBatchId: _, ...x }) => x);
      const inRun = args.instruments.some((i) => i.id === b.id);
      if (!inRun) rawSeries.push({ instrumentId: b.id, bars: raw });
      r.importIds.forEach((i) => importIds.add(i));
      // A benchmark that is also traded was restated above (its factors are recorded once).
      const bars = inRun ? (instruments.find((i) => i.id === b.id)?.bars ?? applyAdjustments(raw, adjustments.filter((a) => a.instrumentId === b.id))) : restate(b, raw);
      benchmark = { instrumentId: b.id, symbol: b.symbol, bars: [...bars] };
    }
  }
  return { backtest: { instruments, benchmark }, rawSeries, importIds: [...importIds].sort((a, b) => a - b), coverage, adjustments };
}

const inputsOf = (e: Pick<Experiment, 'strategySnapshot' | 'strategyRevision' | 'sourceId' | 'instruments' | 'periodFrom' | 'periodTo' | 'assumptions' | 'benchmarkInstrumentId' | 'calendar' | 'adjustments' | 'priceBasis' | 'adjustmentRuleVersion' | 'engineVersion' | 'dataRulesVersion' | 'resolutionRuleVersion' | 'importBatchIds'>) =>
  canonicalJson({
    dataSource: 'imported',
    strategySnapshot: e.strategySnapshot,
    strategyRevision: e.strategyRevision,
    sourceId: e.sourceId,
    instruments: e.instruments,
    periodFrom: e.periodFrom,
    periodTo: e.periodTo,
    assumptions: e.assumptions,
    benchmarkInstrumentId: e.benchmarkInstrumentId,
    calendar: e.calendar,
    adjustments: e.adjustments,
    priceBasis: e.priceBasis,
    adjustmentRuleVersion: e.adjustmentRuleVersion,
    engineVersion: e.engineVersion,
    dataRulesVersion: e.dataRulesVersion,
    resolutionRuleVersion: e.resolutionRuleVersion,
    importBatchIds: e.importBatchIds,
  });

export async function runExperiment(db: Database, input: ExperimentRunInput): Promise<{ status: 'completed'; experiment: Experiment } | { status: 'insufficient_data'; detail: InsufficientDataDetail }> {
  return db.transaction(async (q) => {
    const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM strategy_experiments');
    if (rows[0]!.n >= STRATEGY_LAB_CAPS.experiments) throw rule(`الحد الأقصى ${STRATEGY_LAB_CAPS.experiments} تجربة محفوظة`);
    const strategy = await getStrategy(q, input.strategyId);
    if (strategy.archivedAt) throw conflict('الاستراتيجية مؤرشفة');
    const source = await getSource(q, input.sourceId);
    if (source.archivedAt) throw conflict('هذا المصدر مؤرشف');
    const all = await loadInstruments(q);
    const chosen = input.instrumentIds.map((id) => all.find((i) => i.id === id));
    if (chosen.some((i) => !i)) throw new NotFoundError('سهم غير موجود');
    if (input.benchmarkInstrumentId && !all.some((i) => i.id === input.benchmarkInstrumentId)) throw new NotFoundError('سهم المقارنة غير موجود');
    const calendar = await tradingCalendar(q);
    const events = await eventsBySymbol(q);
    const instruments = chosen.map((i) => {
      const { notes: _n, createdAt: _c, ...snap } = i!;
      return snap;
    });
    const benchmarkRecord = input.benchmarkInstrumentId ? all.find((i) => i.id === input.benchmarkInstrumentId)! : null;
    const data = await prepareData(q, {
      sourceId: input.sourceId,
      priceBasis: input.priceBasis,
      instruments,
      benchmark: benchmarkRecord,
      periodTo: input.periodTo,
      calendar,
      unexplainedJumps: input.assumptions.unexplainedJumps,
      adjustments: (ins) => adjustmentsFor(ins, events.get(ins.symbol) ?? []),
    });
    const outcome: BacktestOutcome = data.backtest.instruments.length
      ? runBacktest({ strategy: strategy.definition, assumptions: input.assumptions, instruments: data.backtest.instruments, periodFrom: input.periodFrom, periodTo: input.periodTo, calendar, benchmark: data.backtest.benchmark })
      : { status: 'insufficient_data', excluded: [], minimumBars: 0 };
    if (outcome.status === 'insufficient_data') {
      return { status: 'insufficient_data' as const, detail: { minimumBars: outcome.minimumBars, excluded: outcome.excluded, excludedByBasis: data.coverage.excludedByBasis, excludedForJumps: data.coverage.excludedForJumps } };
    }
    const assumptions = { ...input.assumptions };
    const record = {
      strategySnapshot: { name: strategy.name, definition: strategy.definition, definitionVersion: strategy.definitionVersion },
      strategyRevision: strategy.revision,
      sourceId: input.sourceId,
      instruments,
      periodFrom: input.periodFrom,
      periodTo: input.periodTo,
      assumptions,
      benchmarkInstrumentId: input.benchmarkInstrumentId,
      calendar,
      adjustments: data.adjustments,
      priceBasis: input.priceBasis,
      adjustmentRuleVersion: ADJUSTMENT_RULE_VERSION,
      engineVersion: BACKTEST_ENGINE_VERSION,
      dataRulesVersion: DATA_RULES_VERSION,
      resolutionRuleVersion: RESOLUTION_RULE_VERSION,
      importBatchIds: data.importIds,
    };
    const inputHash = sha256(inputsOf(record));
    const dataFingerprint = sha256(barsFingerprintText(data.rawSeries));
    const resultHash = sha256(canonicalJson(outcome.results));
    const ins = await q.query<{ id: number }>(
      `INSERT INTO strategy_experiments (strategy_id, strategy_revision, strategy_snapshot, name, notes, data_source, source_id, instruments, period_from, period_to,
         assumptions, calendar, adjustments, data_coverage, data_as_of, price_basis, adjustment_rule_version, engine_version, data_rules_version, resolution_rule_version,
         input_hash, data_fingerprint, result_hash, status, results)
       VALUES ($1, $2, $3, $4, $5, 'imported', $6, $7, $8, $9, $10, $11, $12, $13, now(), $14, $15, $16, $17, $18, $19, $20, $21, 'completed', $22) RETURNING id`,
      [
        strategy.id,
        strategy.revision,
        JSON.stringify(record.strategySnapshot),
        input.name,
        input.notes,
        input.sourceId,
        JSON.stringify(instruments),
        input.periodFrom,
        input.periodTo,
        JSON.stringify({ ...assumptions, benchmarkInstrumentId: input.benchmarkInstrumentId }),
        JSON.stringify(calendar),
        JSON.stringify(data.adjustments),
        JSON.stringify(data.coverage),
        input.priceBasis,
        ADJUSTMENT_RULE_VERSION,
        BACKTEST_ENGINE_VERSION,
        DATA_RULES_VERSION,
        RESOLUTION_RULE_VERSION,
        inputHash,
        dataFingerprint,
        resultHash,
        JSON.stringify(outcome.results),
      ],
    );
    const id = ins.rows[0]!.id;
    for (const importId of data.importIds) await q.query('INSERT INTO strategy_experiment_sources (experiment_id, import_batch_id) VALUES ($1, $2)', [id, importId]);
    return { status: 'completed' as const, experiment: await getExperiment(q, id) };
  });
}

const EXPERIMENT_SUMMARY = `e.id, e.name, e.notes, e.strategy_id, st.name AS strategy_name, e.strategy_revision, e.source_id, s.name AS source_name, e.price_basis,
  e.period_from, e.period_to, jsonb_array_length(e.instruments) AS instrument_count, e.status, e.results->'metrics' AS metrics, e.created_at`;
const EXPERIMENT_FROM = `strategy_experiments e JOIN strategies st ON st.id = e.strategy_id AND st.user_id = e.user_id JOIN price_sources s ON s.id = e.source_id AND s.user_id = e.user_id`;

export async function listExperiments(q: Queryable): Promise<ExperimentSummary[]> {
  const { rows } = await q.query<Record<string, unknown>>(`SELECT ${EXPERIMENT_SUMMARY} FROM ${EXPERIMENT_FROM} ORDER BY e.created_at DESC, e.id DESC`);
  return mapRows<ExperimentSummary>(rows);
}

export async function getExperiment(q: Queryable, id: number): Promise<Experiment> {
  const { rows } = await q.query<Record<string, unknown>>(
    `SELECT ${EXPERIMENT_SUMMARY}, e.strategy_snapshot, e.instruments, e.assumptions, e.calendar, e.adjustments, e.data_coverage, e.data_as_of, e.adjustment_rule_version,
            e.engine_version, e.data_rules_version, e.resolution_rule_version, e.input_hash, e.data_fingerprint, e.result_hash, e.results,
            COALESCE((SELECT array_agg(es.import_batch_id ORDER BY es.import_batch_id) FROM strategy_experiment_sources es WHERE es.experiment_id = e.id), '{}') AS import_batch_ids
       FROM ${EXPERIMENT_FROM} WHERE e.id = $1`,
    [id],
  );
  if (!rows[0]) throw new NotFoundError('التجربة غير موجودة');
  const r = mapRow<Experiment & { assumptions: Experiment['assumptions'] & { benchmarkInstrumentId?: number | null } }>(rows[0]);
  const { benchmarkInstrumentId = null, ...assumptions } = r.assumptions;
  return { ...r, assumptions, benchmarkInstrumentId, importBatchIds: (r.importBatchIds ?? []).map(Number) };
}

export async function updateExperiment(q: Queryable, id: number, v: { name: string | null; notes: string | null }): Promise<Experiment> {
  await getExperiment(q, id);
  await q.query('UPDATE strategy_experiments SET name = $2, notes = $3 WHERE id = $1', [id, v.name, v.notes]);
  return getExperiment(q, id);
}

export async function deleteExperiment(q: Queryable, id: number): Promise<void> {
  const del = await q.query<{ id: number }>('DELETE FROM strategy_experiments WHERE id = $1 RETURNING id', [id]);
  if (!del.rows[0]) throw new NotFoundError('التجربة غير موجودة');
}

/** Re-runs a saved experiment on exactly its stored inputs; the stored results are never changed. */
export async function verifyExperiment(q: Queryable, id: number): Promise<ExperimentVerification> {
  const e = await getExperiment(q, id);
  const inputsMatch = sha256(inputsOf(e)) === e.inputHash;
  const engineRunnable = (RUNNABLE_ENGINE_VERSIONS as readonly string[]).includes(e.engineVersion);
  const excluded = new Set([...e.dataCoverage.excludedByBasis, ...e.dataCoverage.excludedForJumps].map((x) => x.instrumentId));
  const data = await prepareData(q, {
    sourceId: e.sourceId,
    priceBasis: e.priceBasis,
    instruments: e.instruments,
    benchmark: e.benchmarkInstrumentId ? ((await loadInstruments(q)).find((i) => i.id === e.benchmarkInstrumentId) ?? null) : null,
    periodTo: e.periodTo,
    calendar: e.calendar,
    unexplainedJumps: e.assumptions.unexplainedJumps,
    adjustments: e.adjustments,
    onlyImports: e.importBatchIds,
  });
  const dataMatch = sha256(barsFingerprintText(data.rawSeries)) === e.dataFingerprint;
  let resultsMatch: boolean | null = null;
  if (engineRunnable && inputsMatch && dataMatch) {
    const outcome = runBacktest({
      strategy: e.strategySnapshot.definition,
      assumptions: e.assumptions,
      instruments: data.backtest.instruments.filter((i) => !excluded.has(i.id)),
      periodFrom: e.periodFrom,
      periodTo: e.periodTo,
      calendar: e.calendar,
      benchmark: data.backtest.benchmark,
    });
    resultsMatch = outcome.status === 'completed' && sha256(canonicalJson(outcome.results)) === e.resultHash;
  }
  return { reproduced: resultsMatch === true, engineRunnable, inputsMatch, dataMatch, resultsMatch };
}

export async function compareExperiments(q: Queryable, ids: readonly number[]): Promise<ExperimentComparison> {
  const experiments: Experiment[] = [];
  for (const id of ids) experiments.push(await getExperiment(q, id));
  const differs = (f: (e: Experiment) => unknown) => new Set(experiments.map((e) => canonicalJson(f(e)))).size > 1;
  const differences: ComparisonDifference[] = [];
  if (differs((e) => e.sourceId)) differences.push('source');
  if (differs((e) => [e.periodFrom, e.periodTo])) differences.push('period');
  if (differs((e) => e.priceBasis)) differences.push('price_basis');
  if (differs((e) => e.assumptions)) differences.push('assumptions');
  if (differs((e) => e.instruments.map((i) => i.id))) differences.push('instruments');
  if (differs((e) => e.engineVersion)) differences.push('engine');
  return { experiments, differences };
}
