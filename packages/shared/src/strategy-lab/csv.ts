/**
 * Strategy Lab: reading a historical price CSV (specification:
 * docs/investment-intelligence/strategy-lab-proposal.md, part A). Pure: the
 * API calls it for the preview and again on confirm (a preview is never
 * trusted). Nothing is guessed: an ambiguous date or number, a time, a
 * non-trading day or an inconsistent row is rejected with a reason code, and
 * a missing field stays empty.
 */
import { type IsoDate, isValidIsoDate } from '../dates';
import { weekdayOf } from '../engine/dashboard-overview';
import { t as tl } from '../i18n';

/** Validation rules version stored with every import (`price_imports.rules_version`). */
export const PRICE_CSV_RULES_VERSION = 1;

export const PRICE_CSV_LIMITS = {
  maxFileBytes: 5 * 1024 * 1024,
  maxRows: 50_000,
  maxInstruments: 50,
  maxStoredBars: 300_000,
  maxPrice: 1_000_000,
  maxVolume: 1e15,
  earliestDate: '1997-01-01',
  /** A close this far (%) from the previous close of the same instrument is flagged (possible unrecorded split). */
  largeMovePercent: 30,
  /** A run of more than this many missing trading days is a possible suspension. */
  gapTradingDays: 5,
  /** Cross-source and correction differences above this (%) are highlighted. */
  differencePercent: 0.5,
} as const;

export type PriceColumn = 'symbol' | 'date' | 'close' | 'open' | 'high' | 'low' | 'volume' | 'isin' | 'name';
export type PriceDateFormat = 'iso' | 'ymd_slash' | 'dmy' | 'mdy';
export type PriceDateFormatChoice = PriceDateFormat | 'auto';

/** Trading calendar used to validate dates; stored with every import and experiment. */
export interface TradingCalendar {
  version: 1;
  /** 0 = Sunday … 6 = Saturday. */
  tradingWeekdays: number[];
  holidays: IsoDate[];
}
/** EGX trades Sunday to Thursday; used when the market settings list no trading days. */
export const DEFAULT_TRADING_WEEKDAYS = [0, 1, 2, 3, 4];

const HEADER_NAMES: Record<PriceColumn, string[]> = {
  symbol: ['symbol', 'ticker', 'code', 'الرمز'],
  date: ['date', 'trade date', 'التاريخ'],
  close: ['close', 'closing price', 'last', 'الإغلاق', 'سعر الإغلاق'],
  open: ['open', 'opening price', 'الافتتاح'],
  high: ['high', 'الأعلى'],
  low: ['low', 'الأدنى'],
  volume: ['volume', 'shares traded', 'الكمية', 'حجم التداول'],
  isin: ['isin'],
  name: ['name', 'company', 'الشركة'],
};
const REFUSED_HEADERS = ['adj close', 'adj. close', 'adjusted close', 'adj_close', 'الإغلاق المعدل'];

export type PriceRowError =
  | 'missing_symbol'
  | 'bad_symbol'
  | 'missing_date'
  | 'bad_date'
  | 'time_not_accepted'
  | 'date_before_range'
  | 'future_date'
  | 'non_trading_day'
  | 'missing_close'
  | 'bad_number'
  | 'price_out_of_range'
  | 'too_many_decimals'
  | 'bad_volume'
  | 'inconsistent_range'
  | 'bad_isin'
  | 'conflicting_duplicate'
  | 'outside_listing_period'
  | 'instrument_skipped'
  | 'identity_conflict';

export type PriceFileError =
  | 'not_utf8'
  | 'too_large'
  | 'empty'
  | 'no_header'
  | 'missing_date_column'
  | 'missing_close_column'
  | 'missing_symbol_column'
  | 'price_column_needs_confirmation'
  | 'too_many_rows'
  | 'too_many_instruments'
  | 'ambiguous_date_order'
  | 'mixed_date_formats';

/** One accepted row: prices as fixed 4-decimal text, volume as whole-number text. */
export interface ParsedBar {
  line: number;
  symbol: string;
  date: IsoDate;
  open: string | null;
  high: string | null;
  low: string | null;
  close: string;
  volume: string | null;
  isin: string | null;
  name: string | null;
}

