/**
 * Strategy Lab — historical prices: sources, the CSV import (preview, your
 * identity decisions, then one atomic confirm), import history with undo
 * (refused while a saved experiment uses the import), and each stock's
 * series per source. Imported prices feed only the Strategy Lab.
 */
import {
  PRICE_SOURCE_KINDS,
  type InstrumentDecision,
  type PreviewInstrument,
  type PriceAdjustmentDeclaration,
  type PriceDateFormatChoice,
  type PriceImportMode,
  type PriceImportPreview,
  type PriceInstrument,
  type PriceRowError,
  type PriceSourceKind,
  priceFileErrorText,
  priceRowErrorText,
  t,
} from '@pfm/shared';
import { AlertTriangle, Database, FileUp, Trash2, Undo2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Card';
import { SelectField, TextField } from '../../components/ui/Field';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { intelligenceHeading, intelligencePanel } from '../investments/intelligence';
import { fileBase64, newRequestId, previewPriceFile, useInstruments, useLabMutations, usePriceImports, useSeries, useSources } from './api';
import { adjustmentText, basisOfIdentityText, dateFormatText, evidenceText, identityText, modeText, sourceKindText, statusText } from './labels';
import { StackedTable } from '../../components/ui/StackedTable';

const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : t('حدث خطأ غير متوقع'));
const muted = 'text-xs leading-5 text-slate-500';
const tableWrap = 'relative -mx-4 overflow-x-auto sm:mx-0';
const th = 'px-3 py-2 text-start font-medium';
const td = 'px-3 py-2';
const num = 'num whitespace-nowrap';

export function DataTab() {
  return (
    <div className="flex flex-col gap-4">
      <SourcesPanel />
      <ImportPanel />
      <ImportsPanel />
      <InstrumentsPanel />
    </div>
  );
}

// ---------------------------------------------------------------- sources

