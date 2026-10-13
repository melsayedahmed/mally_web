import type { AdminJobRun, JobStepResult } from '@pfm/shared';
import { Bell, Bot, CalendarClock, Database, Mail, RefreshCw, ShieldAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Badge, type BadgeTone, Card, CardHeader } from '../../components/ui/Card';
import { EmptyState, ErrorState, SkeletonCards } from '../../components/ui/States';
import { useAdminSystem } from '../../features/admin/hooks';
import { count } from '../../features/admin/ui';
import { formatTimestamp } from '../../lib/format';
import { KINDS } from './AdminSecurityPage';

const RUN_STATUS: Record<AdminJobRun['status'], { label: string; tone: BadgeTone }> = {
  ok: { label: 'اكتمل بنجاح', tone: 'success' },
  partial: { label: 'اكتمل مع أخطاء', tone: 'warning' },
  failed: { label: 'توقف', tone: 'danger' },
  running: { label: 'قيد التشغيل', tone: 'info' },
};
const STEP_RESULT: Record<JobStepResult, { label: string; tone: BadgeTone }> = {
  ok: { label: 'تم', tone: 'success' },
  failed: { label: 'فشل', tone: 'danger' },
  skipped: { label: 'غير مفعّل', tone: 'neutral' },
};
const STEPS: Record<string, string> = {
  snapshot: 'لقطة الثروة اليومية',
  reminders: 'التذكيرات',
  cardReminders: 'تذكيرات البطاقات',
  leagues: 'الدوريات',
  market: 'أسعار البورصة',
  alerts: 'تنبيهات الأسعار',
  concentration: 'تنبيهات التركّز',
  recurring: 'المعاملات المتكررة',
  push: 'إشعارات الأجهزة',
  email: 'رسائل البريد',
};

/** A run still "running" after 15 minutes never finished (the function was stopped). */
const stuck = (r: AdminJobRun) => r.status === 'running' && Date.now() - new Date(r.startedAt).getTime() > 15 * 60_000;

function Flag({ on, onLabel = 'مُعدّ', offLabel = 'غير مُعدّ' }: { on: boolean; onLabel?: string; offLabel?: string }) {
  return <Badge tone={on ? 'success' : 'neutral'}>{on ? onLabel : offLabel}</Badge>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-slate-100 py-2 last:border-0 dark:border-slate-800/80">
      <dt className="text-slate-500">{label}</dt>
      <dd className="text-end font-semibold text-slate-900 dark:text-white">{children}</dd>
    </div>
  );
}

