/**
 * Thndr statement import: the Orders table and the Transactions (cash) table, as Thndr shows them — pasted straight
 * from Thndr (Arabic or English headers, the date and time in one cell or two, amounts with "EGP" / «ج.م», signs or
 * parentheses), or uploaded as a workbook (sheets «الأوامر» and «المعاملات»).
 *
 * What becomes what:
 * - an executed order → a purchase / sale of its executed quantity at its executed (average) price; its fee is the
 *   settlement fees / commission minus the commission refund (the net commission when the table gives one). When the
 *   Orders table has no refund column, each «استرداد عمولة» / "Commission refund" row of the Transactions table is
 *   allocated to that day's orders (of its stock, when it names one) in proportion to their commission — the day's
 *   total fees are then exact; each allocation is listed;
 * - a cancelled, rejected, expired or still-open order is not a trade: it is listed with its status, not imported;
 * - deposit / withdrawal → capital in / out; dividends → a dividend (unassigned when the statement names no stock);
 * - the platform subscription («رسوم الاشتراك», "Thndr Gold / Plus subscription") → a fee classified as the platform's
 *   subscription; settlement fees, bank fees and cash deductions → a stand-alone fee of their kind;
 * - moves to / from the savings wallet → capital out / in (the savings wallet is outside the stock account);
 * - the cash table's purchases, sales, IPO / rights subscriptions and commission refunds are the orders' own cash:
 *   they are linked to their orders (same day, stock and side) and checked, not recorded again.
 * Nothing is guessed and nothing is dropped silently: a row this can't read is listed with the reason.
 */
import { FinanceDecimal, Money } from '../money';
import type { IsoDate } from '../dates';
import { EGX_COMPANIES } from './egx-companies.data';
import type { InvestmentFeeCategory } from './schemas';
import { readTableDate, readTableTime, westernDigits } from './market-data';

const COMPANY = new Map(EGX_COMPANIES.map(([symbol, name]) => [symbol, name]));
/** The English name of an EGX ticker from the bundled listing, or null. */
export const egxCompanyName = (symbol: string): string | null => COMPANY.get(symbol.toUpperCase()) ?? null;

export type ThndrEntryType = 'buy' | 'sell' | 'deposit' | 'withdrawal' | 'dividend' | 'fee';

export interface ThndrEntry {
  /** Same content → same signature (with the occurrence number, it identifies the row across imports). */
  signature: string;
  sheet: 'orders' | 'transactions';
  /** Row number in its table (1 = the header). */
  row: number;
  type: ThndrEntryType;
  date: IsoDate;
  time: string | null;
  symbol: string | null;
  quantity: string | null;
  unitPrice: string | null;
  /** Trades: the value (quantity × price); cash rows: the amount. */
  amount: string;
  /** Trades: the net commission (settlement fees − commission refund). */
  fees: string;
  /** The statement's own kind, kept as the note. */
  label: string;
  /** Trades: the commission before the refund, and the refund folded into `fees`. */
  commission?: string;
  refund?: string;
  /** Trades: the broker's order id, when the table has one. */
  orderId?: string | null;
  /** Trades: the Transactions-table rows that are this order's cash, and the refund rows allocated to it. */
  links?: { cash: number[]; refunds: number[] };
  /** Stand-alone fees: what the fee was for. */
  feeCategory?: InvestmentFeeCategory | null;
}

export interface ThndrRowIssue {
  sheet: 'orders' | 'transactions';
  row: number;
  message: string;
  /** skipped: the row is not imported; note: imported, with something to know (e.g. a piastre of rounding). */
  level: 'skipped' | 'note';
}

export interface ThndrChecks {
  /** Orders whose cash the cash table shows (same day, stock and side), and those it does not. */
  tradesMatched: number;
  tradeMismatches: { date: IsoDate; symbol: string; side: 'buy' | 'sell'; orders: string; statement: string }[];
  /** Commission refunds: in the orders (folded into their fees) and in the cash table. */
  refundsInOrders: string;
  refundsInStatement: string;
  /**
   * Where the refunds came from: the Orders table's own column, the Transactions table (allocated to the day's orders
   * by commission), or none. `refundsUnallocated`: refund rows no order could take (listed, not imported).
   */
  refundSource?: 'orders' | 'statement' | 'none';
  refundsUnallocated?: string;
  /** The cash the statement's own movements add up to, and what the imported entries add up to. */
  statementCash: string;
  importedCash: string;
  /** Moves to the savings wallet − moves back: what is in it per the statement (not part of the stock account). */
  savingsBalance: string;
  /** Negative commissions (Thndr's rounding) recorded as none: the imported cash is lower by this much. */
  roundingNotRecorded: string;
  /** Orders not imported because they were not executed (cancelled, rejected, expired or still open). */
  notExecuted?: number;
}

export interface ThndrParse {
  entries: ThndrEntry[];
  /** Cash-table rows that are the orders' own cash (checked, not recorded). */
  matchedCashRows: number;
  issues: ThndrRowIssue[];
  checks: ThndrChecks;
  firstDate: IsoDate | null;
  lastDate: IsoDate | null;
}