export interface RejectedRow {
  line: number;
  symbol: string | null;
  date: string | null;
  reasons: PriceRowError[];
}

export interface ParsedPriceFile {
  separator: ',' | ';' | '\t';
  columns: { mapped: Partial<Record<PriceColumn, string>>; ignored: string[]; refused: string[] };
  dateFormat: PriceDateFormat;
  totalRows: number;
  bars: ParsedBar[];
  rejected: RejectedRow[];
  /** Identical repeated rows (counted once). */
  duplicates: number;
}

export type PriceFileResult = { ok: true; file: ParsedPriceFile } | { ok: false; error: PriceFileError; detail?: string };

export interface PriceCsvOptions {
  dateFormat: PriceDateFormatChoice;
  /** Every row is this instrument (the file has no symbol column). */
  symbol?: string | null;
  /** The user confirmed that a column named only "price" is the close. */
  priceIsClose?: boolean;
  calendar: TradingCalendar;
  /** Cairo date today (no row may be later). */
  today: IsoDate;
}

// ---------------------------------------------------------------- low-level reading

const ARABIC_DIGITS = /[٠-٩۰-۹]/g;
const toAsciiDigits = (s: string) => s.replace(ARABIC_DIGITS, (d) => String((d.charCodeAt(0) - (d.charCodeAt(0) >= 0x06f0 ? 0x06f0 : 0x0660)) % 10));

/** Splits CSV text into rows of fields (RFC 4180 quoting; a doubled quote is a quote). */
export function splitCsv(text: string, separator: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === separator) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function detectSeparator(headerLine: string): ',' | ';' | '\t' {
  const count = (c: string) => headerLine.split(c).length - 1;
  const counts: [',' | ';' | '\t', number][] = [
    [',', count(',')],
    [';', count(';')],
    ['\t', count('\t')],
  ];
  return counts.sort((a, b) => b[1] - a[1])[0]![0];
}

const normalizeHeader = (h: string) => h.replace(/^\uFEFF/, '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');

/** Matches each header to a column; adjusted-close columns are refused, anything else is ignored. */
export function mapHeaders(headers: readonly string[], priceIsClose = false): ParsedPriceFile['columns'] & { index: Partial<Record<PriceColumn, number>>; priceColumn: boolean } {
  const mapped: Partial<Record<PriceColumn, string>> = {};
  const index: Partial<Record<PriceColumn, number>> = {};
  const ignored: string[] = [];
  const refused: string[] = [];
  let priceColumn = false;
  headers.forEach((raw, i) => {
    const h = normalizeHeader(raw);
    if (!h) return;
    if (REFUSED_HEADERS.includes(h)) return void refused.push(raw.trim());
    const col = (Object.keys(HEADER_NAMES) as PriceColumn[]).find((c) => HEADER_NAMES[c].includes(h));
    if (col && index[col] === undefined) {
      index[col] = i;
      mapped[col] = raw.trim();
    } else if (h === 'price' || h === 'السعر') {
      priceColumn = true;
      if (priceIsClose && index.close === undefined) {
        index.close = i;
        mapped.close = raw.trim();
      } else ignored.push(raw.trim());
    } else ignored.push(raw.trim());
  });
  return { mapped, index, ignored, refused, priceColumn };
}

// ---------------------------------------------------------------- dates

const DATE_PATTERNS: { format: PriceDateFormat | 'dm_or_md'; re: RegExp }[] = [
  { format: 'iso', re: /^(\d{4})-(\d{1,2})-(\d{1,2})$/ },
  { format: 'ymd_slash', re: /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/ },
  { format: 'dm_or_md', re: /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/ },
];

const iso = (y: string, m: string, d: string) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;

