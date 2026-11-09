import type { AdminJobRun, JobStepResult } from '@pfm/shared';
import { Bell, Bot, CalendarClock, Database, Mail, RefreshCw, ShieldAlert, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Badge, type BadgeTone, Card, CardHeader } from '../../components/ui/Card';
import { EmptyState, ErrorState, SkeletonCards } from '../../components/ui/States';
import { useAdminSystem } from '../../features/admin/hooks';
import { KINDS } from '../../features/admin/security';
import { WarningList, count } from '../../features/admin/ui';
import { JOB_STEPS as STEPS } from '../../features/admin/warnings';
import { formatTimestamp } from '../../lib/format';
import { formatNumber, t } from '@pfm/shared';
import { orDash } from '../../lib/display';

const RUN_STATUS: Record<AdminJobRun['status'], { label: string; tone: BadgeTone }> = {
  ok: { label: t('اكتمل بنجاح'), tone: 'success' },
  partial: { label: t('اكتمل مع أخطاء'), tone: 'warning' },
  failed: { label: t('توقف'), tone: 'danger' },
  running: { label: t('قيد التشغيل'), tone: 'info' },
};
const STEP_RESULT: Record<JobStepResult, { label: string; tone: BadgeTone }> = {
  ok: { label: t('تم'), tone: 'success' },
  failed: { label: t('فشل'), tone: 'danger' },
  skipped: { label: t('غير مفعّل'), tone: 'neutral' },
};
function Flag({ on, onLabel = t('مُعدّ'), offLabel = t('غير مُعدّ') }: { on: boolean; onLabel?: string; offLabel?: string }) {
  return <Badge tone={on ? 'success' : 'neutral'}>{on ? onLabel : offLabel}</Badge>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-slate-100 py-2 last:border-0 dark:border-slate-800/80">
      <dt className="text-slate-500">{label}</dt>
      <dd className="text-end font-semibold text-slate-900 dark:text-white">{orDash(children)}</dd>
    </div>
  );
}

