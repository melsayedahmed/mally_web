/**
 * The status page's monitoring pieces: the four states (healthy / warning /
 * critical / unknown — unknown is never drawn as healthy), each check with its
 * value, why it has its state, when it was read and how fresh that is, and
 * the cards for each part of the system. The API decides every state; this
 * file only words and draws it.
 */
import {
  type Freshness,
  type HealthState,
  type MonitoringCheck,
  type MonitoringPart,
  type MonitoringSource,
  type ThresholdKey,
  formatNumber,
  t,
} from '@pfm/shared';
import { CircleCheck, CircleHelp, OctagonAlert, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge, type BadgeTone, Card, CardHeader } from '../../components/ui/Card';
import { cn } from '../../lib/cn';
import { formatTimestamp } from '../../lib/format';
import { count } from './ui';

/** Built when shown (not at module load), so it is always in the page's language. */
type StateInfo = { label: string; tone: BadgeTone; icon: ReactNode; meaning: string };
export const stateInfo = (s: HealthState): StateInfo =>
  (({
  healthy: { label: t('سليم'), tone: 'success', icon: <CircleCheck className="size-4" aria-hidden />, meaning: t('كل الفحوص نجحت وقراءاتها حديثة') },
  warning: { label: t('تحذير'), tone: 'warning', icon: <TriangleAlert className="size-4" aria-hidden />, meaning: t('تجاوزت قراءة حد التحذير') },
  critical: { label: t('حرج'), tone: 'danger', icon: <OctagonAlert className="size-4" aria-hidden />, meaning: t('خدمة متوقفة أو تجاوزت قراءة الحد الحرج') },
  unknown: { label: t('غير معروف'), tone: 'neutral', icon: <CircleHelp className="size-4" aria-hidden />, meaning: t('تعذر الفحص أو القراءة قديمة — لا يعني أن كل شيء سليم') },
}) satisfies Record<HealthState, StateInfo>)[s];
const STATES: HealthState[] = ['healthy', 'warning', 'critical', 'unknown'];

export function StateBadge({ state }: { state: HealthState }) {
  const i = stateInfo(state);
  return <Badge tone={i.tone}>{i.label}</Badge>;
}

/** What each state means (shown once on the page). */
export function StateLegend() {
  return (
    <ul className="grid gap-2 text-xs text-slate-600 sm:grid-cols-2 lg:grid-cols-4 dark:text-slate-300">
      {STATES.map((s) => (
        <li key={s} className="flex items-start gap-2">
          <StateBadge state={s} />
          <span className="leading-5">{stateInfo(s).meaning}</span>
        </li>
      ))}
    </ul>
  );
}

const freshnessLabel = (f: Freshness): string => ({ fresh: t('حديثة'), stale: t('قديمة'), missing: t('لا توجد قراءة') })[f];
const sourceLabel = (src: MonitoringSource): string =>
  (({
  database: t('قاعدة البيانات'),
  api: t('التطبيق'),
  records: t('سجلات التطبيق'),
  host: t('الخادم'),
  samples: t('السجل التاريخي'),
  deploy: t('سجل النشر'),
  backup: t('النسخ الاحتياطي'),
  }) satisfies Record<MonitoringSource, string>)[src];

/** "now", "3 min ago", "2 h ago", "4 days ago". */
export function ago(iso: string | null, now = Date.now()): string {
  if (!iso) return t('لم تُقرأ');
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 10) return t('الآن');
  if (s < 60) return t('منذ {0} ث', [s]);
  if (s < 3600) return t('منذ {0} د', [Math.round(s / 60)]);
  if (s < 86_400) return t('منذ {0} س', [Math.round(s / 3600)]);
  return t('منذ {0} يوم', [Math.round(s / 86_400)]);
}

export function duration(seconds: number): string {
  if (seconds < 3600) return t('{0} د', [Math.max(1, Math.round(seconds / 60))]);
  if (seconds < 86_400) return t('{0} س', [formatNumber(seconds / 3600, { maximumFractionDigits: 1 })]);
  return t('{0} يوم', [formatNumber(seconds / 86_400, { maximumFractionDigits: 1 })]);
}

export const bytes = (b: number) =>
  b >= 1024 ** 3 ? t('{0} جيجابايت', [formatNumber(b / 1024 ** 3, { maximumFractionDigits: 2 })]) : t('{0} ميجابايت', [formatNumber(b / 1024 ** 2, { maximumFractionDigits: 1 })]);

