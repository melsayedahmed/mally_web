/**
 * Market data entered by hand, in bulk: the price table (one row per stock and day, or per index and day) as typed on
 * the bulk screen, pasted from Excel or read from a CSV file; and the adjusted views of a recorded price series.
 *
 * Nothing here invents a price: a row is read as written or reported as an error. Recorded prices are never changed —
 * the adjusted series are computed on read from the corporate actions and dividends you recorded.
 */
import { z } from 'zod';
import type { IsoDate } from '../dates';
import { FinanceDecimal } from '../money';
import { isoDate } from '../validation/primitives';
import { t } from '../i18n';
import { type CorporateEvent, PRICE_PATTERN, eventPriceFactor, priceAdjustment } from './engine';
import { type AutoPriceInfo, READING_TIME_PATTERN, barProblems, canonicalReadingTime, indexPoints, optionalVolume, sharePrice } from './schemas';

// ---------------------------------------------------------------- the trading session (Cairo time)

/** EGX's continuous trading session, Africa/Cairo. */
export const MARKET_OPEN_TIME = '10:00';
/**
 * The official close. A day's price recorded without a time IS that day's close and sorts at this time; a reading
 * typed at exactly this time in a bulk import is saved as the close. On a day with a close, no reading may be at or
 * after it (the close is the day's last price).
 */
export const MARKET_CLOSE_TIME = '14:30';
/** "YYYY-MM-DD HH:MM[:SS]" of a price: its time, or the official close for a day's price. Sorts chronologically as text. */
export const priceInstant = (p: { priceDate: string; priceTime: string | null }): string => `${p.priceDate} ${p.priceTime ?? MARKET_CLOSE_TIME}`;

// ---------------------------------------------------------------- intraday (hourly) series

/** The most calendar days one intraday chart covers (three months). */
export const INTRADAY_MAX_DAYS = 92;

export interface IntradayReading {
  /** "HH:MM", or "HH:MM:SS" to the second, Cairo; the official close at MARKET_CLOSE_TIME. */
  time: string;
  price: string;
  /** The day's recorded close (a price without a time). */
  official: boolean;
}
export interface IntradayHour {
  /** "HH:00" Cairo: the hour the readings fall in. */
  hour: string;
  open: string;
  high: string;
  low: string;
  close: string;
  /** Readings in the hour (including the close when it falls in it). */
  count: number;
}
export interface IntradaySession {
  date: IsoDate;
  readings: IntradayReading[];
  hourly: IntradayHour[];
  /** The recorded close of the day, or null when only intraday readings were recorded. */
  close: string | null;
  /** Only the close was recorded (no intraday reading): a single point, nothing in between is drawn. */
  closeOnly: boolean;
}

/**
 * Recorded prices of one stock grouped into trading sessions (oldest first): each session's readings in time order
 * (its untimed price is the close at 14:30) and their hourly bars (first, highest, lowest and last reading of each
 * hour). Only days with a recorded price are sessions — weekends, holidays and days you did not record are absent,
 * never filled in.
 */
export function intradaySessions(points: readonly { date: IsoDate; time: string | null; price: string }[]): IntradaySession[] {
  const byDay = new Map<IsoDate, IntradayReading[]>();
  for (const p of points) {
    const list = byDay.get(p.date) ?? [];
    list.push({ time: p.time ?? MARKET_CLOSE_TIME, price: new FinanceDecimal(p.price).toFixed(), official: p.time === null });
    byDay.set(p.date, list);
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([date, list]) => {
      // By time; at the same minute the close comes last (it is the day's last price).
      const readings = list.sort((a, b) => a.time.localeCompare(b.time) || Number(a.official) - Number(b.official));
      const hours = new Map<string, IntradayReading[]>();
      for (const r of readings) hours.set(`${r.time.slice(0, 2)}:00`, [...(hours.get(`${r.time.slice(0, 2)}:00`) ?? []), r]);
      const hourly = [...hours.entries()].map(([hour, rs]): IntradayHour => {
        const prices = rs.map((r) => new FinanceDecimal(r.price));
        return {
          hour,
          open: rs[0]!.price,
          high: FinanceDecimal.max(...prices).toFixed(),
          low: FinanceDecimal.min(...prices).toFixed(),
          close: rs.at(-1)!.price,
          count: rs.length,
        };
      });
      const close = readings.find((r) => r.official)?.price ?? null;
      return { date, readings, hourly, close, closeOnly: readings.length === 1 && readings[0]!.official };
    });
}

