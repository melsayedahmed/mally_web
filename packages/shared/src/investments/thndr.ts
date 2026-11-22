/**
 * Thndr statement import: the orders table (date, time, symbol, side, quantity, price, value, commission, commission
 * refund, net commission, order type, settlement date) and the cash-movements table (date, time, kind, symbol,
 * amount), as Thndr shows them — uploaded as one workbook (sheets «الأوامر» and «المعاملات») or pasted.
 *
 * What becomes what:
 * - an order → a purchase / sale at its price; its fee is the net commission (commission − refund), so a refund the
 *   broker paid later is counted once, on its order;
 * - deposit / withdrawal → capital in / out; dividends → a dividend (unassigned when the statement names no stock);
 * - bank fees, cash deductions, settlement and subscription fees → a stand-alone fee;
 * - moves to / from the savings wallet → capital out / in (the savings wallet is outside the stock account);
 * - the cash table's purchases, sales, subscriptions and commission refunds are the orders' own cash: they are not
 *   recorded again, only checked against the orders.
 * Nothing is guessed: a row this can't read is listed with the reason and not imported.
 */
import { FinanceDecimal, Money } from '../money';
import type { IsoDate } from '../dates';
import { EGX_COMPANIES } from './egx-companies.data';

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
  /** Trades: the net commission. */
  fees: string;
  /** The statement's own kind, kept as the note. */
  label: string;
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
  /** The cash the statement's own movements add up to, and what the imported entries add up to. */
  statementCash: string;
  importedCash: string;
  /** Moves to the savings wallet − moves back: what is in it per the statement (not part of the stock account). */
  savingsBalance: string;
  /** Negative commissions (Thndr's rounding) recorded as none: the imported cash is lower by this much. */
  roundingNotRecorded: string;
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
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const ORDER_COLUMNS = {
  date: ['التاريخ', 'date'],
  time: ['الوقت', 'time'],
  symbol: ['السهم', 'الرمز', 'symbol', 'ticker'],
  side: ['العمليه', 'نوع العمليه', 'side', 'type'],
  quantity: ['الكميه', 'quantity', 'qty'],
  price: ['السعر', 'price'],
  value: ['القيمه', 'value', 'amount'],
  commission: ['العموله', 'commission', 'fees'],
  refund: ['استرداد العموله', 'commission refund', 'refund'],
  netCommission: ['صافي العموله', 'net commission'],
  orderType: ['نوع الامر', 'order type'],
  settlement: ['تاريخ التسويه', 'settlement date'],
} as const;
const CASH_COLUMNS = {
  date: ['التاريخ', 'date'],
  time: ['الوقت', 'time'],
  kind: ['نوع الحركه', 'الحركه', 'transaction type', 'type'],
  symbol: ['السهم', 'الرمز', 'symbol'],
  amount: ['المبلغ', 'amount'],
} as const;

