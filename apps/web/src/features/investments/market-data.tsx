/**
 * Market data in bulk (EGX upgrade, phase 1): one screen to price everything you hold on a day (typed, or pasted from
 * Excel), a history import (pasted or CSV, many days at once), and index values. Every save is checked by the server
 * first and is all or nothing; a row that cannot be saved says why. Nothing is ever filled in or guessed.
 */
import {
  type BenchmarkStatus,
  type BulkPriceMethod,
  type BulkPriceSheetRow,
  type BulkPricesResult,
  INVESTMENT_ASSET_TYPE_LABELS,
  MARKET_BENCHMARKS,
  REFERENCE_SERIES,
  type MarketBenchmarkGroup,
  type PriceTableRow,
  formatCount,
  normalizeName,
  readPriceTable,
  t,
  today,
} from '@pfm/shared';
import { AlertTriangle, CheckCircle2, ClipboardPaste, FileUp, Save, Trash2 } from 'lucide-react';
import { Link } from 'react-router';
import { type ChangeEvent, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, Card, CardHeader } from '../../components/ui/Card';
import { TextAreaField } from '../../components/ui/Field';
import { segment, segmented } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { EmptyState, ErrorState, SkeletonTable } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatDate } from '../../lib/format';
import { type BulkPriceRowInput, useAutoIndices, useBenchmarkStatuses, useBulkIndexCloses, useBulkPriceSheet, useBulkPrices, useReferenceRateMutations, useReferenceRates } from './market-data-hooks';

const input =
  'w-full min-w-0 rounded-lg border-0 bg-white px-2.5 py-1.5 text-sm tabular-nums text-slate-900 ring-1 ring-inset ring-slate-300 placeholder:text-slate-400 focus:ring-2 focus:ring-inset focus:ring-emerald-600 dark:bg-slate-950 dark:text-white dark:ring-slate-700';
const errText = (e: unknown) => (e instanceof ApiError ? e.message : t('تعذر التنفيذ'));

type Bar = { price: string; open: string; high: string; low: string; volume: string };
const EMPTY: Bar = { price: '', open: '', high: '', low: '', volume: '' };
const n = (v: string) => (v.trim() === '' ? null : v.trim());
/** A listed stock whose prices arrive automatically from this day on: shown, not typed (the server refuses it too). */
const autoOn = (r: Pick<BulkPriceSheetRow, 'autoPrices'>, date: string) => Boolean(r.autoPrices && date >= r.autoPrices.since);

/** A sheet row's key for a pasted row: its symbol, else its name (normalized), else nothing. */
function matcher(sheet: readonly BulkPriceSheetRow[]) {
  const bySymbol = new Map(sheet.filter((r) => r.symbol).map((r) => [r.symbol!, r]));
  const byName = new Map(sheet.map((r) => [normalizeName(r.name), r]));
  return (row: { symbol: string | null; name: string | null }) => (row.symbol ? bySymbol.get(row.symbol) : undefined) ?? (row.name ? byName.get(normalizeName(row.name)) : undefined) ?? (row.symbol ? byName.get(normalizeName(row.symbol)) : undefined);
}
/** What a sheet row is saved as: its symbol (every portfolio holding it), or its single asset. */
const target = (r: BulkPriceSheetRow): Pick<BulkPriceRowInput, 'assetId' | 'symbol'> => (r.symbol ? { symbol: r.symbol } : { assetId: r.assetIds[0]! });

function Summary({ result }: { result: BulkPricesResult }) {
  return (
    <p className="flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400">
      <CheckCircle2 className="size-4 shrink-0" aria-hidden />
      {t('{0} سعر: {1} جديد، {2} معدّل، {3} بدون تغيير', [formatCount(result.records), formatCount(result.created), formatCount(result.updated), formatCount(result.unchanged)])}
      {result.readings ? ` · ${t('{0} قراءة بالساعة و{1} سعر إغلاق', [formatCount(result.readings), formatCount(result.closes ?? 0)])}` : ''}
    </p>
  );
}

/** Saved, but worth a second look (a move beyond the daily limit, a reading outside the day's range). */
function Warnings({ warnings, label }: { warnings: { index: number; message: string }[] | undefined; label: (index: number) => string }) {
  if (!warnings?.length) return null;
  return (
    <div className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900">
      <p className="mb-1 flex items-center gap-1.5 font-semibold">
        <AlertTriangle className="size-4 shrink-0" aria-hidden />
        {t('تنبيهات للمراجعة (لا تمنع الحفظ)')}
      </p>
      <ul className="list-inside list-disc space-y-0.5">
        {warnings.slice(0, 30).map((i) => (
          <li key={`${i.index}-${i.message}`}>
            <span className="font-medium">{label(i.index)}</span>: {i.message}
          </li>
        ))}
      </ul>
      {warnings.length > 30 && <p className="mt-1">{t('و{0} تنبيه آخر', [formatCount(warnings.length - 30)])}</p>}
    </div>
  );
}