const norm = (s: string) =>
  s
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[:*]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** Header names, most specific first (a header is claimed by one column only). */
const DATE_NAMES = ['التاريخ', 'date', 'order date', 'تاريخ الامر', 'execution date', 'تاريخ التنفيذ', 'executed at', 'created at', 'date & time', 'date/time', 'date time', 'datetime', 'التاريخ والوقت', 'transaction date', 'تاريخ العمليه', 'تاريخ الحركه'];
const ORDER_COLUMNS = {
  date: DATE_NAMES,
  time: ['الوقت', 'time', 'وقت التنفيذ', 'execution time', 'order time'],
  symbol: ['السهم', 'الرمز', 'symbol', 'ticker', 'رمز السهم', 'stock', 'asset', 'security', 'الورقه الماليه'],
  side: ['العمليه', 'نوع العمليه', 'side', 'buy/sell', 'order side', 'direction', 'الاتجاه', 'action', 'type', 'نوع'],
  quantity: ['الكميه', 'quantity', 'qty', 'shares', 'عدد الاسهم', 'الكميه المطلوبه', 'order quantity', 'requested quantity'],
  executedQuantity: ['الكميه المنفذه', 'executed quantity', 'executed qty', 'filled quantity', 'filled qty', 'filled', 'exec qty'],
  price: ['السعر', 'price', 'order price', 'limit price', 'سعر الامر'],
  executedPrice: ['سعر التنفيذ', 'متوسط سعر التنفيذ', 'متوسط السعر', 'executed price', 'execution price', 'avg price', 'avg. price', 'average price', 'avg executed price', 'average executed price'],
  value: ['القيمه', 'value', 'amount', 'total', 'total value', 'total amount', 'الاجمالي', 'القيمه الاجماليه', 'executed value', 'order value'],
  commission: ['العموله', 'commission', 'settlement fees', 'settlement fee', 'رسوم التسويه', 'fees', 'fee', 'الرسوم', 'total fees', 'العمولات', 'commission & fees', 'commission and fees'],
  refund: ['استرداد العموله', 'commission refund', 'refund', 'cashback', 'commission cashback', 'استرداد', 'مرتجع العموله'],
  netCommission: ['صافي العموله', 'net commission', 'net fees', 'صافي الرسوم'],
  orderType: ['نوع الامر', 'order type'],
  status: ['الحاله', 'status', 'order status', 'حاله الامر'],
  settlement: ['تاريخ التسويه', 'settlement date'],
  orderId: ['رقم الامر', 'order id', 'order no', 'order number', 'order #', 'رقم المرجع', 'reference', 'المرجع', 'id'],
} as const;
const CASH_COLUMNS = {
  date: DATE_NAMES,
  time: ['الوقت', 'time'],
  kind: ['نوع الحركه', 'الحركه', 'transaction type', 'type', 'نوع', 'نوع العمليه', 'activity', 'category'],
  description: ['description', 'الوصف', 'details', 'التفاصيل', 'البيان', 'narration', 'transaction', 'العمليه'],
  symbol: ['السهم', 'الرمز', 'symbol', 'ticker', 'stock'],
  amount: ['المبلغ', 'amount', 'net amount', 'صافي المبلغ', 'value', 'القيمه'],
  credit: ['دائن', 'credit', 'money in', 'وارد', 'in'],
  debit: ['مدين', 'debit', 'money out', 'صادر', 'out'],
  status: ['الحاله', 'status'],
} as const;

type CashKind = 'deposit' | 'withdrawal' | 'dividend' | 'fee' | 'savings_out' | 'savings_in' | 'buy' | 'sell' | 'subscription' | 'refund';
/** Exact statement kinds (normalized). */
const CASH_KINDS: [string, CashKind, InvestmentFeeCategory?][] = [
  ['ايداع', 'deposit'],
  ['deposit', 'deposit'],
  ['سحب', 'withdrawal'],
  ['withdrawal', 'withdrawal'],
  ['توزيعات ارباح', 'dividend'],
  ['توزيعات', 'dividend'],
  ['dividend', 'dividend'],
  ['dividends', 'dividend'],
  ['رسوم بنكيه', 'fee', 'bank'],
  ['خصم نقدي', 'fee', 'other'],
  ['رسوم تسويه', 'fee', 'settlement'],
  ['رسوم الاشتراك', 'fee', 'platform_subscription'],
  ['رسوم', 'fee', 'other'],
  ['bank fees', 'fee', 'bank'],
  ['fees', 'fee', 'other'],
  ['الي محفظه التوفير', 'savings_out'],
  ['to savings', 'savings_out'],
  ['من محفظه التوفير', 'savings_in'],
  ['from savings', 'savings_in'],
  ['شراء', 'buy'],
  ['buy', 'buy'],
  ['بيع', 'sell'],
  ['sell', 'sell'],
  ['اشتراك', 'subscription'],
  ['subscription', 'subscription'],
  ['استرداد عموله', 'refund'],
  ['commission refund', 'refund'],
];
/** Descriptions as Thndr writes them ("Buy COMI", "Thndr Gold subscription"...): the first rule that matches. */
const CASH_RULES: [RegExp, CashKind, InvestmentFeeCategory?][] = [
  [/استرداد|refund|cash ?back/, 'refund'],
  [/رسوم (ال)?اشتراك|subscription fee|membership|thndr (gold|plus|pro)|(gold|plus|pro) (plan|subscription)|monthly plan|yearly plan|annual plan/, 'fee', 'platform_subscription'],
  [/تسويه|settlement/, 'fee', 'settlement'],
  [/رسوم بنكيه|bank|transfer fee|instapay fee|رسوم تحويل/, 'fee', 'bank'],
  [/حفظ مركزي|custody/, 'fee', 'custody'],
  [/خصم نقدي/, 'fee', 'other'],
  [/توزيع|dividend|coupon/, 'dividend'],
  [/(الي|to) (محفظه )?(التوفير|savings)/, 'savings_out'],
  [/(من|from) (محفظه )?(التوفير|savings)/, 'savings_in'],
  [/ايداع|deposit|top ?up|add(ed)? money|funding/, 'deposit'],
  [/سحب|withdraw/, 'withdrawal'],
  [/اكتتاب|اشتراك|\bipo\b|subscription|rights/, 'subscription'],
  [/شراء|\bbuy\b|\bbought\b/, 'buy'],
  [/بيع|\bsell\b|\bsold\b/, 'sell'],
  [/رسوم|\bfees?\b|\bcharge\b/, 'fee', 'other'],
];

