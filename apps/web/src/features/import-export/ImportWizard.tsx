import { formatCount, formatNumber } from '@pfm/shared';
import {
  type ColumnMapping,
  DATASETS,
  DATASET_LIST,
  type DuplicateMode,
  IMPORT_LIMITS,
  type ImportAnalysis,
  type ImportDatasetKey,
  type ImportMode,
  type ImportOptions,
  type ImportPreview,
  type ImportResult,
  type ImportRow,
  type PreviewRow,
  importFileType,
  suggestMapping,
} from '@pfm/shared';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Download,
  FileSpreadsheet,
  FileText,
  Pencil,
  RefreshCw,
  RotateCcw,
  Undo2,
  UploadCloud,
  X,
  XCircle,
} from 'lucide-react';
import { type DragEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Button, buttonClass } from '../../components/ui/Button';
import { Badge, type BadgeTone, Card, CardHeader } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { TextField } from '../../components/ui/Field';
import { filterControl, segment, segmented } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatTimestamp } from '../../lib/format';
import { analyzeFile, downloadFile, useCommitImport, usePreview, useUndoImport } from './api';
import { t, translateText } from '@pfm/shared';

type Step = 'upload' | 'map' | 'preview' | 'result';
const STEPS: { key: Step; label: string }[] = [
  { key: 'upload', label: t('رفع الملف') },
  { key: 'map', label: t('مطابقة الأعمدة') },
  { key: 'preview', label: t('المعاينة والتحقق') },
  { key: 'result', label: t('النتيجة') },
];

const DEFAULT_OPTIONS: ImportOptions = { duplicates: 'skip', createMissing: false, mode: 'atomic' };

/** Where the imported records can be seen afterwards. */
const DATA_PAGE: Record<ImportDatasetKey, { path: string; label: string }> = {
  transactions: { path: '/current-month', label: t('معاملات الشهر') },
  income: { path: '/income', label: t('الدخل') },
  expenses: { path: '/expenses', label: t('المصروفات') },
  transfers: { path: '/transfers', label: t('التحويلات') },
  gold: { path: '/gold', label: t('الذهب') },
  certificates: { path: '/certificates', label: t('الشهادات') },
  accounts: { path: '/wallets', label: t('المحافظ') },
  categories: { path: '/settings', label: t('الإعدادات') },
  income_sources: { path: '/settings', label: t('الإعدادات') },
};

export const formatBytes = (n: number) => (n < 1024 ? t('{0} بايت', [n]) : n < 1024 * 1024 ? t('{0} كيلوبايت', [formatNumber(n / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 })]) : t('{0} ميجابايت', [formatNumber(n / 1024 / 1024, { minimumFractionDigits: 2, maximumFractionDigits: 2 })]));
const FILE_LABEL = { xlsx: 'Excel (.xlsx)', xls: 'Excel 97-2003 (.xls)', csv: 'CSV' } as const;

const STATUS: Record<PreviewRow['status'], { label: string; tone: BadgeTone }> = {
  valid: { label: t('صالح'), tone: 'success' },
  warning: { label: t('تحذير'), tone: 'warning' },
  error: { label: t('خطأ'), tone: 'danger' },
  duplicate: { label: t('مكرر'), tone: 'info' },
};

const errorMessage = (e: unknown) => (e instanceof ApiError ? e.message : t('حدث خطأ غير متوقع'));

// ---------------------------------------------------------------- small pieces

function Stepper({ step }: { step: Step }) {
  const index = STEPS.findIndex((s) => s.key === step);
  return (
    <ol className="flex flex-wrap items-center gap-x-2 gap-y-2" aria-label={t('خطوات الاستيراد')}>
      {STEPS.map((s, i) => (
        <li key={s.key} className="flex items-center gap-2" aria-current={i === index ? 'step' : undefined}>
          <span
            className={cn(
              'grid size-7 place-items-center rounded-full text-xs font-bold ring-1 ring-inset',
              i < index && 'bg-brand-600 text-white ring-brand-600 dark:bg-brand-500 dark:text-slate-950',
              i === index && 'bg-brand-50 text-brand-700 ring-brand-300 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/40',
              i > index && 'bg-white text-slate-400 ring-slate-200 dark:bg-slate-900 dark:ring-slate-700',
            )}
          >
            {i < index ? <CheckCircle2 className="size-4" aria-hidden /> : i + 1}
          </span>
          <span className={cn('text-[13px] font-semibold', i === index ? 'text-slate-900 dark:text-white' : 'text-slate-500')}>{s.label}</span>
          {i < STEPS.length - 1 && <span className="mx-1 hidden h-px w-8 bg-slate-200 sm:block dark:bg-slate-700" aria-hidden />}
        </li>
      ))}
    </ol>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: 'success' | 'warning' | 'danger' | 'info' }) {
  const color = { success: 'text-emerald-600 dark:text-emerald-400', warning: 'text-amber-600 dark:text-amber-400', danger: 'text-rose-600 dark:text-rose-400', info: 'text-sky-600 dark:text-sky-400' };
  return (
    <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 px-4 py-3 dark:border-slate-800 dark:bg-slate-950/40">
      <p className="text-xs font-semibold text-slate-500">{label}</p>
      <p className={cn('mt-1 text-2xl font-extrabold tabular-nums text-slate-900 dark:text-white', tone && color[tone])}>{formatCount(value)}</p>
    </div>
  );
}