/** A check's value in its unit (— when there is no reading). */
export function valueText(c: Pick<MonitoringCheck, 'value' | 'unit'>): string {
  const v = c.value;
  if (v === null || v === undefined) return '—';
  if (typeof v === 'string') return v === 'up' ? t('متصل') : v === 'down' ? t('غير متصل') : v;
  switch (c.unit) {
    case 'ms':
      return t('{0} مللي ثانية', [formatNumber(v, { maximumFractionDigits: 1 })]);
    case 'pct':
      return `${formatNumber(v, { maximumFractionDigits: 1 })}%`;
    case 'bytes':
      return bytes(v);
    case 'seconds':
      return duration(v);
    case 'hours':
      return t('{0} ساعة', [formatNumber(v, { maximumFractionDigits: 1 })]);
    case 'days':
      return t('{0} يوم', [count(v)]);
    case 'ratio':
      return formatNumber(v, { maximumFractionDigits: 2 });
    default:
      return count(v);
  }
}

export const checkLabel = (key: string): string =>
  (({
  'db.reachable': t('الاتصال بقاعدة البيانات'),
  'db.latency': t('زمن الاستجابة'),
  'db.connections': t('الاتصالات المستخدمة من الحد الأقصى'),
  'db.longQueries': t('استعلامات طويلة قيد التشغيل'),
  'db.cacheHit': t('نسبة القراءة من الذاكرة'),
  'db.deadlocks': t('حالات الجمود (24 ساعة)'),
  'db.size': t('حجم قاعدة البيانات'),
  'db.migrations': t('ترحيلات لم تُطبَّق'),
  'db.pool': t('اتصالات التطبيق المفتوحة'),
  'app.api': t('واجهة البرمجة (API) — مدة التشغيل'),
  'app.dailyJob': t('المهمة اليومية — منذ آخر تشغيل'),
  'app.market': t('تشغيلات بيانات السوق الفاشلة (24 ساعة)'),
  'app.email': t('البريد الإلكتروني — رسائل فشلت (7 أيام)'),
  'app.sessions': t('الجلسات النشطة'),
  'sec.failedLogins': t('محاولات دخول فاشلة (24 ساعة)'),
  'server.collector': t('مجمّع بيانات الخادم'),
  }) as Record<string, string>)[key] ?? key;

const reasons = (): Record<string, string> => ({
  stale: t('آخر قراءة قديمة ولا تعبّر عن الوضع الحالي'),
  missing: t('لم تُسجَّل أي قراءة'),
  not_available: t('غير متاح من هذا المصدر'),
  not_applicable: t('لا ينطبق على قاعدة البيانات المدمجة'),
  no_history_yet: t('يحتاج سجلاً لمدة 24 ساعة على الأقل'),
  unreachable: t('تعذر الاتصال'),
  pending: t('توجد ترحيلات لم تُطبَّق'),
  waiting: t('طلبات تنتظر اتصالاً بقاعدة البيانات'),
  not_scheduled: t('الجدولة اليومية غير مُعدّة'),
  stalled: t('بدأت ولم تكتمل'),
  failed: t('فشل'),
  never_ran: t('لم تعمل بعد'),
  partial: t('اكتملت مع أخطاء'),
  overdue: t('متأخرة عن موعدها'),
  paused: t('الإرسال متوقف عمداً (الحد اليومي 0)'),
  not_configured: t('غير مُعدّ'),
  collector_unavailable: t('مجمّع بيانات الخادم غير مُثبَّت أو غير مقروء بعد — لا تتوفر قراءات للخادم'),
});
export const reasonText = (r: string | null) => (r ? (reasons()[r] ?? r) : null);