function Issues({ issues, label }: { issues: { index: number; message: string }[]; label: (index: number) => string }) {
  if (!issues.length) return null;
  return (
    <div role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800 ring-1 ring-red-200 dark:bg-red-950/40 dark:text-red-200 dark:ring-red-900">
      <p className="mb-1 flex items-center gap-1.5 font-semibold">
        <AlertTriangle className="size-4 shrink-0" aria-hidden />
        {t('لم يُحفظ شيء: صحّح الصفوف التالية ثم أعد المحاولة')}
      </p>
      <ul className="list-inside list-disc space-y-0.5">
        {issues.slice(0, 30).map((i) => (
          <li key={`${i.index}-${i.message}`}>
            <span className="font-medium">{label(i.index)}</span>: {i.message}
          </li>
        ))}
      </ul>
      {issues.length > 30 && <p className="mt-1">{t('و{0} مشكلة أخرى', [formatCount(issues.length - 30)])}</p>}
    </div>
  );
}

/** Check first (dryRun), then save only when every row passes. */
function useCheckedSave(save: (dryRun: boolean) => Promise<BulkPricesResult>, onDone: (r: BulkPricesResult) => void) {
  const toast = useToast();
  const [result, setResult] = useState<BulkPricesResult | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const check = await save(true);
      if (check.issues.length) {
        setResult(check);
        return;
      }
      const saved = await save(false);
      setResult(saved);
      onDone(saved);
      toast.success(t('تم حفظ {0} سعر', [formatCount(saved.records)]));
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return { result, setResult, busy, run };
}

// ---------------------------------------------------------------- one day, every stock