function RunStatus({ run }: { run: AdminJobRun }) {
  const s = stuck(run) ? { label: 'لم يكتمل', tone: 'danger' as const } : RUN_STATUS[run.status];
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

/**
 * /admin/system — operational status: the daily scheduled job (each run and
 * its steps), email and push delivery, which integrations are configured
 * (flags only — no secret ever reaches the browser), and the database schema.
 */
export function AdminSystemPage() {
  const q = useAdminSystem();
  if (q.isError) return <ErrorState message="تعذر تحميل حالة النظام" onRetry={() => q.refetch()} />;
  if (q.isPending) return <SkeletonCards count={6} />;
  const s = q.data;
  const last = s.daily.lastRun;
  const dayAgo = Date.now() - 26 * 3600_000;
  const late = s.daily.scheduled && (!s.daily.lastSuccessAt || new Date(s.daily.lastSuccessAt).getTime() < dayAgo);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-500">
          حالة التشغيل في {formatTimestamp(s.generatedAt)} · البيئة: <b className="text-slate-700 dark:text-slate-200">{s.environment === 'production' ? 'الإنتاج' : 'التطوير'}</b>
        </p>
        <Button size="sm" variant="secondary" icon={<RefreshCw className="size-4" />} loading={q.isFetching} onClick={() => q.refetch()}>
          تحديث
        </Button>
      </div>

      <Card>
        <CardHeader
          title="المهمة اليومية المجدولة"
          subtitle="لقطة الثروة والتذكيرات والمعاملات المتكررة وأسعار البورصة والتنبيهات والإشعارات — مرة يومياً"
          icon={<CalendarClock className="size-4" />}
        />
        <div className="flex flex-col gap-4 p-5 text-sm">
          {!s.daily.scheduled && (
            <p className="rounded-xl bg-amber-50 p-3 leading-6 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
              الجدولة غير مُعدّة على الخادم (CRON_SECRET)، لذلك لا تعمل المهمة اليومية تلقائياً: لا تُنشأ المعاملات المتكررة ولا التذكيرات ولا تُحدَّث الأسعار.
            </p>
          )}
          {late && (
            <p className="rounded-xl bg-rose-50 p-3 leading-6 text-rose-900 dark:bg-rose-500/10 dark:text-rose-200">
              لم تكتمل المهمة اليومية بنجاح خلال آخر 26 ساعة{s.daily.lastSuccessAt ? ` (آخر نجاح ${formatTimestamp(s.daily.lastSuccessAt)})` : ''}. راجع سجلات الخادم.
            </p>
          )}
          {!last ? (
            <EmptyState compact icon={<CalendarClock />} title="لم تُسجَّل أي مرة تشغيل بعد" description="يظهر هنا كل تشغيل للمهمة اليومية ونتيجة كل خطوة فيها." />
          ) : (
            <>
              <dl className="grid gap-x-8 sm:grid-cols-2">
                <Row label="آخر تشغيل">{formatTimestamp(last.startedAt)}</Row>
                <Row label="النتيجة">
                  <RunStatus run={last} />
                </Row>
                <Row label="آخر نجاح كامل">{s.daily.lastSuccessAt ? formatTimestamp(s.daily.lastSuccessAt) : '—'}</Row>
                <Row label="المدة">{last.durationMs === null ? '—' : <span className="num">{(last.durationMs / 1000).toFixed(1)} ث</span>}</Row>
              </dl>
              <div>
                <h3 className="mb-2 text-xs font-bold text-slate-600 dark:text-slate-300">خطوات آخر تشغيل</h3>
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
                  <summary className="w-fit cursor-pointer text-xs font-semibold text-slate-600 dark:text-slate-300">آخر {count(s.daily.recent.length)} مرات تشغيل</summary>
                  <ul className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
                    {s.daily.recent.map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <span className="num text-slate-600 dark:text-slate-300">{formatTimestamp(r.startedAt)}</span>
                        <span className="flex items-center gap-2">
                          {Object.values(r.steps).filter((v) => v === 'failed').length > 0 && (
                            <span className="text-xs text-rose-700 dark:text-rose-300">
                              فشل: {Object.entries(r.steps).filter(([, v]) => v === 'failed').map(([k]) => STEPS[k] ?? k).join('، ')}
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
          <CardHeader title="البريد الإلكتروني" subtitle="رسائل الإشعارات (لا تظهر عناوين أو محتوى)" icon={<Mail className="size-4" />} />
          <dl className="px-5 py-3 text-sm">
            <Row label="خدمة الإرسال">
              <Flag on={s.email.configured} />
            </Row>
            <Row label="الحد اليومي">{s.email.dailyLimit === null ? 'بدون حد' : count(s.email.dailyLimit)}</Row>
            <Row label="في الانتظار">{count(s.email.pending)}</Row>
            <Row label="قيد الإرسال">{count(s.email.sending)}</Row>
            <Row label="أُرسلت (24 ساعة)">{count(s.email.sent24h)}</Row>
            <Row label="فشلت (7 أيام)">
              <span className={s.email.failed7d > 0 ? 'text-rose-700 dark:text-rose-300' : undefined}>{count(s.email.failed7d)}</span>
            </Row>
            <Row label="تُركت (7 أيام)">{count(s.email.skipped7d)}</Row>
          </dl>
        </Card>

        <Card>
          <CardHeader title="الخدمات والإعدادات" subtitle="هل الخدمة مُعدّة على الخادم فقط — المفاتيح لا تُعرض هنا أبداً" icon={<Bot className="size-4" />} />
          <dl className="px-5 py-3 text-sm">
            <Row label="إشعارات الأجهزة (Push)">
              <Flag on={s.push.configured} />
            </Row>
            <Row label="أجهزة مشتركة في الإشعارات">
              <span className="flex items-center gap-1.5">
                <Bell className="size-3.5 text-slate-400" aria-hidden />
                {count(s.push.subscriptions)}
              </span>
            </Row>
            <Row label="المساعد الذكي">
              <Flag on={s.ai.configured} />
            </Row>
            <Row label="الجدولة اليومية">
              <Flag on={s.daily.scheduled} />
            </Row>
            <Row label="مزود أسعار البورصة">
              <Link to="/admin/market" className="text-brand-700 hover:underline dark:text-brand-400">
                صفحة البورصة
              </Link>
            </Row>
          </dl>
        </Card>

        <Card>
          <CardHeader title="قاعدة البيانات" subtitle="الترحيلات تُطبَّق تلقائياً مع أول طلب لكل نسخة جديدة" icon={<Database className="size-4" />} />
          <dl className="px-5 py-3 text-sm">
            <Row label="الترحيلات المطبقة">
              <span className="num">
                {count(s.migrations.applied)} / {count(s.migrations.known)}
              </span>
            </Row>
            <Row label="آخر ترحيل">
              <span dir="ltr" className="num text-xs">
                {s.migrations.latest ?? '—'}
              </span>
            </Row>
            <Row label="بانتظار التطبيق">
              {s.migrations.pending.length === 0 ? (
                <Badge tone="success">لا يوجد</Badge>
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
            title="أحداث الأمان (24 ساعة)"
            subtitle="حسب النوع"
            icon={<ShieldAlert className="size-4" />}
            actions={
              <Link to="/admin/security" className="text-xs font-semibold text-brand-700 hover:underline dark:text-brand-400">
                السجل الكامل
              </Link>
            }
          />
          {s.security24h.length === 0 ? (
            <EmptyState compact title="لا توجد أحداث في آخر 24 ساعة" />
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