function RunStatus({ run }: { run: AdminJobRun }) {
  const s = run.stalled ? { label: t('لم يكتمل'), tone: 'danger' as const } : RUN_STATUS[run.status];
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

/**
 * /admin/system — operational status: what needs attention (the same list as
 * the overview), the daily scheduled job (each run and its steps), email and
 * push delivery, which integrations are configured (flags only — no secret
 * ever reaches the browser), and the database.
 */
export function AdminSystemPage() {
  const q = useAdminSystem();
  if (q.isError) return <ErrorState message={t('تعذر تحميل حالة النظام')} onRetry={() => q.refetch()} />;
  if (q.isPending) return <SkeletonCards count={6} />;
  const s = q.data;
  const last = s.daily.lastRun;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-500">
          {t('حالة التشغيل في {0} · البيئة:', [formatTimestamp(s.generatedAt)])}{' '}<b className="text-slate-700 dark:text-slate-200">{s.environment === 'production' ? t('الإنتاج') : t('التطوير')}</b>
        </p>
        <Button size="sm" variant="secondary" icon={<RefreshCw className="size-4" />} loading={q.isFetching} onClick={() => q.refetch()}>
          {t('تحديث')}
        </Button>
      </div>

      <Card>
        <CardHeader title={t('يحتاج انتباهاً')} icon={<TriangleAlert className="size-4" />} actions={s.warnings.length ? <Badge tone="warning">{count(s.warnings.length)}</Badge> : <Badge tone="success">{t('لا شيء')}</Badge>} />
        <WarningList warnings={s.warnings} />
      </Card>

      <Card>
        <CardHeader
          title={t('المهمة اليومية المجدولة')}
          subtitle={t('لقطة الثروة والتذكيرات والمعاملات المتكررة وأسعار البورصة والتنبيهات والإشعارات — مرة يومياً')}
          icon={<CalendarClock className="size-4" />}
        />
        <div className="flex flex-col gap-4 p-5 text-sm">
          {!last ? (
            <EmptyState compact icon={<CalendarClock />} title={t('لم تُسجَّل أي مرة تشغيل بعد')} description={t('يظهر هنا كل تشغيل للمهمة اليومية ونتيجة كل خطوة فيها.')} />
          ) : (
            <>
              <dl className="grid gap-x-8 sm:grid-cols-2">
                <Row label={t('آخر تشغيل')}>{formatTimestamp(last.startedAt)}</Row>
                <Row label={t('النتيجة')}>
                  <RunStatus run={last} />
                </Row>
                <Row label={t('آخر نجاح كامل')}>{s.daily.lastSuccessAt ? formatTimestamp(s.daily.lastSuccessAt) : '—'}</Row>
                <Row label={t('المدة')}>{last.durationMs === null ? '—' : <span className="num">{t('{0} ث', [(last.durationMs / 1000).toFixed(1)])}</span>}</Row>
              </dl>
              <div>
                <h3 className="mb-2 text-xs font-bold text-slate-600 dark:text-slate-300">{t('خطوات آخر تشغيل')}</h3>
                <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {Object.keys(STEPS)
                    .filter((k) => k in last.steps)
                    .map((k) => (
                      <li key={k} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-800/50">
                        <span>{STEPS[k]}</span>
                        <Badge tone={STEP_RESULT[last.steps[k]!].tone} dot={false}>
                          {STEP_RESULT[last.steps[k]!].label}
                        </Badge>
                      </li>
                    ))}
                </ul>
              </div>
              {s.daily.recent.length > 1 && (
                <details>
                  <summary className="w-fit cursor-pointer text-xs font-semibold text-slate-600 dark:text-slate-300">{t('آخر {0} مرات تشغيل', [count(s.daily.recent.length)])}</summary>
                  <ul className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
                    {s.daily.recent.map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <span className="num text-slate-600 dark:text-slate-300">{formatTimestamp(r.startedAt)}</span>
                        <span className="flex items-center gap-2">
                          {Object.values(r.steps).filter((v) => v === 'failed').length > 0 && (
                            <span className="text-xs text-rose-700 dark:text-rose-300">
                              {t('فشل:')}{' '}{Object.entries(r.steps).filter(([, v]) => v === 'failed').map(([k]) => STEPS[k] ?? k).join(t('، '))}
                            </span>
                          )}
                          <RunStatus run={r} />
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
        </div>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('البريد الإلكتروني')} subtitle={t('رسائل الإشعارات (لا تظهر عناوين أو محتوى)')} icon={<Mail className="size-4" />} />
          <dl className="px-5 py-3 text-sm">
            <Row label={t('خدمة الإرسال')}>
              <Flag on={s.email.configured} />
            </Row>
            <Row label={t('الحد اليومي')}>{s.email.dailyLimit === null ? t('بدون حد') : count(s.email.dailyLimit)}</Row>
            <Row label={t('في الانتظار')}>{count(s.email.pending)}</Row>
            <Row label={t('قيد الإرسال')}>{count(s.email.sending)}</Row>
            <Row label={t('أُرسلت (24 ساعة)')}>{count(s.email.sent24h)}</Row>
            <Row label={t('فشلت (7 أيام)')}>
              <span className={s.email.failed7d > 0 ? 'text-rose-700 dark:text-rose-300' : undefined}>{count(s.email.failed7d)}</span>
            </Row>
            <Row label={t('تُركت (7 أيام)')}>{count(s.email.skipped7d)}</Row>
          </dl>
        </Card>

        <Card>
          <CardHeader title={t('الخدمات والإعدادات')} subtitle={t('هل الخدمة مُعدّة على الخادم فقط — المفاتيح لا تُعرض هنا أبداً')} icon={<Bot className="size-4" />} />
          <dl className="px-5 py-3 text-sm">
            <Row label={t('إشعارات الأجهزة (Push)')}>
              <Flag on={s.push.configured} />
            </Row>
            <Row label={t('أجهزة مشتركة في الإشعارات')}>
              <span className="flex items-center gap-1.5">
                <Bell className="size-3.5 text-slate-400" aria-hidden />
                {count(s.push.subscriptions)}
              </span>
            </Row>
            <Row label={t('المساعد الذكي')}>
              <Flag on={s.ai.configured} />
            </Row>
            <Row label={t('الجدولة اليومية')}>
              <Flag on={s.daily.scheduled} />
            </Row>
            <Row label={t('مزود أسعار البورصة')}>
              <Link to="/admin/market" className="text-brand-700 hover:underline dark:text-brand-400">
                {t('صفحة البورصة')}
              </Link>
            </Row>
          </dl>
        </Card>

        <Card>
          <CardHeader title={t('قاعدة البيانات')} subtitle={t('الترحيلات تُطبَّق تلقائياً مع أول طلب لكل نسخة جديدة')} icon={<Database className="size-4" />} />
          <dl className="px-5 py-3 text-sm">
            <Row label={t('زمن الاستجابة')}>
              <span className="num">{t('{0} مللي ثانية', [s.database.latencyMs])}</span>
            </Row>
            <Row label={t('الحجم')}>{s.database.sizeBytes === null ? t('غير متاح') : <span className="num">{t('{0} ميجابايت', [formatNumber(s.database.sizeBytes / 1024 / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 })])}</span>}</Row>
            <Row label={t('الترحيلات المطبقة')}>
              <span className="num">
                {count(s.migrations.applied)} / {count(s.migrations.known)}
              </span>
            </Row>
            <Row label={t('آخر ترحيل')}>
              <span dir="ltr" className="num text-xs">
                {s.migrations.latest ?? '—'}
              </span>
            </Row>
            <Row label={t('بانتظار التطبيق')}>
              {s.migrations.pending.length === 0 ? (
                <Badge tone="success">{t('لا يوجد')}</Badge>
              ) : (
                <span dir="ltr" className="num text-xs text-amber-700 dark:text-amber-300">
                  {s.migrations.pending.join(', ')}
                </span>
              )}
            </Row>
          </dl>
        </Card>

        <Card>
          <CardHeader
            title={t('أحداث الأمان (24 ساعة)')}
            subtitle={t('حسب النوع')}
            icon={<ShieldAlert className="size-4" />}
            actions={
              <Link to="/admin/security" className="text-xs font-semibold text-brand-700 hover:underline dark:text-brand-400">
                {t('السجل الكامل')}
              </Link>
            }
          />
          {s.security24h.length === 0 ? (
            <EmptyState compact title={t('لا توجد أحداث في آخر 24 ساعة')} />
          ) : (
            <ul className="px-5 py-3 text-sm">
              {s.security24h.map((e) => (
                <li key={e.kind} className="flex items-center justify-between gap-3 border-b border-slate-100 py-2 last:border-0 dark:border-slate-800/80">
                  <Badge tone={KINDS[e.kind]?.tone ?? 'neutral'}>{KINDS[e.kind]?.label ?? e.kind}</Badge>
                  <span className="num font-semibold">{count(e.count)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
