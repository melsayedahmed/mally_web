/** Import / export API contract and request validation. */
import { z } from 'zod';
import { addMonths, isValidIsoDate, type IsoDate } from '../dates';
import { isoDate } from '../validation/primitives';
import { IMPORT_DATASETS, IMPORT_FILE_TYPES, IMPORT_LIMITS, type ImportDatasetKey, type ImportFileType } from './datasets';
import type { ColumnMapping } from './parse';
import { t } from '../i18n';

// ---------------------------------------------------------------- import: analysis

export interface ImportRow {
  /** Row number in the file (1-based, as shown by Excel), for error reports. */
  row: number;
  cells: string[];
}

export interface ImportSheet {
  name: string;
  /** Row number of the header row. */
  headerRow: number;
  headers: string[];
  rows: ImportRow[];
  suggestedDataset: ImportDatasetKey | null;
  /** More data rows than one import accepts (IMPORT_LIMITS.maxRows); rows beyond the limit are not included. */
  tooManyRows: boolean;
  /** The template's example row, left unchanged and so left out of `rows` (its row number), or null. */
  exampleRow?: number | null;
}

export interface ImportFileInfo {
  name: string;
  type: ImportFileType;
  size: number;
  /** SHA-256 of the file (hex): recognises a file imported before. */
  hash: string;
}

export interface PreviousImport {
  id: number;
  createdAt: string;
  dataset: ImportDatasetKey;
  rowsImported: number;
  status: ImportBatchStatus;
}

export interface ImportAnalysis {
  file: ImportFileInfo;
  sheets: ImportSheet[];
  /** Earlier imports of the same file (same content) that were not undone. */
  previousImports: PreviousImport[];
}

// ---------------------------------------------------------------- import: preview / commit

export const DUPLICATE_MODES = ['skip', 'import', 'review'] as const;
export type DuplicateMode = (typeof DUPLICATE_MODES)[number];
export const IMPORT_MODES = ['atomic', 'partial'] as const;
export type ImportMode = (typeof IMPORT_MODES)[number];

export interface ImportOptions {
  /** skip (default): leave out rows that already exist; import: add them anyway; review: choose per row (forceRows). */
  duplicates: DuplicateMode;
  /** Create missing expense categories / income sources named in the file. */
  createMissing: boolean;
  /** atomic (default): all or nothing; partial: keep the rows that succeed. */
  mode: ImportMode;
}

export type RowStatus = 'valid' | 'warning' | 'error' | 'duplicate';

export interface RowMessage {
  /** Dataset field the message is about (null = the whole row). */
  field: string | null;
  level: 'error' | 'warning';
  text: string;
}

export interface PreviewRow {
  row: number;
  status: RowStatus;
  /** Normalised values per field, as they will be saved (display strings). */
  values: Record<string, string | null>;
  messages: RowMessage[];
  /** existing: already in your data; file: repeats an earlier row of this file. forceable: may be imported anyway. */
  duplicate: { of: 'existing' | 'file'; forceable: boolean } | null;
}

export interface ImportPreview {
  dataset: ImportDatasetKey;
  total: number;
  valid: number;
  warnings: number;
  errors: number;
  duplicates: number;
  /** Rows that a commit with the given options would create. */
  toImport: number;
  rows: PreviewRow[];
  /** Names the file uses that do not exist yet (created only with createMissing). */
  missing: { categories: string[]; incomeSources: string[] };
}

export type ImportBatchStatus = 'completed' | 'partial' | 'failed' | 'undone';

export interface ImportFailure {
  row: number;
  messages: string[];
}

export interface ImportResult {
  batchId: number;
  status: ImportBatchStatus;
  total: number;
  imported: number;
  skipped: number;
  failed: number;
  failures: ImportFailure[];
  errorMessage: string | null;
  createdCategories: string[];
  createdIncomeSources: string[];
}

