/**
 * Alert thresholds of the status page, grouped by part of the system: a
 * warning and a critical level for each, checked here with the same rule the
 * API applies (bounds, and critical beyond warning in the bad direction).
 * Only changed pairs are sent; the API logs which changed (never the values).
 */
import { MONITORING_THRESHOLDS, type MonitoringThresholds, THRESHOLD_KEYS, type ThresholdKey, defaultThresholds, formatNumber, t, thresholdProblem } from '@pfm/shared';
import { RotateCcw, SlidersHorizontal } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Card, CardHeader } from '../../components/ui/Card';
import { TextField } from '../../components/ui/Field';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { useUpdateThresholds } from './hooks';

const GROUPS: { key: (typeof MONITORING_THRESHOLDS)[ThresholdKey]['group']; title: string }[] = [
  { key: 'server', title: t('الخادم') },
  { key: 'database', title: t('قاعدة البيانات') },
  { key: 'application', title: t('التطبيق') },
  { key: 'security', title: t('الأمان') },
  { key: 'backup', title: t('النسخ الاحتياطي') },
];

export const THRESHOLD_LABEL: Record<ThresholdKey, string> = {
  dbLatencyMs: t('زمن استجابة قاعدة البيانات (مللي ثانية)'),
  dbConnectionsPct: t('الاتصالات المستخدمة من الحد الأقصى (%)'),
  dbLongQueries: t('عدد الاستعلامات الطويلة قيد التشغيل'),
  dbCacheHitPct: t('نسبة القراءة من الذاكرة (%) — الأقل أسوأ'),
  dbDeadlocks24h: t('حالات الجمود خلال 24 ساعة'),
  dbWaitingLocks: t('أقفال في الانتظار'),
  dbOldestXactMinutes: t('دقائق منذ بدء أقدم معاملة مفتوحة'),
  dailyJobOverdueHours: t('ساعات منذ آخر تشغيل للمهمة اليومية'),
  marketFailed24h: t('تشغيلات بيانات السوق الفاشلة خلال 24 ساعة'),
  http5xxPct: t('نسبة أخطاء الخادم 5xx (%)'),
  p95Ms: t('زمن استجابة الطلبات p95 (مللي ثانية)'),
  eventLoopP99Ms: t('تأخر حلقة الأحداث p99 (مللي ثانية)'),
  dbPoolWaiting: t('طلبات تنتظر اتصالاً بقاعدة البيانات'),
  appExceptions1h: t('أخطاء غير متوقعة في التطبيق خلال ساعة'),
  requestTimeouts1h: t('طلبات انتهت مهلتها أو أُلغيت خلال ساعة'),
  newsAgeHours: t('ساعات منذ آخر تحديث ناجح للأخبار'),
  failedLogins24h: t('محاولات الدخول الفاشلة خلال 24 ساعة'),
  certDays: t('أيام متبقية على انتهاء شهادة SSL — الأقل أسوأ'),
  cpuPct: t('استخدام المعالج (%)'),
  memoryPct: t('استخدام الذاكرة (%)'),
  diskPct: t('استخدام القرص (%)'),
  loadPerCore: t('الحمل لكل نواة'),
  containerRestarts24h: t('إعادات تشغيل الحاويات خلال 24 ساعة'),
  containerMemoryPct: t('ذاكرة الحاوية من حدها (%)'),
  inodePct: t('فهارس الملفات المستخدمة (%)'),
  diskIoUtilPct: t('انشغال القرص (%)'),
  collectorStaleMinutes: t('دقائق قبل اعتبار قراءات الخادم قديمة'),
  backupAgeHours: t('ساعات منذ آخر نسخة احتياطية'),
  restoreTestAgeDays: t('أيام منذ آخر اختبار استرجاع'),
};

const problemText = (p: string) => {
  if (p.startsWith('out_of_range:')) {
    const [, min, max] = p.split(':');
    return t('القيمة بين {0} و{1}', [formatNumber(Number(min)), formatNumber(Number(max))]);
  }
  return p === 'critical_below_warning' ? t('الحد الحرج يكون أعلى من حد التحذير أو يساويه') : t('الحد الحرج يكون أقل من حد التحذير أو يساويه');
};