function SourcesPanel() {
  const q = useSources();
  const { createSource, updateSource, deleteSource } = useLabMutations();
  const toast = useToast();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<PriceSourceKind>('exchange');
  const [url, setUrl] = useState('');
  const [error, setError] = useState<Record<string, string>>({});
  const add = (e: FormEvent) => {
    e.preventDefault();
    createSource.mutate(
      { name, kind, url: url || null, notes: null },
      {
        onSuccess: () => (setName(''), setUrl(''), setError({}), toast.success(t('أُضيف المصدر'))),
        onError: (err) => (err instanceof ApiError && err.fields ? setError(err.fields) : toast.error(errMsg(err))),
      },
    );
  };
  return (
    <section aria-label={t('مصادر الأسعار')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
      <div>
        <h2 className={intelligenceHeading}>{t('مصادر الأسعار')}</h2>
        <p className={muted}>{t('من أين جاءت الأسعار التي تستوردها. لكل مصدر سلسلته الخاصة، ولا تُخلط المصادر في تجربة واحدة.')}</p>
      </div>
      {q.isPending ? (
        <Skeleton className="h-16 rounded-xl" />
      ) : q.isError ? (
        <ErrorState message={errMsg(q.error)} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <p className={muted}>{t('لا توجد مصادر بعد. أضف مصدرًا قبل أول استيراد.')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-slate-100 dark:divide-slate-800">
          {q.data.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="min-w-0">
                <span className="font-semibold text-slate-900 dark:text-white">{s.name}</span> <span className={muted}>{sourceKindText(s.kind)}</span>
                {s.archivedAt && <Badge tone="neutral">{t('مؤرشف')}</Badge>}
                <span className={cn(muted, 'block')}>{t('{0} استيراد · {1} تجربة', [s.imports, s.experiments])}</span>
              </span>
              <span className="flex gap-1">
                <Button size="sm" variant="ghost" onClick={() => updateSource.mutate({ id: s.id, name: s.name, kind: s.kind, url: s.url, notes: s.notes, archived: !s.archivedAt }, { onError: (e) => toast.error(errMsg(e)) })}>
                  {s.archivedAt ? t('إلغاء الأرشفة') : t('أرشفة')}
                </Button>
                {s.imports === 0 && s.experiments === 0 && (
                  <Button size="icon-sm" variant="ghost" aria-label={t('حذف المصدر {0}', [s.name])} icon={<Trash2 className="size-4" />} onClick={() => deleteSource.mutate(s.id, { onError: (e) => toast.error(errMsg(e)) })} />
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={add} className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_11rem_minmax(0,1fr)_auto]">
        <TextField label={t('اسم المصدر')} value={name} onChange={(e) => setName(e.target.value)} error={error['name']} required maxLength={120} placeholder={t('مثال: نشرة البورصة اليومية')} />
        <SelectField label={t('النوع')} value={kind} onChange={(e) => setKind(e.target.value as PriceSourceKind)}>
          {PRICE_SOURCE_KINDS.map((k) => (
            <option key={k} value={k}>{sourceKindText(k)}</option>
          ))}
        </SelectField>
        <TextField label={t('الرابط (اختياري)')} value={url} onChange={(e) => setUrl(e.target.value)} error={error['url']} dir="ltr" placeholder="https://" />
        <Button type="submit" loading={createSource.isPending}>{t('إضافة')}</Button>
      </form>
    </section>
  );
}

// ---------------------------------------------------------------- import

type Decision = { action: 'existing'; instrumentId: number } | { action: 'create_reference' } | { action: 'declare'; name: string; isin: string; listedOn: string; delistedOn: string } | { action: 'skip' } | null;

function initialDecision(i: PreviewInstrument): Decision {
  if (i.identity.kind === 'isin_match') return { action: 'existing', instrumentId: i.identity.instrumentId };
  if (i.identity.kind === 'conflict' || i.basisConflict) return { action: 'skip' };
  if (i.identity.kind === 'declare') return { action: 'declare', name: i.identity.name ?? '', isin: i.identity.isin ?? '', listedOn: '', delistedOn: '' };
  return null;
}

export function ImportPanel() {
  const sources = useSources();
  const { confirmImport } = useLabMutations();
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [sourceId, setSourceId] = useState('');
  const [adjustment, setAdjustment] = useState<PriceAdjustmentDeclaration | ''>('');
  const [dateFormat, setDateFormat] = useState<PriceDateFormatChoice>('auto');
  const [symbol, setSymbol] = useState('');
  const [priceIsClose, setPriceIsClose] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<PriceImportPreview | null>(null);
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [mode, setMode] = useState<PriceImportMode>('add_missing');
  const [requestId, setRequestId] = useState(newRequestId);
  const active = (sources.data ?? []).filter((s) => !s.archivedAt);
  const ready = file && sourceId && adjustment;
  const query = () => ({ fileName: file!.name, sourceId: Number(sourceId), adjustment: adjustment as PriceAdjustmentDeclaration, dateFormat, symbol: symbol.trim() || null, priceIsClose });

  const runPreview = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      const p = await previewPriceFile(file, query());
      setPreview(p);
      setDecisions(p.ok ? Object.fromEntries(p.instruments.map((i) => [i.symbol, initialDecision(i)])) : {});
      setMode('add_missing');
      setRequestId(newRequestId());
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  const reset = () => (setPreview(null), setFile(null), setDecisions({}));
  const undecided = preview?.ok ? preview.instruments.filter((i) => !decisions[i.symbol] || (decisions[i.symbol]!.action === 'declare' && !(decisions[i.symbol] as { name: string }).name.trim())) : [];
  const confirm = async () => {
    if (!preview?.ok || !file) return;
    const list: InstrumentDecision[] = preview.instruments.map((i) => {
      const d = decisions[i.symbol]!;
      if (d.action === 'declare') return { symbol: i.symbol, action: 'declare', name: d.name.trim(), isin: d.isin.trim() || null, listedOn: d.listedOn || null, delistedOn: d.delistedOn || null };
      return { symbol: i.symbol, ...d } as InstrumentDecision;
    });
    confirmImport.mutate(
      { ...query(), content: await fileBase64(file), mode, requestId, decisions: list },
      {
        onSuccess: (r) => (toast.success(t('استُورد {0} سعرًا ({1} موجود بالفعل أو متخطى، {2} مرفوض)', [r.bars, r.skipped, r.rejected])), reset()),
        onError: (err) => toast.error(errMsg(err)),
      },
    );
  };

  return (
    <section aria-label={t('استيراد أسعار تاريخية')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
      <div>
        <h2 className={intelligenceHeading}>{t('استيراد أسعار تاريخية (CSV)')}</h2>
        <p className={muted}>
          {t('أعمدة مطلوبة: الرمز والتاريخ والإغلاق؛ اختيارية: الافتتاح والأعلى والأدنى والحجم وISIN والاسم. عمود "الإغلاق المعدل" لا يُقرأ. لا يُكتب شيء قبل التأكيد، ولا يُستبدل أي سعر تلقائيًا.')}
        </p>
      </div>
      {!active.length && !sources.isPending ? (
        <p className="text-sm text-amber-700 dark:text-amber-300">{t('أضف مصدر أسعار أولًا.')}</p>
      ) : (
        <form onSubmit={runPreview} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700 dark:text-slate-200">{t('ملف CSV')}</span>
            <input type="file" accept=".csv,text/csv" className="text-sm file:me-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 dark:file:bg-slate-800" onChange={(e) => (setFile(e.target.files?.[0] ?? null), setPreview(null))} />
          </label>
          <SelectField label={t('المصدر')} value={sourceId} onChange={(e) => (setSourceId(e.target.value), setPreview(null))} required>
            <option value="">{t('اختر…')}</option>
            {active.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </SelectField>
          <SelectField label={t('أساس الأسعار في الملف')} value={adjustment} onChange={(e) => (setAdjustment(e.target.value as PriceAdjustmentDeclaration), setPreview(null))} required hint={t('مطلوب: لا يوجد خيار "لا أعرف".')}>
            <option value="">{t('اختر…')}</option>
            <option value="as_traded">{adjustmentText('as_traded')}</option>
            <option value="source_adjusted">{adjustmentText('source_adjusted')}</option>
          </SelectField>
          <SelectField label={t('صيغة التاريخ')} value={dateFormat} onChange={(e) => (setDateFormat(e.target.value as PriceDateFormatChoice), setPreview(null))}>
            {(['auto', 'iso', 'ymd_slash', 'dmy', 'mdy'] as const).map((f) => (
              <option key={f} value={f}>{dateFormatText(f)}</option>
            ))}
          </SelectField>
          <TextField label={t('سهم واحد للملف كله (اختياري)')} hint={t('إن لم يكن في الملف عمود للرمز')} value={symbol} onChange={(e) => (setSymbol(e.target.value.toUpperCase()), setPreview(null))} dir="ltr" maxLength={20} />
          <label className="flex items-center gap-2 self-end text-sm text-slate-700 dark:text-slate-200">
            <input type="checkbox" checked={priceIsClose} onChange={(e) => (setPriceIsClose(e.target.checked), setPreview(null))} />
            {t('عمود "price" هو سعر الإغلاق')}
          </label>
          <div className="sm:col-span-2 lg:col-span-3">
            <Button type="submit" icon={<FileUp className="size-4" />} loading={busy} disabled={!ready}>{t('معاينة (لا يُحفظ شيء)')}</Button>
          </div>
        </form>
      )}
      {preview && <PreviewView preview={preview} decisions={decisions} setDecision={(s, d) => setDecisions((x) => ({ ...x, [s]: d }))} mode={mode} setMode={setMode} />}
      {preview?.ok && (
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
          <Button onClick={() => void confirm()} loading={confirmImport.isPending} disabled={!preview.canConfirm || undecided.length > 0}>{t('تأكيد الاستيراد')}</Button>
          <Button variant="ghost" onClick={reset}>{t('إلغاء')}</Button>
          {undecided.length > 0 && <span className="text-xs text-amber-700 dark:text-amber-300">{t('حدد ما يتم مع: {0}', [undecided.map((i) => i.symbol).join(t('، '))])}</span>}
        </div>
      )}
    </section>
  );
}

function PreviewView({ preview: p, decisions, setDecision, mode, setMode }: { preview: PriceImportPreview; decisions: Record<string, Decision>; setDecision: (s: string, d: Decision) => void; mode: PriceImportMode; setMode: (m: PriceImportMode) => void }) {
  if (!p.ok) return <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">{t('لا يمكن قراءة الملف: {0}', [priceFileErrorText(p.error)])}</p>;
  return (
    <div className="flex flex-col gap-3">
      {p.sameFile && (
        <p className="flex items-start gap-1.5 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          {t('هذا الملف استُورد من نفس المصدر في {0}؛ كل صفوفه موجودة. تراجع عن ذلك الاستيراد أولًا إن أردت تحميله من جديد.', [formatTimestamp(p.sameFile.createdAt)])}
        </p>
      )}
      <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        {[
          [t('الصفوف'), p.totalRows],
          [t('مقبولة'), p.accepted],
          [t('مرفوضة'), p.rejectedTotal],
          [t('مكررة مطابقة'), p.duplicates],
        ].map(([k, v]) => (
          <div key={String(k)} className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-800/50">
            <dt className={muted}>{k}</dt>
            <dd className="num font-bold text-slate-900 dark:text-white">{v}</dd>
          </div>
        ))}
      </dl>
      <p className={muted}>
        {t('صيغة التاريخ: {0} · الفاصل: {1} · أعمدة مقروءة: {2}', [dateFormatText(p.dateFormat), p.separator, Object.keys(p.columns.mapped).join(', ')])}
        {p.columns.refused.length > 0 && ` · ${t('مرفوضة: {0}', [p.columns.refused.join(', ')])}`}
        {p.columns.ignored.length > 0 && ` · ${t('متجاهلة: {0}', [p.columns.ignored.join(', ')])}`}
      </p>
      {p.instruments.map((i) => (
        <PreviewInstrumentCard key={i.symbol} item={i} decision={decisions[i.symbol] ?? null} onDecide={(d) => setDecision(i.symbol, d)} />
      ))}
      {p.modeRequired && (
        <fieldset className="flex flex-col gap-1 rounded-lg bg-amber-50 px-3 py-2 text-sm dark:bg-amber-500/10">
          <legend className="font-semibold text-amber-800 dark:text-amber-200">{t('توجد أسعار مختلفة عن المسجلة من نفس المصدر. اختر:')}</legend>
          {(['add_missing', 'correction'] as const).map((m) => (
            <label key={m} className="flex items-center gap-2">
              <input type="radio" name="mode" checked={mode === m} onChange={() => setMode(m)} />
              {modeText(m)}
            </label>
          ))}
          <span className={muted}>{t('في الحالتين لا يُحذف أي سعر: القديم يبقى محفوظًا، والتواريخ الغائبة عن الملف الجديد تبقى كما هي.')}</span>
        </fieldset>
      )}
      {p.rejectedTotal > 0 && (
        <details>
          <summary className="cursor-pointer text-sm font-semibold text-rose-700 dark:text-rose-300">{t('الصفوف المرفوضة ({0})', [p.rejectedTotal])}</summary>
          <p className={muted}>{(Object.entries(p.rejectedCounts) as [PriceRowError, number][]).map(([k, n]) => `${priceRowErrorText(k)}: ${n}`).join(' · ')}</p>
          <StackedTable className={tableWrap}>
            <table className="w-full min-w-[480px] text-xs">
              <thead>
                <tr className="text-slate-500">
                  <th className={th}>{t('السطر')}</th>
                  <th className={th}>{t('الرمز')}</th>
                  <th className={th}>{t('التاريخ')}</th>
                  <th className={th}>{t('السبب')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {p.rejected.map((r) => (
                  <tr key={r.line}>
                    <td className={cn(td, num)}>{r.line}</td>
                    <td className={td} dir="ltr">{r.symbol ?? '—'}</td>
                    <td className={cn(td, num)}>{r.date ?? '—'}</td>
                    <td className={td}>{r.reasons.map(priceRowErrorText).join('، ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </StackedTable>
          {p.rejectedTotal > p.rejected.length && <p className={muted}>{t('يظهر أول {0} فقط.', [p.rejected.length])}</p>}
        </details>
      )}
    </div>
  );
}

function PreviewInstrumentCard({ item: i, decision, onDecide }: { item: PreviewInstrument; decision: Decision; onDecide: (d: Decision) => void }) {
  const name = (id: number) => {
    const c = i.candidates.find((x) => x.id === id);
    return c ? `${c.name} (${c.symbol}${c.listedOn || c.delistedOn ? `، ${c.listedOn ?? '…'} – ${c.delistedOn ?? '…'}` : ''})` : `#${id}`;
  };
  const c = i.coverage;
  const blocked = i.identity.kind === 'conflict' || i.basisConflict;
  const choice = decision?.action ?? '';
  return (
    <div className="flex flex-col gap-2 rounded-xl p-3 ring-1 ring-inset ring-slate-200/80 dark:ring-slate-700">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-bold text-slate-900 dark:text-white" dir="ltr">{i.symbol}</span>
        <span className={muted}>{t('{0} صف · {1} – {2}', [i.rows, c.firstDate ? formatShortDate(c.firstDate) : '—', c.lastDate ? formatShortDate(c.lastDate) : '—'])}</span>
      </div>
      <p className={cn('text-sm', blocked ? 'text-rose-700 dark:text-rose-300' : 'text-slate-700 dark:text-slate-200')}>{identityText(i.identity, name)}</p>
      {i.basisConflict && <p className="text-sm text-rose-700 dark:text-rose-300">{t('أسعار هذا السهم من نفس المصدر مسجلة بأساس تسعير آخر؛ لا يُخلط الأساسان. سجّل الملف كمصدر منفصل أو تخطَّ الرمز.')}</p>}
      {!blocked && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <SelectField
            label={t('الإجراء')}
            value={choice === 'existing' ? `existing:${(decision as { instrumentId: number }).instrumentId}` : choice}
            onChange={(e) => {
              const v = e.target.value;
              if (v.startsWith('existing:')) onDecide({ action: 'existing', instrumentId: Number(v.slice(9)) });
              else if (v === 'create_reference') onDecide({ action: 'create_reference' });
              else if (v === 'declare') onDecide({ action: 'declare', name: i.identity.kind === 'declare' ? (i.identity.name ?? '') : i.identity.kind === 'reference' ? i.identity.name : '', isin: i.identity.kind === 'declare' ? (i.identity.isin ?? '') : '', listedOn: '', delistedOn: '' });
              else if (v === 'skip') onDecide({ action: 'skip' });
              else onDecide(null);
            }}
          >
            <option value="">{t('اختر…')}</option>
            {(i.identity.kind === 'isin_match' || i.identity.kind === 'confirm') && <option value={`existing:${i.identity.instrumentId}`}>{t('نعم، هذه الصفوف لـ {0}', [name(i.identity.instrumentId)])}</option>}
            {i.identity.kind === 'ambiguous' && i.identity.candidateIds.map((id) => <option key={id} value={`existing:${id}`}>{name(id)}</option>)}
            {i.identity.kind === 'reference' && <option value="create_reference">{t('إنشاء السهم من القائمة الحالية')}</option>}
            {(i.identity.kind === 'declare' || i.identity.kind === 'reference' || i.identity.kind === 'ambiguous') && <option value="declare">{t('تعريف سهم تاريخي')}</option>}
            <option value="skip">{t('تخطي هذا الرمز')}</option>
          </SelectField>
          {decision?.action === 'declare' && (
            <div className="grid grid-cols-2 gap-2 sm:col-span-2">
              <TextField label={t('اسم الشركة')} required value={decision.name} onChange={(e) => onDecide({ ...decision, name: e.target.value })} />
              <TextField label="ISIN" value={decision.isin} onChange={(e) => onDecide({ ...decision, isin: e.target.value.toUpperCase() })} dir="ltr" maxLength={12} />
              <TextField label={t('تاريخ الإدراج')} type="date" value={decision.listedOn} onChange={(e) => onDecide({ ...decision, listedOn: e.target.value })} />
              <TextField label={t('تاريخ الشطب (إن وُجد)')} type="date" value={decision.delistedOn} onChange={(e) => onDecide({ ...decision, delistedOn: e.target.value })} />
            </div>
          )}
        </div>
      )}
      <ul className="flex flex-col gap-0.5 text-xs text-slate-600 dark:text-slate-300">
        <li>{t('الحقول: افتتاح {0}، أعلى {1}، أدنى {2}، حجم {3} من {4} يوم', [c.fields.open, c.fields.high, c.fields.low, c.fields.volume, c.bars])}</li>
        <li>{t('أيام تداول بلا سعر بين أول وآخر تاريخ: {0} · أطول فجوة: {1}', [c.missingTradingDays, c.longestGap])}</li>
        {c.gaps.map((g) => (
          <li key={g.from} className="text-amber-700 dark:text-amber-300">{t('فجوة {0} يوم تداول ({1} – {2}): إيقاف محتمل أو بيانات ناقصة', [g.missingTradingDays, formatShortDate(g.from), formatShortDate(g.to)])}</li>
        ))}
        {c.largeMoves.map((m) => (
          <li key={m.date} className="text-amber-700 dark:text-amber-300">{t('تغير {0}% في {1}: قد يكون تجزئة أو أسهمًا مجانية غير مسجلة', [m.percent, formatShortDate(m.date)])}</li>
        ))}
        {i.outsidePeriod > 0 && <li className="text-amber-700 dark:text-amber-300">{t('{0} صف خارج فترة إدراج السهم سيُرفض', [i.outsidePeriod])}</li>}
        {i.diff && (
          <li>
            {t('مقارنة بنفس المصدر: {0} تاريخ جديد، {1} مختلف، {2} مطابق، {3} موجود سابقًا وغائب عن الملف (لن يُحذف)', [i.diff.added.length, i.diff.changedTotal, i.diff.identical, i.diff.missingFromFile.length])}
          </li>
        )}
        {i.crossSource.map((x) => (
          <li key={x.sourceId}>{t('مقارنة بمصدر {0}: {1} يوم مشترك، {2} يختلف بأكثر من 0.5%{3}', [x.sourceName, x.summary.overlapDays, x.summary.differingDays, x.summary.largest ? t('، أكبر فرق {0}% في {1}', [x.summary.largest.percent, formatShortDate(x.summary.largest.date)]) : ''])}</li>
        ))}
      </ul>
      {i.diff && i.diff.changed.length > 0 && (
        <StackedTable className={tableWrap}>
          <table className="w-full min-w-[420px] text-xs">
            <thead>
              <tr className="text-slate-500">
                <th className={th}>{t('التاريخ')}</th>
                <th className={th}>{t('الإغلاق المسجل')}</th>
                <th className={th}>{t('الإغلاق في الملف')}</th>
                <th className={th}>{t('الفرق')}</th>
              </tr>
            </thead>
            <tbody>
              {i.diff.changed.map((ch) => (
                <tr key={ch.date} className={ch.highlighted ? 'bg-amber-50 dark:bg-amber-500/10' : ''}>
                  <td className={cn(td, num)}>{ch.date}</td>
                  <td className={cn(td, num)}>{ch.before.close}</td>
                  <td className={cn(td, num)}>{ch.after.close}</td>
                  <td className={cn(td, num)} dir="ltr">{ch.closePercent}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </StackedTable>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- history

function ImportsPanel() {
  const q = usePriceImports();
  const { undoImport } = useLabMutations();
  const toast = useToast();
  return (
    <section aria-label={t('سجل الاستيراد')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
      <h2 className={intelligenceHeading}>{t('سجل استيراد الأسعار')}</h2>
      {q.isPending ? (
        <Skeleton className="h-16 rounded-xl" />
      ) : q.isError ? (
        <ErrorState message={errMsg(q.error)} onRetry={() => void q.refetch()} />
      ) : !q.data.length ? (
        <EmptyState compact icon={<Database />} title={t('لا توجد استيرادات بعد')} />
      ) : (
        <ul className="flex flex-col divide-y divide-slate-100 dark:divide-slate-800">
          {q.data.map((b) => (
            <li key={b.importBatchId} className="flex flex-wrap items-start justify-between gap-2 py-2.5">
              <span className="min-w-0 text-sm">
                <span className="font-semibold text-slate-900 dark:text-white">{b.fileName}</span>{' '}
                {b.status === 'undone' ? <Badge tone="neutral">{t('تم التراجع')}</Badge> : b.status === 'partial' ? <Badge tone="warning">{t('جزئي')}</Badge> : <Badge tone="success">{t('مكتمل')}</Badge>}
                <span className={cn(muted, 'block')}>
                  {t('مستورد: {0}، {1}', [b.sourceName, formatTimestamp(b.createdAt)])} · {adjustmentText(b.adjustment)} · {modeText(b.mode)}
                </span>
                <span className={cn(muted, 'block')}>
                  {t('{0} سعر · {1} – {2} · {3}', [b.bars, formatShortDate(b.firstDate), formatShortDate(b.lastDate), b.instruments.map((i) => i.symbol).join(', ')])} · <span dir="ltr" className="font-mono">{b.fileHash.slice(0, 12)}</span>
                </span>
                {b.usedBy.length > 0 && <span className="block text-xs text-amber-700 dark:text-amber-300">{t('تستخدمه {0} تجربة محفوظة؛ لا يمكن التراجع عنه قبل حذفها.', [b.usedBy.length])}</span>}
              </span>
              {b.status !== 'undone' && (
                <Button size="sm" variant="ghost" icon={<Undo2 className="size-4" />} disabled={b.usedBy.length > 0} loading={undoImport.isPending && undoImport.variables === b.importBatchId} onClick={() => undoImport.mutate(b.importBatchId, { onSuccess: () => toast.success(t('تم التراجع عن الاستيراد')), onError: (e) => toast.error(errMsg(e)) })}>
                  {t('تراجع')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- instruments and series

function InstrumentsPanel() {
  const q = useInstruments();
  const { deleteInstrument } = useLabMutations();
  const toast = useToast();
  const [view, setView] = useState<{ instrument: PriceInstrument; sourceId: number } | null>(null);
  return (
    <section aria-label={t('الأسهم والأسعار المستوردة')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
      <div>
        <h2 className={intelligenceHeading}>{t('الأسهم والأسعار المستوردة')}</h2>
        <p className={muted}>{t('هذه الأسعار للمختبر فقط: لا تدخل في قيمة محافظك ولا أرباحها ولا الرسوم البيانية ولا الماسح.')}</p>
      </div>
      {q.isPending ? (
        <Skeleton className="h-16 rounded-xl" />
      ) : q.isError ? (
        <ErrorState message={errMsg(q.error)} onRetry={() => void q.refetch()} />
      ) : !q.data.length ? (
        <p className={muted}>{t('لا توجد أسهم بعد؛ تُنشأ عند تأكيد استيراد.')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-slate-100 dark:divide-slate-800">
          {q.data.map((i) => (
            <li key={i.id} className="flex flex-col gap-1 py-2.5 text-sm">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-slate-900 dark:text-white" dir="ltr">{i.symbol}</span>
                <span className="text-slate-700 dark:text-slate-200">{i.name}</span>
                <Badge tone={i.status === 'delisted' ? 'warning' : 'neutral'}>{statusText(i.status)}</Badge>
                {i.identityBasis === 'user_declared' && <Badge tone="info">{t('سهم عرّفته بنفسك')}</Badge>}
                {i.series.length === 0 && <Button size="icon-sm" variant="ghost" aria-label={t('حذف {0}', [i.symbol])} icon={<Trash2 className="size-4" />} onClick={() => deleteInstrument.mutate(i.id, { onError: (e) => toast.error(errMsg(e)) })} />}
              </span>
              <span className={muted}>
                {t('الهوية: {0}، بدليل {1}', [basisOfIdentityText(i.identityBasis), evidenceText(i.identityEvidence)])}
                {i.isin && <> · ISIN <span dir="ltr">{i.isin}</span></>}
                {(i.listedOn || i.delistedOn) && ` · ${t('فترة الإدراج {0} – {1}', [i.listedOn ?? '…', i.delistedOn ?? '…'])}`}
              </span>
              <span className="flex flex-wrap gap-2">
                {i.series.map((s) => (
                  <button key={s.sourceId} type="button" className="rounded-lg px-2 py-1 text-xs ring-1 ring-inset ring-slate-200 hover:bg-slate-50 dark:ring-slate-700 dark:hover:bg-slate-800" onClick={() => setView({ instrument: i, sourceId: s.sourceId })}>
                    {t('{0}: {1} يوم، {2} – {3}، {4}', [s.sourceName, s.bars, formatShortDate(s.firstDate), formatShortDate(s.lastDate), adjustmentText(s.adjustment)])}
                  </button>
                ))}
              </span>
            </li>
          ))}
        </ul>
      )}
      {view && <SeriesPanel instrumentId={view.instrument.id} sourceId={view.sourceId} onClose={() => setView(null)} />}
    </section>
  );
}

function SeriesPanel({ instrumentId, sourceId, onClose }: { instrumentId: number; sourceId: number; onClose: () => void }) {
  const q = useSeries(instrumentId, sourceId);
  if (q.isPending) return <Skeleton className="h-40 rounded-xl" />;
  if (q.isError) return <ErrorState message={errMsg(q.error)} onRetry={() => void q.refetch()} />;
  const s = q.data;
  const recent = [...s.bars].reverse().slice(0, 60);
  return (
    <div className="flex flex-col gap-2 rounded-xl p-3 ring-1 ring-inset ring-slate-200 dark:ring-slate-700">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-slate-900 dark:text-white">{t('سلسلة {0} من هذا المصدر', [s.instrument.symbol])}</span>
        <Button size="sm" variant="ghost" onClick={onClose}>{t('إغلاق')}</Button>
      </div>
      <p className={muted}>
        {t('{0} يوم · أيام تداول بلا سعر {1} · فجوات طويلة {2} · قيم مستبدلة بالتصحيح {3}', [s.coverage.bars, s.coverage.missingTradingDays, s.coverage.gaps.length, s.superseded])}
      </p>
      <StackedTable className={tableWrap}>
        <table className="w-full min-w-[520px] text-xs">
          <thead>
            <tr className="text-slate-500">
              <th className={th}>{t('التاريخ')}</th>
              <th className={th}>{t('الافتتاح')}</th>
              <th className={th}>{t('الأعلى')}</th>
              <th className={th}>{t('الأدنى')}</th>
              <th className={th}>{t('الإغلاق')}</th>
              <th className={th}>{t('الحجم')}</th>
              <th className={th}>{t('الاستيراد')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {recent.map((b) => (
              <tr key={b.date}>
                <td className={cn(td, num)}>{b.date}</td>
                {[b.open, b.high, b.low, b.close, b.volume].map((v, k) => (
                  <td key={k} className={cn(td, num)}>{v ?? '—'}</td>
                ))}
                <td className={cn(td, num)}>#{b.importBatchId}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </StackedTable>
      {s.bars.length > recent.length && <p className={muted}>{t('أحدث {0} يوم من {1}.', [recent.length, s.bars.length])}</p>}
    </div>
  );
}