/** Which format a set of date texts uses; refuses a mix or an undecidable day/month order. */
export function resolveDateFormat(values: readonly string[], choice: PriceDateFormatChoice): { ok: true; format: PriceDateFormat } | { ok: false; error: 'ambiguous_date_order' | 'mixed_date_formats' } {
  if (choice !== 'auto') return { ok: true, format: choice };
  const kinds = new Set<string>();
  let firstOver12 = false;
  let secondOver12 = false;
  for (const raw of values) {
    const v = toAsciiDigits(raw.trim());
    const p = DATE_PATTERNS.find((x) => x.re.test(v));
    if (!p) continue;
    kinds.add(p.format);
    if (p.format === 'dm_or_md') {
      const m = v.match(p.re)!;
      if (Number(m[1]) > 12) firstOver12 = true;
      if (Number(m[2]) > 12) secondOver12 = true;
    }
  }
  if (kinds.size > 1) return { ok: false, error: 'mixed_date_formats' };
  const only = [...kinds][0];
  if (!only) return { ok: true, format: 'iso' };
  if (only !== 'dm_or_md') return { ok: true, format: only as PriceDateFormat };
  // Day-first is accepted automatically only when the file proves it; month-first must be chosen.
  if (firstOver12 && !secondOver12) return { ok: true, format: 'dmy' };
  return { ok: false, error: secondOver12 && firstOver12 ? 'mixed_date_formats' : 'ambiguous_date_order' };
}