type OrderStatus = 'executed' | 'partial' | 'open' | 'cancelled' | 'unknown';
function statusOf(raw: string): OrderStatus | null {
  const s = norm(raw);
  if (!s) return null;
  if (/partial|جزئي/.test(s)) return 'partial';
  if (/cancel|reject|expire|fail|kill|ملغ|الغاء|مرفوض|منتهي|فشل|رفض/.test(s)) return 'cancelled';
  if (/fill|execut|complet|done|fulfil|settled|success|منفذ|تنفيذ|مكتمل|ناجح|^تم$/.test(s) && !/قيد التنفيذ/.test(s)) return 'executed';
  if (/open|pending|queue|new|active|working|placed|submitted|قيد|مفتوح|معلق|جديد|انتظار/.test(s)) return 'open';
  return 'unknown';
}

function sideOf(raw: string): 'buy' | 'sell' | null {
  const s = norm(raw);
  if (s === 'b') return 'buy';
  if (s === 's') return 'sell';
  if (/شراء|\bbuy\b|\bbought\b/.test(s)) return 'buy';
  if (/بيع|\bsell\b|\bsold\b/.test(s)) return 'sell';
  return null;
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, يناير: 1, feb: 2, february: 2, فبراير: 2, mar: 3, march: 3, مارس: 3, apr: 4, april: 4, ابريل: 4,
  may: 5, مايو: 5, jun: 6, june: 6, يونيو: 6, jul: 7, july: 7, يوليو: 7, aug: 8, august: 8, اغسطس: 8,
  sep: 9, sept: 9, september: 9, سبتمبر: 9, oct: 10, october: 10, اكتوبر: 10, nov: 11, november: 11, نوفمبر: 11,
  dec: 12, december: 12, ديسمبر: 12,
};
const valid = (y: number, mo: number, d: number): IsoDate | null => {
  const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return !Number.isNaN(Date.parse(`${iso}T00:00:00Z`)) && new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) === iso ? iso : null;
};

/**
 * A date as Thndr shows it, with the time when the same cell carries it: "2023-12-12", "12/12/2023" (day first),
 * "12 Dec 2023", "Dec 12, 2023", «12 ديسمبر 2023», each optionally followed by "11:12", "11:12 AM" or «11:12 م».
 */
export function thndrDateTime(raw: string): { date: IsoDate; time: string | null } | null {
  let s = norm(westernDigits(String(raw ?? ''))).replace(/،/g, ',');
  if (!s) return null;
  let time: string | null = null;
  const tm = /[\st,]+(\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:am|pm|a\.m\.|p\.m\.|ص|م))?)$/.exec(s) ?? /^(\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:am|pm|ص|م))?)[\s,]+/.exec(s);
  if (tm) {
    time = readTableTime(tm[1]!);
    if (time === null) return null;
    s = s.replace(tm[0], ' ').trim().replace(/,$/, '').trim();
  }
  const numeric = readTableDate(s.replace(/\s+/g, ''));
  if (numeric) return { date: numeric, time };
  const words = s.replace(/[,.]/g, ' ').split(/\s+/).filter(Boolean);
  if (words.length === 3) {
    const [a, b, c] = words as [string, string, string];
    let d: number | undefined;
    let m: number | undefined;
    let y: number | undefined;
    if (/^\d{1,2}$/.test(a) && MONTHS[b] && /^\d{4}$/.test(c)) [d, m, y] = [Number(a), MONTHS[b], Number(c)];
    else if (MONTHS[a] && /^\d{1,2}$/.test(b) && /^\d{4}$/.test(c)) [m, d, y] = [MONTHS[a], Number(b), Number(c)];
    else if (/^\d{4}$/.test(a) && MONTHS[b] && /^\d{1,2}$/.test(c)) [y, m, d] = [Number(a), MONTHS[b], Number(c)];
    const iso = d && m && y ? valid(y, m, d) : null;
    if (iso) return { date: iso, time };
  }
  return null;
}