// ---------------------------------------------------------------- bulk prices (validated by the API)

export const BULK_PRICE_METHODS = ['bulk', 'paste', 'csv'] as const;
export type BulkPriceMethod = (typeof BULK_PRICE_METHODS)[number];
/**
 * Rows one bulk save accepts: a year of daily prices for ~40 stocks, or three months of hourly readings (5 a
 * session × ~65 sessions) for ~60.
 */
export const BULK_PRICE_MAX_ROWS = 20000;

const optionalBar = z.preprocess((v) => (v === '' || v === undefined ? null : v), sharePrice.nullable()).optional().transform((v) => v ?? null);
/** "HH:MM" or "HH:MM:SS" (24-hour, Cairo); empty = the day's close. */
const optionalTime = z
  .preprocess((v) => (v === '' || v === undefined ? null : v), z.string().regex(READING_TIME_PATTERN, { error: t('الوقت بصيغة HH:MM أو HH:MM:SS') }).transform(canonicalReadingTime).nullable())
  .optional()
  .transform((v) => v ?? null);

/**
 * One row: which stock (one of your assets, or a symbol — every asset with it), the day, an optional time, the price
 * and, for a day's close only, optional OHLCV. A row timed at the official close (14:30) is the day's close.
 */
export const bulkPriceRowSchema = z
  .object({
    assetId: z.number().int().positive().optional(),
    symbol: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9.]{1,20}$/, { error: t('رمز غير صالح') })
      .optional(),
    date: isoDate,
    time: optionalTime,
    price: sharePrice,
    open: optionalBar,
    high: optionalBar,
    low: optionalBar,
    volume: optionalVolume.optional().transform((v) => v ?? null),
  })
  .transform((v) => (v.time === MARKET_CLOSE_TIME ? { ...v, time: null } : v))
  .superRefine((v, ctx) => {
    if (!v.assetId && !v.symbol) ctx.addIssue({ code: 'custom', path: ['symbol'], message: t('حدد السهم') });
    for (const p of barProblems({ ...v, priceTime: v.time })) ctx.addIssue({ code: 'custom', path: [p.path === 'priceTime' ? 'time' : p.path], message: p.message });
  });
export type BulkPriceRow = z.output<typeof bulkPriceRowSchema>;

export const bulkPricesSchema = z.object({
  method: z.enum(BULK_PRICE_METHODS).default('bulk'),
  rows: z.array(z.unknown()).min(1, { error: t('لا توجد أسعار لحفظها') }).max(BULK_PRICE_MAX_ROWS, { error: t('الحد الأقصى {0} صف في المرة', [String(BULK_PRICE_MAX_ROWS)]) }),
});

/** A row the server could not save, and why (the others are saved only when none fails: all or nothing). */
export interface BulkRowIssue {
  /** Position in the submitted list (0-based). */
  index: number;
  message: string;
}
export interface BulkPricesResult {
  /** True when nothing was written (a preview, or a refused save). */
  dryRun: boolean;
  /** Rows accepted, and price records they write (a symbol held in two portfolios writes two). */
  rows: number;
  records: number;
  created: number;
  updated: number;
  unchanged: number;
  issues: BulkRowIssue[];
  /**
   * Saved, but worth a look: a price more than the daily limit (20%) away from the stock's previous close within a
   * week (a typo, or a corporate action to record), or a reading outside the day's recorded high–low.
   */
  warnings?: BulkRowIssue[];
  /** Of `records`: intraday readings (with a time) and days' closes. */
  readings?: number;
  closes?: number;
  /** Portfolios whose prices changed. */
  portfolioIds: number[];
  /**
   * After a save: each portfolio's decision check and figures. 'failed': the prices ARE saved; those portfolios'
   * follow-up can be run again with retry (POST /api/investments/portfolios/:id/follow-up, no body).
   */
  followUp?: { status: 'done' | 'failed'; failedPortfolios: number[]; retry: string | null };
}

