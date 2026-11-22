/**
 * File writers: Excel workbooks (ExcelJS), CSV (UTF-8 with BOM, so Excel
 * shows Arabic correctly) and ZIP. Libraries are loaded on first use so
 * they don't slow down the API's start-up.
 *
 * Excel layout: right-to-left sheets, bold header row on the brand colour,
 * frozen header, auto-filter, real numbers with currency/number formats and
 * real dates — so values can be summed and filtered, and the sheets can be
 * imported back unchanged.
 */
import { DATASETS, type ImportDatasetKey, NUMERIC_FIELD_KINDS, currencyInfo, currencySymbol, templateExampleRow, toCsv } from '@pfm/shared';
import type * as ExcelJSTypes from 'exceljs';
import type { DataValidation, Workbook, Worksheet } from 'exceljs';
import type { CellValue, ExportBundle, ExportColumn, ExportTable } from './export-data';

const BRAND = 'FF0A8168';
const BRAND_LIGHT = 'FFECFDF7';
const ZEBRA = 'FFF8FAFC';
const BORDER = 'FFE2E8F0';
/** Two decimals; up to eight when the value has them (a certificate's exact return, e.g. 159.375), as on screen. */
/**
 * Money cells: the account's currency symbol (exports run in the account's
 * request), or `currency`'s. A sheet of several currencies has plain numbers
 * beside its currency column (no symbol could be right for every row).
 */
const moneyFmt = (currency?: string) => {
  const sym = currencySymbol(currency ? { currency } : {}).replace(/"/g, '');
  return `#,##0.00###### "${sym}";-#,##0.00###### "${sym}"`;
};
const PLAIN_MONEY = '#,##0.00######;-#,##0.00######';

type ExcelJSModule = typeof ExcelJSTypes;

async function excel(): Promise<ExcelJSModule> {
  const mod = (await import('exceljs')) as ExcelJSModule & { default?: ExcelJSModule };
  return mod.default ?? mod;
}

/** Excel sheet names: ≤ 31 characters, no : \ / ? * [ ]. */
export function sheetName(name: string): string {
  return name.replace(/[:\\/?*[\]]/g, ' ').slice(0, 31).trim() || 'Sheet';
}

function excelValue(v: CellValue, type: ExportColumn['type']): string | number | Date | null {
  if (v === null || v === '') return null;
  switch (type) {
    case 'date': {
      const [y, m, d] = String(v).split('-').map(Number);
      return y && m && d ? new Date(Date.UTC(y, m - 1, d)) : String(v);
    }
    case 'money':
    case 'grams':
    case 'percent':
    case 'int':
      return Number(v);
    default:
      return String(v);
  }
}

const FORMATS: Partial<Record<ExportColumn['type'], string>> = {
  date: 'yyyy-mm-dd',
  grams: '0.000',
  percent: '0.00##',
  int: '0',
};

function styleHeader(ws: Worksheet, rowNumber: number, columns: number) {
  const row = ws.getRow(rowNumber);
  row.height = 24;
  for (let c = 1; c <= columns; c++) {
    const cell = row.getCell(c);
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, name: 'Arial', size: 11 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true, readingOrder: 'rtl' };
    cell.border = { bottom: { style: 'thin', color: { argb: BRAND } } };
  }
}

/** One data sheet: header + rows, typed cells, frozen header, filter. */
function addTableSheet(wb: Workbook, table: ExportTable, name = table.title) {
  const ws = wb.addWorksheet(sheetName(name), { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
  const money = table.currencyColumn ? PLAIN_MONEY : moneyFmt();
  ws.columns = table.columns.map((c) => ({ header: c.label, key: c.key, width: c.width, style: c.type === 'money' ? { numFmt: money } : FORMATS[c.type] ? { numFmt: FORMATS[c.type] } : {} }));
  for (const r of table.rows) {
    ws.addRow(Object.fromEntries(table.columns.map((c) => [c.key, excelValue(r[c.key] ?? null, c.type)])));
  }
  styleHeader(ws, 1, table.columns.length);
  ws.eachRow((row, n) => {
    if (n === 1) return;
    row.alignment = { vertical: 'middle', readingOrder: 'rtl' };
    if (n % 2 === 0) row.eachCell({ includeEmpty: true }, (cell) => (cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA } }));
  });
  if (table.rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: table.columns.length } };
  return ws;
}