/** dd/mm/yyyy, d/m/yyyy, yyyy-mm-dd or "12 Dec 2023" → ISO; null otherwise. */
export function thndrDate(s: string): IsoDate | null {
  return thndrDateTime(s)?.date ?? null;
}

const time = (s: string) => (s.trim() ? readTableTime(s) : null);

/**
 * "13,144.00", "EGP 1,250", «١٢٣٫٥ ج.م», "(35.15)", "-35.15" → the signed decimal; empty or "-" → null; anything else
 * not a number → 'bad'.
 */
const num = (s: string | undefined): string | null | 'bad' => {
  let t = westernDigits(String(s ?? ''))
    .replace(/EGP|L\.?E\.?|ج\.?\s?م\.?|جنيه|£/gi, '')
    .replace(/[,\s٬]/g, '')
    .replace(/٫/g, '.')
    .replace(/[−–]/g, '-');
  if (t === '' || t === '-' || t === '—') return null;
  let neg = false;
  if (/^\(.*\)$/.test(t)) {
    neg = true;
    t = t.slice(1, -1);
  }
  if (t.startsWith('+')) t = t.slice(1);
  if (t.endsWith('-')) {
    neg = !neg;
    t = t.slice(0, -1);
  }
  if (!/^-?\d+(\.\d+)?$/.test(t)) return 'bad';
  if (neg) t = t.startsWith('-') ? t.slice(1) : `-${t}`;
  return t;
};

/** A ticker from a cell: "COMI", "comi", "Commercial International Bank (COMI)", "COMI - CIB", "KORA_r1". */
function tickerOf(raw: string): string | null {
  const s = westernDigits(raw).trim();
  if (!s) return null;
  const whole = s.toUpperCase().replace(/\s+/g, '');
  if (/^[A-Z0-9._]{1,20}$/.test(whole)) return whole;
  const paren = /\(([A-Za-z0-9._]{2,20})\)/.exec(s);
  if (paren) return paren[1]!.toUpperCase();
  const lead = /^([A-Za-z0-9._]{2,20})\s*[-–|:]/.exec(s);
  if (lead) return lead[1]!.toUpperCase();
  return null;
}
const NOT_TICKERS = new Set(['EGP', 'USD', 'IPO', 'THNDR', 'GOLD', 'PLUS', 'PRO', 'BUY', 'SELL', 'FEE', 'FEES', 'LE', 'ID', 'REF', 'EGX', 'AM', 'PM', 'INSTAPAY', 'FAWRY', 'VISA', 'BANK', 'ATM', 'IBAN', 'CIB', 'NBE', 'QNB', 'HSBC']);
/** A ticker written inside a description ("Buy 10 COMI @ 80"): an all-capitals word that is not a common word. */
function tickerInText(raw: string): string | null {
  for (const m of westernDigits(raw).matchAll(/\b([A-Z][A-Z0-9]{2,7}(?:_[Rr]\d)?)\b/g)) if (!NOT_TICKERS.has(m[1]!.toUpperCase())) return m[1]!.toUpperCase();
  return null;
}

/** Header columns of a table: each key takes the first header matching its names in priority order, never one already taken. */
function columns<K extends string>(header: readonly string[], spec: Readonly<Record<K, readonly string[]>>): Partial<Record<K, number>> {
  const h = header.map((x) => norm(String(x ?? '')));
  const out: Partial<Record<K, number>> = {};
  const taken = new Set<number>();
  for (const k of Object.keys(spec) as K[]) {
    for (const name of spec[k]) {
      const i = h.findIndex((x, j) => !taken.has(j) && x === name);
      if (i >= 0) {
        out[k] = i;
        taken.add(i);
        break;
      }
    }
  }
  return out;
}

/** The header row of a table: the first row (of the first 10) for which `ok` holds. */
function headerOf<S extends Readonly<Record<string, readonly string[]>>>(rows: readonly (readonly string[])[], spec: S, ok: (c: Partial<Record<keyof S & string, number>>) => boolean) {
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const c = columns<keyof S & string>(rows[i]!, spec as unknown as Readonly<Record<keyof S & string, readonly string[]>>);
    if (ok(c)) return { index: i, cols: c as Record<keyof S & string, number | undefined> };
  }
  return null;
}
const isOrders = (c: Partial<Record<keyof typeof ORDER_COLUMNS, number>>) =>
  c.date !== undefined && c.symbol !== undefined && c.side !== undefined && (c.quantity !== undefined || c.executedQuantity !== undefined) && (c.price !== undefined || c.executedPrice !== undefined);
const isCash = (c: Partial<Record<keyof typeof CASH_COLUMNS, number>>) =>
  c.date !== undefined && (c.kind !== undefined || c.description !== undefined) && (c.amount !== undefined || c.credit !== undefined || c.debit !== undefined);

/** Which of the two Thndr tables a block of rows is (by its header), or null. */
export function thndrTableKind(rows: readonly (readonly string[])[]): 'orders' | 'transactions' | null {
  if (headerOf(rows, ORDER_COLUMNS, isOrders)) return 'orders';
  if (headerOf(rows, CASH_COLUMNS, isCash)) return 'transactions';
  return null;
}