export function parsePriceDate(raw: string, format: PriceDateFormat): { ok: true; date: IsoDate } | { ok: false; error: 'bad_date' | 'time_not_accepted' } {
  const v = toAsciiDigits(raw.trim());
  if (/\d[T ]\d{1,2}:\d{2}|[+-]\d{2}:\d{2}$|Z$/.test(v)) return { ok: false, error: 'time_not_accepted' };
  let m: RegExpMatchArray | null;
  let date: string | null = null;
  if (format === 'iso' && (m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) date = iso(m[1]!, m[2]!, m[3]!);
  else if (format === 'ymd_slash' && (m = v.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/))) date = iso(m[1]!, m[2]!, m[3]!);
  else if (format === 'dmy' && (m = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) date = iso(m[3]!, m[2]!, m[1]!);
  else if (format === 'mdy' && (m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) date = iso(m[3]!, m[1]!, m[2]!);
  return date && isValidIsoDate(date) ? { ok: true, date } : { ok: false, error: 'bad_date' };
}

export const isTradingDay = (cal: TradingCalendar, date: IsoDate) => cal.tradingWeekdays.includes(weekdayOf(date)) && !cal.holidays.includes(date);

// ---------------------------------------------------------------- numbers

/** A decimal number: plain or with comma thousands (1,234,567.89). Anything else (12,5 · 1.234,5 · %, currency) is refused. */
export function parseDecimalText(raw: string): string | null {
  const v = toAsciiDigits(raw.trim());
  if (/^\d+(\.\d+)?$/.test(v)) return v;
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(v)) return v.replace(/,/g, '');
  return null;
}

/** Fixed 4-decimal text of a price, or the reason it is not one. */
export function priceText(raw: string): { ok: true; value: string } | { ok: false; error: 'bad_number' | 'price_out_of_range' | 'too_many_decimals' } {
  const v = parseDecimalText(raw);
  if (v === null) return { ok: false, error: 'bad_number' };
  const [int, frac = ''] = v.split('.');
  if (frac.length > 4) return { ok: false, error: 'too_many_decimals' };
  const n = Number(v);
  if (!(n > 0) || n > PRICE_CSV_LIMITS.maxPrice) return { ok: false, error: 'price_out_of_range' };
  return { ok: true, value: `${BigInt(int!).toString()}.${frac.padEnd(4, '0')}` };
}

// ---------------------------------------------------------------- the file

const SYMBOL_RE = /^[A-Z0-9.]{1,20}$/;
const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;

/** Reads and validates a whole price file. A row with any problem is rejected whole. */
export function parsePriceCsv(text: string, byteLength: number, opts: PriceCsvOptions): PriceFileResult {
  if (byteLength > PRICE_CSV_LIMITS.maxFileBytes) return { ok: false, error: 'too_large' };
  const body = text.replace(/^\uFEFF/, '');
  const firstLine = body.split(/\r?\n/).find((l) => l.trim() !== '');
  if (!firstLine) return { ok: false, error: 'empty' };
  const separator = detectSeparator(firstLine);
  const all = splitCsv(body, separator);
  const headerAt = all.findIndex((r) => r.some((f) => f.trim() !== ''));
  if (headerAt < 0) return { ok: false, error: 'no_header' };
  const cols = mapHeaders(all[headerAt]!, opts.priceIsClose);
  const fixedSymbol = opts.symbol ? opts.symbol.trim().toUpperCase() : null;
  if (cols.index.date === undefined) return { ok: false, error: 'missing_date_column' };
  if (cols.index.close === undefined) return { ok: false, error: cols.priceColumn ? 'price_column_needs_confirmation' : 'missing_close_column' };
  if (cols.index.symbol === undefined && !fixedSymbol) return { ok: false, error: 'missing_symbol_column' };

  const dataRows = all.slice(headerAt + 1).map((r, i) => ({ r, line: headerAt + 2 + i })).filter(({ r }) => r.some((f) => f.trim() !== ''));
  if (!dataRows.length) return { ok: false, error: 'empty' };
  if (dataRows.length > PRICE_CSV_LIMITS.maxRows) return { ok: false, error: 'too_many_rows' };

  const cell = (r: string[], c: PriceColumn) => (cols.index[c] === undefined ? '' : (r[cols.index[c]!] ?? '').trim());
  const fmt = resolveDateFormat(dataRows.map(({ r }) => cell(r, 'date')), opts.dateFormat);
  if (!fmt.ok) return { ok: false, error: fmt.error };

  const symbols = new Set<string>();
  const accepted: ParsedBar[] = [];
  const rejected: RejectedRow[] = [];
  for (const { r, line } of dataRows) {
    const reasons: PriceRowError[] = [];
    const symbol = (fixedSymbol ?? cell(r, 'symbol')).toUpperCase();
    if (!symbol) reasons.push('missing_symbol');
    else if (!SYMBOL_RE.test(symbol)) reasons.push('bad_symbol');
    const dateRaw = cell(r, 'date');
    let date: IsoDate | null = null;
    if (!dateRaw) reasons.push('missing_date');
    else {
      const d = parsePriceDate(dateRaw, fmt.format);
      if (!d.ok) reasons.push(d.error);
      else if (d.date < PRICE_CSV_LIMITS.earliestDate) reasons.push('date_before_range');
      else if (d.date > opts.today) reasons.push('future_date');
      else if (!isTradingDay(opts.calendar, d.date)) reasons.push('non_trading_day');
      else date = d.date;
    }
    const price = (c: 'open' | 'high' | 'low' | 'close'): string | null => {
      const raw = cell(r, c);
      if (!raw) {
        if (c === 'close') reasons.push('missing_close');
        return null;
      }
      const p = priceText(raw);
      if (!p.ok) {
        reasons.push(p.error);
        return null;
      }
      return p.value;
    };
    const open = price('open');
    const high = price('high');
    const low = price('low');
    const close = price('close');
    let volume: string | null = null;
    const volRaw = cell(r, 'volume');
    if (volRaw) {
      const v = parseDecimalText(volRaw);
      if (v === null || v.includes('.') || Number(v) > PRICE_CSV_LIMITS.maxVolume) reasons.push('bad_volume');
      else volume = BigInt(v).toString();
    }
    const n = (x: string | null) => (x === null ? null : Number(x));
    const [o, h, l, c] = [n(open), n(high), n(low), n(close)];
    if (c !== null && ((h !== null && l !== null && l > h) || (h !== null && (c > h || (o !== null && o > h))) || (l !== null && (c < l || (o !== null && o < l))))) reasons.push('inconsistent_range');
    const isinRaw = cell(r, 'isin').toUpperCase();
    if (isinRaw && !ISIN_RE.test(isinRaw)) reasons.push('bad_isin');
    if (reasons.length || !date || close === null) {
      rejected.push({ line, symbol: symbol || null, date: date ?? (dateRaw || null), reasons: reasons.length ? [...new Set(reasons)] : ['bad_date'] });
      continue;
    }
    symbols.add(symbol);
    accepted.push({ line, symbol, date, open, high, low, close, volume, isin: isinRaw || null, name: cell(r, 'name') || null });
  }
  if (symbols.size > PRICE_CSV_LIMITS.maxInstruments) return { ok: false, error: 'too_many_instruments' };

  // The same instrument and day twice: identical rows count once, differing rows are all rejected.
  const byKey = new Map<string, ParsedBar[]>();
  for (const b of accepted) {
    const k = `${b.symbol}|${b.date}`;
    byKey.set(k, [...(byKey.get(k) ?? []), b]);
  }
  const same = (a: ParsedBar, b: ParsedBar) => a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close && a.volume === b.volume && a.isin === b.isin;
  const bars: ParsedBar[] = [];
  let duplicates = 0;
  for (const group of byKey.values()) {
    if (group.every((b) => same(b, group[0]!))) {
      bars.push(group[0]!);
      duplicates += group.length - 1;
    } else for (const b of group) rejected.push({ line: b.line, symbol: b.symbol, date: b.date, reasons: ['conflicting_duplicate'] });
  }
  bars.sort((a, b) => (a.symbol === b.symbol ? (a.date < b.date ? -1 : 1) : a.symbol < b.symbol ? -1 : 1));
  rejected.sort((a, b) => a.line - b.line);
  return {
    ok: true,
    file: { separator, columns: { mapped: cols.mapped, ignored: cols.ignored, refused: cols.refused }, dateFormat: fmt.format, totalRows: dataRows.length, bars, rejected, duplicates },
  };
}

/** Texts built at render time, in the reader's language. */
export const priceRowErrorText = (e: PriceRowError): string =>
  ({
    missing_symbol: tl('الرمز ناقص'),
    bad_symbol: tl('رمز غير صالح (حروف إنجليزية كبيرة وأرقام ونقطة، حتى 20)'),
    missing_date: tl('التاريخ ناقص'),
    bad_date: tl('تاريخ غير صالح أو بصيغة غير المختارة'),
    time_not_accepted: tl('التاريخ يحتوي وقتًا أو منطقة زمنية؛ يُقبل يوم الجلسة فقط'),
    date_before_range: tl('تاريخ قبل 1 يناير 1997'),
    future_date: tl('تاريخ في المستقبل'),
    non_trading_day: tl('ليس يوم تداول حسب تقويم السوق'),
    missing_close: tl('سعر الإغلاق ناقص'),
    bad_number: tl('رقم غير صالح أو ملتبس (مثل 12,5)'),
    price_out_of_range: tl('السعر يجب أن يكون أكبر من صفر وحتى 1,000,000'),
    too_many_decimals: tl('أكثر من 4 أرقام عشرية'),
    bad_volume: tl('حجم تداول غير صالح (عدد صحيح)'),
    inconsistent_range: tl('الأسعار غير متسقة (الأدنى ≤ الافتتاح والإغلاق ≤ الأعلى)'),
    bad_isin: tl('رقم ISIN غير صالح'),
    conflicting_duplicate: tl('نفس السهم والتاريخ مكرر بقيم مختلفة'),
    outside_listing_period: tl('خارج فترة إدراج السهم'),
    instrument_skipped: tl('تم تخطي هذا الرمز'),
    identity_conflict: tl('تعارض في هوية السهم'),
  })[e];

export const priceFileErrorText = (e: PriceFileError): string =>
  ({
    not_utf8: tl('الملف ليس بترميز UTF-8'),
    too_large: tl('حجم الملف أكبر من 5 ميجابايت'),
    empty: tl('الملف فارغ'),
    no_header: tl('لا يوجد صف عناوين'),
    missing_date_column: tl('لا يوجد عمود للتاريخ'),
    missing_close_column: tl('لا يوجد عمود لسعر الإغلاق (عمود الإغلاق المعدل لا يُقرأ كإغلاق)'),
    missing_symbol_column: tl('لا يوجد عمود للرمز؛ اختر سهمًا واحدًا للملف كله'),
    price_column_needs_confirmation: tl('عمود "price" يُستخدم كسعر إغلاق فقط بعد تأكيدك'),
    too_many_rows: tl('أكثر من 50,000 صف'),
    too_many_instruments: tl('أكثر من 50 سهمًا في الملف'),
    ambiguous_date_order: tl('لا يمكن تحديد ترتيب اليوم والشهر؛ اختر صيغة التاريخ'),
    mixed_date_formats: tl('الملف يخلط أكثر من صيغة تاريخ'),
  })[e];
