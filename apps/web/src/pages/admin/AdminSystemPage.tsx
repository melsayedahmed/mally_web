import { type AdminJobRun, type AdminSystemStatus, type HealthState, type HistoryRange, type JobStepResult, type MonitoringPartKey, MONITORING_PARTS } from '@pfm/shared';
import { Activity, Archive, Bell, Bot, Bug, CalendarClock, Database, Gauge, Mail, RefreshCw, Rocket, Server, ShieldAlert, TriangleAlert, Workflow } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Badge, type BadgeTone, Card, CardHeader } from '../../components/ui/Card';
import { segment, segmented } from '../../components/ui/Filters';
import { EmptyState, ErrorState, SkeletonCards } from '../../components/ui/States';
import { DeploymentsCard } from '../../features/admin/deployments';
import { useAdminSystem, useAdminSystemHistory } from '../../features/admin/hooks';
import { DatabaseHistory, ErrorHistory, HistorySection, JobsDetails, LiveRequests, PerformanceHistory, ServerDetails, ServerHistory } from '../../features/admin/observability';
import { PartCard, PartTile, StateBadge, StateLegend, ago, stateInfo } from '../../features/admin/monitoring';
import { KINDS } from '../../features/admin/security';
import { ThresholdsForm } from '../../features/admin/thresholds';
import { WarningList, count } from '../../features/admin/ui';
import { JOB_STEPS as STEPS } from '../../features/admin/warnings';
import { cn } from '../../lib/cn';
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

type Tab = 'overview' | MonitoringPartKey | 'operations' | 'thresholds';
const PARTS: readonly MonitoringPartKey[] = MONITORING_PARTS;
const TABS: { key: Tab; label: string }[] = [
  { key: 'overview', label: t('نظرة عامة') },
  { key: 'server', label: t('البنية التحتية') },
  { key: 'database', label: t('قاعدة البيانات') },
  { key: 'application', label: t('أداء التطبيق') },
  { key: 'errors', label: t('الأخطاء') },
  { key: 'security', label: t('الأمان') },
  { key: 'backup', label: t('النسخ الاحتياطي') },
  { key: 'deployments', label: t('النشر') },
  { key: 'jobs', label: t('المهام والخدمات') },
  { key: 'operations', label: t('التشغيل') },
  { key: 'thresholds', label: t('حدود التنبيه') },
];
const PART: Record<MonitoringPartKey, { title: string; icon: ReactNode }> = {
  server: { title: t('البنية التحتية: الخادم والحاويات'), icon: <Server className="size-4" /> },
  database: { title: t('صحة قاعدة البيانات'), icon: <Database className="size-4" /> },
  application: { title: t('أداء التطبيق'), icon: <Gauge className="size-4" /> },
  errors: { title: t('الأخطاء'), icon: <Bug className="size-4" /> },
  security: { title: t('الأمان'), icon: <ShieldAlert className="size-4" /> },
  backup: { title: t('النسخ الاحتياطي'), icon: <Archive className="size-4" /> },
  deployments: { title: t('النشر'), icon: <Rocket className="size-4" /> },
  jobs: { title: t('المهام الخلفية والخدمات الخارجية'), icon: <Workflow className="size-4" /> },
};
/** Sections with history charts (they ask for the history only while shown). */
const WITH_HISTORY: readonly Tab[] = ['server', 'database', 'application', 'errors'];
const DOT: Record<HealthState, string> = { healthy: '', warning: 'bg-amber-500', critical: 'bg-rose-500', unknown: 'bg-slate-400' };
const isPart = (x: Tab): x is MonitoringPartKey => (PARTS as string[]).includes(x);

/** Auto-refresh choices; remembered in this browser only (a convenience — the page works without it). */
const REFRESH = [
  { ms: 0, label: t('إيقاف') },
  { ms: 30_000, label: t('30 ث') },
  { ms: 60_000, label: t('دقيقة') },
  { ms: 300_000, label: t('5 دقائق') },
];
const REFRESH_KEY = 'mally.admin.system.refresh';
function useRefreshChoice(): [number, (ms: number) => void] {
  const [ms, setMs] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem(REFRESH_KEY) ?? 60_000);
      return REFRESH.some((r) => r.ms === v) ? v : 60_000;
    } catch {
      return 60_000;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(REFRESH_KEY, String(ms));
    } catch {
      /* storage unavailable: the choice lasts for this visit */
    }
  }, [ms]);
  return [ms, setMs];
}

/**
 * /admin/system — the system status: the overall state and the health of each
 * part (infrastructure, database, application performance, errors, security, backups,
 * deployments, background jobs) with every check, its state, its history,
 * when it was read and how fresh that is; the operations it already showed (the
 * daily job, email, configured services, schema, security events); and the
 * alert thresholds. "Unknown" (could not check) is always distinct from healthy.
 */