const money2 = (v: FinanceDecimal) => v.toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP).toFixed(2);
const ZERO = () => new FinanceDecimal(0);
const daysBefore = (a: IsoDate, b: IsoDate) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;

/** Classify a cash row from its kind and / or description: the exact kind first, then Thndr's wordings. */
function cashKindOf(kind: string, description: string): { kind: CashKind; category: InvestmentFeeCategory | null } | null {
  for (const text of [kind, description]) {
    const exact = CASH_KINDS.find(([k]) => k === norm(text));
    if (exact) return { kind: exact[1], category: exact[2] ?? null };
  }
  const both = norm(`${kind} ${description}`);
  if (!both) return null;
  const rule = CASH_RULES.find(([re]) => re.test(both));
  return rule ? { kind: rule[1], category: rule[2] ?? null } : null;
}

interface OrderRec {
  entry: ThndrEntry;
  commission: FinanceDecimal;
  refund: FinanceDecimal;
}

export function parseThndr(orders: readonly (readonly string[])[], cash: readonly (readonly string[])[]): ThndrParse {
  const entries: ThndrEntry[] = [];
  const issues: ThndrRowIssue[] = [];
  let refundsInOrders = ZERO();
  let refundsInStatement = ZERO();
  let refundsUnallocated = ZERO();
  let statementCash = ZERO();
  let savings = ZERO();
  let matchedCashRows = 0;
  let rounding = ZERO();
  let notExecuted = 0;
  // Per day, stock and side: what the orders take / bring in cash, and what the cash table shows (and its rows).
  const ordersCash = new Map<string, FinanceDecimal>();
  const statementTrades = new Map<string, FinanceDecimal>();
  const statementRows = new Map<string, number[]>();
  const add = (m: Map<string, FinanceDecimal>, k: string, v: FinanceDecimal) => m.set(k, (m.get(k) ?? ZERO()).plus(v));
  const orderRecs: OrderRec[] = [];

  const oh = orders.length ? headerOf(orders, ORDER_COLUMNS, isOrders) : null;
  if (orders.length && !oh) issues.push({ sheet: 'orders', row: 1, message: 'لم يُتعرَّف على أعمدة جدول الأوامر (التاريخ، السهم، العملية، الكمية، السعر)', level: 'skipped' });
  // Refunds come per order when the Orders table has a refund (or net commission) column; otherwise from the cash table.
  const refundsPerOrder = Boolean(oh && (oh.cols.refund !== undefined || oh.cols.netCommission !== undefined));
  if (oh) {
    const c = oh.cols;
    const seenIds = new Map<string, number>();
    for (let i = oh.index + 1; i < orders.length; i++) {
      const r = orders[i]!;
      const cell = (k: keyof typeof ORDER_COLUMNS) => (c[k] === undefined ? '' : String(r[c[k]!] ?? '').trim());
      if (r.every((x) => String(x ?? '').trim() === '')) continue;
      const row = i - oh.index + 1;
      const skip = (message: string) => issues.push({ sheet: 'orders', row, message, level: 'skipped' });
      const dt = thndrDateTime(cell('date'));
      if (!dt) {
        // A totals or notes line at the end of a pasted table is not an order.
        if (!cell('date') || !/\d/.test(cell('date'))) continue;
        skip(`تاريخ غير مفهوم: «${cell('date')}»`);
        continue;
      }
      const date = dt.date;
      const status = statusOf(cell('status'));
      if (status === 'cancelled' || status === 'open' || status === 'unknown') {
        notExecuted++;
        skip(
          status === 'open'
            ? `أمر لم يُنفَّذ بعد («${cell('status')}») — لم يُستورد؛ سجّله في «الأوامر المعلقة» لو عايز تتابعه`
            : status === 'cancelled'
              ? `أمر غير منفذ («${cell('status')}») — لم يُستورد`
              : `حالة أمر غير معروفة: «${cell('status')}» — لم يُستورد`,
        );
        continue;
      }
      const side = sideOf(cell('side'));
      if (!side) {
        skip(`نوع عملية غير معروف: «${cell('side')}»`);
        continue;
      }
      const symbol = tickerOf(cell('symbol'));
      if (!symbol) {
        skip(`رمز سهم غير صالح: «${cell('symbol')}»`);
        continue;
      }
      // The executed quantity and price when the table gives them (a partly filled order counts what was filled).
      const execQ = c.executedQuantity !== undefined && cell('executedQuantity') ? num(cell('executedQuantity')) : null;
      if (status === 'partial' && execQ === null) {
        skip('أمر منفذ جزئيًا بدون عمود الكمية المنفذة — لم يُستورد');
        continue;
      }
      if (execQ !== null && execQ !== 'bad' && Number(execQ) === 0) {
        notExecuted++;
        skip('الكمية المنفذة صفر — أمر لم يُنفَّذ، لم يُستورد');
        continue;
      }
      const q = execQ ?? num(cell('quantity'));
      const p = c.executedPrice !== undefined && cell('executedPrice') ? num(cell('executedPrice')) : num(cell('price'));
      if (q === null || q === 'bad' || p === null || p === 'bad' || Number(q) <= 0 || Number(p) <= 0) {
        skip('الكمية أو السعر غير صالح');
        continue;
      }
      const orderId = cell('orderId') || null;
      if (orderId) {
        const first = seenIds.get(orderId);
        if (first !== undefined) {
          skip(`رقم الأمر ${orderId} مكرر (الصف ${first}) — لم يُستورد مرتين`);
          continue;
        }
        seenIds.set(orderId, row);
      }
      const commission = num(cell('commission'));
      const refund = num(cell('refund'));
      const net = num(cell('netCommission'));
      if ([commission, refund, net].includes('bad')) {
        skip('العمولة غير صالحة');
        continue;
      }
      const absOf = (v: string | null | 'bad') => (v === null || v === 'bad' ? null : new FinanceDecimal(v).abs());
      // A fee written as an outflow ("-27.00") is 27; a negative of a few piastres is Thndr's rounding and keeps its sign.
      const feeOf = (v: string | null | 'bad') => {
        if (v === null || v === 'bad') return null;
        const d = new FinanceDecimal(v);
        return d.lt('-0.05') ? d.abs() : d;
      };
      const fullCommission = feeOf(commission) ?? feeOf(net) ?? ZERO();
      const value = num(cell('value'));
      const gross = new FinanceDecimal(q).times(p).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP);
      if (value !== null && value !== 'bad') {
        const v = new FinanceDecimal(value).abs();
        const exact = gross.minus(v).abs().lte('0.01');
        // A total that includes the commission (value + fees on a purchase, − on a sale) is the same order.
        const withFees = v.minus(side === 'buy' ? gross.plus(fullCommission) : gross.minus(fullCommission)).abs().lte('0.01');
        // An average price shown to 3 decimals: the value can differ by up to half a thousandth per share.
        const priceRounding = gross.minus(v).abs().lte(new FinanceDecimal(q).times('0.0005').plus('0.01'));
        if (!exact && !withFees && !priceRounding) {
          skip(`القيمة ${value} لا تساوي الكمية × السعر (${gross.toFixed(2)})`);
          continue;
        }
        if (!exact && !withFees) issues.push({ sheet: 'orders', row, message: `القيمة ${value} تختلف عن الكمية × السعر (${gross.toFixed(2)}) بتقريب السعر — سُجّلت بالكمية × السعر`, level: 'note' });
      }
      const refundAmount = absOf(refund) ?? ZERO();
      const fees = feeOf(net) ?? fullCommission.minus(refundAmount);
      // Thndr shows a negative commission of a few piastres where it rounded the order's value down; the app keeps
      // no negative fee, so the order is recorded with none and the piastres are listed.
      if (fees.isNegative() && fees.gte('-0.05')) {
        issues.push({ sheet: 'orders', row, message: `عمولة بالسالب (${fees.toFixed(2)}) من تقريب ثاندر للقيمة — سُجّلت العملية بدون عمولة`, level: 'note' });
        rounding = rounding.plus(fees);
      } else if (fees.isNegative()) {
        skip('صافي العمولة بالسالب');
        continue;
      }
      refundsInOrders = refundsInOrders.plus(refundAmount);
      const t = time(cell('time')) ?? dt.time;
      const qty = new FinanceDecimal(q).toFixed();
      const price = new FinanceDecimal(p).toFixed();
      const fee = fees.isNegative() ? ZERO() : fees;
      const entry: ThndrEntry = {
        signature: '',
        sheet: 'orders',
        row,
        type: side,
        date,
        time: t,
        symbol,
        quantity: qty,
        unitPrice: price,
        amount: money2(gross),
        fees: money2(fee),
        label: side === 'buy' ? 'شراء' : 'بيع',
        commission: money2(fullCommission),
        refund: money2(refundAmount),
        orderId,
        links: { cash: [], refunds: [] },
      };
      entries.push(entry);
      orderRecs.push({ entry, commission: fullCommission, refund: refundAmount });
      // The order's cash as the statement shows it: the value with the full commission (the refund comes separately).
      add(ordersCash, `${date}|${symbol}|${side}`, side === 'buy' ? gross.plus(fullCommission) : gross.minus(fullCommission));
    }
  }

  const refundRows: { row: number; date: IsoDate; symbol: string | null; amount: FinanceDecimal }[] = [];
  const ch = cash.length ? headerOf(cash, CASH_COLUMNS, isCash) : null;
  if (cash.length && !ch) issues.push({ sheet: 'transactions', row: 1, message: 'لم يُتعرَّف على أعمدة جدول المعاملات (التاريخ، نوع الحركة، المبلغ)', level: 'skipped' });
  if (ch) {
    const c = ch.cols;
    for (let i = ch.index + 1; i < cash.length; i++) {
      const r = cash[i]!;
      const cell = (k: keyof typeof CASH_COLUMNS) => (c[k] === undefined ? '' : String(r[c[k]!] ?? '').trim());
      if (r.every((x) => String(x ?? '').trim() === '')) continue;
      const row = i - ch.index + 1;
      const skip = (message: string) => issues.push({ sheet: 'transactions', row, message, level: 'skipped' });
      const dt = thndrDateTime(cell('date'));
      if (!dt) {
        if (!cell('date') || !/\d/.test(cell('date'))) continue;
        skip(`تاريخ غير مفهوم: «${cell('date')}»`);
        continue;
      }
      const date = dt.date;
      const status = statusOf(cell('status'));
      if (status && status !== 'executed') {
        skip(`حركة غير مكتملة («${cell('status')}») — لم تُستورد`);
        continue;
      }
      const label = cell('kind') || cell('description');
      const cls = cashKindOf(cell('kind'), cell('description'));
      const a = cell('amount') ? num(cell('amount')) : cell('credit') ? num(cell('credit')) : num(cell('debit'));
      if (a === null || a === 'bad' || Number(a) === 0) {
        skip('المبلغ غير صالح');
        continue;
      }
      const amount = new FinanceDecimal(a).abs();
      if (!cls) {
        skip(`نوع حركة غير معروف: «${[cell('kind'), cell('description')].filter(Boolean).join(' — ')}» — لم يُستورد`);
        continue;
      }
      const kind = cls.kind;
      const inflow = kind === 'deposit' || kind === 'dividend' || kind === 'savings_in' || kind === 'sell' || kind === 'refund';
      statementCash = inflow ? statementCash.plus(amount) : statementCash.minus(amount);
      const symbol = tickerOf(cell('symbol')) ?? tickerInText(cell('description') || (c.description === undefined ? cell('kind') : ''));
      const t = time(cell('time')) ?? dt.time;
      if (kind === 'buy' || kind === 'sell' || kind === 'subscription') {
        // A subscription paid for an order (rights / offering bought through an order) is that order's cash.
        const k = `${date}|${symbol ?? ''}|${kind === 'sell' ? 'sell' : 'buy'}`;
        add(statementTrades, k, amount);
        statementRows.set(k, [...(statementRows.get(k) ?? []), row]);
        matchedCashRows++;
        continue;
      }
      if (kind === 'refund') {
        refundsInStatement = refundsInStatement.plus(amount);
        refundRows.push({ row, date, symbol, amount });
        matchedCashRows++;
        continue;
      }
      if (kind === 'savings_out') savings = savings.plus(amount);
      if (kind === 'savings_in') savings = savings.minus(amount);
      const type: ThndrEntryType = kind === 'savings_out' ? 'withdrawal' : kind === 'savings_in' ? 'deposit' : kind;
      const note = kind === 'savings_out' ? 'إلى محفظة التوفير (ثاندر)' : kind === 'savings_in' ? 'من محفظة التوفير (ثاندر)' : label;
      entries.push({
        signature: ['t', type, date, t ?? '', symbol ?? '', money2(amount), note].join('|'),
        sheet: 'transactions',
        row,
        type,
        date,
        time: t,
        symbol: type === 'dividend' ? symbol : null,
        quantity: null,
        unitPrice: null,
        amount: money2(amount),
        fees: '0.00',
        label: note,
        ...(type === 'fee' ? { feeCategory: cls.category ?? 'other' } : {}),
      });
    }
  }

  // Refunds from the cash table, when the orders carry none: each to that day's orders (its stock's, when named) —
  // or the closest of the three days before — in proportion to the commission not refunded yet. Totals stay exact.
  if (!refundsPerOrder && refundRows.length && orderRecs.length) {
    for (const rf of [...refundRows].sort((x, y) => x.date.localeCompare(y.date) || x.row - y.row)) {
      const open = (o: OrderRec) => o.commission.minus(o.refund).gt(0) && (!rf.symbol || o.entry.symbol === rf.symbol);
      let pool: OrderRec[] = [];
      for (let back = 0; back <= 3 && !pool.length; back++) pool = orderRecs.filter((o) => open(o) && o.entry.date <= rf.date && daysBefore(o.entry.date, rf.date) === back);
      if (!pool.length) {
        refundsUnallocated = refundsUnallocated.plus(rf.amount);
        issues.push({ sheet: 'transactions', row: rf.row, message: `استرداد عمولة ${money2(rf.amount)} بدون أمر بعمولة في نفس اليوم أو الأيام الثلاثة السابقة — لم يُستورد (راجع الأوامر)`, level: 'skipped' });
        continue;
      }
      const room = pool.reduce((s, o) => s.plus(o.commission.minus(o.refund)), ZERO());
      const take = FinanceDecimal.min(rf.amount, room);
      if (rf.amount.gt(room)) {
        refundsUnallocated = refundsUnallocated.plus(rf.amount.minus(room));
        issues.push({ sheet: 'transactions', row: rf.row, message: `استرداد عمولة ${money2(rf.amount)} أكبر من عمولات أوامر اليوم (${money2(room)}) — الفرق ${money2(rf.amount.minus(room))} لم يُستورد`, level: 'skipped' });
      }
      let left = take;
      pool.forEach((o, k) => {
        const r = o.commission.minus(o.refund);
        const share = k === pool.length - 1 ? left : FinanceDecimal.min(r, take.times(r).dividedBy(room).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP));
        const s = FinanceDecimal.min(share, r);
        left = left.minus(s);
        o.refund = o.refund.plus(s);
        o.entry.refund = money2(o.refund);
        o.entry.fees = money2(o.commission.minus(o.refund));
        o.entry.links!.refunds.push(rf.row);
      });
      refundsInOrders = refundsInOrders.plus(take);
      issues.push({
        sheet: 'transactions',
        row: rf.row,
        message:
          pool.length === 1
            ? `استرداد عمولة ${money2(take)} خُصم من عمولة أمر ${pool[0]!.entry.symbol} (صف ${pool[0]!.entry.row} في الأوامر)`
            : `استرداد عمولة ${money2(take)} وُزِّع على ${pool.length} أوامر بتاريخ ${pool[0]!.entry.date} بنسبة عمولاتها (صفوف ${pool.map((o) => o.entry.row).join('، ')} في الأوامر)`,
        level: 'note',
      });
    }
  }
  // When both tables carry the refunds, the orders' are used; the cash table's are only checked against them.
  for (const o of orderRecs) {
    const e = o.entry;
    e.signature = ['o', e.type, e.date, e.time ?? '', e.symbol, e.quantity, e.unitPrice, e.fees].join('|');
    e.links!.cash = statementRows.get(`${e.date}|${e.symbol}|${e.type}`) ?? [];
  }

  // Orders against the cash table, per day, stock and side (to the piastre — Thndr rounds each line).
  const tradeMismatches: ThndrChecks['tradeMismatches'] = [];
  let tradesMatched = 0;
  if (ch) {
    for (const k of new Set([...ordersCash.keys(), ...statementTrades.keys()])) {
      const a = ordersCash.get(k) ?? ZERO();
      const b = statementTrades.get(k) ?? ZERO();
      const [date, symbol, side] = k.split('|') as [IsoDate, string, 'buy' | 'sell'];
      if (a.minus(b).abs().lte('0.02')) tradesMatched++;
      else tradeMismatches.push({ date, symbol, side, orders: money2(a), statement: money2(b) });
    }
  }
  const imported = entries.reduce((s, e) => {
    const v = new FinanceDecimal(e.amount);
    if (e.type === 'buy') return s.minus(v).minus(e.fees);
    if (e.type === 'sell') return s.plus(v).minus(e.fees);
    return e.type === 'deposit' || e.type === 'dividend' ? s.plus(v) : s.minus(v);
  }, ZERO());
  const dates = entries.map((e) => e.date).sort();
  return {
    entries,
    matchedCashRows,
    issues,
    checks: {
      tradesMatched,
      tradeMismatches: tradeMismatches.sort((x, y) => x.date.localeCompare(y.date)),
      refundsInOrders: money2(refundsInOrders),
      refundsInStatement: money2(refundsInStatement),
      refundSource: refundsPerOrder ? 'orders' : refundRows.length ? 'statement' : 'none',
      refundsUnallocated: money2(refundsUnallocated),
      statementCash: money2(statementCash),
      importedCash: money2(imported),
      savingsBalance: money2(savings),
      roundingNotRecorded: money2(rounding),
      notExecuted,
    },
    firstDate: dates[0] ?? null,
    lastDate: dates.at(-1) ?? null,
  };
}