function Notice({ tone, children }: { tone: 'warning' | 'info' | 'danger'; children: React.ReactNode }) {
  const styles = {
    warning: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200',
    info: 'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-200',
    danger: 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200',
  };
  return <div className={cn('flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-[13px] leading-6', styles[tone])}>{children}</div>;
}

/** Templates and the column guide of a dataset. */
function DatasetGuide({ dataset }: { dataset: ImportDatasetKey }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const def = DATASETS[dataset];
  const get = (format: 'xlsx' | 'csv') =>
    downloadFile(`/imports/templates/${dataset}?format=${format}`, { fallbackName: `template.${format}` }).catch((e) => toast.error(errorMessage(e)));
  return (
    <div className="rounded-xl border border-slate-200/80 dark:border-slate-800">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{t('قالب {0}', [translateText(def.label)])}</p>
          <p className="text-xs text-slate-500">{translateText(def.description)}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" icon={<FileSpreadsheet className="size-4" />} onClick={() => get('xlsx')}>
            {t('قالب Excel')}
          </Button>
          <Button size="sm" variant="secondary" icon={<FileText className="size-4" />} onClick={() => get('csv')}>
            {t('قالب CSV')}
          </Button>
          <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen((v) => !v)} icon={<ChevronDown className={cn('size-4 transition', open && 'rotate-180')} />}>
            {t('الأعمدة')}
          </Button>
        </div>
      </div>
      {open && (
        <div className="overflow-x-auto border-t border-slate-100 dark:border-slate-800">
          <table className="w-full min-w-[34rem] text-[13px]">
            <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-950/40">
              <tr>
                <th className="px-4 py-2 text-start font-semibold">{t('العمود')}</th>
                <th className="px-4 py-2 text-start font-semibold">{t('ماذا تكتب')}</th>
                <th className="px-4 py-2 text-start font-semibold">{t('مثال')}</th>
              </tr>
            </thead>
            <tbody>
              {def.fields.map((f) => (
                <tr key={f.key} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="whitespace-nowrap px-4 py-2 font-semibold text-slate-800 dark:text-slate-200">
                    {translateText(f.label)}
                    {f.required && <span className="ms-0.5 text-rose-500">*</span>}
                  </td>
                  <td className="px-4 py-2 text-slate-600 dark:text-slate-400">{translateText(f.hint)}</td>
                  <td className="whitespace-nowrap px-4 py-2 text-slate-500" dir="auto">
                    {f.examples[0] || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- wizard

export function ImportWizard() {
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>('upload');
  const [dataset, setDataset] = useState<ImportDatasetKey>('transactions');
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<ImportAnalysis | null>(null);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [autoMapping, setAutoMapping] = useState<ColumnMapping>({});
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [options, setOptions] = useState<ImportOptions>(DEFAULT_OPTIONS);
  const [forceRows, setForceRows] = useState<Set<number>>(new Set());
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [mappingErrors, setMappingErrors] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<'all' | PreviewRow['status']>('all');
  const [visible, setVisible] = useState(200);
  const [editing, setEditing] = useState<ImportRow | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [dragging, setDragging] = useState(false);
  const previewM = usePreview();
  const commit = useCommitImport();
  const undo = useUndoImport();

  const sheet = analysis?.sheets[sheetIndex] ?? null;
  const fields = DATASETS[dataset].fields;

  const applyMapping = (ds: ImportDatasetKey, headers: string[]) => {
    const m = suggestMapping(ds, headers);
    setMapping(m);
    setAutoMapping(m);
    setMappingErrors({});
  };

  const reset = () => {
    setStep('upload');
    setFile(null);
    setProgress(null);
    setFileError(null);
    setAnalysis(null);
    setSheetIndex(0);
    setRows([]);
    setPreview(null);
    setResult(null);
    setOptions(DEFAULT_OPTIONS);
    setForceRows(new Set());
    setFilter('all');
    if (inputRef.current) inputRef.current.value = '';
  };

  // ---------------- step 1: upload
  async function choose(f: File | undefined) {
    if (!f) return;
    setFileError(null);
    setAnalysis(null);
    setPreview(null);
    if (!importFileType(f.name)) {
      setFile(null);
      setFileError(t('نوع الملف غير مدعوم. اختر ملف ‎.xlsx أو ‎.xls أو ‎.csv'));
      return;
    }
    if (f.size > IMPORT_LIMITS.maxFileSize) {
      setFile(null);
      setFileError(t('حجم الملف {0} أكبر من الحد المسموح (4 ميجابايت). قسّم الملف إلى أجزاء أصغر.', [formatBytes(f.size)]));
      return;
    }
    if (f.size === 0) {
      setFile(null);
      setFileError(t('الملف فارغ'));
      return;
    }
    setFile(f);
    setProgress(0);
    try {
      const a = await analyzeFile(f, setProgress);
      setAnalysis(a);
      // Start with the sheet that holds data, and its detected dataset.
      const idx = Math.max(0, a.sheets.findIndex((s) => s.rows.length > 0));
      const s = a.sheets[idx]!;
      const ds = s.suggestedDataset ?? dataset;
      setSheetIndex(idx);
      setDataset(ds);
      setRows(s.rows);
      applyMapping(ds, s.headers);
      setStep('map');
    } catch (e) {
      setFileError(errorMessage(e));
    } finally {
      setProgress(null);
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void choose(e.dataTransfer.files[0]);
  };

  // ---------------- step 2 → 3: preview
  const runPreview = (opts = options, r = rows) => {
    previewM.mutate(
      { dataset, mapping, rows: r, options: opts },
      {
        onSuccess: (p) => {
          setPreview(p);
          setMappingErrors({});
          setStep('preview');
        },
        onError: (e) => {
          if (e instanceof ApiError && Object.keys(e.fields).some((k) => k.startsWith('mapping.'))) {
            setMappingErrors(e.fields);
            setStep('map');
          } else toast.error(errorMessage(e));
        },
      },
    );
  };

  const setOption = <K extends keyof ImportOptions>(k: K, v: ImportOptions[K]) => {
    const next = { ...options, [k]: v };
    setOptions(next);
    if (k !== 'mode') runPreview(next);
  };

  // ---------------- step 3 → 4: import
  const toImport = useMemo(() => {
    if (!preview) return 0;
    return preview.rows.filter((r) => r.status === 'valid' || r.status === 'warning' || (r.status === 'duplicate' && r.duplicate?.forceable && (options.duplicates === 'import' || (options.duplicates === 'review' && forceRows.has(r.row))))).length;
  }, [preview, options.duplicates, forceRows]);

  const doImport = () => {
    if (!analysis || !sheet) return;
    commit.mutate(
      { dataset, mapping, rows, options, file: analysis.file, sheetName: sheet.name, forceRows: [...forceRows] },
      {
        onSuccess: (r) => {
          setResult(r);
          setStep('result');
          if (r.status === 'failed') toast.error(t('فشل الاستيراد ولم يُحفظ أي سجل'));
          else toast.success(t('تم استيراد {0} سجل', [formatCount(r.imported)]));
        },
        onError: (e) => toast.error(errorMessage(e)),
      },
    );
  };

  const reportRows = (only: 'problems' | 'all' = 'problems') =>
    (preview?.rows ?? [])
      .filter((r) => only === 'all' || r.status === 'error' || r.status === 'warning' || r.status === 'duplicate')
      .map((r) => ({ row: r.row, status: r.status, messages: r.messages.map((m) => m.text), values: r.values }));

  const downloadReport = (format: 'csv' | 'xlsx') =>
    downloadFile('/imports/error-report', { body: { format, dataset, rows: reportRows() }, fallbackName: `import-errors.${format}` }).catch((e) => toast.error(errorMessage(e)));

  const filtered = (preview?.rows ?? []).filter((r) => filter === 'all' || r.status === filter);
  useEffect(() => setVisible(200), [filter, preview]);

  const usesNames = fields.some((f) => f.kind === 'category' || f.kind === 'incomeSource' || f.kind === 'categoryOrSource');
  const missingCount = (preview?.missing.categories.length ?? 0) + (preview?.missing.incomeSources.length ?? 0);

  return (
    <div className="flex flex-col gap-4">
      <Card className="p-4 sm:px-5">
        <Stepper step={step} />
      </Card>

      {/* ---------------------------------------------------------------- 1. upload */}
      {step === 'upload' && (
        <Card>
          <CardHeader title={t('رفع ملف البيانات')} subtitle={t('Excel (.xlsx, .xls) أو CSV — حتى 4 ميجابايت و 5,000 صف')} icon={<UploadCloud className="size-4" />} />
          <div className="flex flex-col gap-4 p-5">
            <label className="flex max-w-md flex-col gap-1.5">
              <span className="text-[13px] font-semibold text-slate-700 dark:text-slate-300">{t('نوع البيانات في الملف')}</span>
              <select className={filterControl} value={dataset} onChange={(e) => setDataset(e.target.value as ImportDatasetKey)}>
                {DATASET_LIST.map((d) => (
                  <option key={d.key} value={d.key}>
                    {translateText(d.label)}
                  </option>
                ))}
              </select>
              <span className="text-xs text-slate-500">{t('يُكتشف تلقائياً من أسماء الأعمدة ويمكنك تغييره في الخطوة التالية.')}</span>
            </label>
            <DatasetGuide dataset={dataset} />

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              className={cn(
                'relative flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-colors',
                dragging ? 'border-brand-500 bg-brand-50/70 dark:bg-brand-500/10' : 'border-slate-300 bg-slate-50/50 hover:border-slate-400 dark:border-slate-700 dark:bg-slate-950/30',
              )}
            >
              <span className="grid size-12 place-items-center rounded-2xl bg-white text-brand-600 shadow-card ring-1 ring-slate-200 dark:bg-slate-900 dark:text-brand-400 dark:ring-slate-700">
                <UploadCloud className="size-6" aria-hidden />
              </span>
              <div>
                <p className="text-sm font-bold text-slate-800 dark:text-slate-100">{t('اسحب الملف وأفلته هنا')}</p>
                <p className="mt-0.5 text-xs text-slate-500">{t('أو اختره من جهازك')}</p>
              </div>
              <Button variant="primary" size="sm" onClick={() => inputRef.current?.click()} disabled={progress !== null}>
                {t('اختيار ملف')}
              </Button>
              <input
                ref={inputRef}
                type="file"
                className="sr-only"
                aria-label={t('اختيار ملف للاستيراد')}
                accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv"
                onChange={(e) => void choose(e.target.files?.[0])}
              />
            </div>

            {file && (
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 px-4 py-3 dark:border-slate-700">
                <FileSpreadsheet className="size-8 shrink-0 text-emerald-600" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100" dir="auto">
                    {file.name}
                  </p>
                  <p className="text-xs text-slate-500">
                    {formatBytes(file.size)} · {FILE_LABEL[importFileType(file.name) ?? 'csv']}
                  </p>
                  {progress !== null && (
                    <div className="mt-2" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} aria-label={t('تقدم الرفع')}>
                      <div className="h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                        <div className="h-full rounded-full bg-brand-500 transition-[width]" style={{ width: `${progress}%` }} />
                      </div>
                      <p className="mt-1 text-xs text-slate-500">{progress < 100 ? t('جارٍ الرفع… {0}%', [progress]) : t('جارٍ تحليل الملف…')}</p>
                    </div>
                  )}
                </div>
                {progress === null && (
                  <Button size="sm" variant="ghost" icon={<X className="size-4" />} onClick={reset}>
                    {t('إزالة')}
                  </Button>
                )}
              </div>
            )}
            {fileError && (
              <Notice tone="danger">
                <XCircle className="mt-1 size-4 shrink-0" aria-hidden />
                <span>{fileError}</span>
              </Notice>
            )}
          </div>
        </Card>
      )}

      {/* ---------------------------------------------------------------- 2. mapping */}
      {step === 'map' && analysis && sheet && (
        <Card>
          <CardHeader
            title={t('مطابقة الأعمدة')}
            subtitle={t('تم تحديد الأعمدة تلقائياً من أسمائها. راجعها وعدّل ما يلزم.')}
            icon={<FileSpreadsheet className="size-4" />}
            actions={
              <Button size="sm" variant="secondary" icon={<RefreshCw className="size-4" />} onClick={() => inputRef.current?.click()}>
                {t('استبدال الملف')}
              </Button>
            }
          />
          <input ref={inputRef} type="file" className="sr-only" aria-hidden tabIndex={-1} accept=".xlsx,.xls,.csv" onChange={(e) => void choose(e.target.files?.[0])} />
          <div className="flex flex-col gap-4 p-5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-slate-600 dark:text-slate-400">
              <span className="font-semibold text-slate-800 dark:text-slate-100" dir="auto">
                {analysis.file.name}
              </span>
              <span>{formatBytes(analysis.file.size)}</span>
              <span>{FILE_LABEL[analysis.file.type]}</span>
              <span>{t('{0} صف', [formatCount(sheet.rows.length)])}</span>
            </div>
            {analysis.previousImports.length > 0 && (
              <Notice tone="warning">
                <AlertTriangle className="mt-1 size-4 shrink-0" aria-hidden />
                <span>
                  {t('تم استيراد هذا الملف من قبل ({0} — {1} سجل). السجلات الموجودة بالفعل ستظهر كمكررة ولن تُضاف مرة أخرى.', [formatTimestamp(analysis.previousImports[0]!.createdAt), formatCount(analysis.previousImports[0]!.rowsImported)])}
                </span>
              </Notice>
            )}
            {sheet.exampleRow ? (
              <Notice tone="info">
                <CheckCircle2 className="mt-1 size-4 shrink-0" aria-hidden />
                <span>{t('صف المثال من القالب (الصف {0}) لم يتغيّر، فلن يُستورد.', [String(sheet.exampleRow)])}</span>
              </Notice>
            ) : null}
            {sheet.tooManyRows && (
              <Notice tone="danger">
                <XCircle className="mt-1 size-4 shrink-0" aria-hidden />
                <span>{t('الورقة تحتوي على أكثر من {0} صف؛ تُستورد أول {1} صف فقط. قسّم الملف لاستيراد الباقي.', [formatCount(IMPORT_LIMITS.maxRows), formatCount(IMPORT_LIMITS.maxRows)])}</span>
              </Notice>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              {analysis.sheets.length > 1 && (
                <label className="flex flex-col gap-1.5">
                  <span className="text-[13px] font-semibold text-slate-700 dark:text-slate-300">{t('ورقة العمل')}</span>
                  <select
                    className={filterControl}
                    value={sheetIndex}
                    onChange={(e) => {
                      const i = Number(e.target.value);
                      const s = analysis.sheets[i]!;
                      const ds = s.suggestedDataset ?? dataset;
                      setSheetIndex(i);
                      setDataset(ds);
                      setRows(s.rows);
                      applyMapping(ds, s.headers);
                    }}
                  >
                    {analysis.sheets.map((s, i) => (
                      <option key={s.name} value={i}>
                        {t('{0} ({1} صف)', [s.name, s.rows.length])}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="flex flex-col gap-1.5">
                <span className="text-[13px] font-semibold text-slate-700 dark:text-slate-300">{t('نوع البيانات')}</span>
                <select
                  className={filterControl}
                  value={dataset}
                  onChange={(e) => {
                    const ds = e.target.value as ImportDatasetKey;
                    setDataset(ds);
                    applyMapping(ds, sheet.headers);
                  }}
                >
                  {DATASET_LIST.map((d) => (
                    <option key={d.key} value={d.key}>
                      {translateText(d.label)}
                      {d.key === sheet.suggestedDataset ? t(' (مُكتشف)') : ''}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full min-w-[36rem] text-[13px]">
                <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-950/40">
                  <tr>
                    <th className="px-4 py-2.5 text-start font-semibold">{t('الحقل في التطبيق')}</th>
                    <th className="px-4 py-2.5 text-start font-semibold">{t('العمود في ملفك')}</th>
                    <th className="px-4 py-2.5 text-start font-semibold">{t('قيمة من أول صف')}</th>
                  </tr>
                </thead>
                <tbody>
                  {fields.map((f) => {
                    const col = mapping[f.key] ?? null;
                    const err = mappingErrors[`mapping.${f.key}`];
                    return (
                      <tr key={f.key} className="border-t border-slate-100 dark:border-slate-800">
                        <td className="whitespace-nowrap px-4 py-2.5 align-top font-semibold text-slate-800 dark:text-slate-200">
                          {translateText(f.label)}
                          {f.required ? <span className="ms-0.5 text-rose-500">*</span> : <span className="ms-1.5 text-xs font-normal text-slate-400">{t('اختياري')}</span>}
                        </td>
                        <td className="px-4 py-2 align-top">
                          <select
                            aria-label={t('عمود {0}', [translateText(f.label)])}
                            className={cn(filterControl, 'w-full min-w-[11rem]', err && 'border-rose-400')}
                            value={col ?? ''}
                            onChange={(e) => {
                              setMapping({ ...mapping, [f.key]: e.target.value === '' ? null : Number(e.target.value) });
                              setMappingErrors({});
                            }}
                          >
                            <option value="">{t('— بدون —')}</option>
                            {sheet.headers.map((h, i) => (
                              <option key={i} value={i}>
                                {h}
                              </option>
                            ))}
                          </select>
                          {err && <p className="mt-1 text-xs text-rose-600">{err}</p>}
                          {col !== null && col === autoMapping[f.key] && !err && <p className="mt-1 text-[11px] text-emerald-600 dark:text-emerald-400">{t('تحديد تلقائي')}</p>}
                        </td>
                        <td className="max-w-[14rem] truncate px-4 py-2.5 align-top text-slate-500" dir="auto">
                          {col !== null ? sheet.rows[0]?.cells[col] || '—' : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-slate-500">{t('أعمدة الملف غير المختارة تُتجاهل.')}</p>
            <div className="flex flex-wrap justify-between gap-2">
              <Button variant="secondary" icon={<ArrowRight className="size-4" />} onClick={reset}>
                {t('رجوع')}
              </Button>
              <Button onClick={() => runPreview()} loading={previewM.isPending} disabled={sheet.rows.length === 0}>
                {t('التحقق والمعاينة')}
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* ---------------------------------------------------------------- 3. preview */}
      {step === 'preview' && preview && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <Stat label={t('الصفوف')} value={preview.total} />
            <Stat label={t('صالحة')} value={preview.valid} tone="success" />
            <Stat label={t('تحذيرات')} value={preview.warnings} tone="warning" />
            <Stat label={t('أخطاء')} value={preview.errors} tone="danger" />
            <Stat label={t('مكررة')} value={preview.duplicates} tone="info" />
          </div>

          <Card>
            <CardHeader title={t('خيارات الاستيراد')} subtitle={t('لن يُحفظ أي شيء قبل الضغط على «استيراد»')} />
            <div className="grid gap-4 p-5 lg:grid-cols-3">
              <fieldset className="flex flex-col gap-1.5">
                <legend className="mb-1.5 text-[13px] font-semibold text-slate-700 dark:text-slate-300">{t('السجلات المكررة')}</legend>
                <div className={segmented} role="radiogroup" aria-label={t('السجلات المكررة')}>
                  {(
                    [
                      ['skip', t('تخطي')],
                      ['import', t('استيراد')],
                      ['review', t('مراجعة')],
                    ] as [DuplicateMode, string][]
                  ).map(([k, l]) => (
                    <button key={k} type="button" role="radio" aria-checked={options.duplicates === k} className={cn(segment(options.duplicates === k), 'flex-1 justify-center')} onClick={() => setOption('duplicates', k)}>
                      {l}
                    </button>
                  ))}
                </div>
                <p className="text-xs leading-5 text-slate-500">
                  {options.duplicates === 'skip'
                    ? t('السجلات الموجودة بالفعل في حسابك لا تُضاف مرة أخرى (موصى به).')
                    : options.duplicates === 'import'
                      ? t('تُضاف السجلات المكررة كسجلات جديدة.')
                      : t('اختر من الجدول أدناه السجلات المكررة التي تريد إضافتها.')}
                </p>
              </fieldset>
              <fieldset className="flex flex-col gap-1.5">
                <legend className="mb-1.5 text-[13px] font-semibold text-slate-700 dark:text-slate-300">{t('طريقة الحفظ')}</legend>
                <div className={segmented} role="radiogroup" aria-label={t('طريقة الحفظ')}>
                  {(
                    [
                      ['atomic', t('الكل أو لا شيء')],
                      ['partial', t('حفظ الناجح فقط')],
                    ] as [ImportMode, string][]
                  ).map(([k, l]) => (
                    <button key={k} type="button" role="radio" aria-checked={options.mode === k} className={cn(segment(options.mode === k), 'flex-1 justify-center')} onClick={() => setOption('mode', k)}>
                      {l}
                    </button>
                  ))}
                </div>
                <p className="text-xs leading-5 text-slate-500">
                  {options.mode === 'atomic' ? t('إذا فشل حفظ أي صف لسبب غير متوقع يُلغى الاستيراد بالكامل.') : t('تُحفظ الصفوف الناجحة ويُذكر سبب فشل الباقي.')}
                </p>
              </fieldset>
              {usesNames && (
                <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
                  <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={options.createMissing} onChange={(e) => setOption('createMissing', e.target.checked)} />
                  <span className="text-[13px] leading-6 text-slate-700 dark:text-slate-300">
                    {t('إنشاء التصنيفات ومصادر الدخل غير الموجودة')}
                    <span className="block text-xs text-slate-500">{t('المحافظ لا تُنشأ تلقائياً؛ أضفها أو استورد ملف المحافظ أولاً.')}</span>
                  </span>
                </label>
              )}
            </div>
            {missingCount > 0 && (
              <div className="px-5 pb-5">
                <Notice tone={options.createMissing ? 'info' : 'warning'}>
                  <AlertTriangle className="mt-1 size-4 shrink-0" aria-hidden />
                  <span>
                    {options.createMissing ? t('سيتم إنشاء: ') : t('غير موجودة في حسابك: ')}
                    {[...preview.missing.categories, ...preview.missing.incomeSources].join(t('، '))}
                  </span>
                </Notice>
              </div>
            )}
          </Card>

          <Card>
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-4 dark:border-slate-800/80">
              <div className={segmented} role="tablist" aria-label={t('تصفية الصفوف')}>
                {(
                  [
                    ['all', t('الكل'), preview.total],
                    ['valid', t('صالحة'), preview.valid],
                    ['warning', t('تحذيرات'), preview.warnings],
                    ['error', t('أخطاء'), preview.errors],
                    ['duplicate', t('مكررة'), preview.duplicates],
                  ] as const
                ).map(([k, l, n]) => (
                  <button key={k} type="button" role="tab" aria-selected={filter === k} className={segment(filter === k)} onClick={() => setFilter(k)}>
                    {l} <span className="tabular-nums text-slate-400">{n}</span>
                  </button>
                ))}
              </div>
              <div className="ms-auto flex flex-wrap gap-2">
                {preview.errors + preview.warnings + preview.duplicates > 0 && (
                  <>
                    <Button size="sm" variant="secondary" icon={<Download className="size-4" />} onClick={() => downloadReport('csv')}>
                      {t('تقرير الأخطاء CSV')}
                    </Button>
                    <Button size="sm" variant="secondary" icon={<Download className="size-4" />} onClick={() => downloadReport('xlsx')}>
                      Excel
                    </Button>
                  </>
                )}
              </div>
            </div>
            <div className="max-h-[60vh] overflow-auto">
              <table className="w-full min-w-[48rem] text-[13px]">
                <thead className="sticky top-0 z-10 bg-slate-50 text-xs text-slate-500 dark:bg-slate-900">
                  <tr>
                    <th className="px-3 py-2.5 text-start font-semibold">{t('الصف')}</th>
                    {fields
                      .filter((f) => mapping[f.key] !== null && mapping[f.key] !== undefined)
                      .map((f) => (
                        <th key={f.key} className="px-3 py-2.5 text-start font-semibold">
                          {translateText(f.label)}
                        </th>
                      ))}
                    <th className="px-3 py-2.5 text-start font-semibold">{t('الحالة')}</th>
                    <th className="px-3 py-2.5 text-start font-semibold">{t('الملاحظات')}</th>
                    <th className="px-3 py-2.5" aria-label={t('إجراءات')} />
                  </tr>
                </thead>
                <tbody>
                  {filtered.slice(0, visible).map((r) => {
                    const source = rows.find((x) => x.row === r.row);
                    return (
                      <tr key={r.row} className={cn('border-t border-slate-100 align-top dark:border-slate-800', r.status === 'error' && 'bg-rose-50/40 dark:bg-rose-500/5')}>
                        <td className="px-3 py-2 tabular-nums text-slate-500">{r.row}</td>
                        {fields
                          .filter((f) => mapping[f.key] !== null && mapping[f.key] !== undefined)
                          .map((f) => {
                            const bad = r.messages.some((m) => m.field === f.key && m.level === 'error');
                            const value = r.values[f.key] ?? source?.cells[mapping[f.key]!] ?? '';
                            return (
                              <td key={f.key} className={cn('max-w-[12rem] truncate px-3 py-2', bad ? 'font-semibold text-rose-700 dark:text-rose-300' : 'text-slate-700 dark:text-slate-300')} dir="auto" title={value}>
                                {value || '—'}
                              </td>
                            );
                          })}
                        <td className="px-3 py-2">
                          <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
                        </td>
                        <td className="min-w-[14rem] px-3 py-2 text-xs leading-5">
                          {r.messages.map((m, i) => (
                            <p key={i} className={m.level === 'error' ? 'text-rose-700 dark:text-rose-300' : 'text-amber-700 dark:text-amber-300'}>
                              {m.text}
                            </p>
                          ))}
                          {options.duplicates === 'review' && r.duplicate?.forceable && (
                            <label className="mt-1 flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                              <input
                                type="checkbox"
                                className="size-3.5 accent-brand-600"
                                checked={forceRows.has(r.row)}
                                onChange={(e) => {
                                  const next = new Set(forceRows);
                                  if (e.target.checked) next.add(r.row);
                                  else next.delete(r.row);
                                  setForceRows(next);
                                }}
                              />
                              {t('استيراد هذا السجل رغم التكرار')}
                            </label>
                          )}
                        </td>
                        <td className="px-2 py-1.5">
                          {r.status === 'error' && source && (
                            <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(source)} aria-label={t('تعديل الصف {0}', [r.row])}>
                              {t('تعديل')}
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {filtered.length === 0 && <p className="p-8 text-center text-sm text-slate-500">{t('لا توجد صفوف في هذا التصنيف.')}</p>}
              {filtered.length > visible && (
                <div className="p-3 text-center">
                  <Button variant="secondary" size="sm" onClick={() => setVisible((v) => v + 500)}>
                    {t('عرض المزيد ({0} صف آخر)', [formatCount(filtered.length - visible)])}
                  </Button>
                </div>
              )}
            </div>
          </Card>

          <div className="sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white/95 p-3 shadow-raised backdrop-blur dark:border-slate-700 dark:bg-slate-900/95">
            <p className="text-[13px] text-slate-600 dark:text-slate-300">
              {t('سيتم استيراد')}{' '}<b className="tabular-nums text-slate-900 dark:text-white">{formatCount(toImport)}</b>{' '}{t('سجل')}
              {preview.errors > 0 && <>{' '}{t('· {0} صف به أخطاء لن يُستورد', [formatCount(preview.errors)])}</>}
            </p>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={reset} disabled={commit.isPending}>
                {t('إلغاء')}
              </Button>
              <Button variant="secondary" icon={<ArrowRight className="size-4" />} onClick={() => setStep('map')} disabled={commit.isPending}>
                {t('الأعمدة')}
              </Button>
              <Button onClick={doImport} loading={commit.isPending} disabled={toImport === 0 || previewM.isPending}>
                {t('استيراد السجلات الصالحة ({0})', [formatCount(toImport)])}
              </Button>
            </div>
          </div>
        </>
      )}

      {/* ---------------------------------------------------------------- 4. result */}
      {step === 'result' && result && (
        <Card>
          <div className="flex flex-col items-center gap-3 px-5 pt-8 text-center">
            {result.status === 'failed' ? (
              <XCircle className="size-12 text-rose-500" aria-hidden />
            ) : result.status === 'partial' ? (
              <AlertTriangle className="size-12 text-amber-500" aria-hidden />
            ) : (
              <CheckCircle2 className="size-12 text-emerald-500" aria-hidden />
            )}
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">
              {result.status === 'failed' ? t('لم يكتمل الاستيراد') : result.status === 'partial' ? t('اكتمل الاستيراد مع بعض الأخطاء') : t('اكتمل الاستيراد')}
            </h2>
            {result.errorMessage && <p className="max-w-xl text-sm text-rose-700 dark:text-rose-300">{result.errorMessage}</p>}
            {(result.createdCategories.length > 0 || result.createdIncomeSources.length > 0) && (
              <p className="text-sm text-slate-600 dark:text-slate-400">{t('أُنشئ:')}{' '}{[...result.createdCategories, ...result.createdIncomeSources].join(t('، '))}</p>
            )}
          </div>
          <div className="mx-auto grid max-w-xl grid-cols-3 gap-3 p-5">
            <Stat label={t('تم استيراده')} value={result.imported} tone="success" />
            <Stat label={t('تم تخطيه (مكرر)')} value={result.skipped} tone="info" />
            <Stat label={t('فشل')} value={result.failed} tone="danger" />
          </div>
          {result.failures.length > 0 && (
            <div className="mx-5 mb-4 max-h-64 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-[13px]">
                <thead className="sticky top-0 bg-slate-50 text-xs text-slate-500 dark:bg-slate-900">
                  <tr>
                    <th className="px-3 py-2 text-start font-semibold">{t('الصف')}</th>
                    <th className="px-3 py-2 text-start font-semibold">{t('السبب')}</th>
                  </tr>
                </thead>
                <tbody>
                  {result.failures.slice(0, 300).map((f) => (
                    <tr key={f.row} className="border-t border-slate-100 dark:border-slate-800">
                      <td className="px-3 py-1.5 tabular-nums text-slate-500">{f.row}</td>
                      <td className="px-3 py-1.5 text-rose-700 dark:text-rose-300">{f.messages.join(' • ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex flex-wrap justify-center gap-2 border-t border-slate-100 p-4 dark:border-slate-800">
            {result.imported > 0 && (
              <Link to={DATA_PAGE[dataset].path} className={buttonClass('primary')}>
                {t('عرض {0}', [DATA_PAGE[dataset].label])}
              </Link>
            )}
            {result.failed > 0 && (
              <Button
                variant="secondary"
                icon={<Download className="size-4" />}
                onClick={() => downloadFile(`/imports/${result.batchId}/error-report?format=xlsx`, { fallbackName: 'import-errors.xlsx' }).catch((e) => toast.error(errorMessage(e)))}
              >
                {t('تنزيل تقرير الأخطاء')}
              </Button>
            )}
            {result.imported > 0 && (
              <Button variant="secondary" icon={<Undo2 className="size-4" />} onClick={() => setConfirmUndo(true)}>
                {t('التراجع عن هذا الاستيراد')}
              </Button>
            )}
            <Button variant="ghost" icon={<RotateCcw className="size-4" />} onClick={reset}>
              {t('استيراد ملف آخر')}
            </Button>
          </div>
          <ConfirmDialog
            open={confirmUndo}
            title={t('التراجع عن الاستيراد؟')}
            message={t('سيتم حذف {0} سجل أنشأها هذا الاستيراد فقط (حتى لو عدّلتها لاحقاً). بياناتك السابقة لن تتأثر.', [formatCount(result.imported)])}
            confirmLabel={t('تراجع')}
            busy={undo.isPending}
            onCancel={() => setConfirmUndo(false)}
            onConfirm={() =>
              undo.mutate(result.batchId, {
                onSuccess: () => {
                  setConfirmUndo(false);
                  toast.success(t('تم التراجع عن الاستيراد'));
                  reset();
                },
                onError: (e) => {
                  setConfirmUndo(false);
                  toast.error(errorMessage(e));
                },
              })
            }
          />
        </Card>
      )}

      {editing && (
        <RowEditor
          row={editing}
          fields={fields.filter((f) => mapping[f.key] !== null && mapping[f.key] !== undefined)}
          mapping={mapping}
          messages={preview?.rows.find((r) => r.row === editing.row)?.messages ?? []}
          onClose={() => setEditing(null)}
          onSave={(updated) => {
            const next = rows.map((r) => (r.row === updated.row ? updated : r));
            setRows(next);
            setEditing(null);
            runPreview(options, next);
          }}
        />
      )}
    </div>
  );
}

/** Fix a row's cells in place, then the whole file is validated again. */
function RowEditor({
  row,
  fields,
  mapping,
  messages,
  onClose,
  onSave,
}: {
  row: ImportRow;
  fields: (typeof DATASETS)[ImportDatasetKey]['fields'];
  mapping: ColumnMapping;
  messages: PreviewRow['messages'];
  onClose: () => void;
  onSave: (row: ImportRow) => void;
}) {
  const [cells, setCells] = useState([...row.cells]);
  return (
    <Modal
      open
      onClose={onClose}
      title={t('تعديل الصف {0}', [row.row])}
      description={t('التعديل هنا على نسخة المعاينة فقط؛ ملفك الأصلي لا يتغير.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose}>
            {t('إلغاء')}
          </Button>
          <Button onClick={() => onSave({ row: row.row, cells })}>{t('حفظ وإعادة التحقق')}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {fields.map((f) => {
          const col = mapping[f.key]!;
          const err = messages.find((m) => m.field === f.key && m.level === 'error')?.text;
          return (
            <TextField
              key={f.key}
              label={translateText(f.label)}
              required={f.required}
              value={cells[col] ?? ''}
              error={err}
              hint={err ? undefined : translateText(f.hint)}
              dir="auto"
              onChange={(e) => {
                const next = [...cells];
                while (next.length <= col) next.push('');
                next[col] = e.target.value;
                setCells(next);
              }}
            />
          );
        })}
        {messages
          .filter((m) => m.field === null)
          .map((m, i) => (
            <p key={i} className="text-xs text-rose-600">
              {m.text}
            </p>
          ))}
      </div>
    </Modal>
  );
}
