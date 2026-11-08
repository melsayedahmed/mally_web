/** Strategy Lab API contract: request schemas and response types. */
import { z } from 'zod';
import { type IsoDate, isValidIsoDate } from '../dates';
import { t as tl } from '../i18n';
import type { BacktestAssumptions, StrategyDefinition } from './strategy';
import { backtestAssumptionsSchema, strategyInputSchema } from './strategy';
import type { PriceDateFormat, PriceFileError, PriceRowError, RejectedRow, TradingCalendar } from './csv';
import type { AppliedAdjustment, CrossSourceSummary, IdentityCase, InstrumentRecord, SeriesCoverage, SeriesDiff, StoredBar } from './series';
import type { BacktestResults } from './backtest';

export const PRICE_SOURCE_KINDS = ['exchange', 'broker', 'data_vendor', 'publication', 'other'] as const;
export type PriceSourceKind = (typeof PRICE_SOURCE_KINDS)[number];
export type PriceAdjustmentDeclaration = 'as_traded' | 'source_adjusted';
export type PriceBasis = 'as_traded_app_adjusted' | 'source_adjusted';
export type PriceImportMode = 'add_missing' | 'correction';

/** Per-account caps (proposal B4). */
export const STRATEGY_LAB_CAPS = { sources: 20, instruments: 500, bars: 300_000, strategies: 50, experiments: 200 } as const;

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, { error: tl('النص طويل جدًا') })
    .nullish()
    .transform((v) => v || null);
const isoDate = z.string().refine(isValidIsoDate, { error: tl('تاريخ غير صالح') });
const id = z.coerce.number().int().positive();

export const priceSourceInputSchema = z.object({
  name: z.string({ error: tl('الاسم مطلوب') }).trim().min(1, { error: tl('الاسم مطلوب') }).max(120, { error: tl('الاسم طويل جدًا') }),
  kind: z.enum(PRICE_SOURCE_KINDS, { error: tl('اختر نوع المصدر') }),
  url: optText(500).refine((v) => v === null || /^https:\/\/\S+$/.test(v), { error: tl('الرابط يبدأ بـ https://') }),
  notes: optText(500),
});
export type PriceSourceInput = z.infer<typeof priceSourceInputSchema>;
export const priceSourceUpdateSchema = priceSourceInputSchema.extend({ archived: z.boolean().default(false) });

const fileOptions = {
  fileName: z.string().trim().min(1).max(255).refine((v) => /\.csv$/i.test(v), { error: tl('الملف يجب أن يكون CSV') }),
  sourceId: id,
  adjustment: z.enum(['as_traded', 'source_adjusted'], { error: tl('حدد هل الأسعار كما تداولت أم معدلة من المصدر') }),
  dateFormat: z.enum(['auto', 'iso', 'ymd_slash', 'dmy', 'mdy']).default('auto'),
  symbol: z.string().trim().toUpperCase().regex(/^[A-Z0-9.]{1,20}$/).nullish().transform((v) => v || null),
  priceIsClose: z.coerce.boolean().default(false),
};
/** Query of the preview request; the body is the file's bytes (application/octet-stream). */
export const priceImportPreviewQuerySchema = z.object(fileOptions);
export type PriceImportPreviewQuery = z.infer<typeof priceImportPreviewQuerySchema>;

export const instrumentDecisionSchema = z.discriminatedUnion('action', [
  z.object({ symbol: z.string(), action: z.literal('existing'), instrumentId: id }),
  z.object({ symbol: z.string(), action: z.literal('create_reference') }),
  z.object({
    symbol: z.string(),
    action: z.literal('declare'),
    name: z.string({ error: tl('اسم الشركة مطلوب') }).trim().min(1, { error: tl('اسم الشركة مطلوب') }).max(200),
    isin: z.string().trim().toUpperCase().regex(/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/, { error: tl('رقم ISIN غير صالح') }).nullish().transform((v) => v || null),
    listedOn: isoDate.nullish().transform((v) => v || null),
    delistedOn: isoDate.nullish().transform((v) => v || null),
  }),
  z.object({ symbol: z.string(), action: z.literal('skip') }),
]);
export type InstrumentDecision = z.infer<typeof instrumentDecisionSchema>;