// ---------------------------------------------------------------- the import plan (API types)

/** Free shares the statement leaves out: received on `date`, `shares` of them. */
export interface ThndrBonus {
  symbol: string;
  date: IsoDate;
  shares: string;
}

export type ThndrPlanStatus = 'new' | 'existing' | 'imported';

export interface ThndrPlanEntry extends ThndrEntry {
  /** new: will be recorded; existing: the same record is already in the portfolio (entered by hand); imported: by an earlier import. */
  status: ThndrPlanStatus;
}

export interface ThndrPlan {
  portfolioId: number;
  entries: ThndrPlanEntry[];
  counts: Record<ThndrPlanStatus, number> & { byType: Partial<Record<ThndrEntryType, number>> };
  /** Stocks the import adds to the portfolio (not in it yet). */
  newStocks: { symbol: string; name: string }[];
  issues: ThndrRowIssue[];
  checks: ThndrChecks;
  matchedCashRows: number;
  /** Rules the history would break with the new entries (e.g. selling more shares than recorded — a bonus or split
   *  missing); the import is refused until they are fixed. */
  violations: { date: IsoDate; symbol: string | null; message: string }[];
  /** The portfolio's cash now, and after the import. */
  /** Bonus shares you entered for the stocks the statement oversells, as they will be applied. */
  bonuses: (ThndrBonus & { eligible: string })[];
  cashBefore: string;
  cashAfter: string | null;
  firstDate: IsoDate | null;
  lastDate: IsoDate | null;
}

export interface ThndrImportResult {
  recorded: number;
  stocksAdded: number;
  bonusesAdded: number;
  plan: ThndrPlan;
}

/** Money-safe sum of the new entries' effect on cash (used by the preview). */
export function thndrCashEffect(entries: readonly ThndrEntry[]): string {
  let s = Money.zero();
  for (const e of entries) {
    if (e.type === 'buy') s = s.minus(e.amount).minus(e.fees);
    else if (e.type === 'sell') s = s.plus(e.amount).minus(e.fees);
    else if (e.type === 'deposit' || e.type === 'dividend') s = s.plus(e.amount);
    else s = s.minus(e.amount);
  }
  return s.toString();
}