type Draft = Record<ThresholdKey, { warning: string; critical: string }>;
const toDraft = (th: MonitoringThresholds): Draft => Object.fromEntries(THRESHOLD_KEYS.map((k) => [k, { warning: String(th[k].warning), critical: String(th[k].critical) }])) as Draft;

export function ThresholdsForm({ thresholds }: { thresholds: MonitoringThresholds }) {
  const toast = useToast();
  const update = useUpdateThresholds();
  const [draft, setDraft] = useState<Draft>(() => toDraft(thresholds));
  const defaults = useMemo(defaultThresholds, []);

  const parsed = (k: ThresholdKey) => ({ warning: Number(draft[k].warning), critical: Number(draft[k].critical) });
  const problems = Object.fromEntries(THRESHOLD_KEYS.map((k) => [k, draft[k].warning.trim() === '' || draft[k].critical.trim() === '' ? 'out_of_range:' + MONITORING_THRESHOLDS[k].min + ':' + MONITORING_THRESHOLDS[k].max : thresholdProblem(k, parsed(k))])) as Record<ThresholdKey, string | null>;
  const changed = THRESHOLD_KEYS.filter((k) => parsed(k).warning !== thresholds[k].warning || parsed(k).critical !== thresholds[k].critical);
  const invalid = THRESHOLD_KEYS.some((k) => problems[k] !== null);

  const save = () => {
    if (invalid || !changed.length) return;
    update.mutate(Object.fromEntries(changed.map((k) => [k, parsed(k)])), {
      onSuccess: (next) => {
        setDraft(toDraft(next));
        toast.success(t('حُفظت حدود التنبيه'));
      },
      onError: (err) => toast.error(err instanceof ApiError ? err.message : t('تعذر حفظ حدود التنبيه')),
    });
  };
  const set = (k: ThresholdKey, which: 'warning' | 'critical', v: string) => setDraft((d) => ({ ...d, [k]: { ...d[k], [which]: v } }));

  return (
    <Card>
      <CardHeader
        title={t('حدود التنبيه')}
        subtitle={t('متى تصبح القراءة تحذيراً أو حالة حرجة. تُطبَّق فوراً على صفحة الحالة.')}
        icon={<SlidersHorizontal className="size-4" />}
        actions={
          <Button size="sm" loading={update.isPending} disabled={invalid || !changed.length} onClick={save}>
            {changed.length ? t('حفظ ({0})', [changed.length]) : t('لا تغييرات')}
          </Button>
        }
      />
      <div className="flex flex-col gap-6 p-5">
        {GROUPS.map((g) => (
          <section key={g.key} aria-labelledby={`th-${g.key}`}>
            <h3 id={`th-${g.key}`} className="mb-2 text-sm font-bold text-slate-700 dark:text-slate-200">
              {g.title}
            </h3>
            <ul className="flex flex-col divide-y divide-slate-100 dark:divide-slate-800">
              {THRESHOLD_KEYS.filter((k) => MONITORING_THRESHOLDS[k].group === g.key).map((k) => {
                const isDefault = parsed(k).warning === defaults[k].warning && parsed(k).critical === defaults[k].critical;
                return (
                  <li key={k} className="grid gap-3 py-3 sm:grid-cols-[1fr_8rem_8rem_auto] sm:items-end">
                    <p className="text-sm text-slate-700 dark:text-slate-200">{THRESHOLD_LABEL[k]}</p>
                    <TextField label={t('تحذير')} inputMode="decimal" value={draft[k].warning} onChange={(e) => set(k, 'warning', e.target.value)} />
                    <TextField label={t('حرج')} inputMode="decimal" value={draft[k].critical} onChange={(e) => set(k, 'critical', e.target.value)} error={problems[k] ? problemText(problems[k]!) : undefined} />
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<RotateCcw className="size-4" />}
                      disabled={isDefault}
                      onClick={() => setDraft((d) => ({ ...d, [k]: { warning: String(defaults[k].warning), critical: String(defaults[k].critical) } }))}
                    >
                      {t('الافتراضي')}
                    </Button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </Card>
  );
}