export function DailyPricesPanel() {
  const sheet = useBulkPriceSheet();
  const bulk = useBulkPrices();
  const [date, setDate] = useState(today());
  const [full, setFull] = useState(false);
  const [values, setValues] = useState<Record<string, Bar>>({});
  const [pasting, setPasting] = useState(false);
  const rows = useMemo(() => sheet.data ?? [], [sheet.data]);
  const filled = rows.filter((r) => !autoOn(r, date) && n(values[r.key]?.price ?? ''));
  const automatic = rows.filter((r) => autoOn(r, date)).length;
  const submitted = useRef<BulkPriceSheetRow[]>([]);
  const save = useCheckedSave(
    (dryRun) => {
      submitted.current = filled;
      const payload = filled.map((r) => {
        const v = values[r.key]!;
        return { ...target(r), date, price: v.price.trim(), open: n(v.open), high: n(v.high), low: n(v.low), volume: n(v.volume) };
      });
      return bulk.mutateAsync({ method: 'bulk', rows: payload, dryRun });
    },
    () => setValues({}),
  );
  const set = (key: string, field: keyof Bar) => (e: ChangeEvent<HTMLInputElement>) => {
    save.setResult(null);
    setValues((v) => ({ ...v, [key]: { ...(v[key] ?? EMPTY), [field]: e.target.value } }));
  };

  if (sheet.isPending) return <SkeletonTable rows={6} columns={4} />;
  if (sheet.error) return <ErrorState message={errText(sheet.error)} onRetry={() => void sheet.refetch()} />;
  if (!rows.length) return <EmptyState title={t('لا توجد أسهم في محافظك النشطة')} description={t('أضف سهماً أو صندوقاً إلى محفظة استثمارية أولاً، ثم أدخل أسعاره من هنا.')} />;

  const fields: (keyof Bar)[] = full ? ['price', 'open', 'high', 'low', 'volume'] : ['price'];
  const FIELD_LABEL: Record<keyof Bar, string> = { price: t('الإغلاق'), open: t('الفتح'), high: t('الأعلى'), low: t('الأقل'), volume: t('الحجم') };
  return (
    <Card>
      <CardHeader title={t('أسعار يوم واحد')} subtitle={t('سطر لكل سهم: السهم الموجود في أكثر من محفظة يُسعَّر مرة واحدة ويُحفظ في كلها.')} />
      <div className="flex flex-col gap-4 p-4 sm:p-5">
        {automatic > 0 && (
          <p className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
            {t('أسعار الأسهم المقيدة في البورصة بتتسجل تلقائياً كل 15 دقيقة أثناء الجلسة، وسعر الإغلاق بعدها — ومكتوب جنبها «تلقائي». هنا بتكتب بس أسعار الصناديق والأسهم اللي مش بتيجي تلقائياً.')}
          </p>
        )}
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-sm font-medium text-slate-700 dark:text-slate-300">
            {t('التاريخ')}
            <input type="date" className={cn(input, 'w-44')} value={date} max={today()} onChange={(e) => (save.setResult(null), setDate(e.target.value))} dir="ltr" />
          </label>
          <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
            <input type="checkbox" className="size-4 rounded" checked={full} onChange={(e) => setFull(e.target.checked)} />
            {t('الفتح والأعلى والأقل والحجم')}
          </label>
          <div className="ms-auto flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" icon={<ClipboardPaste className="size-4" />} onClick={() => setPasting(true)}>
              {t('لصق من Excel')}
            </Button>
          </div>
        </div>

        <div className="overflow-x-auto rounded-xl ring-1 ring-slate-200 dark:ring-slate-800">
          <table className="w-full min-w-[34rem] text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900/60">
              <tr>
                <th scope="col" className="px-3 py-2 text-start font-semibold">
                  {t('السهم')}
                </th>
                <th scope="col" className="px-3 py-2 text-start font-semibold">
                  {t('آخر سعر')}
                </th>
                {fields.map((f) => (
                  <th key={f} scope="col" className="px-2 py-2 text-start font-semibold">
                    {f === 'price' ? t('سعر الإغلاق / الوثيقة') : FIELD_LABEL[f]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {rows.map((r) => {
                const fund = r.assetType === 'fund';
                const auto = autoOn(r, date);
                return (
                  <tr key={r.key} className={cn(r.quantity === '0' && 'bg-slate-50/60 dark:bg-slate-900/40')}>
                    <th scope="row" className="px-3 py-2 text-start font-normal">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-slate-900 dark:text-white" dir="auto">
                          {r.name}
                        </span>
                        {r.symbol && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300" dir="ltr">
                            {r.symbol}
                          </span>
                        )}
                        {r.assetType !== 'stock' && (
                          <Badge tone="info" dot={false}>
                            {INVESTMENT_ASSET_TYPE_LABELS[r.assetType]}
                          </Badge>
                        )}
                        {r.quantity === '0' && (
                          <Badge tone="neutral" dot={false}>
                            {t('مركز مغلق')}
                          </Badge>
                        )}
                        {auto && (
                          <Badge tone="success" dot={false}>
                            {t('تلقائي')}
                          </Badge>
                        )}
                      </span>
                      <span className="block text-xs text-slate-500">{r.portfolios.map((p) => p.name).join(' · ')}</span>
                    </th>
                    <td className="px-3 py-2 text-xs text-slate-500">
                      {r.last ? (
                        <>
                          <span className="font-semibold tabular-nums text-slate-700 dark:text-slate-200" dir="ltr">
                            {r.last.price}
                          </span>
                          <span className="block">{formatDate(r.last.date)}</span>
                        </>
                      ) : (
                        t('لا يوجد')
                      )}
                    </td>
                    {fields.map((f) => (
                      <td key={f} className="px-2 py-2">
                        <input
                          className={input}
                          inputMode={f === 'volume' ? 'numeric' : 'decimal'}
                          dir="ltr"
                          aria-label={`${FIELD_LABEL[f]} — ${r.name}`}
                          placeholder={auto ? t('تلقائي') : f === 'price' && fund ? t('NAV') : undefined}
                          value={auto ? '' : (values[r.key]?.[f] ?? '')}
                          onChange={set(r.key, f)}
                          disabled={auto || (fund && f !== 'price')}
                        />
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {save.result && !save.result.issues.length && !save.result.dryRun && <Summary result={save.result} />}
        {save.result && (
          <Issues
            issues={save.result.issues}
            label={(i) => {
              const r = submitted.current[i];
              return r ? (r.symbol ?? r.name) : t('صف {0}', [String(i + 1)]);
            }}
          />
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-slate-500">{t('{0} سهم بسعر جديد — يُراجَع كل سطر قبل الحفظ، وسطر واحد خاطئ يمنع حفظ الكل.', [formatCount(filled.length)])}</p>
          <Button icon={<Save className="size-4" />} loading={save.busy} disabled={!filled.length} onClick={() => void save.run()}>
            {t('حفظ الأسعار')}
          </Button>
        </div>
      </div>
      {pasting && (
        <PasteModal
          kind="stocks"
          defaultDate={date}
          onClose={() => setPasting(false)}
          onRows={(parsed) => {
            const match = matcher(rows);
            const next = { ...values };
            let used = 0;
            const unmatched: string[] = [];
            for (const p of parsed) {
              const r = match(p);
              // A stock priced automatically that day takes nothing from the paste.
              if (r && autoOn(r, date)) continue;
              if (!r || p.errors.length || (p.date && p.date !== date)) {
                if (!r) unmatched.push(p.symbol ?? p.name ?? `#${p.line}`);
                continue;
              }
              next[r.key] = { price: p.close ?? '', open: p.open ?? '', high: p.high ?? '', low: p.low ?? '', volume: p.volume ?? '' };
              if (p.open || p.high || p.low || p.volume) setFull(true);
              used++;
            }
            setValues(next);
            save.setResult(null);
            return { used, unmatched };
          }}
        />
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- paste dialog

function PasteModal({
  kind,
  defaultDate,
  onClose,
  onRows,
}: {
  kind: 'stocks' | 'index';
  defaultDate: string;
  onClose: () => void;
  onRows: (rows: PriceTableRow[]) => { used: number; unmatched: string[] };
}) {
  const [text, setText] = useState('');
  const [outcome, setOutcome] = useState<{ used: number; unmatched: string[]; errors: PriceTableRow[] } | null>(null);
  const apply = () => {
    const table = readPriceTable(text, { defaultDate, kind });
    // This screen is one day's closes: an intraday reading belongs in the history import (never dropped silently).
    for (const r of table.rows) {
      if (r.time === null) continue;
      r.errors.push(kind === 'index' ? t('قيمة بوقت ({0}): قراءات المؤشر خلال الجلسة تُلصق في «قراءات المؤشرات خلال الجلسة»', [r.time]) : t('سعر بوقت ({0}): الأسعار بالساعة تُستورد من «استيراد سجل الأسعار»', [r.time]));
    }
    const errors = table.rows.filter((r) => r.errors.length);
    const res = onRows(table.rows.filter((r) => !r.errors.length));
    setOutcome({ ...res, errors });
    if (!errors.length && !res.unmatched.length) onClose();
  };
  return (
    <Modal open onClose={onClose} title={t('لصق من Excel')}>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-slate-600 dark:text-slate-400">
          {kind === 'index'
            ? t('انسخ عمودين من Excel: المؤشر ثم القيمة (أو صف عناوين بأسماء الأعمدة). التاريخ هو تاريخ الشاشة.')
            : t('انسخ من Excel أعمدة: الرمز أو الاسم، ثم الإغلاق، ثم (اختيارياً) الفتح والأعلى والأقل والحجم — أو صف عناوين بأسماء الأعمدة. التاريخ هو تاريخ الشاشة.')}
        </p>
        <TextAreaField label={t('البيانات')} rows={8} value={text} onChange={(e) => setText(e.target.value)} dir="ltr" placeholder={kind === 'index' ? 'EGX30\t41250.5' : 'COMI\t85.20\nMOED\t0.512'} />
        {outcome && (
          <div className="space-y-1 text-sm">
            <p className="text-emerald-700 dark:text-emerald-400">{t('تم تعبئة {0} سطر', [formatCount(outcome.used)])}</p>
            {outcome.unmatched.length > 0 && <p className="text-amber-700 dark:text-amber-400">{t('غير موجود في محافظك: {0}', [outcome.unmatched.join('، ')])}</p>}
            {outcome.errors.slice(0, 10).map((r) => (
              <p key={r.line} className="text-red-700 dark:text-red-400">
                {t('السطر {0}', [String(r.line)])}: {r.errors.join(' • ')}
              </p>
            ))}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('إغلاق')}
          </Button>
          <Button disabled={!text.trim()} onClick={apply}>
            {t('تعبئة')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- history import (many days)

export function PriceHistoryPanel() {
  const sheet = useBulkPriceSheet();
  const bulk = useBulkPrices();
  const [text, setText] = useState('');
  const [method, setMethod] = useState<BulkPriceMethod>('paste');
  const [read, setRead] = useState<(PriceTableRow & { matched: BulkPriceSheetRow | null })[] | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const valid = (read ?? []).filter((r) => !r.errors.length && r.matched);
  const save = useCheckedSave(
    (dryRun) =>
      bulk.mutateAsync({
        method,
        dryRun,
        rows: valid.map((r) => ({ ...target(r.matched!), date: r.date!, time: r.time, price: r.close!, open: r.open, high: r.high, low: r.low, volume: r.volume })),
      }),
    () => (setText(''), setRead(null)),
  );
  const parse = (body: string) => {
    const match = matcher(sheet.data ?? []);
    setRead(readPriceTable(body).rows.map((r) => ({ ...r, matched: r.errors.length ? null : (match(r) ?? null) })));
    save.setResult(null);
  };
  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const body = await file.text();
    setMethod('csv');
    setText(body);
    parse(body);
    e.target.value = '';
  };
  const bad = (read ?? []).filter((r) => r.errors.length || !r.matched);
  return (
    <Card>
      <CardHeader title={t('استيراد سجل الأسعار')} subtitle={t('أيام كثيرة مرة واحدة — للمؤشرات الفنية (متوسط 200 يوم يحتاج 200 جلسة). من ملف CSV أو لصق من Excel.')} />
      <div className="flex flex-col gap-4 p-4 sm:p-5">
        <p className="text-xs text-slate-500">
          {t('الأعمدة: الرمز (أو الاسم)، التاريخ، الإغلاق، ثم اختيارياً الفتح والأعلى والأقل والحجم. التاريخ بصيغة 2026-11-20 أو 20/11/2026. الأسعار كما تداولت فعلاً (غير معدّلة): المنح والتجزئة تُسجَّل كإجراء مؤسسي والنظام يعدّل السلسلة بنفسه.')}
        </p>
        <p className="text-xs text-slate-500">
          {t('الأسهم اللي أسعارها بتتسجل تلقائياً: تقدر تستورد لها الأيام اللي قبل بداية الأسعار التلقائية بس — وبعدها الأسعار بتيجي لوحدها.')}
        </p>
        <p className="text-xs text-slate-500">
          {t('قراءات خلال الجلسة: أضف عمود «الوقت» (11:00، أو بالثانية 11:02:37، أو 2:30 PM بتوقيت القاهرة) أو اكتب الوقت مع التاريخ (2026-11-20 11:02:37). السعر بدون وقت هو سعر الإغلاق الرسمي (14:30)، والقراءة الساعة 14:30 تُحفظ كسعر الإغلاق. الفتح والأعلى والأقل والحجم لسعر الإغلاق فقط. شاهدها في رسم السهم ← «يوم بالثانية».')}
        </p>
        <TextAreaField label={t('البيانات')} rows={7} value={text} onChange={(e) => (setMethod('paste'), setText(e.target.value), setRead(null))} dir="ltr" placeholder={'symbol,date,time,close,open,high,low,volume\nCOMI,2026-11-19,11:02:37,84.6\nCOMI,2026-11-19,,85.2,84,86,83.5,1250000'} />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={!text.trim() || sheet.isPending} onClick={() => parse(text)}>
            {t('قراءة')}
          </Button>
          <input ref={fileRef} type="file" accept=".csv,.txt,text/csv,text/plain" className="sr-only" onChange={(e) => void onFile(e)} />
          <Button size="sm" variant="secondary" icon={<FileUp className="size-4" />} onClick={() => fileRef.current?.click()}>
            {t('رفع ملف CSV')}
          </Button>
        </div>
        {read && (
          <>
            <p className="text-sm text-slate-700 dark:text-slate-300">
              {t('{0} سطر صالح، {1} سطر به مشكلة', [formatCount(valid.length), formatCount(bad.length)])}
            </p>
            {bad.length > 0 && (
              <ul className="max-h-48 list-inside list-disc overflow-y-auto rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900">
                {bad.slice(0, 50).map((r) => (
                  <li key={r.line}>
                    {t('السطر {0}', [String(r.line)])}: {r.errors.length ? r.errors.join(' • ') : t('غير موجود في محافظك: {0}', [r.symbol ?? r.name ?? ''])}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {save.result && !save.result.dryRun && <Summary result={save.result} />}
        {save.result && <Issues issues={save.result.issues} label={(i) => (valid[i] ? t('السطر {0}', [String(valid[i]!.line)]) : t('صف {0}', [String(i + 1)]))} />}
        {save.result && <Warnings warnings={save.result.warnings} label={(i) => (valid[i] ? t('السطر {0}', [String(valid[i]!.line)]) : t('صف {0}', [String(i + 1)]))} />}
        <div className="flex justify-end">
          <Button icon={<Save className="size-4" />} loading={save.busy} disabled={!valid.length || bad.length > 0} onClick={() => void save.run()}>
            {t('حفظ {0} سعر', [formatCount(valid.length)])}
          </Button>
        </div>
        {bad.length > 0 && <p className="text-end text-xs text-slate-500">{t('صحّح الأسطر التي بها مشكلة أو احذفها أولاً: الحفظ للكل أو لا شيء.')}</p>}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- index readings during the session (to the second)

/** Paste an index's readings with their time (to the second); they play back in the index chart's «يوم بالثانية». */
export function IndexReadingsPanel() {
  const bulk = useBulkIndexCloses();
  const autoIdx = useAutoIndices();
  const [text, setText] = useState('');
  const [read, setRead] = useState<PriceTableRow[] | null>(null);
  const known = useMemo(() => new Set<string>(MARKET_BENCHMARKS.map((b) => b.id)), []);
  const autoById = useMemo(() => new Map((autoIdx.data ?? []).map((a) => [a.id, a])), [autoIdx.data]);
  const unknown = (r: PriceTableRow) => !r.benchmark || !known.has(r.benchmark);
  // An index whose values arrive automatically that day takes no typed reading.
  const automatic = (r: PriceTableRow) => Boolean(r.benchmark && r.date && autoOn({ autoPrices: autoById.get(r.benchmark) ?? null }, r.date));
  const valid = (read ?? []).filter((r) => !r.errors.length && !unknown(r) && !automatic(r));
  const bad = (read ?? []).filter((r) => r.errors.length || unknown(r) || automatic(r));
  const save = useCheckedSave(
    (dryRun) => bulk.mutateAsync({ dryRun, input: { method: 'paste', rows: valid.map((r) => ({ benchmark: r.benchmark!, date: r.date!, time: r.time, close: r.close! })) } }),
    () => (setText(''), setRead(null)),
  );
  return (
    <Card>
      <CardHeader title={t('قراءات المؤشرات خلال الجلسة')} subtitle={t('قيم المؤشر بوقتها، بالثانية لو حابب — تتشغّل في رسم المؤشر ← «يوم بالثانية».')} />
      <div className="flex flex-col gap-4 p-4 sm:p-5">
        <p className="text-xs text-slate-500">
          {t('الأعمدة: المؤشر، التاريخ، الوقت، القيمة (أو صف عناوين بأسماء الأعمدة). الوقت بتوقيت القاهرة: 11:00 أو 11:02:37 أو 2:30 PM، أو مع التاريخ (2026-12-14 11:02:37). الصف بدون وقت أو الساعة 14:30 هو قيمة إغلاق اليوم. القراءة بنفس الوقت تستبدل القديمة.')}
        </p>
        <TextAreaField
          label={t('البيانات')}
          rows={6}
          value={text}
          onChange={(e) => (setText(e.target.value), setRead(null), save.setResult(null))}
          dir="ltr"
          placeholder={'benchmark,date,time,close\nEGX30,2026-12-14,10:00:05,41250.5\nEGX30,2026-12-14,10:00:35,41262.1'}
        />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={!text.trim()} onClick={() => (setRead(readPriceTable(text, { kind: 'index', defaultDate: today() }).rows), save.setResult(null))}>
            {t('قراءة')}
          </Button>
        </div>
        {read && (
          <>
            <p className="text-sm text-slate-700 dark:text-slate-300">{t('{0} سطر صالح، {1} سطر به مشكلة', [formatCount(valid.length), formatCount(bad.length)])}</p>
            {bad.length > 0 && (
              <ul className="max-h-48 list-inside list-disc overflow-y-auto rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900">
                {bad.slice(0, 50).map((r) => (
                  <li key={r.line}>
                    {t('السطر {0}', [String(r.line)])}:{' '}
                    {r.errors.length ? r.errors.join(' • ') : unknown(r) ? t('مؤشر غير معروف: {0}', [r.benchmark ?? '']) : t('قيم {0} بتتسجل تلقائياً — مش محتاج تكتبها', [r.benchmark ?? ''])}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {save.result && !save.result.dryRun && <Summary result={save.result} />}
        {save.result && <Issues issues={save.result.issues} label={(i) => (valid[i] ? t('السطر {0}', [String(valid[i]!.line)]) : t('صف {0}', [String(i + 1)]))} />}
        <div className="flex justify-end">
          <Button icon={<Save className="size-4" />} loading={save.busy} disabled={!valid.length || bad.length > 0} onClick={() => void save.run()}>
            {t('حفظ {0} قراءة', [formatCount(valid.length)])}
          </Button>
        </div>
        {bad.length > 0 && <p className="text-end text-xs text-slate-500">{t('صحّح الأسطر التي بها مشكلة أو احذفها أولاً: الحفظ للكل أو لا شيء.')}</p>}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- reference series (bills, certificates, inflation)

export function ReferenceRatesPanel() {
  const q = useReferenceRates();
  const { save, remove } = useReferenceRateMutations();
  const toast = useToast();
  const [date, setDate] = useState(today());
  const [values, setValues] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | null>(null);
  if (q.isPending) return <SkeletonTable rows={6} columns={3} />;
  if (q.error) return <ErrorState message={errText(q.error)} onRetry={() => void q.refetch()} />;
  const filled = REFERENCE_SERIES.filter((s) => n(values[s.id] ?? ''));
  const submit = () =>
    save.mutate(
      { rows: filled.map((s) => ({ series: s.id, date, value: values[s.id]!.trim() })) },
      { onSuccess: (r) => (setValues({}), toast.success(t('تم حفظ {0} قيمة', [formatCount(r.saved)]))), onError: (e) => toast.error(errText(e)) },
    );
  return (
    <Card>
      <CardHeader
        title={t('المعايير المصرية')}
        subtitle={t('عائد أذون الخزانة والشهادات والتضخم كما تعلنها الجهات الرسمية — تُستخدم في قياس الأداء: هل البورصة كانت تستاهل المخاطرة؟ وما عائدك الحقيقي؟')}
      />
      <div className="flex flex-col gap-4 p-4 sm:p-5">
        <label className="flex w-44 flex-col gap-1 text-sm font-medium text-slate-700 dark:text-slate-300">
          {t('التاريخ')}
          <input type="date" className={input} value={date} max={today()} onChange={(e) => setDate(e.target.value)} dir="ltr" />
        </label>
        <ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200 dark:divide-slate-800 dark:ring-slate-800">
          {REFERENCE_SERIES.map((s) => {
            const points = q.data.series.find((x) => x.id === s.id)?.points ?? [];
            const last = points.at(-1);
            return (
              <li key={s.id} className="px-3 py-2.5">
                <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[1fr_auto_9rem]">
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">{t(s.label)}</p>
                    <p className="text-xs text-slate-500">{t(s.hint)}</p>
                  </div>
                  <button type="button" className="text-start text-xs text-slate-500 hover:underline" onClick={() => setOpen(open === s.id ? null : s.id)} aria-expanded={open === s.id}>
                    {last ? t('{0} قيمة، آخرها {1} في {2}', [formatCount(points.length), last.value.replace(/\.?0+$/, ''), formatDate(last.date)]) : t('لا توجد قيم بعد')}
                  </button>
                  <input className={input} inputMode="decimal" dir="ltr" aria-label={t(s.label)} value={values[s.id] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [s.id]: e.target.value }))} />
                </div>
                {open === s.id && points.length > 0 && (
                  <ul className="mt-2 max-h-48 overflow-y-auto rounded-lg bg-slate-50 p-2 text-xs dark:bg-slate-900/60">
                    {[...points].reverse().map((p) => (
                      <li key={p.date} className="flex items-center justify-between gap-2 py-0.5">
                        <span>
                          {formatDate(p.date)} —{' '}
                          <span className="font-semibold tabular-nums" dir="ltr">
                            {p.value.replace(/\.?0+$/, '')}
                          </span>
                        </span>
                        <button
                          type="button"
                          className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
                          aria-label={t('حذف قيمة {0}', [formatDate(p.date)])}
                          onClick={() => remove.mutate({ series: s.id, date: p.date }, { onError: (e) => toast.error(errText(e)) })}
                        >
                          <Trash2 className="size-3.5" aria-hidden />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
        <p className="text-xs text-slate-500">
          {q.data.usdEgp.length
            ? t('أسعار الدولار المسجلة: {0} يوم، آخرها {1} جنيه.', [formatCount(q.data.usdEgp.length), q.data.usdEgp.at(-1)!.value.replace(/\.?0+$/, '')])
            : t('لا توجد أسعار دولار مسجلة: العائد بالدولار يحتاجها.')}{' '}
          <Link to="/settings/preferences#exchange-rates" className="font-semibold text-brand-700 hover:underline dark:text-brand-300">
            {t('أسعار الصرف')}
          </Link>
        </p>
        <div className="flex justify-end">
          <Button icon={<Save className="size-4" />} loading={save.isPending} disabled={!filled.length} onClick={submit}>
            {t('حفظ {0} قيمة', [formatCount(filled.length)])}
          </Button>
        </div>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- index values

const GROUPS: { key: MarketBenchmarkGroup; label: string }[] = [
  { key: 'main', label: t('المؤشرات الرئيسية') },
  { key: 'shariah', label: t('الشريعة') },
  { key: 'sector', label: t('القطاعات') },
];

export function IndexValuesPanel() {
  const statuses = useBenchmarkStatuses();
  const autoIdx = useAutoIndices();
  const bulk = useBulkIndexCloses();
  const [date, setDate] = useState(today());
  const [group, setGroup] = useState<MarketBenchmarkGroup>('main');
  const [values, setValues] = useState<Record<string, string>>({});
  const [pasting, setPasting] = useState(false);
  const byId = useMemo(() => new Map((statuses.data ?? []).map((s) => [s.id, s])), [statuses.data]);
  const autoById = useMemo(() => new Map((autoIdx.data ?? []).map((a) => [a.id, a])), [autoIdx.data]);
  const isAuto = (id: string) => autoOn({ autoPrices: autoById.get(id) ?? null }, date);
  const filled = MARKET_BENCHMARKS.filter((b) => !isAuto(b.id) && n(values[b.id] ?? ''));
  const save = useCheckedSave(
    (dryRun) => bulk.mutateAsync({ dryRun, input: { method: 'bulk', rows: filled.map((b) => ({ benchmark: b.id, date, time: null, close: values[b.id]!.trim() })) } }),
    () => setValues({}),
  );
  if (statuses.isPending) return <SkeletonTable rows={6} columns={3} />;
  if (statuses.error) return <ErrorState message={errText(statuses.error)} onRetry={() => void statuses.refetch()} />;
  const list = MARKET_BENCHMARKS.filter((b) => b.group === group);
  const last = (s: BenchmarkStatus | undefined) => s?.last ?? s?.manualLast ?? null;
  return (
    <Card>
      <CardHeader title={t('قيم المؤشرات')} subtitle={t('قيم الإغلاق بالنقاط كما تنشرها البورصة — تُستخدم في المقارنة بمحافظك. لا يُخترع أي رقم: المؤشر بلا قيم يظهر بلا مقارنة.')} />
      <div className="flex flex-col gap-4 p-4 sm:p-5">
        {autoById.size > 0 && (
          <p className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
            {t('{0} بتتسجل تلقائياً كل 15 دقيقة أثناء الجلسة وقيمة الإغلاق بعدها. باقي المؤشرات بتكتبها بنفسك.', [[...autoById.keys()].join(' · ')])}
          </p>
        )}
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-sm font-medium text-slate-700 dark:text-slate-300">
            {t('التاريخ')}
            <input type="date" className={cn(input, 'w-44')} value={date} max={today()} onChange={(e) => (save.setResult(null), setDate(e.target.value))} dir="ltr" />
          </label>
          <div role="tablist" aria-label={t('مجموعة المؤشرات')} className={segmented}>
            {GROUPS.map((g) => (
              <button key={g.key} role="tab" aria-selected={group === g.key} className={cn(segment(group === g.key), 'px-3 py-1.5 text-sm')} onClick={() => setGroup(g.key)}>
                {g.label}
              </button>
            ))}
          </div>
          <Button size="sm" variant="secondary" className="ms-auto" icon={<ClipboardPaste className="size-4" />} onClick={() => setPasting(true)}>
            {t('لصق من Excel')}
          </Button>
        </div>
        <ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200 dark:divide-slate-800 dark:ring-slate-800">
          {list.map((b) => {
            const s = byId.get(b.id);
            const l = last(s);
            const auto = isAuto(b.id);
            return (
              <li key={b.id} className="grid grid-cols-1 items-center gap-2 px-3 py-2.5 sm:grid-cols-[1fr_auto_10rem]">
                <div>
                  <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-white">
                    <span dir="ltr">{b.name}</span>
                    {auto && (
                      <Badge tone="success" dot={false}>
                        {t('تلقائي')}
                      </Badge>
                    )}
                  </p>
                  <p className="text-xs text-slate-500">{t(b.description)}</p>
                </div>
                <p className="text-xs text-slate-500">
                  {l ? (
                    <>
                      <span className="font-semibold tabular-nums text-slate-700 dark:text-slate-200" dir="ltr">
                        {l.close}
                      </span>{' '}
                      · {formatDate(l.date)}
                    </>
                  ) : (
                    t('لا توجد قيم بعد')
                  )}
                </p>
                <input
                  className={input}
                  inputMode="decimal"
                  dir="ltr"
                  aria-label={t('قيمة {0}', [b.name])}
                  placeholder={auto ? t('تلقائي') : undefined}
                  disabled={auto}
                  value={auto ? '' : (values[b.id] ?? '')}
                  onChange={(e) => (save.setResult(null), setValues((v) => ({ ...v, [b.id]: e.target.value })))}
                />
              </li>
            );
          })}
        </ul>
        {save.result && !save.result.dryRun && <Summary result={save.result} />}
        {save.result && <Issues issues={save.result.issues} label={(i) => filled[i]?.name ?? t('صف {0}', [String(i + 1)])} />}
        <div className="flex justify-end">
          <Button icon={<Save className="size-4" />} loading={save.busy} disabled={!filled.length} onClick={() => void save.run()}>
            {t('حفظ {0} قيمة', [formatCount(filled.length)])}
          </Button>
        </div>
      </div>
      {pasting && (
        <PasteModal
          kind="index"
          defaultDate={date}
          onClose={() => setPasting(false)}
          onRows={(rows) => {
            const known = new Set<string>(MARKET_BENCHMARKS.map((b) => b.id));
            const next = { ...values };
            let used = 0;
            const unmatched: string[] = [];
            for (const r of rows) {
              if (r.errors.length) continue;
              if (!r.benchmark || !known.has(r.benchmark)) {
                unmatched.push(r.benchmark ?? `#${r.line}`);
                continue;
              }
              if ((r.date && r.date !== date) || isAuto(r.benchmark)) continue;
              next[r.benchmark] = r.close ?? '';
              used++;
            }
            setValues(next);
            return { used, unmatched };
          }}
        />
      )}
    </Card>
  );
}