export const priceImportConfirmSchema = z.object({
  ...fileOptions,
  /** The file's bytes, base64 (re-read and re-validated on confirm). */
  content: z.string().min(1).max(8 * 1024 * 1024),
  mode: z.enum(['add_missing', 'correction']).default('add_missing'),
  /** Makes a repeated confirm (double click, retry) create one import. */
  requestId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
  decisions: z.array(instrumentDecisionSchema).max(50),
});
export type PriceImportConfirm = z.infer<typeof priceImportConfirmSchema>;

export const strategySaveSchema = strategyInputSchema;
export const strategyArchiveSchema = z.object({ archived: z.boolean() });

export const experimentRunSchema = z
  .object({
    strategyId: id,
    sourceId: id,
    priceBasis: z.enum(['as_traded_app_adjusted', 'source_adjusted']),
    instrumentIds: z.array(id).min(1, { error: tl('اختر سهمًا واحدًا على الأقل') }).max(50).transform((v) => [...new Set(v)].sort((a, b) => a - b)),
    periodFrom: isoDate,
    periodTo: isoDate,
    assumptions: backtestAssumptionsSchema,
    benchmarkInstrumentId: id.nullish().transform((v) => v ?? null),
    name: optText(120),
    notes: optText(500),
  })
  .refine((v) => v.periodTo > v.periodFrom, { error: tl('تاريخ النهاية بعد البداية'), path: ['periodTo'] });
export type ExperimentRunInput = z.infer<typeof experimentRunSchema>;
export const experimentUpdateSchema = z.object({ name: optText(120), notes: optText(500) });
export const experimentCompareQuerySchema = z.object({
  ids: z
    .string()
    .transform((v) => [...new Set(v.split(',').map(Number))])
    .pipe(z.array(z.number().int().positive()).min(2, { error: tl('اختر تجربتين على الأقل') }).max(5, { error: tl('خمس تجارب بحد أقصى') })),
});

// ---------------------------------------------------------------- responses

export interface PriceSource {
  id: number;
  name: string;
  kind: PriceSourceKind;
  url: string | null;
  notes: string | null;
  archivedAt: string | null;
  createdAt: string;
  imports: number;
  experiments: number;
}

export interface PriceInstrument extends InstrumentRecord {
  identityConfirmedAt: string;
  notes: string | null;
  createdAt: string;
  series: { sourceId: number; sourceName: string; adjustment: PriceAdjustmentDeclaration; bars: number; firstDate: IsoDate; lastDate: IsoDate }[];
}

export interface PriceImportItem {
  importBatchId: number;
  fileName: string;
  fileSize: number;
  fileHash: string;
  sourceId: number;
  sourceName: string;
  mode: PriceImportMode;
  adjustment: PriceAdjustmentDeclaration;
  dateFormat: PriceDateFormat;
  rulesVersion: number;
  firstDate: IsoDate;
  lastDate: IsoDate;
  bars: number;
  rowsTotal: number;
  rowsSkipped: number;
  rowsFailed: number;
  status: 'completed' | 'partial' | 'undone';
  createdAt: string;
  undoneAt: string | null;
  instruments: { id: number; symbol: string }[];
  /** Saved experiments using this import (undo is refused while any exists). */
  usedBy: { id: number; name: string | null }[];
}

export interface PreviewInstrument {
  symbol: string;
  rows: number;
  identity: IdentityCase;
  candidates: InstrumentRecord[];
  coverage: SeriesCoverage;
  /** Against this source's current series of the matched instrument (null when nothing is matched yet or the source has none). */
  diff: (Omit<SeriesDiff, 'changed'> & { changed: SeriesDiff['changed']; changedTotal: number }) | null;
  crossSource: { sourceId: number; sourceName: string; summary: CrossSourceSummary }[];
  /** This source's earlier imports of the instrument declared the other basis: refused (one basis per series). */
  basisConflict: boolean;
  /** Rows dated outside the matched instrument's listing period (rejected on confirm). */
  outsidePeriod: number;
}