export interface ImportBatchItem {
  id: number;
  /** price_history: a Strategy Lab price import (its own undo, refused while a saved experiment uses it). */
  dataset: ImportDatasetKey | 'price_history';
  fileName: string;
  fileType: ImportFileType;
  fileSize: number;
  sheetName: string | null;
  rowsTotal: number;
  rowsImported: number;
  rowsSkipped: number;
  rowsFailed: number;
  status: ImportBatchStatus;
  errorMessage: string | null;
  createdAt: string;
  undoneAt: string | null;
  /** Rows of this batch still present (undo removes them). */
  canUndo: boolean;
}

const cell = z.string().max(IMPORT_LIMITS.maxCellLength, { error: t('الخلية أطول من {0} حرف', [IMPORT_LIMITS.maxCellLength]) });

const importRowSchema = z.object({
  row: z.number().int().min(1),
  cells: z.array(z.union([cell, z.null()]).transform((v) => v ?? '')).max(IMPORT_LIMITS.maxColumns),
});

export const importOptionsSchema = z.object({
  duplicates: z.enum(DUPLICATE_MODES).default('skip'),
  createMissing: z.boolean().default(false),
  mode: z.enum(IMPORT_MODES).default('atomic'),
});

export const importPreviewSchema = z.object({
  dataset: z.enum(IMPORT_DATASETS, { error: t('نوع البيانات غير مدعوم') }),
  mapping: z.record(z.string().max(40), z.number().int().min(0).max(IMPORT_LIMITS.maxColumns - 1).nullable()),
  rows: z.array(importRowSchema).max(IMPORT_LIMITS.maxRows, { error: t('الحد الأقصى {0} صف في الاستيراد الواحد', [IMPORT_LIMITS.maxRows]) }),
  options: importOptionsSchema.default({ duplicates: 'skip', createMissing: false, mode: 'atomic' }),
});
export type ImportPreviewRequest = z.input<typeof importPreviewSchema>;

