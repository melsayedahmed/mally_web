/**
 * Column mapping and cell parsing for imports. Pure functions: the API runs
 * them on the uploaded file (authoritative); the web app uses the same ones
 * to describe the detected mapping.
 *
 * Every cell arrives as a string (the API turns spreadsheet dates into
 * "YYYY-MM-DD" and numbers into plain decimal strings before this point).
 */
import { formatIsoDate, isValidIsoDate } from '../dates';
import { DATASETS, type DatasetField, type ImportDatasetKey, IMPORT_DATASETS } from './datasets';

// ---------------------------------------------------------------- text normalisation

/** Arabic-Indic / Persian digits and Arabic separators → ASCII. */
export function toAsciiDigits(s: string): string {
  return s
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.')
    .replace(/٬/g, ',');
}

/**
 * Same rules as the database's normalize_name(): case, surrounding/repeated
 * whitespace, tashkeel/tatweel and Arabic letter variants (أ إ آ ٱ → ا,
 * ى → ي, ة → ه) are ignored. Used to match names in a file to records.
 */
export function normalizeName(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه');
}

/** A header or enum value reduced to comparable words. */
export function normalizeHeader(s: string): string {
  const words = normalizeName(
    toAsciiDigits(s)
      // camelCase → words ("TransactionDate" → "Transaction Date")
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      // units / currency in brackets: "المبلغ (ج.م)", "Weight (g)"
      .replace(/[([{].*?[)\]}]/g, ' ')
      .replace(/[*:_\-./\\%#|]+/g, ' '),
  )
    .split(' ')
    .filter(Boolean)
    // Arabic definite article: "التاريخ" ≈ "تاريخ"
    .map((w) => (w.length > 3 && w.startsWith('ال') ? w.slice(2) : w));
  return words.join(' ');
}

const compact = (s: string) => s.replace(/\s+/g, '');

// ---------------------------------------------------------------- column mapping

/** Field key → column index in the file (null = not mapped). */
export type ColumnMapping = Record<string, number | null>;

function scoreHeader(header: string, field: DatasetField): number {
  const h = compact(normalizeHeader(header));
  if (!h) return 0;
  const strong = field.synonyms.map((s) => compact(normalizeHeader(s)));
  const weak = (field.weak ?? []).map((s) => compact(normalizeHeader(s)));
  if (h === compact(normalizeHeader(field.label))) return 10;
  if (strong.includes(h)) return 8;
  if (weak.includes(h)) return 4;
  // "Transaction Amount (EGP)" contains "amount"; only for distinctive words.
  if (strong.some((s) => s.length >= 4 && (h.includes(s) || (h.length >= 4 && s.includes(h))))) return 2;
  if (weak.some((s) => s.length >= 4 && h.includes(s))) return 1;
  return 0;
}

/** Best column for each field: highest scores first, each column used once. */
export function suggestMapping(dataset: ImportDatasetKey, headers: string[]): ColumnMapping {
  const fields = DATASETS[dataset].fields;
  const candidates: { field: string; col: number; score: number }[] = [];
  fields.forEach((f, fi) =>
    headers.forEach((h, col) => {
      const score = scoreHeader(h, f);
      // Ties: earlier fields and earlier columns win.
      if (score > 0) candidates.push({ field: f.key, col, score: score * 1000 - fi * 10 - col / 100 });
    }),
  );
  candidates.sort((a, b) => b.score - a.score);
  const mapping: ColumnMapping = Object.fromEntries(fields.map((f) => [f.key, null]));
  const used = new Set<number>();
  for (const c of candidates) {
    if (mapping[c.field] !== null || used.has(c.col)) continue;
    mapping[c.field] = c.col;
    used.add(c.col);
  }
  return mapping;
}

/** The dataset a sheet most likely holds (sheet name first, then how many required columns match). */
export function detectDataset(sheetName: string, headers: string[]): ImportDatasetKey | null {
  const name = compact(normalizeHeader(sheetName));
  const byName = IMPORT_DATASETS.find((k) => DATASETS[k].sheetNames.some((n) => compact(normalizeHeader(n)) === name));
  if (byName) return byName;
  let best: { key: ImportDatasetKey; score: number } | null = null;
  for (const key of IMPORT_DATASETS) {
    const fields = DATASETS[key].fields;
    const mapping = suggestMapping(key, headers);
    const required = fields.filter((f) => f.required);
    if (!required.every((f) => mapping[f.key] !== null)) continue;
    const score = fields.filter((f) => mapping[f.key] !== null).length / fields.length;
    if (!best || score > best.score) best = { key, score };
  }
  return best?.key ?? null;
}

// ---------------------------------------------------------------- cell parsers

export type Parsed<T> = { ok: true; value: T; warning?: string } | { ok: false; error: string };

const ok = <T>(value: T, warning?: string): Parsed<T> => (warning ? { ok: true, value, warning } : { ok: true, value });
const fail = (error: string): Parsed<never> => ({ ok: false, error });

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
  يناير: 1, فبراير: 2, مارس: 3, ابريل: 4, مايو: 5, يونيو: 6, يونيه: 6, يوليو: 7, يوليه: 7, اغسطس: 8,
  سبتمبر: 9, اكتوبر: 10, نوفمبر: 11, ديسمبر: 12,
};

const DATE_ERROR = 'تاريخ غير صالح — استخدم YYYY-MM-DD أو يوم/شهر/سنة';

function isoOf(year: number, month: number, day: number): string | null {
  const iso = formatIsoDate({ year, month, day });
  return isValidIsoDate(iso) ? iso : null;
}

/** Excel serial day number (1900 date system) → ISO date. */
export function excelSerialToIso(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1) return null;
  const days = Math.floor(serial);
  // Serial 60 is Excel's fictitious 1900-02-29; serials after it are one day ahead.
  const d = new Date(Date.UTC(1899, 11, days < 60 ? 31 : 30) + days * 86_400_000);
  return isoOf(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/**
 * Dates: ISO (2026-10-01, 2026/10/01, with or without a time), day-first
 * numeric (01/10/2026, 1-10-26 — the Egyptian convention), month names
 * (1 Oct 2026, October 1, 2026, 1 أكتوبر 2026) and Excel serial numbers.
 */
export function parseDateCell(raw: string): Parsed<string> {
  const s = normalizeName(toAsciiDigits(raw)).replace(/[,،]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return fail('التاريخ مطلوب');
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ t].*)?$/.exec(s);
  if (m) {
    const iso = isoOf(Number(m[1]), Number(m[2]), Number(m[3]));
    return iso ? ok(iso) : fail(DATE_ERROR);
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?: .*)?$/.exec(s);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const y = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    if (b > 12 && a <= 12) {
      const iso = isoOf(y, a, b);
      return iso ? ok(iso, `فُسّر التاريخ "${raw.trim()}" على أنه شهر/يوم`) : fail(DATE_ERROR);
    }
    const iso = isoOf(y, b, a);
    return iso ? ok(iso) : fail(DATE_ERROR);
  }
  const words = s.split(' ');
  const monthIdx = words.findIndex((w) => MONTHS[w.replace(/\.$/, '')] !== undefined);
  if (monthIdx !== -1) {
    const month = MONTHS[words[monthIdx]!.replace(/\.$/, '')]!;
    const nums = words.filter((w, i) => i !== monthIdx && /^\d+$/.test(w)).map(Number);
    const year = nums.find((n) => n >= 1900);
    const day = nums.find((n) => n >= 1 && n <= 31);
    if (year !== undefined && day !== undefined) {
      const iso = isoOf(year, month, day);
      if (iso) return ok(iso);
    }
    return fail(DATE_ERROR);
  }
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const n = Number(s);
    const iso = n >= 20000 && n <= 80000 ? excelSerialToIso(n) : null;
    return iso ? ok(iso, `فُسّر الرقم ${s} كتاريخ إكسل (${iso})`) : fail(DATE_ERROR);
  }
  return fail(DATE_ERROR);
}