export function AdminSystemPage() {
  const [refreshMs, setRefreshMs] = useRefreshChoice();
  const q = useAdminSystem(refreshMs || false);
  const [tab, setTab] = useState<Tab>('overview');
  const [range, setRange] = useState<HistoryRange>('24h');
  const history = useAdminSystemHistory(range, WITH_HISTORY.includes(tab), refreshMs || false);
  if (q.isError) return <ErrorState message={t('تعذر تحميل حالة النظام')} onRetry={() => q.refetch()} />;
  if (q.isPending) return <SkeletonCards count={6} />;
  const s = q.data;
  const overall = s.health.overall;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-lg font-bold text-slate-900 dark:text-white">{t('حالة النظام:')}</span>
          <span className="flex items-center gap-1.5">
            {stateInfo(overall).icon}
            <StateBadge state={overall} />
          </span>
          <span className="text-xs text-slate-500" title={formatTimestamp(s.generatedAt)}>
            {t('آخر فحص: {0}', [ago(s.generatedAt)])} · {t('البيئة:')}{' '}
            <b className="text-slate-700 dark:text-slate-200">{s.environment === 'production' ? t('الإنتاج') : t('التطوير')}</b>
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs text-slate-500">
            {t('تحديث تلقائي')}
            <select
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              value={refreshMs}
              onChange={(e) => setRefreshMs(Number(e.target.value))}
            >
              {REFRESH.map((r) => (
                <option key={r.ms} value={r.ms}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          <Button size="sm" variant="secondary" icon={<RefreshCw className="size-4" />} loading={q.isFetching} onClick={() => q.refetch()}>
            {t('تحديث')}
          </Button>
        </div>
      </div>

      <div role="tablist" aria-label={t('أقسام حالة النظام')} className={cn(segmented, 'w-full overflow-x-auto sm:w-fit')}>
        {TABS.map((x) => (
          <button
            key={x.key}
            type="button"
            role="tab"
            aria-selected={tab === x.key}
            onClick={() => setTab(x.key)}
            className={cn(segment(tab === x.key), 'shrink-0 whitespace-nowrap px-3 py-1.5 text-sm')}
          >
            {x.label}
            {isPart(x.key) && s.health.parts[x.key].state !== 'healthy' && (
              <span className={cn('ms-1.5 inline-block size-2 rounded-full', DOT[s.health.parts[x.key].state])} aria-label={stateInfo(s.health.parts[x.key].state).label} />
            )}
          </button>
        ))}
      </div>

      {tab === 'overview' && <OverviewTab s={s} onOpen={setTab} />}
      {isPart(tab) && <PartCard title={PART[tab].title} icon={PART[tab].icon} part={s.health.parts[tab]} thresholds={s.thresholds} />}
      {tab === 'server' && <ServerDetails s={s} />}
      {tab === 'application' && <LiveRequests s={s} />}
      {tab === 'deployments' && <DeploymentsCard deployments={s.deployments} />}
      {tab === 'jobs' && <JobsDetails s={s} />}
      {WITH_HISTORY.includes(tab) && (
        <HistorySection range={range} onRange={setRange} query={history}>
          {(h) => (tab === 'server' ? <ServerHistory h={h} /> : tab === 'database' ? <DatabaseHistory h={h} /> : tab === 'application' ? <PerformanceHistory h={h} /> : <ErrorHistory h={h} />)}
        </HistorySection>
      )}
      {tab === 'operations' && <OperationsTab s={s} />}
      {tab === 'thresholds' && <ThresholdsForm thresholds={s.thresholds} />}
    </div>
  );
}

function OverviewTab({ s, onOpen }: { s: AdminSystemStatus; onOpen: (t: Tab) => void }) {
  const issues = PARTS.flatMap((k) => s.health.parts[k].checks.filter((c) => c.state === 'critical' || c.state === 'warning').map((c) => ({ part: k, c })));
  const total = s.warnings.length + issues.length;
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {PARTS.map((k) => (
          <PartTile key={k} title={PART[k].title} icon={PART[k].icon} part={s.health.parts[k]} onOpen={() => onOpen(k)} />
        ))}
      </div>
      <Card>
        <CardHeader title={t('يحتاج انتباهاً')} icon={<TriangleAlert className="size-4" />} actions={total ? <Badge tone="warning">{count(total)}</Badge> : <Badge tone="success">{t('لا شيء')}</Badge>} />
        {issues.length > 0 && (
          <ul className="px-5 py-2 text-sm">
            {issues.map(({ part, c }) => (
              <li key={c.key} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 py-2 last:border-0 dark:border-slate-800/80">
                <button type="button" className="text-start font-medium text-brand-700 hover:underline dark:text-brand-400" onClick={() => onOpen(part)}>
                  {PART[part].title}
                </button>
                <StateBadge state={c.state} />
              </li>
            ))}
          </ul>
        )}
        <WarningList warnings={s.warnings} />
      </Card>
      <Card>
        <CardHeader title={t('معاني الحالات')} icon={<Activity className="size-4" />} />
        <div className="px-5 py-4">
          <StateLegend />
        </div>
      </Card>
    </>
  );
}

/** What the page showed before: the daily job and its steps, email, configured services, the schema, security events. */
function OperationsTab({ s }: { s: AdminSystemStatus }) {
  const last = s.daily.lastRun;
  return (
    <div className="flex flex-col gap-5">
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
          <CardHeader title={t('قاعدة البيانات')} subtitle={t('الترحيلات الجديدة تُطبَّق في الإنتاج بعد نسخة احتياطية وموافقة')} icon={<Database className="size-4" />} />
          <dl className="px-5 py-3 text-sm">
            <Row label={t('زمن الاستجابة')}>
              <span className="num">{t('{0} مللي ثانية', [s.database.latencyMs])}</span>
            </Row>
            <Row label={t('الحجم')}>
              {s.database.sizeBytes === null ? (
                t('غير متاح')
              ) : (
                <span className="num">{t('{0} ميجابايت', [formatNumber(s.database.sizeBytes / 1024 / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 })])}</span>
              )}
            </Row>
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