/** What the bulk screen lists: every asset of an active portfolio, grouped by symbol (assets without one stand alone). */
export interface BulkPriceSheetRow {
  key: string;
  symbol: string | null;
  name: string;
  assetIds: number[];
  portfolios: { id: number; name: string }[];
  assetType: 'stock' | 'fund' | 'etf' | 'other';
  /** Shares held now, across the listed portfolios (0 for a closed position). */
  quantity: string;
  last: { date: IsoDate; price: string; open: string | null; high: string | null; low: string | null; volume: string | null } | null;
  /** Its prices arrive automatically: shown, not typed. */
  autoPrices?: AutoPriceInfo | null;
}

// ---------------------------------------------------------------- bulk index closes

export const bulkIndexClosesSchema = z.object({
  method: z.enum(BULK_PRICE_METHODS).default('bulk'),
  rows: z
    .array(z.object({ benchmark: z.string().trim().toUpperCase(), date: isoDate, time: optionalTime, close: indexPoints }).transform((v) => (v.time === MARKET_CLOSE_TIME ? { ...v, time: null } : v)))
    .min(1, { error: t('لا توجد قيم لحفظها') })
    .max(BULK_PRICE_MAX_ROWS, { error: t('الحد الأقصى {0} صف في المرة', [String(BULK_PRICE_MAX_ROWS)]) }),
});
export type BulkIndexClosesInput = z.output<typeof bulkIndexClosesSchema>;

// ---------------------------------------------------------------- reading a pasted / CSV table

export type PriceTableColumn = 'symbol' | 'name' | 'date' | 'time' | 'close' | 'open' | 'high' | 'low' | 'volume' | 'benchmark';

const HEADERS: Record<PriceTableColumn, readonly string[]> = {
  symbol: ['symbol', 'ticker', 'code', 'الرمز', 'رمز', 'كود', 'رمز السهم'],
  name: ['name', 'stock', 'company', 'الاسم', 'السهم', 'الشركة', 'اسم السهم'],
  date: ['date', 'day', 'trading date', 'datetime', 'date time', 'timestamp', 'التاريخ', 'تاريخ', 'اليوم', 'التاريخ والوقت'],
  time: ['time', 'hour', 'الوقت', 'وقت', 'الساعة', 'الساعه'],
  close: ['close', 'price', 'last', 'closing price', 'nav', 'الإغلاق', 'الاغلاق', 'إغلاق', 'اغلاق', 'السعر', 'سعر الإغلاق', 'سعر الاغلاق', 'سعر الوثيقة', 'آخر سعر', 'اخر سعر'],
  open: ['open', 'opening', 'الفتح', 'فتح', 'سعر الفتح', 'الافتتاح'],
  high: ['high', 'max', 'الأعلى', 'الاعلى', 'أعلى', 'اعلى', 'أعلى سعر', 'اعلى سعر'],
  low: ['low', 'min', 'الأقل', 'الاقل', 'أقل', 'اقل', 'أدنى', 'ادنى', 'أقل سعر', 'اقل سعر'],
  volume: ['volume', 'vol', 'qty', 'quantity traded', 'الحجم', 'حجم', 'حجم التداول', 'الكمية', 'كمية التداول'],
  benchmark: ['index', 'benchmark', 'المؤشر', 'مؤشر'],
};
const norm = (s: string) => s.trim().toLowerCase().replace(/[ً-ْ]/g, '').replace(/\s+/g, ' ');
/** Arabic-Indic and Persian digits → ASCII; Arabic decimal and thousands separators → "." and none. */
export function westernDigits(s: string): string {
  return s
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.')
    .replace(/٬/g, '');
}