export async function exportWorkbook(bundle: ExportBundle): Promise<Buffer> {
  const ExcelJS = await excel();
  const wb = new ExcelJS.Workbook();
  wb.creator = 'نظام إدارة الأموال الشخصية';
  wb.created = new Date();

  if (bundle.summary.length) {
    const ws = wb.addWorksheet('الملخص', { views: [{ rightToLeft: true, showGridLines: false }] });
    ws.columns = [{ width: 42 }, { width: 26 }, { width: 44 }];
    ws.mergeCells('A1:C1');
    const title = ws.getCell('A1');
    title.value = 'التقرير المالي';
    title.font = { bold: true, size: 18, color: { argb: BRAND }, name: 'Arial' };
    title.alignment = { horizontal: 'right', readingOrder: 'rtl' };
    ws.getRow(1).height = 30;
    const info: [string, string][] = [
      ['الاسم', bundle.owner.name],
      ['البريد الإلكتروني', bundle.owner.email],
      ['تاريخ التقرير', bundle.generatedAt],
      ['الفترة', bundle.range.label],
      [
        'العملة',
        [bundle.currency.account, ...bundle.currency.others]
          .map((c) => `${currencyInfo(c)?.names.ar ?? c} (${c})`)
          .join(' · ') + (bundle.currency.others.length ? ' — كل مبلغ بعملة محفظته، ولا تُجمع عملتان' : ''),
      ],
    ];
    let r = 3;
    for (const [k, v] of info) {
      ws.getCell(r, 1).value = k;
      ws.getCell(r, 1).font = { color: { argb: 'FF64748B' } };
      ws.getCell(r, 2).value = v;
      ws.getCell(r, 2).font = { bold: true };
      r++;
    }
    for (const section of bundle.summary) {
      r++;
      ws.mergeCells(r, 1, r, 3);
      const head = ws.getCell(r, 1);
      head.value = section.title;
      head.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 12 };
      head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND } };
      head.alignment = { readingOrder: 'rtl' };
      r++;
      for (const line of section.lines) {
        const label = ws.getCell(r, 1);
        const value = ws.getCell(r, 2);
        label.value = line.label;
        value.value = line.type === 'money' ? Number(line.value) : line.value;
        if (line.type === 'money') value.numFmt = moneyFmt(line.currency);
        if (line.emphasis) {
          for (const c of [label, value]) {
            c.font = { bold: true };
            c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_LIGHT } };
          }
        }
        if (line.note) {
          ws.getCell(r, 3).value = line.note;
          ws.getCell(r, 3).font = { italic: true, color: { argb: 'FF64748B' } };
        }
        for (const c of [label, value]) c.border = { bottom: { style: 'hair', color: { argb: BORDER } } };
        r++;
      }
    }
    r++;
    ws.getCell(r, 1).value = 'أُنشئ هذا الملف من بياناتك فقط. المبالغ بالجنيه المصري.';
    ws.getCell(r, 1).font = { italic: true, color: { argb: 'FF64748B' } };
  }
  for (const table of bundle.tables) addTableSheet(wb, table);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ---------------------------------------------------------------- CSV / ZIP

function csvValue(v: CellValue): string {
  return v === null || v === undefined ? '' : String(v);
}

export function tableCsv(table: ExportTable): string {
  return toCsv([table.columns.map((c) => c.label), ...table.rows.map((r) => table.columns.map((c) => csvValue(r[c.key] ?? null)))]);
}