export const importCommitSchema = importPreviewSchema.extend({
  file: z.object({
    name: z.string().trim().min(1).max(255),
    type: z.enum(IMPORT_FILE_TYPES),
    size: z.number().int().min(0).max(IMPORT_LIMITS.maxFileSize),
    hash: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  sheetName: z.string().max(100).nullable().default(null),
  /** Duplicate rows the user chose to import anyway (review mode). */
  forceRows: z.array(z.number().int().min(1)).max(IMPORT_LIMITS.maxRows).default([]),
});
export type ImportCommitRequest = z.input<typeof importCommitSchema>;

export const errorReportSchema = z.object({
  format: z.enum(['csv', 'xlsx']).default('csv'),
  dataset: z.enum(IMPORT_DATASETS).optional(),
  rows: z
    .array(
      z.object({
        row: z.number().int().min(0),
        status: z.string().max(20).optional(),
        messages: z.array(z.string().max(500)).max(50),
        values: z.record(z.string().max(40), z.string().max(IMPORT_LIMITS.maxCellLength).nullable()).optional(),
      }),
    )
    .max(IMPORT_LIMITS.maxRows),
});
export type ErrorReportRequest = z.input<typeof errorReportSchema>;

export type { ColumnMapping };

// ---------------------------------------------------------------- export

export const EXPORT_FORMATS = ['xlsx', 'csv', 'pdf'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** Sheets / CSV files / PDF sections an export can contain. */
export const EXPORT_DATASETS = [
  'transactions',
  'income',
  'expenses',
  'transfers',
  'gold',
  'certificates',
  'loans',
  'debts',
  'accounts',
  'categories',
  'income_sources',
  'assets',
] as const;
export type ExportDatasetKey = (typeof EXPORT_DATASETS)[number];

/** What the user picks in "Data". */
export const EXPORT_SCOPES = {
  everything: { label: t('كل البيانات'), datasets: EXPORT_DATASETS },
  transactions: { label: t('المعاملات (دخل ومصروفات)'), datasets: ['transactions'] },
  income: { label: t('الدخل'), datasets: ['income'] },
  expenses: { label: t('المصروفات'), datasets: ['expenses'] },
  transfers: { label: t('التحويلات'), datasets: ['transfers'] },
  investments: { label: t('الاستثمارات (ذهب وشهادات)'), datasets: ['gold', 'certificates'] },
  gold: { label: t('الذهب'), datasets: ['gold'] },
  certificates: { label: t('الشهادات البنكية'), datasets: ['certificates'] },
  liabilities: { label: t('السلف والديون'), datasets: ['loans', 'debts'] },
  accounts: { label: t('المحافظ والحسابات'), datasets: ['accounts'] },
  categories: { label: t('التصنيفات ومصادر الدخل'), datasets: ['categories', 'income_sources'] },
  assets: { label: t('الأصول والممتلكات'), datasets: ['assets'] },
} as const satisfies Record<string, { label: string; datasets: readonly ExportDatasetKey[] }>;
export type ExportScope = keyof typeof EXPORT_SCOPES;

export const EXPORT_RANGES = ['all', 'this_month', 'last_month', 'this_year', 'last_year', 'custom'] as const;
export type ExportRangePreset = (typeof EXPORT_RANGES)[number];
export const EXPORT_RANGE_LABELS: Record<ExportRangePreset, string> = {
  all: t('كل الفترات'),
  this_month: t('هذا الشهر'),
  last_month: t('الشهر الماضي'),
  this_year: t('هذا العام'),
  last_year: t('العام الماضي'),
  custom: t('فترة مخصصة'),
};

export const exportQuerySchema = z
  .object({
    format: z.enum(EXPORT_FORMATS, { error: t('صيغة غير مدعومة') }),
    scope: z.enum(Object.keys(EXPORT_SCOPES) as [ExportScope, ...ExportScope[]]).default('everything'),
    range: z.enum(EXPORT_RANGES).default('all'),
    from: isoDate.optional(),
    to: isoDate.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.range === 'custom' && (!v.from || !v.to)) ctx.addIssue({ code: 'custom', message: t('حدد تاريخ البداية والنهاية'), path: ['from'] });
    if (v.from && v.to && v.from > v.to) ctx.addIssue({ code: 'custom', message: t('تاريخ البداية يجب أن يسبق تاريخ النهاية'), path: ['to'] });
  });
export type ExportQuery = z.infer<typeof exportQuerySchema>;

/** Inclusive date range of an export (null bounds = open). */
export interface ExportRange {
  from: IsoDate | null;
  to: IsoDate | null;
  label: string;
}

/** Resolve a range preset against "today" (application timezone). */
export function resolveExportRange(preset: ExportRangePreset, todayDate: IsoDate, from?: IsoDate, to?: IsoDate): ExportRange {
  const [y, m] = todayDate.split('-').map(Number) as [number, number];
  const monthStart = `${y}-${String(m).padStart(2, '0')}-01`;
  const endOfMonth = (start: IsoDate) => {
    const next = addMonths(start, 1);
    const d = new Date(`${next}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  };
  switch (preset) {
    case 'this_month':
      return { from: monthStart, to: endOfMonth(monthStart), label: `${EXPORT_RANGE_LABELS.this_month} (${monthStart.slice(0, 7)})` };
    case 'last_month': {
      const start = addMonths(monthStart, -1);
      return { from: start, to: endOfMonth(start), label: `${EXPORT_RANGE_LABELS.last_month} (${start.slice(0, 7)})` };
    }
    case 'this_year':
      return { from: `${y}-01-01`, to: `${y}-12-31`, label: `${EXPORT_RANGE_LABELS.this_year} (${y})` };
    case 'last_year':
      return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31`, label: `${EXPORT_RANGE_LABELS.last_year} (${y - 1})` };
    case 'custom':
      if (!from || !to || !isValidIsoDate(from) || !isValidIsoDate(to)) throw new RangeError('custom range needs from and to');
      return { from, to, label: t('من {0} إلى {1}', [from, to]) };
    default:
      return { from: null, to: null, label: EXPORT_RANGE_LABELS.all };
  }
}