type CashKind = 'deposit' | 'withdrawal' | 'dividend' | 'fee' | 'savings_out' | 'savings_in' | 'buy' | 'sell' | 'subscription' | 'refund';
const CASH_KINDS: [string, CashKind][] = [
  ['ايداع', 'deposit'],
  ['deposit', 'deposit'],
  ['سحب', 'withdrawal'],
  ['withdrawal', 'withdrawal'],
  ['توزيعات ارباح', 'dividend'],
  ['توزيعات', 'dividend'],
  ['dividend', 'dividend'],
  ['dividends', 'dividend'],
  ['رسوم بنكيه', 'fee'],
  ['خصم نقدي', 'fee'],
  ['رسوم تسويه', 'fee'],
  ['رسوم الاشتراك', 'fee'],
  ['رسوم', 'fee'],
  ['bank fees', 'fee'],
  ['fees', 'fee'],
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
const SIDES: Record<string, 'buy' | 'sell'> = { شراء: 'buy', buy: 'buy', بيع: 'sell', sell: 'sell' };

/** dd/mm/yyyy, d/m/yyyy or yyyy-mm-dd → ISO; null otherwise. */
export function thndrDate(s: string): IsoDate | null {
  const t = s.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (m) return valid(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
  if (m) return valid(+m[3]!, +m[2]!, +m[1]!);
  return null;
}
const valid = (y: number, mo: number, d: number): IsoDate | null => {
  const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) === iso ? iso : null;
};
const time = (s: string) => (/^([01]?\d|2[0-3]):[0-5]\d$/.test(s.trim()) ? s.trim().padStart(5, '0') : null);
/** "13,144.00" → "13144.00"; empty or "-" → null; anything else not a number → NaN marker. */
const num = (s: string | undefined): string | null | 'bad' => {
  const t = (s ?? '').replace(/[,\s٬]/g, '').replace(/٫/g, '.');
  if (t === '' || t === '-') return null;
  return /^-?\d+(\.\d+)?$/.test(t) ? t : 'bad';
};

function columns<K extends string>(header: readonly string[], spec: Readonly<Record<K, readonly string[]>>): Partial<Record<K, number>> {
  const h = header.map((x) => norm(String(x)));
  const out: Partial<Record<K, number>> = {};
  for (const k of Object.keys(spec) as K[]) {
    const i = h.findIndex((x) => spec[k].includes(x));
    if (i >= 0) out[k] = i;
  }
  return out;
}

/** The header row of a table: the first row with every required column. */
function headerOf<S extends Readonly<Record<string, readonly string[]>>>(rows: readonly (readonly string[])[], spec: S, required: readonly (keyof S & string)[]) {
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const c = columns<keyof S & string>(rows[i]!, spec as unknown as Readonly<Record<keyof S & string, readonly string[]>>);
    if (required.every((k) => c[k] !== undefined)) return { index: i, cols: c as Record<keyof S & string, number | undefined> };
  }
  return null;
}

/** Which of the two Thndr tables a block of rows is (by its header), or null. */
export function thndrTableKind(rows: readonly (readonly string[])[]): 'orders' | 'transactions' | null {
  if (headerOf(rows, ORDER_COLUMNS, ['date', 'symbol', 'side', 'quantity', 'price'])) return 'orders';
  if (headerOf(rows, CASH_COLUMNS, ['date', 'kind', 'amount'])) return 'transactions';
  return null;
}

const money2 = (v: FinanceDecimal) => v.toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP).toFixed(2);