export async function zipFiles(files: { name: string; content: string | Buffer }[]): Promise<Buffer> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  for (const f of files) zip.file(f.name, f.content);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

// ---------------------------------------------------------------- templates

export interface TemplateLists {
  wallets: string[];
  categories: string[];
  incomeSources: string[];
}

/** Template: empty data sheet with the exact headers, plus instructions, examples and the user's own names. */
export async function templateWorkbook(dataset: ImportDatasetKey, lists: TemplateLists): Promise<Buffer> {
  const ExcelJS = await excel();
  const def = DATASETS[dataset];
  const wb = new ExcelJS.Workbook();
  wb.creator = 'نظام إدارة الأموال الشخصية';

  const data = wb.addWorksheet(sheetName(def.label), { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
  data.columns = def.fields.map((f) => ({
    header: f.required ? `${f.label} *` : f.label,
    key: f.key,
    width: f.key === 'description' || f.key === 'notes' ? 30 : 18,
    style: f.kind === 'date' ? { numFmt: 'yyyy-mm-dd' } : {},
  }));
  styleHeader(data, 1, def.fields.length);

  // Row 2: one clear example, typed as the data should be (numbers as numbers, the date as a date), shown in grey
  // italics with a note. Left unchanged, the import recognises it and skips it (isTemplateExampleRow).
  const example = data.addRow(
    Object.fromEntries(
      def.fields.map((f, i) => {
        const v = templateExampleRow(dataset)[i]!;
        if (v === '') return [f.key, null];
        if (f.kind === 'date') return [f.key, new Date(`${v}T00:00:00Z`)];
        return [f.key, NUMERIC_FIELD_KINDS.has(f.kind) ? Number(v) : v];
      }),
    ),
  );
  example.eachCell({ includeEmpty: true }, (cell, col) => {
    if (col > def.fields.length) return;
    cell.font = { italic: true, color: { argb: 'FF64748B' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF9C3' } };
  });
  data.getCell(2, 1).note = 'مثال توضيحي: اكتب فوقه أو امسحه. لو تركته كما هو لن يُستورد.';

  // Dropdowns with the user's own wallets / categories / sources.
  const listsSheet = wb.addWorksheet('القوائم', { views: [{ rightToLeft: true }] });
  const columns: [string, string[]][] = [
    ['المحافظ', lists.wallets],
    ['تصنيفات المصروفات', lists.categories],
    ['مصادر الدخل', lists.incomeSources],
  ];
  columns.forEach(([title, values], i) => {
    listsSheet.getColumn(i + 1).width = 26;
    listsSheet.getCell(1, i + 1).value = title;
    values.forEach((v, j) => (listsSheet.getCell(j + 2, i + 1).value = v));
  });
  styleHeader(listsSheet, 1, 3);
  const listRef = (i: number, n: number) => `'القوائم'!$${String.fromCharCode(65 + i)}$2:$${String.fromCharCode(65 + i)}$${Math.max(2, n + 1)}`;
  def.fields.forEach((f, idx) => {
    let formula: string | null = null;
    if (f.kind === 'wallet') formula = listRef(0, lists.wallets.length);
    else if (f.kind === 'category') formula = listRef(1, lists.categories.length);
    else if (f.kind === 'incomeSource') formula = listRef(2, lists.incomeSources.length);
    else if (f.kind === 'txType') formula = '"دخل,مصروف"';
    else if (f.kind === 'karat') formula = '"24,22,21,18"';
    else if (f.kind === 'walletType') formula = '"نقدي,حساب بنكي,محفظة إلكترونية,بطاقة,أخرى"';
    else if (f.kind === 'payoutFrequency') formula = '"شهري,ربع سنوي,نصف سنوي,سنوي,في نهاية المدة"';
    else if (f.kind === 'categoryKind') formula = '"أساسي,نمط حياة,التزامات,أخرى"';
    if (!formula) return;
    const letter = data.getColumn(idx + 1).letter;
    // Suggestions only: a name typed by hand (e.g. a category to create) is still accepted.
    // (dataValidations exists at runtime; ExcelJS's typings only describe per-cell validation.)
    (data as unknown as { dataValidations: { add(range: string, v: DataValidation): void } }).dataValidations.add(`${letter}2:${letter}2000`, {
      type: 'list',
      allowBlank: true,
      formulae: [formula],
      showErrorMessage: false,
    });
  });

  const help = wb.addWorksheet('تعليمات', { views: [{ rightToLeft: true, showGridLines: false }] });
  help.columns = [{ width: 26 }, { width: 10 }, { width: 70 }, { width: 22 }];
  help.addRow([`قالب استيراد: ${def.label}`]).font = { bold: true, size: 14, color: { argb: BRAND } };
  help.addRow([def.description]);
  help.addRow(['الصف الثاني في الورقة الأولى مثال توضيحي لشكل البيانات: اكتب فوقه أو امسحه، ولو تركته كما هو لن يُستورد.']);
  help.addRow(['اكتب بياناتك في الورقة الأولى تحت أسماء الأعمدة، ولا تغيّر أسماء الأعمدة. الأعمدة المعلّمة بـ * مطلوبة.']);
  help.addRow(['سترى معاينة كاملة قبل حفظ أي شيء، ويمكنك التراجع عن الاستيراد لاحقاً.']);
  help.addRow([]);
  const head = help.addRow(['العمود', 'مطلوب', 'ماذا تكتب', 'مثال']);
  styleHeader(help, head.number, 4);
  for (const f of def.fields) help.addRow([f.label, f.required ? 'نعم' : 'لا', f.hint, f.examples[0] ?? '']).alignment = { wrapText: true, vertical: 'top', readingOrder: 'rtl' };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** The headers and the same example row as the Excel template (skipped on import when left unchanged). */
export function templateCsv(dataset: ImportDatasetKey): string {
  return toCsv([DATASETS[dataset].fields.map((f) => f.label), templateExampleRow(dataset)]);
}

// ---------------------------------------------------------------- error report

export interface ErrorReportRow {
  row: number;
  status?: string;
  messages: string[];
  values?: Record<string, string | null>;
}

const STATUS_LABELS: Record<string, string> = { error: 'خطأ', warning: 'تحذير', duplicate: 'مكرر', valid: 'صالح' };

function errorTable(rows: ErrorReportRow[], dataset?: ImportDatasetKey): ExportTable {
  const fields = dataset ? DATASETS[dataset].fields : [];
  return {
    key: 'transactions',
    title: 'تقرير الأخطاء',
    file: 'import-errors',
    columns: [
      { key: '_row', label: 'رقم الصف', type: 'int', width: 10 },
      { key: '_status', label: 'الحالة', type: 'text', width: 10 },
      { key: '_messages', label: 'الخطأ', type: 'text', width: 70 },
      ...fields.map((f) => ({ key: f.key, label: f.label, type: 'text' as const, width: 18 })),
    ],
    rows: rows.map((r) => ({
      _row: r.row,
      _status: r.status ? (STATUS_LABELS[r.status] ?? r.status) : 'خطأ',
      _messages: r.messages.join(' • '),
      ...Object.fromEntries(fields.map((f) => [f.key, r.values?.[f.key] ?? null])),
    })),
  };
}

export function errorReportCsv(rows: ErrorReportRow[], dataset?: ImportDatasetKey): string {
  return tableCsv(errorTable(rows, dataset));
}

export async function errorReportWorkbook(rows: ErrorReportRow[], dataset?: ImportDatasetKey): Promise<Buffer> {
  const ExcelJS = await excel();
  const wb = new ExcelJS.Workbook();
  const ws = addTableSheet(wb, errorTable(rows, dataset));
  ws.getColumn(3).alignment = { wrapText: true, vertical: 'top', readingOrder: 'rtl' };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
