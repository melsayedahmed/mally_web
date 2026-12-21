/**
 * Export data: the signed-in user's records as neutral tables, rendered by
 * the Excel, CSV and PDF writers. Everything is read through the user's own
 * row-level-security scope — no user id is ever taken from the request.
 *
 * Figures come from the same services the screens use (wallet balances,
 * gold valuation, certificate returns, loan/debt positions), so an export
 * always agrees with the app. Columns of importable datasets use the import
 * headers, so an exported sheet can be imported back.
 *
 * The date range applies to dated records (income, expenses, transfers, gold
 * purchases, certificates by issue date, loans/debts by date). Accounts,
 * categories and the financial position are current (as of today).
 */
import { hasSubcategories } from '../repositories/reference.repo';
import { type MarketData, NO_MARKET_DATA } from '../market-data/provider';
import { stockInvestments } from '../services/dashboard.service';
import {
  ASSET_STATUS_LABELS,
  CATEGORY_KIND_LABELS,
  assetCategoryLabel,
  assetSubtypeLabel,
  CERTIFICATE_RATE_TYPE_LABELS,
  CERTIFICATE_STATUS_LABELS,
  PAYOUT_FREQUENCY_LABELS,
  DATASETS,
  DEBT_STATUS_LABELS,
  type ExportDatasetKey,
  FinanceDecimal,
  exactAmountString,
  type ExportRange,
  INCOME_SOURCE_TYPE_LABELS,
  type ImportDatasetKey,
  type IsoDate,
  LOAN_STATUS_LABELS,
  MASTER_STATUS_LABELS,
  Money,
  normalizeRate,
  WALLET_TYPE_LABELS,
  appTimeZone,
  periodOf,
  today,
  walletPosition,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import * as ref from '../repositories/reference.repo';
import * as certificates from '../services/certificates.service';
import * as gold from '../services/gold.service';
import { getOverview as settlementOverview } from '../services/settlement.service';
import { currenciesInUse } from '../services/currency.service';
import { listWalletsWithBalances } from '../services/wallet.service';
import * as assetsService from '../services/assets.service';
import { hasRefunds } from '../repositories/spending.repo';

export type ColumnType = 'text' | 'date' | 'money' | 'grams' | 'percent' | 'int';
export type CellValue = string | number | null;

export interface ExportColumn {
  key: string;
  label: string;
  type: ColumnType;
  /** Excel column width (characters). */
  width: number;
  /** Relative width in the PDF; columns without one are left out of the PDF. */
  pdf?: number;
}

export interface ExportTable {
  key: ExportDatasetKey;
  title: string;
  /** File name stem for CSV. */
  file: string;
  columns: ExportColumn[];
  rows: Record<string, CellValue>[];
  /** Money column summed in the summary / PDF totals. */
  sumColumn?: string;
  /** The column naming each row's currency: the totals are per currency then (never added across currencies). */
  currencyColumn?: string;
  /** Explanation shown under the table (PDF) and in the summary. */
  note?: string;
}

export interface SummaryLine {
  label: string;
  value: string | number;
  type: 'money' | 'int' | 'text';
  emphasis?: boolean;
  note?: string;
  /** A money line in another currency than the account's. */
  currency?: string;
}

export interface ExportBundle {
  owner: { name: string; email: string };
  generatedAt: string;
  today: IsoDate;
  range: ExportRange;
  /** `currency` set: a section of that currency's own figures (beside the account currency's). */
  summary: { title: string; lines: SummaryLine[]; currency?: string }[];
  tables: ExportTable[];
  /** The account's currency, and the other currencies its wallets use (their amounts carry a currency column). */
  currency: { account: string; others: string[] };
}

/** Decimals kept for an exact amount (a repeating return like 8.333… is cut here, as on screen). */
const EXACT_AMOUNT_DECIMALS = 8;

/** "1234567.5" → "1,234,567.50"; an exact amount keeps its extra decimals ("159.375"). String arithmetic only. */
export function formatMoney(v: string): string {
  const neg = v.startsWith('-');
  const [int = '0', frac = ''] = (neg ? v.slice(1) : v).split('.');
  return `${neg ? '-' : ''}${int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.padEnd(2, '0')}`;
}

/** A table's total, per currency when it has a currency column (currency null: a table in one currency). */
export function tableTotals(t: Pick<ExportTable, 'rows' | 'sumColumn' | 'currencyColumn'>): { currency: string | null; total: string }[] {
  if (!t.sumColumn) return [];
  if (!t.currencyColumn) return [{ currency: null, total: Money.sum(t.rows.map((x) => String(x[t.sumColumn!] ?? '0'))).toString() }];
  const totals = new Map<string, Money>();
  for (const x of t.rows) {
    const c = String(x[t.currencyColumn] ?? '');
    totals.set(c, (totals.get(c) ?? Money.zero()).plus(String(x[t.sumColumn] ?? '0')));
  }
  return [...totals].map(([currency, total]) => ({ currency, total: total.toString() }));
}

// ---------------------------------------------------------------- column helpers

const WIDTH: Record<ColumnType, number> = { text: 22, date: 13, money: 15, grams: 12, percent: 11, int: 10 };

function typeOf(kind: string): ColumnType {
  switch (kind) {
    case 'date':
      return 'date';
    case 'money':
    case 'signedMoney':
      return 'money';
    case 'grams':
      return 'grams';
    case 'rate':
      return 'percent';
    case 'karat':
    case 'years':
      return 'int';
    default:
      return 'text';
  }
}

/** Columns about other currencies: exported only by an account that uses more than one. */
const CURRENCY_FIELDS = new Set(['currency', 'exchangeRate', 'toAmount']);

/** The import columns of a dataset (same headers as the template), with PDF widths. */
function importColumns(dataset: ImportDatasetKey, pdf: Record<string, number> = {}, currencies = false): ExportColumn[] {
  return DATASETS[dataset].fields.filter((f) => currencies || !CURRENCY_FIELDS.has(f.key)).map((f) => {
    const type = typeOf(f.kind);
    return { key: f.key, label: f.label, type, width: f.key === 'description' || f.key === 'notes' ? 30 : WIDTH[type], pdf: pdf[f.key] };
  });
}

const col = (key: string, label: string, type: ColumnType, pdf?: number, width?: number): ExportColumn => ({ key, label, type, width: width ?? WIDTH[type], pdf });

// ---------------------------------------------------------------- loading

interface RangeParams {
  from: IsoDate | null;
  to: IsoDate | null;
}
const inRange = (d: IsoDate, r: RangeParams) => (!r.from || d >= r.from) && (!r.to || d <= r.to);

async function incomeRows(q: Queryable, r: RangeParams) {
  const { rows } = await q.query<{ date: string; amount: string; source: string; wallet: string; currency: string; description: string | null; notes: string | null; instrument: string | null }>(
    `SELECT i.date, i.amount, s.name AS source, w.name AS wallet, btrim(w.currency) AS currency, i.description, i.notes, pi.name AS instrument
       FROM income_transactions i JOIN income_sources s ON s.id = i.income_source_id JOIN wallets w ON w.id = i.wallet_id
       LEFT JOIN payment_instruments pi ON pi.id = i.instrument_id
      WHERE ($1::date IS NULL OR i.date >= $1) AND ($2::date IS NULL OR i.date <= $2)
      ORDER BY i.date, i.id`,
    [r.from, r.to],
  );
  return rows;
}

async function expenseRows(q: Queryable, r: RangeParams) {
  const sub = await hasSubcategories(q);
  const { rows } = await q.query<{ id: number; date: string; amount: string; category: string; subcategory: string | null; wallet: string; currency: string; description: string | null; notes: string | null; instrument: string | null }>(
    `SELECT e.id, e.date, e.amount, c.name AS category, ${sub ? 'sc.name' : 'NULL::text'} AS subcategory, w.name AS wallet, btrim(w.currency) AS currency, e.description, e.notes, pi.name AS instrument
       FROM expense_transactions e JOIN expense_categories c ON c.id = e.category_id JOIN wallets w ON w.id = e.wallet_id
       ${sub ? 'LEFT JOIN expense_subcategories sc ON sc.id = e.subcategory_id' : ''}
       LEFT JOIN payment_instruments pi ON pi.id = e.instrument_id
      WHERE ($1::date IS NULL OR e.date >= $1) AND ($2::date IS NULL OR e.date <= $2)
      ORDER BY e.date, e.id`,
    [r.from, r.to],
  );
  return rows;
}

/** What was refunded of each expense (P1·S10): only for an account with refunds (none before 0133). */
async function refundedByExpense(q: Queryable): Promise<Map<number, string> | null> {
  if (!(await hasRefunds(q))) return null;
  const { rows } = await q.query<{ id: number; total: string }>('SELECT expense_id AS id, sum(amount)::numeric(20,2)::text AS total FROM expense_refunds GROUP BY expense_id');
  return rows.length ? new Map(rows.map((r) => [r.id, r.total])) : null;
}

/** Whether the account has any payment instrument (archived ones included): its exports name them then. */
async function hasInstruments(q: Queryable): Promise<boolean> {
  const { rows } = await q.query<{ any: boolean }>('SELECT EXISTS (SELECT 1 FROM payment_instruments) AS any');
  return rows[0]!.any;
}

async function settlementRows(q: Queryable, kind: 'loan' | 'debt', r: RangeParams) {
  const [table, repayments, fk, person] = kind === 'loan' ? ['loans', 'loan_repayments', 'loan_id', 'borrower_name'] : ['debts', 'debt_repayments', 'debt_id', 'lender_name'];
  const { rows } = await q.query<{ date: string; person: string; wallet: string; principal: string; repaid: string; due_date: string | null; status: 'open' | 'settled'; notes: string | null }>(
    `SELECT t.date, t.${person} AS person, w.name AS wallet, t.principal, coalesce(sum(p.amount), 0)::numeric(14,2) AS repaid, t.due_date, t.status, t.notes
       FROM ${table} t JOIN wallets w ON w.id = t.wallet_id LEFT JOIN ${repayments} p ON p.${fk} = t.id
      WHERE ($1::date IS NULL OR t.date >= $1) AND ($2::date IS NULL OR t.date <= $2)
      GROUP BY t.id, w.name ORDER BY t.date, t.id`,
    [r.from, r.to],
  );
  return rows;
}

export interface BuildOptions {
  datasets: readonly ExportDatasetKey[];
  range: ExportRange;
  owner: { name: string; email: string };
  /** Include the financial-position summary (Excel / PDF). */
  summary: boolean;
  now?: Date;
  /** Values stock holdings the same way as the stock page and the dashboard. */
  market?: MarketData;
}

export async function buildExport(q: Queryable, o: BuildOptions): Promise<ExportBundle> {
  const want = new Set(o.datasets);
  const r = { from: o.range.from, to: o.range.to };
  const todayDate = today(o.now);
  const needIncome = want.has('income') || want.has('transactions') || o.summary;
  const needExpenses = want.has('expenses') || want.has('transactions') || o.summary;

  const [inc, exp, inUse, withInstruments, refunded] = await Promise.all([
    needIncome ? incomeRows(q, r) : [],
    needExpenses ? expenseRows(q, r) : [],
    currenciesInUse(q),
    hasInstruments(q),
    refundedByExpense(q),
  ]);
  // An account in one currency gets the files exactly as before; with several, every amount carries its currency.
  const account = inUse[0]!;
  const multi = inUse.length > 1;
  const currencyOf = multi ? (currency: string) => ({ currency }) : () => ({});
  const perCurrency = multi ? { currencyColumn: 'currency' } : {};
  // The payment instrument each record was made with (P1·S5): only for an account that has instruments (every other
  // account's files are exactly as before). Informational: an import reads the wallet column, never this one.
  const instrumentOf = withInstruments ? (instrument: string | null) => ({ instrument }) : () => ({});
  const instrumentColumns = withInstruments ? [col('instrument', 'وسيلة الدفع', 'text', 1, 18)] : [];
  const tables: ExportTable[] = [];

  if (want.has('transactions')) {
    const merged = [
      ...inc.map((x) => ({ date: x.date, description: x.description, amount: x.amount, type: 'دخل', category: x.source, wallet: x.wallet, ...currencyOf(x.currency), notes: x.notes, ...instrumentOf(x.instrument) })),
      ...exp.map((x) => ({ date: x.date, description: x.description, amount: x.amount, type: 'مصروف', category: x.category, wallet: x.wallet, ...currencyOf(x.currency), notes: x.notes, ...instrumentOf(x.instrument) })),
    ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    tables.push({
      key: 'transactions',
      title: 'المعاملات',
      file: 'transactions',
      columns: [...importColumns('transactions', { date: 1, description: 2.2, amount: 1.2, type: 0.8, category: 1.2, wallet: 1.1, currency: 0.6 }, multi), ...instrumentColumns],
      rows: merged,
    });
  }
  if (want.has('income')) {
    tables.push({
      key: 'income',
      title: 'الدخل',
      file: 'income',
      columns: [...importColumns('income', { date: 1, amount: 1.2, source: 1.3, wallet: 1.1, currency: 0.6, description: 2.2 }, multi), ...instrumentColumns],
      rows: inc.map((x) => ({ date: x.date, amount: x.amount, source: x.source, wallet: x.wallet, ...currencyOf(x.currency), description: x.description, notes: x.notes, ...instrumentOf(x.instrument) })),
      sumColumn: 'amount',
      ...perCurrency,
    });
  }
  if (want.has('expenses')) {
    tables.push({
      key: 'expenses',
      title: 'المصروفات',
      file: 'expenses',
      // What was refunded of each expense: only for an account with refunds (every other account's file is as before).
      // The subcategory: only for an account that used one (every other account's file is as before).
      columns: [
        ...importColumns('expenses', { date: 1, amount: 1.2, category: 1.3, wallet: 1.1, currency: 0.6, description: 2.2 }, multi),
        ...(exp.some((x) => x.subcategory) ? [col('subcategory', 'التصنيف الفرعي', 'text', 1.1, 16)] : []),
        ...instrumentColumns,
        ...(refunded ? [col('refunded', 'المسترد', 'money', 1.2, 14)] : []),
      ],
      rows: exp.map((x) => ({ date: x.date, amount: x.amount, category: x.category, subcategory: x.subcategory, wallet: x.wallet, ...currencyOf(x.currency), description: x.description, notes: x.notes, ...instrumentOf(x.instrument), ...(refunded ? { refunded: refunded.get(x.id) ?? null } : {}) })),
      sumColumn: 'amount',
      ...perCurrency,
    });
  }
  if (want.has('transfers')) {
    const { rows } = await q.query<{
      date: string;
      amount: string;
      from: string;
      to: string;
      currency: string;
      exchangeRate: string | null;
      toAmount: string | null;
      notes: string | null;
      feeAmount: string;
      feePayer: string | null;
      fromInstrument: string | null;
      toInstrument: string | null;
    }>(
      `SELECT t.date, t.amount, f.name AS "from", d.name AS "to", btrim(f.currency) AS currency,
              t.exchange_rate::text AS "exchangeRate", t.to_amount AS "toAmount", t.notes, t.fee_amount AS "feeAmount",
              CASE t.fee_payer WHEN 'source' THEN f.name WHEN 'destination' THEN d.name END AS "feePayer",
              fpi.name AS "fromInstrument", tpi.name AS "toInstrument"
         FROM wallet_transfers t JOIN wallets f ON f.id = t.from_wallet_id JOIN wallets d ON d.id = t.to_wallet_id
         LEFT JOIN payment_instruments fpi ON fpi.id = t.from_instrument_id
         LEFT JOIN payment_instruments tpi ON tpi.id = t.to_instrument_id
        WHERE ($1::date IS NULL OR t.date >= $1) AND ($2::date IS NULL OR t.date <= $2) ORDER BY t.date, t.id`,
      [r.from, r.to],
    );
    tables.push({
      key: 'transfers',
      title: 'التحويلات',
      file: 'transfers',
      // Fee columns are informational: an imported transfer is history and is never charged a fee.
      // With several currencies: the amount is in the source's currency, the received amount in the destination's.
      columns: [
        ...importColumns('transfers', { date: 1, amount: 1.2, from: 1.4, to: 1.4, exchangeRate: 0.8, toAmount: 1.1, notes: 2 }, multi),
        ...(multi ? [col('currency', 'عملة المبلغ', 'text', 0.6, 10)] : []),
        col('feeAmount', 'رسوم التحويل', 'money', 0.9),
        col('feePayer', 'دفعت الرسوم', 'text', 1.2, 16),
        ...(withInstruments ? [col('fromInstrument', 'وسيلة الدفع (من)', 'text', 1, 18), col('toInstrument', 'وسيلة الدفع (إلى)', 'text', 1, 18)] : []),
      ],
      rows: rows.map(({ currency, exchangeRate, toAmount, fromInstrument, toInstrument, ...t }) => ({
        ...t,
        ...(multi ? { currency, exchangeRate: exchangeRate === null ? null : normalizeRate(exchangeRate), toAmount } : {}),
        ...(withInstruments ? { fromInstrument, toInstrument } : {}),
      })),
      sumColumn: 'amount',
      ...perCurrency,
    });
  }

  const goldOverview = want.has('gold') || o.summary ? await gold.getOverview(q, 'gold') : null;
  // Silver: its own overview (own prices), exported with gold but in its own table, never in gold's figures.
  const silverOverview = want.has('gold') || o.summary ? await gold.getOverview(q, 'silver') : null;
  if (want.has('gold') && goldOverview) {
    tables.push({
      key: 'gold',
      title: 'الذهب',
      file: 'gold',
      columns: [
        ...importColumns('gold', { date: 1.1, karat: 0.6, weightGrams: 0.9, purchasePrice: 1.2, description: 1.6 }),
        col('saleValue', 'القيمة الحالية', 'money', 1.2),
        col('profit', 'الربح', 'money', 1.1),
      ],
      rows: goldOverview.transactions
        .filter((g) => g.type === 'buy' && inRange(g.date, r))
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id))
        .map((g) => ({
          date: g.date,
          karat: g.karat,
          weightGrams: g.weightGrams,
          purchasePrice: g.purchasePrice,
          goldPricePerGram: g.goldPricePerGram,
          wallet: g.walletName,
          description: g.description,
          notes: g.notes,
          saleValue: g.saleValue,
          profit: g.profit,
        })),
      sumColumn: 'purchasePrice',
      note: 'القيمة الحالية من حاسبة الذهب (سعر البيع لنفس الوزن، عيار 24) أو قائمة أسعار الأوزان؛ القطع التي لا يوجد سعر لوزنها تظهر بدون قيمة هنا وتُحسب بسعر شرائها في المركز المالي. القيمة والربح للجزء الذي لم يُبع من كل قطعة.',
    });
    // Sales: realized results, apart from the purchases above (which are also the import format).
    const sales = goldOverview.sales.filter((g) => inRange(g.date, r));
    if (sales.length) {
      tables.push({
        key: 'gold',
        title: 'مبيعات الذهب',
        file: 'gold-sales',
        columns: [
          col('date', 'التاريخ', 'text', 1.1, 12),
          col('karat', 'العيار', 'int', 0.6),
          col('weightGrams', 'الوزن (جم)', 'text', 0.9, 12),
          col('grossProceeds', 'إجمالي البيع', 'money', 1.1),
          col('saleFees', 'الخصومات', 'money', 0.9),
          col('netProceeds', 'صافي المتحصل', 'money', 1.1),
          col('costOfSold', 'تكلفة الذهب المباع', 'money', 1.1),
          col('realizedProfit', 'الربح المحقق', 'money', 1.1),
          col('wallet', 'المحفظة', 'text', 1.2, 16),
          col('description', 'الوصف', 'text', 1.4, 30),
        ],
        rows: [...sales]
          .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id))
          .map((g) => ({
            date: g.date,
            karat: g.karat,
            weightGrams: g.weightGrams,
            grossProceeds: g.grossProceeds,
            saleFees: g.saleFees,
            netProceeds: g.netProceeds,
            costOfSold: g.costOfSold,
            realizedProfit: g.realizedProfit,
            wallet: g.walletName,
            description: g.description,
          })),
        sumColumn: 'netProceeds',
        note: 'تكلفة الذهب المباع = تكلفة القطعة × الوزن المباع ÷ وزنها · الربح المحقق = صافي المتحصل − تكلفة الذهب المباع. البيع المسجل بدون قطعة معروفة يظهر بدون تكلفة أو ربح.',
      });
    }
  }
  if (want.has('gold') && silverOverview && (silverOverview.transactions.length || silverOverview.sales.length)) {
    const rows = [
      ...silverOverview.transactions.filter((g) => inRange(g.date, r)).map((g) => ({ kind: 'شراء', ...g, amount: g.purchasePrice, wallet: g.walletName })),
      ...silverOverview.sales.filter((g) => inRange(g.date, r)).map((g) => ({ kind: 'بيع', ...g, amount: g.netProceeds, wallet: g.walletName, saleValue: null, profit: g.realizedProfit })),
    ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
    tables.push({
      key: 'gold',
      title: 'الفضة',
      file: 'silver',
      columns: [
        col('date', 'التاريخ', 'text', 1.1, 12),
        col('kind', 'النوع', 'text', 0.7, 8),
        col('karat', 'العيار (من 1000)', 'int', 0.8),
        col('weightGrams', 'الوزن (جم)', 'text', 0.9, 12),
        col('amount', 'المبلغ', 'money', 1.2),
        col('saleValue', 'القيمة الحالية', 'money', 1.2),
        col('profit', 'الربح', 'money', 1.1),
        col('wallet', 'المحفظة', 'text', 1.2, 16),
        col('description', 'الوصف', 'text', 1.4, 30),
      ],
      rows: rows.map((g) => ({ date: g.date, kind: g.kind, karat: g.karat, weightGrams: g.weightGrams, amount: g.amount, saleValue: g.saleValue, profit: g.profit, wallet: g.wallet, description: g.description })),
      note: 'الفضة منفصلة عن الذهب: القيمة الحالية = الوزن المتبقي × آخر سعر بيع مسجل لنفس العيار (يدوي)؛ القطعة بلا سعر لعيارها تظهر بدون قيمة وتُحسب بسعر شرائها في المركز المالي. المبلغ: المدفوع للشراء، وصافي المتحصل للبيع. للعرض فقط — لا يُستورد هذا الجدول.',
    });
  }

  const certOverview = want.has('certificates') || o.summary ? await certificates.getOverview(q, todayDate) : null;
  if (want.has('certificates') && certOverview) {
    tables.push({
      key: 'certificates',
      title: 'الشهادات البنكية',
      file: 'certificates',
      columns: [
        ...importColumns('certificates', { certificateNumber: 1.1, bankName: 1.3, principal: 1.2, annualRatePercent: 0.8, maturityDate: 1.1 }),
        col('rateType', 'نوع العائد', 'text', 1, 22),
        col('currentRatePercent', 'العائد الحالي %', 'percent', 0.8),
        col('issueDate', 'تاريخ الإصدار', 'date'),
        col('status', 'الحالة', 'text', 0.9, 14),
        col('daysRemaining', 'الأيام المتبقية', 'int'),
        col('periodicReturn', 'العائد في كل صرفة', 'money', 1.1),
        col('receivedTotal', 'العوائد المستلمة', 'money'),
        col('redeemedDate', 'تاريخ الاسترداد', 'date'),
      ],
      rows: certOverview.certificates
        .filter((c) => inRange(c.issueDate, r))
        .sort((a, b) => (a.issueDate < b.issueDate ? -1 : a.issueDate > b.issueDate ? 1 : a.id - b.id))
        .map((c) => ({
          certificateNumber: c.certificateNumber,
          bankName: c.bankName,
          principal: c.principal,
          annualRatePercent: c.annualRatePercent,
          maturityDate: c.maturityDate,
          durationYears: c.durationYears,
          payoutFrequency: PAYOUT_FREQUENCY_LABELS[c.payoutFrequency],
          rateType: CERTIFICATE_RATE_TYPE_LABELS[c.rateType],
          currentRatePercent: c.currentRatePercent,
          wallet: c.walletName,
          notes: c.notes,
          issueDate: c.issueDate,
          status: c.redeemedDate ? 'تم الاسترداد' : CERTIFICATE_STATUS_LABELS[c.status],
          daysRemaining: c.daysRemaining,
          // Exact, as the certificates page shows it (up to 8 decimals): "159.375" is not a 2-decimal Money value.
          periodicReturn: exactAmountString(new FinanceDecimal(c.periodicReturn).toDecimalPlaces(EXACT_AMOUNT_DECIMALS)),
          receivedTotal: c.receivedTotal,
          redeemedDate: c.redeemedDate,
        })),
      sumColumn: 'principal',
    });
  }

  for (const kind of ['loan', 'debt'] as const) {
    const key = kind === 'loan' ? 'loans' : 'debts';
    if (!want.has(key)) continue;
    const rows = await settlementRows(q, kind, r);
    const labels = kind === 'loan' ? LOAN_STATUS_LABELS : DEBT_STATUS_LABELS;
    tables.push({
      key,
      title: kind === 'loan' ? 'السلف (أموال لك)' : 'الديون (أموال عليك)',
      file: key,
      columns: [
        col('date', 'التاريخ', 'date', 1),
        col('person', kind === 'loan' ? 'المقترض' : 'المُقرض', 'text', 1.5),
        col('wallet', 'المحفظة', 'text', 1.1),
        col('principal', 'المبلغ', 'money', 1.1),
        col('repaid', kind === 'loan' ? 'المسترد' : 'المسدد', 'money', 1.1),
        col('remaining', 'المتبقي', 'money', 1.1),
        col('dueDate', 'تاريخ الاستحقاق', 'date', 1),
        col('status', 'الحالة', 'text', 0.9, 12),
        col('notes', 'ملاحظات', 'text', undefined, 30),
      ],
      rows: rows.map((x) => ({
        date: x.date,
        person: x.person,
        wallet: x.wallet,
        principal: x.principal,
        repaid: x.repaid,
        remaining: Money.of(x.principal).minus(x.repaid).toString(),
        dueDate: x.due_date,
        status: labels[x.status],
        notes: x.notes,
      })),
      sumColumn: 'principal',
    });
  }

  const walletList = want.has('accounts') || o.summary ? await listWalletsWithBalances(q, { status: 'all' }) : [];
  if (want.has('accounts')) {
    tables.push({
      key: 'accounts',
      title: 'المحافظ والحسابات',
      file: 'accounts',
      columns: [
        ...importColumns('accounts', { name: 1.6, type: 1.2, currency: 0.6, openingBalance: 1.2, date: 1.1 }, multi),
        col('status', 'الحالة', 'text', 0.8, 10),
        col('balance', 'الرصيد الحالي', 'money', 1.3),
      ],
      rows: walletList.map((w) => ({
        name: w.name,
        type: WALLET_TYPE_LABELS[w.type],
        ...currencyOf(w.currency),
        openingBalance: w.openingBalance,
        date: w.openingDate,
        notes: w.notes,
        status: MASTER_STATUS_LABELS[w.status],
        balance: w.balance.balance,
      })),
      note: 'الرصيد الحالي حتى اليوم ولا يتأثر بالفترة المختارة.',
    });
  }
  if (want.has('categories')) {
    const rows = await ref.listCategories(q, 'all');
    tables.push({
      key: 'categories',
      title: 'تصنيفات المصروفات',
      file: 'categories',
      columns: [...importColumns('categories', { name: 2, kind: 1.2, monthlyBudget: 1.3 }), col('status', 'الحالة', 'text', 0.9, 10)],
      rows: rows.map((c) => ({ name: c.name, kind: CATEGORY_KIND_LABELS[c.kind], monthlyBudget: c.monthlyBudget, status: MASTER_STATUS_LABELS[c.status] })),
    });
  }
  if (want.has('income_sources')) {
    const rows = await ref.listIncomeSources(q, 'all');
    tables.push({
      key: 'income_sources',
      title: 'مصادر الدخل',
      file: 'income-sources',
      columns: [...importColumns('income_sources', { name: 2, type: 1.2, expectedMonthlyAmount: 1.3 }), col('status', 'الحالة', 'text', 0.9, 10)],
      rows: rows.map((s) => ({ name: s.name, type: INCOME_SOURCE_TYPE_LABELS[s.type], expectedMonthlyAmount: s.expectedMonthlyAmount, notes: s.notes, status: MASTER_STATUS_LABELS[s.status] })),
    });
  }
  if (want.has('assets')) {
    const { assets: list } = await assetsService.overview(q, todayDate);
    tables.push({
      key: 'assets',
      title: 'الأصول والممتلكات',
      file: 'assets',
      columns: [
        col('name', 'الاسم', 'text', 1.6, 24),
        col('category', 'الفئة', 'text', 1.1, 16),
        col('subtype', 'النوع', 'text', 1, 16),
        col('purchaseDate', 'تاريخ الشراء', 'date', 0.9),
        col('purchasePrice', 'سعر الشراء', 'money', 1),
        col('currentValue', 'القيمة التقديرية الحالية', 'money', 1.1),
        col('ownershipPercent', 'نسبة الملكية %', 'percent', 0.7),
        col('attributableValue', 'حصتك من القيمة', 'money', 1.1),
        col('status', 'الحالة', 'text', 0.8, 10),
        col('soldOn', 'تاريخ البيع', 'date', 0.9),
        col('salePrice', 'سعر البيع', 'money', 1),
        col('inNetWorth', 'ضمن صافي الثروة', 'text', 0.8, 10),
        col('notes', 'ملاحظات', 'text', 1.4, 30),
      ],
      rows: list.map((a) => ({
        name: a.name,
        category: assetCategoryLabel(a.category),
        subtype: assetSubtypeLabel(a.category, a.subtype),
        purchaseDate: a.purchaseDate,
        purchasePrice: a.purchasePrice,
        currentValue: a.currentValue,
        ownershipPercent: a.ownershipPercent,
        attributableValue: a.attributableValue,
        status: ASSET_STATUS_LABELS[a.status],
        soldOn: a.soldOn,
        salePrice: a.salePrice,
        inNetWorth: a.status === 'owned' && a.includeInNetWorth ? 'نعم' : 'لا',
        notes: a.notes,
      })),
    });
  }

  // ---------------------------------------------------------- summary
  const summary: ExportBundle['summary'] = [];
  if (o.summary) {
    // The account currency's figures (the features kept in one currency — gold, certificates, loans… — are in it);
    // every other currency is listed apart, never added or converted.
    const totalIncome = Money.sum(inc.filter((x) => x.currency === account).map((x) => x.amount));
    const totalExpenses = Money.sum(exp.filter((x) => x.currency === account).map((x) => x.amount));
    const period = periodOf(todayDate);
    const [loans, debts] = await Promise.all([settlementOverview(q, 'loan', period), settlementOverview(q, 'debt', period)]);
    // Wallets are assets; a credit card's negative balance is owed (a liability), never negative cash.
    const position = walletPosition(walletList.filter((w) => w.status !== 'archived' && w.currency === account).map((w) => ({ isCreditCard: w.isCreditCard, balance: w.balance.balance })));
    const walletTotal = Money.of(position.walletBalance);
    const cardDebt = Money.of(position.cardDebt);
    const cardCredit = Money.of(position.cardCredit);
    // Gold's one current value (priced pieces at their sale value, unpriced ones at cost), as on every screen.
    const goldValue = Money.of(goldOverview?.summary.estimatedCurrentValue ?? '0');
    const silverValue = Money.of(silverOverview?.summary.estimatedCurrentValue ?? '0');
    const certPrincipal = Money.of(certOverview?.summary.heldPrincipal ?? '0');
    const receivables = Money.of(loans.outstanding);
    // The stock market as the dashboard counts it: portfolios once (their cash came out of the wallets) + clouds' actual balance.
    const stocks = await stockInvestments(q, o.market ?? NO_MARKET_DATA, todayDate);
    const stocksValue = Money.of(stocks.value);
    const cloudsValue = Money.of(stocks.clouds.value);
    // Assets & properties as the dashboard counts them: owned, not left out, the user's share of the latest estimate.
    const ownedAssets = await assetsService.summary(q, todayDate);
    const assetsValue = Money.of(ownedAssets.attributableValue);
    const assets = walletTotal.plus(cardCredit).plus(goldValue).plus(silverValue).plus(certPrincipal).plus(stocksValue).plus(cloudsValue).plus(assetsValue).plus(receivables);
    const liabilities = Money.of(debts.outstanding).plus(cardDebt);
    const unvalued = goldOverview?.summary.unvaluedCount ?? 0;
    summary.push({
      title: `الدخل والمصروفات — ${o.range.label}`,
      lines: [
        { label: 'إجمالي الدخل', value: totalIncome.toString(), type: 'money' },
        { label: 'إجمالي المصروفات', value: totalExpenses.toString(), type: 'money' },
        { label: 'صافي التدفق (الدخل − المصروفات)', value: totalIncome.minus(totalExpenses).toString(), type: 'money', emphasis: true },
        { label: 'عدد عمليات الدخل', value: inc.length, type: 'int' },
        { label: 'عدد المصروفات', value: exp.length, type: 'int' },
      ],
    });
    summary.push({
      title: `المركز المالي حتى ${todayDate}`,
      lines: [
        { label: 'أرصدة المحافظ والحسابات', value: walletTotal.toString(), type: 'money', note: 'بدون البطاقات الائتمانية' },
        ...(cardCredit.isPositive() ? [{ label: 'رصيد دائن على البطاقات (مستحق لك)', value: cardCredit.toString(), type: 'money' as const }] : []),
        {
          label: 'الذهب (القيمة الحالية)',
          value: goldValue.toString(),
          type: 'money',
          note: unvalued > 0 ? `${unvalued} قطعة بدون سعر لوزنها محسوبة بسعر شرائها` : undefined,
        },
        ...(silverOverview?.transactions.length
          ? [
              {
                label: 'الفضة (القيمة الحالية)',
                value: silverValue.toString(),
                type: 'money' as const,
                note: silverOverview.summary.unvaluedCount > 0 ? `${silverOverview.summary.unvaluedCount} قطعة بدون سعر لعيارها محسوبة بسعر شرائها` : undefined,
              },
            ]
          : []),
        { label: 'الشهادات البنكية (الأصل القائم)', value: certPrincipal.toString(), type: 'money' },
        {
          label: 'محافظ البورصة (القيمة الحالية)',
          value: stocksValue.toString(),
          type: 'money',
          note:
            stocks.unpricedHoldings || stocks.unvaluedPortfolios
              ? `${stocks.unpricedHoldings} سهم بلا سعر محسوب بالتكلفة${stocks.unvaluedPortfolios ? ` · ${stocks.unvaluedPortfolios} محفظة بلا تقييم غير محسوبة` : ''}`
              : stocks.latestPriceDate
                ? `بآخر سعر مسجل ${stocks.latestPriceDate}`
                : undefined,
        },
        { label: 'سحابات الادخار (الرصيد الفعلي)', value: cloudsValue.toString(), type: 'money' },
        ...(ownedAssets.count || ownedAssets.excludedCount
          ? [
              {
                label: 'الأصول والممتلكات (حصتك من القيمة التقديرية)',
                value: assetsValue.toString(),
                type: 'money' as const,
                note: ownedAssets.excludedCount ? `${ownedAssets.excludedCount} أصل مستبعد من صافي الثروة غير محسوب` : undefined,
              },
            ]
          : []),
        { label: 'سلف مستحقة لك', value: receivables.toString(), type: 'money' },
        { label: 'إجمالي الأصول', value: assets.toString(), type: 'money', emphasis: true },
        { label: 'الديون المستحقة عليك', value: debts.outstanding, type: 'money' },
        { label: 'مديونية البطاقات الائتمانية', value: cardDebt.toString(), type: 'money' },
        { label: 'إجمالي الالتزامات', value: liabilities.toString(), type: 'money', emphasis: true },
        { label: 'صافي الثروة', value: assets.minus(liabilities).toString(), type: 'money', emphasis: true },
      ],
    });
    for (const currency of inUse.slice(1)) {
      const own = <T extends { currency: string; amount: string }>(list: T[]) => Money.sum(list.filter((x) => x.currency === currency).map((x) => x.amount));
      const pos = walletPosition(walletList.filter((w) => w.status !== 'archived' && w.currency === currency).map((w) => ({ isCreditCard: w.isCreditCard, balance: w.balance.balance })));
      const balance = Money.of(pos.walletBalance);
      summary.push({
        title: `بعملة ${currency} — ${o.range.label}`,
        currency,
        lines: [
          { label: `إجمالي الدخل (${currency})`, value: own(inc).toString(), type: 'money', currency, note: 'لا يُجمع مع عملة الحساب' },
          { label: `إجمالي المصروفات (${currency})`, value: own(exp).toString(), type: 'money', currency },
          { label: `أرصدة المحافظ والحسابات (${currency})`, value: balance.toString(), type: 'money', currency, emphasis: true, note: 'بدون البطاقات الائتمانية' },
          ...(Money.of(pos.cardDebt).isPositive() ? [{ label: `مديونية البطاقات الائتمانية (${currency})`, value: pos.cardDebt, type: 'money' as const, currency }] : []),
        ],
      });
    }
    summary.push({
      title: 'محتويات الملف',
      lines: tables.map((t) => ({
        label: t.title,
        value: t.sumColumn ? `${t.rows.length} سجل — الإجمالي ${tableTotals(t).map((x) => (x.currency ? `${formatMoney(x.total)} ${x.currency}` : formatMoney(x.total))).join(' · ')}` : `${t.rows.length} سجل`,
        type: 'text' as const,
      })),
    });
  }

  const now = o.now ?? new Date();
  return {
    owner: o.owner,
    generatedAt: `${todayDate} ${new Intl.DateTimeFormat('en-GB', { timeZone: appTimeZone(), hour: '2-digit', minute: '2-digit', hour12: false }).format(now)}`,
    today: todayDate,
    range: o.range,
    summary,
    tables,
    currency: { account, others: inUse.slice(1) },
  };
}