/** Extra numbers for some checks, in words. */
function detailText(c: MonitoringCheck): string | null {
  const d = c.detail;
  if (!d) return null;
  switch (c.key) {
    case 'db.connections':
      return t('{0} من {1} · نشطة {2} · خاملة {3} · داخل معاملة {4}', [d.total ?? 0, d.max ?? 0, d.active ?? 0, d.idle ?? 0, d.idleInTransaction ?? 0].map((n) => count(Number(n))));
    case 'db.longQueries':
      return t('أكثر من {0} ثانية', [d.seconds ?? 0]);
    case 'db.size':
      return typeof d.before === 'number' && typeof c.value === 'number' ? t('قبل 24 ساعة: {0}', [bytes(d.before)]) : null;
    case 'db.pool':
      return t('مفتوحة {0} · خاملة {1} · تنتظر {2} · الحد {3}', [d.total ?? 0, d.idle ?? 0, d.waiting ?? 0, d.max ?? 0].map((n) => count(Number(n))));
    case 'db.migrations':
      return typeof d.ids === 'string' ? d.ids : null;
    case 'app.api':
      return typeof d.startedAt === 'string' ? t('بدأ {0}', [formatTimestamp(d.startedAt)]) : null;
    case 'app.dailyJob':
      return typeof d.lastSuccessAt === 'string' ? t('آخر نجاح كامل {0}', [formatTimestamp(d.lastSuccessAt)]) : null;
    case 'app.market':
      return typeof d.runs24h === 'number' ? t('من {0} تشغيل', [count(d.runs24h)]) : null;
    case 'app.email':
      return t('في الانتظار {0} · الحد اليومي {1}', [count(Number(d.pending ?? 0)), d.dailyLimit === null ? t('بدون حد') : count(Number(d.dailyLimit))]);
    case 'app.sessions':
      return t('متصل الآن {0} · مستخدمون نشطون 24 ساعة {1} · 7 أيام {2}', [d.online15m ?? 0, d.usersActive24h ?? 0, d.usersActive7d ?? 0].map((n) => count(Number(n))));
    case 'sec.failedLogins':
      return t('طلبات تجاوزت الحد {0} · مصادقة MCP فاشلة {1}', [count(Number(d.rateLimited ?? 0)), count(Number(d.mcpAuthFailed ?? 0))]);
    default:
      return null;
  }
}

/** One check: name, value, state, why, and when / how fresh its reading is. */
export function CheckRow({ c, thresholds }: { c: MonitoringCheck; thresholds?: Record<ThresholdKey, { warning: number; critical: number }> }) {
  const reason = reasonText(c.reason);
  const detail = detailText(c);
  const limit = c.threshold && thresholds ? thresholds[c.threshold] : null;
  return (
    <li className="flex flex-col gap-1 border-b border-slate-100 py-2.5 last:border-0 dark:border-slate-800/80">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-slate-700 dark:text-slate-200">{checkLabel(c.key)}</span>
        <span className="flex items-center gap-2">
          <span className="num font-semibold text-slate-900 dark:text-white">{valueText(c)}</span>
          <StateBadge state={c.state} />
        </span>
      </div>
      {(reason || detail) && (
        <p className={cn('text-xs leading-5', c.state === 'healthy' ? 'text-slate-500' : 'text-slate-600 dark:text-slate-300')}>
          {[reason, detail].filter(Boolean).join(' · ')}
        </p>
      )}
      <p className="text-[11px] text-slate-400">
        {t('المصدر: {0}', [sourceLabel(c.source)])} · <span title={c.checkedAt ? formatTimestamp(c.checkedAt) : undefined}>{t('آخر فحص: {0}', [ago(c.checkedAt)])}</span> · {t('البيانات: {0}', [freshnessLabel(c.freshness)])}
        {limit && <> · {t('الحدود: تحذير {0} · حرج {1}', [formatNumber(limit.warning), formatNumber(limit.critical)])}</>}
      </p>
    </li>
  );
}

/** A part of the system (server, database, application, security) with its checks. */
export function PartCard({ title, icon, part, thresholds, footer }: { title: string; icon: ReactNode; part: MonitoringPart; thresholds?: Record<ThresholdKey, { warning: number; critical: number }>; footer?: ReactNode }) {
  return (
    <Card>
      <CardHeader title={title} subtitle={t('آخر فحص: {0}', [ago(part.checkedAt)])} icon={icon} actions={<StateBadge state={part.state} />} />
      <ul className="px-5 py-2 text-sm">
        {part.checks.map((c) => (
          <CheckRow key={c.key} c={c} thresholds={thresholds} />
        ))}
      </ul>
      {footer}
    </Card>
  );
}

/** The overview tile of a part: its state, how many checks are not healthy, and when it was read. */
export function PartTile({ title, icon, part, onOpen }: { title: string; icon: ReactNode; part: MonitoringPart; onOpen: () => void }) {
  const issues = part.checks.filter((c) => c.state === 'warning' || c.state === 'critical').length;
  const unknown = part.checks.filter((c) => c.state === 'unknown').length;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex flex-col gap-2 rounded-2xl border border-slate-200/80 bg-white p-4 text-start shadow-card transition hover:border-brand-300 focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-slate-800 dark:bg-slate-900"
    >
      <span className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 font-bold text-slate-800 dark:text-slate-100">
          {icon}
          {title}
        </span>
        <StateBadge state={part.state} />
      </span>
      <span className="text-xs text-slate-500">
        {t('{0} فحص · مشاكل {1} · غير معروف {2}', [count(part.checks.length), count(issues), count(unknown)])}
      </span>
      <span className="text-[11px] text-slate-400">{t('آخر فحص: {0}', [ago(part.checkedAt)])}</span>
    </button>
  );
}