/** Split a pasted block (tabs from Excel) or CSV text into cells: quotes respected, empty lines dropped. */
export function splitTable(text: string): string[][] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!lines.length) return [];
  // The separator: tab (Excel paste), else whichever of ";" and "," appears more often outside quotes.
  const outside = (line: string, ch: string) => {
    let n = 0;
    let quoted = false;
    for (const c of line) {
      if (c === '"') quoted = !quoted;
      else if (c === ch && !quoted) n++;
    }
    return n;
  };
  const sep = lines[0]!.includes('\t') ? '\t' : outside(lines[0]!, ';') > outside(lines[0]!, ',') ? ';' : ',';
  return lines.map((line) => {
    const cells: string[] = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') quoted = false;
        else cur += ch;
      } else if (ch === '"' && cur.trim() === '') quoted = true;
      else if (ch === sep) {
        cells.push(cur.trim());
        cur = '';
      } else cur += ch;
    }
    cells.push(cur.trim());
    return cells;
  });
}

/** A date as written: YYYY-MM-DD, YYYY/MM/DD, or day-first DD/MM/YYYY (Egyptian order). null when it is not a real day. */
export function readTableDate(raw: string): IsoDate | null {
  const s = westernDigits(raw).trim();
  let y: number, m: number, d: number;
  let mt = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (mt) [y, m, d] = [Number(mt[1]), Number(mt[2]), Number(mt[3])];
  else if ((mt = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s))) [d, m, y] = [Number(mt[1]), Number(mt[2]), Number(mt[3])];
  else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10) as IsoDate;
}

/**
 * A time of day as written — "11:00", "9:05", "11:00:00", "2:30 PM", "2:30 م" — as 24-hour "HH:MM"; null when it is
 * not one. Seconds are accepted only when they are zero, unless `seconds`: then "11:02:37" is kept as it is
 * ("HH:MM:SS"; zero seconds still give "HH:MM"). Nothing is rounded.
 */