export function parseThndr(orders: readonly (readonly string[])[], cash: readonly (readonly string[])[]): ThndrParse {
  const entries: ThndrEntry[] = [];
  const issues: ThndrRowIssue[] = [];
  let refundsInOrders = new FinanceDecimal(0);
  let refundsInStatement = new FinanceDecimal(0);
  let statementCash = new FinanceDecimal(0);
  let savings = new FinanceDecimal(0);
  let matchedCashRows = 0;
  let rounding = new FinanceDecimal(0);
  // Per day, stock and side: what the orders take / bring in cash, and what the cash table shows.
  const ordersCash = new Map<string, FinanceDecimal>();
  const statementTrades = new Map<string, FinanceDecimal>();
  const add = (m: Map<string, FinanceDecimal>, k: string, v: FinanceDecimal) => m.set(k, (m.get(k) ?? new FinanceDecimal(0)).plus(v));

  const oh = orders.length ? headerOf(orders, ORDER_COLUMNS, ['date', 'symbol', 'side', 'quantity', 'price']) : null;
  if (orders.length && !oh) issues.push({ sheet: 'orders', row: 1, message: 'لم يُتعرَّف على أعمدة جدول الأوامر (التاريخ، السهم، العملية، الكمية، السعر)', level: 'skipped' });
  if (oh) {
    const c = oh.cols;
    for (let i = oh.index + 1; i < orders.length; i++) {
      const r = orders[i]!;
      const cell = (k: keyof typeof ORDER_COLUMNS) => (c[k] === undefined ? '' : String(r[c[k]!] ?? '').trim());
      if (r.every((x) => String(x ?? '').trim() === '')) continue;
      const row = i - oh.index + 1;
      const date = thndrDate(cell('date'));
      const side = SIDES[norm(cell('side'))];
      const symbol = cell('symbol').toUpperCase();
      const q = num(cell('quantity'));
      const p = num(cell('price'));
      if (!date) {
        // A totals or notes line at the end of a pasted table is not an order.
        if (!cell('date') || !/\d/.test(cell('date'))) continue;
        issues.push({ sheet: 'orders', row, message: `تاريخ غير مفهوم: «${cell('date')}»`, level: 'skipped' });
        continue;
      }
      if (!side) {
        issues.push({ sheet: 'orders', row, message: `نوع عملية غير معروف: «${cell('side')}»`, level: 'skipped' });
        continue;
      }
      if (!symbol || !/^[A-Z0-9._]{1,20}$/.test(symbol)) {
        issues.push({ sheet: 'orders', row, message: `رمز سهم غير صالح: «${cell('symbol')}»`, level: 'skipped' });
        continue;
      }
      if (q === null || q === 'bad' || p === null || p === 'bad' || Number(q) <= 0 || Number(p) <= 0) {
        issues.push({ sheet: 'orders', row, message: 'الكمية أو السعر غير صالح', level: 'skipped' });
        continue;
      }
      const value = num(cell('value'));
      const gross = new FinanceDecimal(q).times(p).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP);
      if (value !== null && value !== 'bad' && gross.minus(value).abs().gt('0.01')) {
        issues.push({ sheet: 'orders', row, message: `القيمة ${value} لا تساوي الكمية × السعر (${gross.toFixed(2)})`, level: 'skipped' });
        continue;
      }
      const commission = num(cell('commission'));
      const refund = num(cell('refund'));
      const net = num(cell('netCommission'));
      if ([commission, refund, net].includes('bad')) {
        issues.push({ sheet: 'orders', row, message: 'العمولة غير صالحة', level: 'skipped' });
        continue;
      }
      const fees = net !== null ? new FinanceDecimal(net as string) : new FinanceDecimal((commission as string | null) ?? '0').minus((refund as string | null) ?? '0');
      // Thndr shows a negative commission of a few piastres where it rounded the order's value down; the app keeps
      // no negative fee, so the order is recorded with none and the piastres are listed.
      if (fees.isNegative() && fees.gte('-0.05')) {
        issues.push({ sheet: 'orders', row, message: `عمولة بالسالب (${fees.toFixed(2)}) من تقريب ثاندر للقيمة — سُجّلت العملية بدون عمولة`, level: 'note' });
        rounding = rounding.plus(fees);
      } else if (fees.isNegative()) {
        issues.push({ sheet: 'orders', row, message: 'صافي العمولة بالسالب', level: 'skipped' });
        continue;
      }
      refundsInOrders = refundsInOrders.plus((refund as string | null) ?? '0');
      const t = time(cell('time'));
      const qty = new FinanceDecimal(q).toFixed();
      const price = new FinanceDecimal(p).toFixed();
      const fee = fees.isNegative() ? new FinanceDecimal(0) : fees;
      entries.push({ signature: ['o', side, date, t ?? '', symbol, qty, price, money2(fee)].join('|'), sheet: 'orders', row, type: side, date, time: t, symbol, quantity: qty, unitPrice: price, amount: money2(gross), fees: money2(fee), label: side === 'buy' ? 'شراء' : 'بيع' });
      // The order's cash as the statement shows it: the value with the full commission (the refund comes separately).
      const fullCommission = new FinanceDecimal((commission as string | null) ?? (net as string | null) ?? '0');
      add(ordersCash, `${date}|${symbol}|${side}`, side === 'buy' ? gross.plus(fullCommission) : gross.minus(fullCommission));
    }
  }

  const ch = cash.length ? headerOf(cash, CASH_COLUMNS, ['date', 'kind', 'amount']) : null;
  if (cash.length && !ch) issues.push({ sheet: 'transactions', row: 1, message: 'لم يُتعرَّف على أعمدة جدول المعاملات (التاريخ، نوع الحركة، المبلغ)', level: 'skipped' });
  if (ch) {
    const c = ch.cols;
    for (let i = ch.index + 1; i < cash.length; i++) {
      const r = cash[i]!;
      const cell = (k: keyof typeof CASH_COLUMNS) => (c[k] === undefined ? '' : String(r[c[k]!] ?? '').trim());
      if (r.every((x) => String(x ?? '').trim() === '')) continue;
      const row = i - ch.index + 1;
      const date = thndrDate(cell('date'));
      if (!date) {
        if (!cell('date') || !/\d/.test(cell('date'))) continue;
        issues.push({ sheet: 'transactions', row, message: `تاريخ غير مفهوم: «${cell('date')}»`, level: 'skipped' });
        continue;
      }
      const label = cell('kind');
      const kind = CASH_KINDS.find(([k]) => k === norm(label))?.[1];
      const a = num(cell('amount'));
      if (a === null || a === 'bad' || Number(a) === 0) {
        issues.push({ sheet: 'transactions', row, message: 'المبلغ غير صالح', level: 'skipped' });
        continue;
      }
      const amount = new FinanceDecimal(a).abs();
      if (!kind) {
        issues.push({ sheet: 'transactions', row, message: `نوع حركة غير معروف: «${label}» — لم يُستورد`, level: 'skipped' });
        continue;
      }
      const inflow = kind === 'deposit' || kind === 'dividend' || kind === 'savings_in' || kind === 'sell' || kind === 'refund';
      statementCash = inflow ? statementCash.plus(amount) : statementCash.minus(amount);
      const symbol = cell('symbol').toUpperCase() || null;
      const t = time(cell('time'));
      if (kind === 'buy' || kind === 'sell' || kind === 'subscription') {
        // A subscription paid for an order (rights / offering bought through an order) is that order's cash.
        add(statementTrades, `${date}|${symbol ?? ''}|${kind === 'sell' ? 'sell' : 'buy'}`, amount);
        matchedCashRows++;
        continue;
      }
      if (kind === 'refund') {
        refundsInStatement = refundsInStatement.plus(amount);
        matchedCashRows++;
        continue;
      }
      if (kind === 'savings_out') savings = savings.plus(amount);
      if (kind === 'savings_in') savings = savings.minus(amount);
      const type: ThndrEntryType = kind === 'savings_out' ? 'withdrawal' : kind === 'savings_in' ? 'deposit' : kind;
      const note = kind === 'savings_out' ? 'إلى محفظة التوفير (ثاندر)' : kind === 'savings_in' ? 'من محفظة التوفير (ثاندر)' : label;
      entries.push({ signature: ['t', type, date, t ?? '', symbol ?? '', money2(amount), note].join('|'), sheet: 'transactions', row, type, date, time: t, symbol: type === 'dividend' ? symbol : null, quantity: null, unitPrice: null, amount: money2(amount), fees: '0.00', label: note });
    }
  }

  // Orders against the cash table, per day, stock and side (to the piastre — Thndr rounds each line).
  const tradeMismatches: ThndrChecks['tradeMismatches'] = [];
  let tradesMatched = 0;
  if (ch) {
    for (const k of new Set([...ordersCash.keys(), ...statementTrades.keys()])) {
      const a = ordersCash.get(k) ?? new FinanceDecimal(0);
      const b = statementTrades.get(k) ?? new FinanceDecimal(0);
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
  }, new FinanceDecimal(0));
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
      statementCash: money2(statementCash),
      importedCash: money2(imported),
      savingsBalance: money2(savings),
      roundingNotRecorded: money2(rounding),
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