export type PriceImportPreview =
  | { ok: false; error: PriceFileError; fileName: string; fileSize: number; fileHash: string }
  | {
      ok: true;
      fileName: string;
      fileSize: number;
      fileHash: string;
      /** The same file from the same source is already imported (and not undone): confirm is disabled. */
      sameFile: { importBatchId: number; createdAt: string } | null;
      separator: string;
      columns: { mapped: Record<string, string>; ignored: string[]; refused: string[] };
      dateFormat: PriceDateFormat;
      calendar: TradingCalendar;
      totalRows: number;
      accepted: number;
      duplicates: number;
      rejectedTotal: number;
      /** The first 500. */
      rejected: RejectedRow[];
      rejectedCounts: Partial<Record<PriceRowError, number>>;
      instruments: PreviewInstrument[];
      /** A changed price exists against this source: choose add-missing (default) or correction. */
      modeRequired: boolean;
      canConfirm: boolean;
    };

export interface PriceImportResult {
  importBatchId: number;
  bars: number;
  skipped: number;
  rejected: number;
  instrumentsCreated: number;
  repeated: boolean;
}

export interface SeriesView {
  instrument: PriceInstrument;
  sourceId: number;
  adjustment: PriceAdjustmentDeclaration;
  bars: (StoredBar & { importBatchId: number })[];
  superseded: number;
  coverage: SeriesCoverage;
}

export interface Strategy {
  id: number;
  name: string;
  description: string | null;
  definition: StrategyDefinition;
  definitionVersion: number;
  revision: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  experiments: number;
}

export interface ExperimentInstrumentSnapshot extends InstrumentRecord {
  identityConfirmedAt: string;
}

export interface ExperimentSummary {
  id: number;
  name: string | null;
  notes: string | null;
  strategyId: number;
  strategyName: string;
  strategyRevision: number;
  sourceId: number;
  sourceName: string;
  priceBasis: PriceBasis;
  periodFrom: IsoDate;
  periodTo: IsoDate;
  instrumentCount: number;
  status: 'completed' | 'insufficient_data';
  metrics: BacktestResults['metrics'];
  createdAt: string;
}

export interface Experiment extends ExperimentSummary {
  strategySnapshot: { name: string; definition: StrategyDefinition; definitionVersion: number };
  instruments: ExperimentInstrumentSnapshot[];
  assumptions: BacktestAssumptions;
  benchmarkInstrumentId: number | null;
  calendar: TradingCalendar;
  adjustments: AppliedAdjustment[];
  dataCoverage: { instruments: { instrumentId: number; bars: number; firstDate: IsoDate | null; lastDate: IsoDate | null }[]; excludedByBasis: { instrumentId: number; symbol: string }[]; excludedForJumps: { instrumentId: number; symbol: string; dates: IsoDate[] }[]; jumpWarnings: { instrumentId: number; symbol: string; dates: IsoDate[] }[] };
  dataAsOf: string;
  adjustmentRuleVersion: number;
  engineVersion: string;
  dataRulesVersion: number;
  resolutionRuleVersion: number;
  inputHash: string;
  dataFingerprint: string;
  resultHash: string;
  results: BacktestResults;
  importBatchIds: number[];
}

export interface ExperimentVerification {
  reproduced: boolean;
  engineRunnable: boolean;
  inputsMatch: boolean;
  dataMatch: boolean;
  resultsMatch: boolean | null;
}

export type ComparisonDifference = 'source' | 'period' | 'price_basis' | 'assumptions' | 'instruments' | 'engine';
export interface ExperimentComparison {
  experiments: Experiment[];
  /** What differs between them: comparisons across these aren't like for like. */
  differences: ComparisonDifference[];
}

/** An experiment refused for too little data (nothing saved). */
export interface InsufficientDataDetail {
  minimumBars: number;
  excluded: BacktestResults['excluded'];
  excludedByBasis: { instrumentId: number; symbol: string }[];
  excludedForJumps: { instrumentId: number; symbol: string; dates: IsoDate[] }[];
}