export function readTableTime(raw: string, opts: { seconds?: boolean } = {}): string | null {
  const s = westernDigits(raw).trim().toLowerCase().replace(/\s+/g, ' ');
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|ص|م)?$/.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const sec = m[3] === undefined ? 0 : Number(m[3]);
  if (sec > 59 || (sec !== 0 && !opts.seconds)) return null;
  const half = m[4] ? (/^(pm|p\.m\.|م)$/.test(m[4]) ? 'pm' : 'am') : null;
  if (half) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (half === 'pm' ? 12 : 0);
  }
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}${sec ? `:${String(sec).padStart(2, '0')}` : ''}`;
}

/** A date cell that carries its time too ("2026-11-04 11:00", "04/11/2026 2:30 PM", "2026-11-04T11:00"). */
function splitDateTime(raw: string): { date: string; time: string | null } {
  const s = westernDigits(raw).trim();
  const m = /^(\S+?)(?:[T\s,]+)(\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:[AaPp]\.?[Mm]\.?|ص|م))?)$/.exec(s);
  return m ? { date: m[1]!, time: m[2]! } : { date: s, time: null };
}

/** A number as written ("1,234.50", "١٢٣٤٫٥", "12.30 ج.م"): the decimal, or null when it is not one. */
export function readTableNumber(raw: string): string | null {
  // Only text around the number is dropped (a currency like "ج.م" or "EGP"); the number itself must be clean.
  const s = westernDigits(raw).replace(/[,\s]/g, '').replace(/^[^\d]+|[^\d]+$/g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return s;
}

export interface PriceTableRow {
  /** Line in the pasted text / file (1-based, the header is line 1 when there is one). */
  line: number;
  symbol: string | null;
  name: string | null;
  benchmark: string | null;
  date: IsoDate | null;
  /** "HH:MM" (or "HH:MM:SS") Cairo when the row is an intraday reading; null for a day's close (no time, or the close time itself). */
  time: string | null;
  close: string | null;
  open: string | null;
  high: string | null;
  low: string | null;
  volume: string | null;
  errors: string[];
}
export interface PriceTable {
  columns: Partial<Record<PriceTableColumn, number>>;
  hasHeader: boolean;
  rows: PriceTableRow[];
}

/**
 * Read a price table. With a header row its columns are found by name (Arabic or English); without one the order is
 * symbol, date, close, open, high, low, volume — or, for a single day (`defaultDate`), symbol, close, open, high, low,
 * volume. Every row is checked; nothing is guessed (a missing or malformed value is an error on that row).
 */
export function readPriceTable(text: string, opts: { defaultDate?: IsoDate | null; kind?: 'stocks' | 'index' } = {}): PriceTable {
  const cells = splitTable(text);
  if (!cells.length) return { columns: {}, hasHeader: false, rows: [] };
  const head = cells[0]!.map(norm);
  const columns: Partial<Record<PriceTableColumn, number>> = {};
  head.forEach((h, i) => {
    for (const [col, names] of Object.entries(HEADERS) as [PriceTableColumn, readonly string[]][]) {
      if (columns[col] === undefined && names.some((n) => norm(n) === h)) columns[col] = i;
    }
  });
  const hasHeader = columns.close !== undefined || (columns.date !== undefined && (columns.symbol !== undefined || columns.name !== undefined || columns.benchmark !== undefined));
  if (!hasHeader) {
    const order: PriceTableColumn[] =
      opts.kind === 'index'
        ? opts.defaultDate
          ? ['benchmark', 'close']
          : ['benchmark', 'date', 'close']
        : opts.defaultDate
          ? ['symbol', 'close', 'open', 'high', 'low', 'volume']
          : ['symbol', 'date', 'close', 'open', 'high', 'low', 'volume'];
    order.forEach((c, i) => (columns[c] = i));
  }
  const body = hasHeader ? cells.slice(1) : cells;
  const rows = body.map((r, i): PriceTableRow => {
    const at = (c: PriceTableColumn) => (columns[c] === undefined ? '' : (r[columns[c]!] ?? '').trim());
    const errors: string[] = [];
    const num = (c: PriceTableColumn, label: string): string | null => {
      const raw = at(c);
      if (!raw) return null;
      const v = readTableNumber(raw);
      if (v === null) errors.push(t('{0} غير صالح: {1}', [label, raw]));
      return v;
    };
    const symbolRaw = westernDigits(at('symbol')).toUpperCase().replace(/\s+/g, '');
    const symbol = symbolRaw && /^[A-Z0-9.]{1,20}$/.test(symbolRaw) ? symbolRaw : null;
    if (symbolRaw && !symbol) errors.push(t('رمز غير صالح: {0}', [at('symbol')]));
    const name = at('name') || null;
    const benchmark = at('benchmark') ? westernDigits(at('benchmark')).toUpperCase().replace(/[\s_-]+/g, '') : null;
    const both = splitDateTime(at('date'));
    const dateRaw = both.date;
    const date = dateRaw ? readTableDate(dateRaw) : (opts.defaultDate ?? null);
    if (dateRaw && !date) errors.push(t('تاريخ غير صالح: {0}', [dateRaw]));
    if (!date && !dateRaw) errors.push(t('التاريخ مطلوب'));
    const timeRaw = at('time') || both.time || '';
    let time = timeRaw ? readTableTime(timeRaw, { seconds: true }) : null;
    if (timeRaw && time === null) errors.push(t('وقت غير صالح: {0} (الصيغة 11:00 أو 11:00:15 أو 2:30 PM)', [timeRaw]));
    // A reading at the official close is the day's close.
    if (time === MARKET_CLOSE_TIME) time = null;
    const close = num('close', t('السعر'));
    if (close === null && !at('close')) errors.push(t('السعر مطلوب'));
    if (close !== null && !(PRICE_PATTERN.test(close) && new FinanceDecimal(close).gt(0))) errors.push(t('السعر رقم موجب بحد أقصى 4 منازل عشرية'));
    const open = num('open', t('الفتح'));
    const high = num('high', t('الأعلى'));
    const low = num('low', t('الأقل'));
    const volRaw = at('volume');
    const volDigits = volRaw ? westernDigits(volRaw).replace(/[,\s]/g, '') : '';
    const volume = volRaw ? (/^\d{1,20}$/.test(volDigits) ? volDigits : null) : null;
    if (volRaw && volume === null) errors.push(t('حجم التداول غير صالح: {0}', [volRaw]));
    if (opts.kind === 'index' ? !benchmark : !symbol && !name) errors.push(opts.kind === 'index' ? t('المؤشر مطلوب') : t('حدد السهم بالرمز أو الاسم'));
    if (close !== null && errors.length === 0) for (const p of barProblems({ price: close, priceTime: time, open, high, low, volume })) errors.push(p.message);
    return { line: i + (hasHeader ? 2 : 1), symbol, name, benchmark, date, time, close, open, high, low, volume, errors };
  });
  return { columns, hasHeader, rows };
}

// ---------------------------------------------------------------- adjusted series

export type AdjustmentMode = 'raw' | 'split' | 'total_return';

/** A recorded cash dividend, by its ex-dividend date (the day the price drops by it). */
export interface DividendEvent {
  assetId: number;
  exDate: IsoDate;
  perShare: string;
  /** The ex-date was not recorded: the payment date stands in (approximate). */
  approximate?: boolean;
}

export interface AdjustedPoint {
  date: IsoDate;
  /** As recorded. */
  raw: string;
  /** Restated for the splits and bonus shares since (the price as if today's share count had always existed). */
  split: string;
  /** Also restated for the cash dividends paid since (reinvested): the series a total-return comparison needs. */
  totalReturn: string;
  /** split ÷ raw and totalReturn ÷ split. */
  splitFactor: string;
  dividendFactor: string;
}

export interface AdjustmentNote {
  kind: 'dividend_without_prior_price' | 'dividend_date_approximate';
  date: IsoDate;
  perShare: string;
}

/**
 * The raw, split-adjusted and total-return series of one asset's recorded daily prices (oldest first), as of `asOf`.
 * Split/bonus factors come from the applied corporate actions (engine.priceAdjustment, the same the valuation uses).
 * Each cash dividend with an ex-date multiplies every earlier price by (1 − D ÷ P), P being the last split-adjusted
 * price before the ex-date and D the dividend restated for later splits — the standard total-return adjustment.
 * A dividend with no earlier recorded price cannot be applied: it is reported, not guessed.
 */
export function adjustedSeries(
  points: readonly { date: IsoDate; price: string }[],
  events: readonly CorporateEvent[],
  dividends: readonly DividendEvent[],
  assetId: number,
  asOf: IsoDate,
): { points: AdjustedPoint[]; notes: AdjustmentNote[] } {
  const sorted = [...points].filter((p) => p.date <= asOf).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const split = sorted.map((p) => {
    const f = priceAdjustment(events, assetId, p.date, asOf);
    return { date: p.date, raw: new FinanceDecimal(p.price), factor: f, value: new FinanceDecimal(p.price).times(f) };
  });
  const notes: AdjustmentNote[] = [];
  const factors: { exDate: IsoDate; factor: FinanceDecimal }[] = [];
  for (const d of dividends.filter((x) => x.assetId === assetId && x.exDate <= asOf)) {
    const prior = [...split].reverse().find((p) => p.date < d.exDate);
    if (!prior || prior.value.lte(0)) {
      notes.push({ kind: 'dividend_without_prior_price', date: d.exDate, perShare: d.perShare });
      continue;
    }
    if (d.approximate) notes.push({ kind: 'dividend_date_approximate', date: d.exDate, perShare: d.perShare });
    // The dividend per share as of today's share count (a later 2-for-1 split halves it).
    const perShare = new FinanceDecimal(d.perShare).times(priceAdjustment(events, assetId, d.exDate, asOf));
    const f = new FinanceDecimal(1).minus(perShare.dividedBy(prior.value));
    if (f.lte(0)) {
      notes.push({ kind: 'dividend_without_prior_price', date: d.exDate, perShare: d.perShare });
      continue;
    }
    factors.push({ exDate: d.exDate, factor: f });
  }
  const out = split.map((p): AdjustedPoint => {
    let df = new FinanceDecimal(1);
    for (const x of factors) if (x.exDate > p.date) df = df.times(x.factor);
    const fmt = (v: FinanceDecimal) => v.toDecimalPlaces(6, FinanceDecimal.ROUND_HALF_UP).toFixed();
    return { date: p.date, raw: p.raw.toFixed(), split: fmt(p.value), totalReturn: fmt(p.value.times(df)), splitFactor: fmt(p.factor), dividendFactor: fmt(df) };
  });
  return { points: out, notes };
}

// ---------------------------------------------------------------- unrecorded corporate actions

/** EGX's daily limit on a stock's move: a bigger jump between two consecutive sessions is not ordinary trading. */
export const DAILY_MOVE_LIMIT_PERCENT = 20;
/** Gap (calendar days) beyond which two prices are not consecutive sessions: a jump across it proves nothing. */
const MAX_SESSION_GAP_DAYS = 7;

export interface SuspectedAction {
  /** The first price after the jump. */
  date: IsoDate;
  previousDate: IsoDate;
  previousPrice: string;
  price: string;
  /** After ÷ before, on the split-adjusted series (recorded actions already applied). */
  ratio: string;
  /** What the jump would be, read as a corporate action. */
  reading:
    | { kind: 'bonus'; newShares: string; perShares: string; multiplier: string }
    | { kind: 'reverse_split'; multiplier: string }
    | { kind: 'unknown' };
}

const daysBetween = (a: IsoDate, b: IsoDate) => ((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const SIMPLE_RATIOS = [
  [1, 1],
  [1, 2],
  [1, 3],
  [1, 4],
  [1, 5],
  [1, 10],
  [2, 1],
  [3, 1],
  [3, 2],
  [2, 3],
  [3, 4],
  [4, 1],
  [5, 1],
] as const;

/**
 * Jumps between consecutive sessions larger than the daily limit, on the series already restated for the actions you
 * recorded: each is most likely a bonus issue or split that is not recorded yet (or a price typed wrong). A drop to
 * 2/3 reads as "1 new share per 2 held (×1.5)". Nothing is changed: these are prompts to record the action.
 */
export function suspectedActions(points: readonly { date: IsoDate; price: string }[], events: readonly CorporateEvent[], assetId: number, asOf: IsoDate): SuspectedAction[] {
  const { points: adj } = adjustedSeries(points, events, [], assetId, asOf);
  const out: SuspectedAction[] = [];
  for (let i = 1; i < adj.length; i++) {
    const a = adj[i - 1]!;
    const b = adj[i]!;
    if (daysBetween(a.date, b.date) > MAX_SESSION_GAP_DAYS) continue;
    const ratio = new FinanceDecimal(b.split).dividedBy(a.split);
    const limit = new FinanceDecimal(DAILY_MOVE_LIMIT_PERCENT).dividedBy(100);
    if (ratio.gte(new FinanceDecimal(1).minus(limit)) && ratio.lte(new FinanceDecimal(1).plus(limit))) continue;
    let reading: SuspectedAction['reading'] = { kind: 'unknown' };
    if (ratio.lt(1)) {
      // Shares multiply by m = before ÷ after; a bonus of (m − 1) new per held share, shown as the nearest simple ratio.
      const m = new FinanceDecimal(1).dividedBy(ratio);
      const extra = m.minus(1);
      const best = SIMPLE_RATIOS.map(([n, p]) => ({ n, p, err: new FinanceDecimal(n).dividedBy(p).minus(extra).abs() })).sort((x, y) => x.err.cmp(y.err))[0]!;
      reading = best.err.lte(extra.times(0.06))
        ? { kind: 'bonus', newShares: String(best.n), perShares: String(best.p), multiplier: new FinanceDecimal(best.p + best.n).dividedBy(best.p).toDecimalPlaces(4).toFixed() }
        : { kind: 'bonus', newShares: extra.toDecimalPlaces(4).toFixed(), perShares: '1', multiplier: m.toDecimalPlaces(4).toFixed() };
    } else {
      reading = { kind: 'reverse_split', multiplier: ratio.toDecimalPlaces(4).toFixed() };
    }
    out.push({ date: b.date, previousDate: a.date, previousPrice: a.split, price: b.split, ratio: ratio.toDecimalPlaces(6).toFixed(), reading });
  }
  return out;
}

/** The price factor a recorded action applies (null for actions that do not restate prices). */
export const actionPriceFactor = eventPriceFactor;