const CURRENCY = /(egp|l\.?e\.?|ج\.?\s?م\.?|جنيه(?:ا|ات)?|جنية|£|\$)/gi;

/**
 * Amounts: "1,250.50", "1250,5", "١٬٢٥٠٫٥٠", "EGP 1,250", "1250 ج.م",
 * "(300)" and "300-" (negative). Returns a plain decimal string ("-300",
 * "1250.50"); the money schema then enforces sign and decimals.
 */
export function parseAmountCell(raw: string): Parsed<string> {
  let s = toAsciiDigits(raw).replace(CURRENCY, '').replace(/[\s\u00A0\u200F\u200E']/g, '');
  if (!s) return fail('المبلغ مطلوب');
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.endsWith('-')) {
    negative = true;
    s = s.slice(0, -1);
  }
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith('+')) s = s.slice(1);
  if (s.includes(',') && s.includes('.')) {
    // The last separator is the decimal point.
    s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (s.includes(',')) {
    s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : /^\d+,\d{1,2}$/.test(s) ? s.replace(',', '.') : s;
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return fail('المبلغ يجب أن يكون رقماً');
  s = s.replace(/^0+(?=\d)/, '');
  return ok(negative && !/^0+(\.0+)?$/.test(s) ? `-${s}` : s);
}

/** Positive numbers with up to `decimals` places (grams, rates, years). */
export function parseNumberCell(raw: string): Parsed<string> {
  const s = toAsciiDigits(raw).replace(/[\s%٪]/g, '').replace(/,/g, '.');
  if (!s) return fail('القيمة مطلوبة');
  if (!/^\d+(\.\d+)?$/.test(s)) return fail('يجب أن تكون القيمة رقماً');
  return ok(s.replace(/^0+(?=\d)/, ''));
}

type EnumTable<T extends string> = Record<T, string[]>;

/** Match a cell against an enum's English values and Arabic labels. */
export function parseEnumCell<T extends string>(raw: string, table: EnumTable<T>, error: string): Parsed<T> {
  const v = compact(normalizeHeader(raw));
  if (!v) return fail(error);
  for (const [value, words] of Object.entries(table) as [T, string[]][]) {
    if (compact(normalizeHeader(value)) === v || words.some((w) => compact(normalizeHeader(w)) === v)) return ok(value);
  }
  return fail(error);
}

export const TX_TYPE_WORDS: EnumTable<'income' | 'expense'> = {
  income: ['income', 'in', 'credit', 'cr', 'deposit', 'revenue', 'دخل', 'إيراد', 'ايرادات', 'وارد', 'إيداع', 'داخل', '+'],
  expense: ['expense', 'expenses', 'out', 'debit', 'dr', 'withdrawal', 'payment', 'spend', 'مصروف', 'مصروفات', 'مصاريف', 'صرف', 'منصرف', 'خصم', 'سحب', 'خارج', '-'],
};

export const WALLET_TYPE_WORDS: EnumTable<'cash' | 'bank' | 'e_wallet' | 'card' | 'other'> = {
  cash: ['cash', 'نقدي', 'نقدا', 'كاش', 'نقد'],
  bank: ['bank', 'bank account', 'حساب بنكي', 'بنك', 'بنكي'],
  e_wallet: ['e wallet', 'ewallet', 'e-wallet', 'mobile wallet', 'wallet', 'محفظة إلكترونية', 'محفظه الكترونيه', 'محفظة'],
  card: ['card', 'credit card', 'بطاقة', 'بطاقه ائتمان', 'كارت', 'فيزا'],
  other: ['other', 'أخرى', 'اخري', 'آخر'],
};

export const PAYOUT_FREQUENCY_WORDS: EnumTable<'monthly' | 'quarterly' | 'semi_annual' | 'annual' | 'at_maturity'> = {
  monthly: ['monthly', 'month', 'شهري', 'شهريا', 'كل شهر'],
  quarterly: ['quarterly', 'quarter', 'ربع سنوي', 'ربع سنويا', 'كل 3 شهور', 'كل ثلاثه اشهر'],
  semi_annual: ['semi annual', 'semi-annual', 'semiannual', 'half yearly', 'نصف سنوي', 'كل 6 شهور', 'كل سته اشهر'],
  annual: ['annual', 'annually', 'yearly', 'سنوي', 'سنويا', 'كل سنه'],
  at_maturity: ['at maturity', 'maturity', 'end of term', 'في نهايه المده', 'نهايه المده', 'عند الاستحقاق', 'في الاستحقاق'],
};

export const CATEGORY_KIND_WORDS: EnumTable<'essential' | 'lifestyle' | 'obligation' | 'other'> = {
  essential: ['essential', 'basic', 'أساسي', 'اساسيات', 'ضروري'],
  lifestyle: ['lifestyle', 'نمط حياة', 'كماليات', 'ترفيه'],
  obligation: ['obligation', 'obligations', 'التزامات', 'التزام'],
  other: ['other', 'أخرى', 'اخري'],
};

export const SOURCE_TYPE_WORDS: EnumTable<'salary' | 'freelance' | 'family' | 'business' | 'investment' | 'rental' | 'other'> = {
  salary: ['salary', 'مرتب', 'راتب'],
  freelance: ['freelance', 'عمل حر', 'فريلانس'],
  family: ['family', 'من الأهل', 'الأهل', 'أهل', 'عائلة'],
  business: ['business', 'نشاط تجاري', 'تجارة', 'بيزنس'],
  investment: ['investment', 'عائد استثمار', 'استثمار'],
  rental: ['rental', 'rent', 'إيجار'],
  other: ['other', 'أخرى', 'اخري'],
};
