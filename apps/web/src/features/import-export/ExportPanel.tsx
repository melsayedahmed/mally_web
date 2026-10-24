import { EXPORT_RANGE_LABELS, EXPORT_RANGES, EXPORT_SCOPES, type ExportFormat, type ExportRangePreset, type ExportScope } from '@pfm/shared';
import { Archive, Download, FileSpreadsheet, FileText, FileType2, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Card, CardHeader } from '../../components/ui/Card';
import { TextField } from '../../components/ui/Field';
import { segment, segmented } from '../../components/ui/Filters';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { downloadFile } from './api';
import { t, translateText } from '@pfm/shared';

const FORMATS: { key: ExportFormat; label: string; hint: string; icon: typeof FileText }[] = [
  { key: 'xlsx', label: 'Excel', hint: t('ورقة ملخص + ورقة لكل نوع بيانات'), icon: FileSpreadsheet },
  { key: 'csv', label: 'CSV', hint: t('ملف لكل نوع (ZIP عند اختيار أكثر من نوع)'), icon: FileText },
  { key: 'pdf', label: 'PDF', hint: t('تقرير مالي جاهز للطباعة والمشاركة'), icon: FileType2 },
];

const SCOPES = Object.entries(EXPORT_SCOPES) as [ExportScope, (typeof EXPORT_SCOPES)[ExportScope]][];

export function ExportPanel() {
  const toast = useToast();
  const [scope, setScope] = useState<ExportScope>('everything');
  const [range, setRange] = useState<ExportRangePreset>('all');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [format, setFormat] = useState<ExportFormat>('xlsx');
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);

  const customInvalid = range === 'custom' && (!from || !to || from > to);

  async function run(s: ExportScope, r: ExportRangePreset, f: ExportFormat, key: string) {
    const qs = new URLSearchParams({ format: f, scope: s, range: r });
    if (r === 'custom') {
      qs.set('from', from);
      qs.set('to', to);
    }
    setBusy(key);
    setProgress(null);
    try {
      await downloadFile(`/exports?${qs}`, { fallbackName: `finance-export.${f === 'csv' ? 'zip' : f}`, onProgress: setProgress });
      toast.success(t('تم تجهيز الملف وتنزيله'));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('تعذر إنشاء الملف، حاول مرة أخرى'));
    } finally {
      setBusy(null);
      setProgress(null);
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
      <Card>
        <CardHeader title={t('تصدير مخصص')} subtitle={t('اختر البيانات والفترة والصيغة')} icon={<Download className="size-4" />} />
        <div className="flex flex-col gap-6 p-5">
          <section>
            <h3 className="mb-2 text-[13px] font-bold text-slate-800 dark:text-slate-200">{t('1. البيانات')}</h3>
            <div className="grid grid-cols-2 gap-2 xl:grid-cols-3" role="radiogroup" aria-label={t('البيانات')}>
              {SCOPES.map(([key, s]) => (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={scope === key}
                  onClick={() => setScope(key)}
                  className={cn(
                    'rounded-xl border px-3 py-2.5 text-start text-[13px] font-semibold transition',
                    scope === key
                      ? 'border-brand-500 bg-brand-50 text-brand-800 ring-1 ring-brand-500 dark:bg-brand-500/10 dark:text-brand-200'
                      : 'border-slate-200 text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:text-slate-300',
                  )}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </section>

          <section>
            <h3 className="mb-2 text-[13px] font-bold text-slate-800 dark:text-slate-200">{t('2. الفترة')}</h3>
            <div className={cn(segmented, 'flex-wrap')} role="radiogroup" aria-label={t('الفترة')}>
              {EXPORT_RANGES.map((r) => (
                <button key={r} type="button" role="radio" aria-checked={range === r} className={segment(range === r)} onClick={() => setRange(r)}>
                  {EXPORT_RANGE_LABELS[r]}
                </button>
              ))}
            </div>
            {range === 'custom' && (
              <div className="mt-3 grid max-w-md grid-cols-2 gap-3">
                <TextField label={t('من')} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
                <TextField label={t('إلى')} type="date" value={to} onChange={(e) => setTo(e.target.value)} error={from && to && from > to ? t('تاريخ النهاية قبل البداية') : undefined} />
              </div>
            )}
            <p className="mt-2 text-xs text-slate-500">{t('الفترة تنطبق على العمليات المؤرخة. المحافظ والتصنيفات والمركز المالي تُصدَّر كما هي اليوم.')}</p>
          </section>

          <section>
            <h3 className="mb-2 text-[13px] font-bold text-slate-800 dark:text-slate-200">{t('3. الصيغة')}</h3>
            <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label={t('الصيغة')}>
              {FORMATS.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  role="radio"
                  aria-checked={format === f.key}
                  onClick={() => setFormat(f.key)}
                  className={cn(
                    'flex items-start gap-2.5 rounded-xl border p-3 text-start transition',
                    format === f.key ? 'border-brand-500 bg-brand-50 ring-1 ring-brand-500 dark:bg-brand-500/10' : 'border-slate-200 hover:border-slate-300 dark:border-slate-700',
                  )}
                >
                  <f.icon className="mt-0.5 size-5 shrink-0 text-brand-600 dark:text-brand-400" aria-hidden />
                  <span>
                    <span className="block text-sm font-bold text-slate-800 dark:text-slate-100">{translateText(f.label)}</span>
                    <span className="block text-xs leading-5 text-slate-500">{translateText(f.hint)}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>

          <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4 dark:border-slate-800">
            <Button icon={<Download className="size-4" />} loading={busy === 'custom'} disabled={!!busy || customInvalid} onClick={() => run(scope, range, format, 'custom')}>
              {t('إنشاء وتنزيل')}
            </Button>
            {busy && (
              <span className="text-[13px] text-slate-500" role="status">
                {progress === null ? t('جارٍ تجهيز الملف على الخادم…') : t('جارٍ التنزيل… {0}%', [progress])}
              </span>
            )}
          </div>
        </div>
      </Card>

      <div className="flex flex-col gap-4">
        <Card>
          <CardHeader title={t('تصدير سريع')} icon={<Archive className="size-4" />} />
          <div className="flex flex-col gap-2 p-4">
            <Button variant="secondary" icon={<FileSpreadsheet className="size-4" />} loading={busy === 'all-xlsx'} disabled={!!busy} onClick={() => run('everything', 'all', 'xlsx', 'all-xlsx')}>
              {t('تصدير كل البيانات (Excel)')}
            </Button>
            <Button variant="secondary" icon={<Archive className="size-4" />} loading={busy === 'all-csv'} disabled={!!busy} onClick={() => run('everything', 'all', 'csv', 'all-csv')}>
              {t('كل ملفات CSV (ZIP)')}
            </Button>
            <Button variant="secondary" icon={<FileType2 className="size-4" />} loading={busy === 'month-pdf'} disabled={!!busy} onClick={() => run('everything', 'this_month', 'pdf', 'month-pdf')}>
              {t('تقرير هذا الشهر (PDF)')}
            </Button>
          </div>
        </Card>
        <Card className="p-4">
          <p className="flex items-start gap-2 text-xs leading-5 text-slate-600 dark:text-slate-400">
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />
            {t('الملفات تُنشأ على الخادم من بياناتك أنت فقط، ولا تحتوي على كلمات مرور أو بيانات دخول. ملفات CSV بترميز UTF-8 لتظهر العربية صحيحة في Excel.')}
          </p>
        </Card>
      </div>
    </div>
  );
}
