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
  LOW_SAMPLE_REQUESTS,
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
  requests: t('قياس الطلبات في التطبيق'),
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
/** A rate in bytes per second, in the largest unit that keeps it readable. */
export const rate = (bps: number) =>
  bps >= 1024 ** 2
    ? t('{0} ميجابايت/ث', [formatNumber(bps / 1024 ** 2, { maximumFractionDigits: 1 })])
    : bps >= 1024
      ? t('{0} كيلوبايت/ث', [formatNumber(bps / 1024, { maximumFractionDigits: 1 })])
      : t('{0} بايت/ث', [formatNumber(bps, { maximumFractionDigits: 0 })]);
export const ms = (v: number) => t('{0} مللي ثانية', [formatNumber(v, { maximumFractionDigits: 1 })]);

/** A deployment's outcome in words. */
export const deployResultText = (r: string): string =>
  (({
    deployed: t('نُشر'),
    already_deployed: t('منشور بالفعل'),
    rolled_back: t('فشل ورجع للإصدار السابق'),
    failed: t('فشل'),
    needs_approval: t('يحتاج موافقة على ترحيل'),
    needs_manual: t('يحتاج خطوة يدوية'),
    refused: t('رُفض'),
  }) as Record<string, string>)[r] ?? r;

/** A check's value in its unit (— when there is no reading); "more than …" for a percentile in the open-ended slowest bucket. */
export function valueText(c: Pick<MonitoringCheck, 'value' | 'unit'> & { detail?: MonitoringCheck['detail'] }): string {
  const text = plainValueText(c);
  return c.detail?.above === 'yes' && text !== '—' ? t('أكثر من {0}', [text]) : text;
}

function plainValueText(c: Pick<MonitoringCheck, 'value' | 'unit'>): string {
  const v = c.value;
  if (v === null || v === undefined) return '—';
  if (typeof v === 'string') {
    const words: Record<string, string> = { up: t('متصل'), down: t('غير متصل'), yes: t('نعم'), no: t('لا'), never: t('لم يحدث أبداً'), active: t('مفعّل'), inactive: t('غير مفعّل') };
    return words[v] ?? (c.unit === 'text' && /^[a-z_]+$/.test(v) ? deployResultText(v) : v);
  }
  switch (c.unit) {
    case 'ms':
      return t('{0} مللي ثانية', [formatNumber(v, { maximumFractionDigits: 1 })]);
    case 'pct':
      return `${formatNumber(v, { maximumFractionDigits: 1 })}%`;
    case 'bytes':
      return bytes(v);
    case 'seconds':
      return duration(v);
    case 'minutes':
      return t('{0} دقيقة', [formatNumber(v, { maximumFractionDigits: 1 })]);
    case 'hours':
      return t('{0} ساعة', [formatNumber(v, { maximumFractionDigits: 1 })]);
    case 'days':
      return t('{0} يوم', [formatNumber(v, { maximumFractionDigits: 1 })]);
    case 'ratio':
      return formatNumber(v, { maximumFractionDigits: 2 });
    case 'bps':
      return rate(v);
    case 'perMin':
      return t('{0} طلب/دقيقة', [formatNumber(v, { maximumFractionDigits: 1 })]);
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
  'server.collector': t('مجمّع بيانات الخادم (بدون صلاحيات root) — منذ آخر قراءة'),
  'server.monitor': t('فاحص الخادم (الحاويات والنسخ) — منذ آخر قراءة'),
  'server.cpu': t('استخدام المعالج'),
  'server.memory': t('استخدام الذاكرة'),
  'server.disk': t('استخدام القرص'),
  'server.load': t('الحمل لكل نواة'),
  'server.uptime': t('مدة تشغيل الخادم'),
  'server.containers': t('حاويات Mally العاملة'),
  'server.restarts': t('توقف حاويات بخطأ (24 ساعة)'),
  'server.os': t('نظام التشغيل'),
  'server.inodes': t('استخدام فهارس الملفات (inodes)'),
  'server.diskio': t('انشغال القرص (أعلى قرص)'),
  'server.network': t('حركة الشبكة (استقبال + إرسال)'),
  'server.containerMemory': t('ذاكرة الحاويات — الأقرب لحدها'),
  'server.dockerDisk': t('مساحة صور Docker'),
  'db.sessions': t('كل جلسات قاعدة البيانات'),
  'db.waitingLocks': t('أقفال في الانتظار'),
  'db.oldestXact': t('أقدم معاملة مفتوحة'),
  'perf.requests': t('الطلبات في الدقيقة (آخر ساعة)'),
  'perf.p95': t('زمن الاستجابة p95 (آخر ساعة)'),
  'perf.latency': t('متوسط زمن الاستجابة (آخر ساعة)'),
  'perf.eventLoop': t('تأخر حلقة الأحداث p99 (آخر ساعة)'),
  'perf.dbPool': t('طلبات انتظرت اتصالاً بقاعدة البيانات (آخر ساعة)'),
  'err.rate5xx': t('نسبة أخطاء الخادم 5xx (آخر ساعة)'),
  'err.exceptions': t('أخطاء غير متوقعة في التطبيق (آخر ساعة)'),
  'err.timeouts': t('طلبات انتهت مهلتها أو أُلغيت (آخر ساعة)'),
  'err.rate4xx': t('نسبة أخطاء الطلبات 4xx (آخر ساعة)'),
  'sec.fail2ban': t('fail2ban (حظر محاولات الاختراق)'),
  'sec.updates': t('تحديثات أمان بانتظار التثبيت'),
  'backup.kept': t('النسخ الليلية المحفوظة على الخادم'),
  'deploy.version': t('النسخة المنشورة'),
  'deploy.last': t('آخر عملية نشر'),
  'jobs.news': t('تحديث الأخبار — منذ آخر نجاح'),
  'jobs.sampler': t('حفظ السجل التاريخي — منذ آخر عينة'),
  'jobs.timers': t('مهام الخادم المجدولة'),
  'sec.cert': t('شهادة HTTPS — أيام متبقية'),
  'sec.firewall': t('الجدار الناري'),
  'backup.created': t('النسخة الليلية — منذ إنشائها'),
  'backup.verified': t('التحقق من النسخة'),
  'backup.offsite': t('النسخة المشفّرة للحفظ خارج الخادم — منذ إنشائها'),
  'backup.restoreTested': t('اختبار الاسترجاع — منذ آخر اختبار'),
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
  collector_unavailable: t('مجلد مراقبة الخادم غير متاح هنا (غير مُثبَّت أو بيئة تطوير) — لا تتوفر قراءات'),
  not_running: t('لا توجد قراءة منه — يبدو أنه لا يعمل'),
  collector_late: t('تأخرت قراءته عن موعدها'),
  containers_down: t('حاوية متوقفة أو غير سليمة'),
  main_ahead: t('يوجد تحديث على main لم يُنشر بعد'),
  main_unknown: t('تعذر معرفة آخر نسخة على main'),
  cert_unreadable: t('تعذرت قراءة الشهادة'),
  expired: t('انتهت صلاحيتها'),
  firewall_inactive: t('الجدار الناري غير مفعّل'),
  never_created: t('لم تُنشأ أي نسخة'),
  too_old: t('أقدم من الحد المسموح'),
  not_verified: t('لم يُتحقق منها'),
  mirror_missing: t('النسخة الثانية (المرآة) غير موجودة'),
  never_tested: t('لم يُختبر استرجاع أي نسخة بعد'),
  restore_failed: t('فشل آخر اختبار استرجاع'),
  not_measured: t('لا تُقاس الطلبات في هذه البيئة'),
  no_requests: t('لا توجد طلبات في آخر ساعة'),
  none_open: t('لا توجد معاملة مفتوحة'),
  first_reading: t('أول قراءة — المعدل يظهر من القراءة التالية'),
  net_errors: t('أخطاء أو حزم مفقودة جديدة على الشبكة'),
  service_inactive: t('الخدمة متوقفة'),
  security_updates: t('توجد تحديثات أمان لم تُثبَّت'),
  reboot_required: t('الخادم يحتاج إعادة تشغيل لتطبيق تحديثات'),
  timer_failed: t('مهمة مجدولة متوقفة أو فشلت آخر مرة'),
  sampler_late: t('تأخر حفظ العينات عن موعده'),
  just_started: t('التطبيق بدأ للتو — أول عينة بعد دقيقة'),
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
    case 'server.cpu':
      return typeof d.cores === 'number' ? t('{0} نواة', [count(d.cores)]) : null;
    case 'server.memory':
      return typeof d.total === 'number' && typeof d.available === 'number' ? t('متاح {0} من {1}', [bytes(d.available), bytes(d.total)]) : null;
    case 'server.disk':
      return typeof d.total === 'number' && typeof d.used === 'number' ? t('مستخدم {0} من {1}', [bytes(d.used), bytes(d.total)]) : null;
    case 'server.load':
      return t('1 د {0} · 5 د {1} · 15 د {2} · {3} نواة', [d.one, d.five, d.fifteen, d.cores].map((n) => (n === null || n === undefined ? '—' : formatNumber(Number(n), { maximumFractionDigits: 2 }))));
    case 'server.containers':
      return typeof d.down === 'string' ? d.down : typeof d.total === 'number' ? t('من {0}', [count(d.total)]) : null;
    case 'deploy.version':
      return typeof d.main === 'string' ? t('آخر نسخة على main: {0}', [d.main]) : null;
    case 'deploy.last':
      return typeof d.at === 'string'
        ? t('{0} · {1} · {2} · فشل أو رجوع خلال 30 يوماً: {3} من {4}', [formatTimestamp(d.at), d.kind === 'manual' ? t('يدوي') : t('تلقائي'), String(d.commit ?? ''), count(Number(d.failures30d ?? 0)), count(Number(d.total30d ?? 0))])
        : null;
    case 'server.os':
      return [d.kernel, d.arch].filter(Boolean).join(' · ') || null;
    case 'server.inodes':
      return typeof d.used === 'number' && typeof d.total === 'number' ? t('{0} من {1}', [count(d.used), count(d.total)]) : null;
    case 'server.diskio':
      return typeof d.device === 'string' ? t('{0} · قراءة {1} · كتابة {2}', [d.device, typeof d.read === 'number' ? rate(d.read) : '—', typeof d.write === 'number' ? rate(d.write) : '—']) : null;
    case 'server.network':
      return typeof d.rx === 'number' && typeof d.tx === 'number'
        ? t('استقبال {0} · إرسال {1} · {2}', [rate(d.rx), rate(d.tx), String(d.interfaces ?? '')])
        : typeof d.interfaces === 'string'
          ? d.interfaces
          : null;
    case 'server.containerMemory':
      return typeof d.container === 'string' && typeof d.used === 'number' && typeof d.limit === 'number' ? t('{0}: {1} من {2}', [d.container, bytes(d.used), bytes(d.limit)]) : null;
    case 'server.dockerDisk':
      return t('{0} صورة · قابل للاسترداد {1} · وحدات التخزين {2} · ذاكرة البناء {3}', [
        d.images === null || d.images === undefined ? '—' : count(Number(d.images)),
        typeof d.reclaimable === 'number' ? bytes(d.reclaimable) : '—',
        typeof d.volumes === 'number' ? bytes(d.volumes) : '—',
        typeof d.buildCache === 'number' ? bytes(d.buildCache) : '—',
      ]);
    case 'server.restarts':
      return typeof d.restarts === 'number' ? t('إجمالي إعادات التشغيل منذ إنشاء الحاويات: {0}', [count(d.restarts)]) : null;
    case 'db.sessions':
      return t('نشطة {0} · خاملة {1} · داخل معاملة {2} · تنتظر قفلاً {3} · الحد {4}', [d.active, d.idle, d.idleInTransaction, d.waiting, d.max].map((n) => count(Number(n ?? 0))));
    case 'perf.requests':
      return typeof d.requests === 'number' ? t('{0} طلب خلال {1} دقيقة', [count(d.requests), count(Number(d.minutes ?? 0))]) : null;
    case 'perf.p95':
      return [
        typeof d.requests === 'number' ? t('من {0} طلب', [count(d.requests)]) : null,
        d.lowSample === 'yes' ? t('عينة صغيرة (أقل من {0} طلب): النسبة تعتمد على طلبات قليلة', [count(LOW_SAMPLE_REQUESTS)]) : null,
        d.above === 'yes' ? t('في أبطأ فئة قياس: القيمة حدها الأدنى وليست أبطأ طلب') : null,
      ]
        .filter(Boolean)
        .join(' · ') || null;
    case 'perf.latency': {
      const v = (n: unknown, above: unknown) => (typeof n === 'number' ? (above === 'yes' ? t('أكثر من {0}', [ms(n)]) : ms(n)) : '—');
      return t('الوسيط p50 {0} · p99 {1} · الأقصى {2}', [v(d.p50, d.p50Above), v(d.p99, d.p99Above), v(d.max, 'no')]);
    }
    case 'perf.eventLoop':
      return t('المتوسط {0} · الأقصى {1}', [d.mean, d.max].map((n) => (typeof n === 'number' ? ms(n) : '—')));
    case 'perf.dbPool':
      return t('أقصى اتصالات مستخدمة {0} من {1} · متوسط الانتظار {2}', [count(Number(d.peakInUse ?? 0)), count(Number(d.size ?? 0)), formatNumber(Number(d.meanWaiting ?? 0), { maximumFractionDigits: 2 })]);
    case 'err.rate5xx':
    case 'err.rate4xx':
      return typeof d.count === 'number' ? t('{0} من {1} طلب', [count(d.count), count(Number(d.requests ?? 0))]) : null;
    case 'err.timeouts':
      return t('مهلة منتهية {0} · ألغاها المستخدم {1}', [count(Number(d.timeouts ?? 0)), count(Number(d.aborted ?? 0))]);
    case 'sec.fail2ban':
      return typeof d.jails === 'number' ? t('{0} قاعدة · عناوين محظورة الآن {1}', [count(d.jails), count(Number(d.banned ?? 0))]) : null;
    case 'sec.updates':
      return t('كل التحديثات المتاحة {0} · يحتاج إعادة تشغيل: {1}', [
        d.total === null || d.total === undefined ? '—' : count(Number(d.total)),
        d.rebootRequired === 'yes' ? t('نعم') : d.rebootRequired === 'no' ? t('لا') : '—',
      ]);
    case 'backup.kept':
      return typeof d.size === 'number' ? t('الحجم الكلي {0}', [bytes(d.size)]) : null;
    case 'jobs.news':
      return typeof d.runs24h === 'number' ? t('{0} تشغيل خلال 24 ساعة · فشل {1}', [count(d.runs24h), count(Number(d.failed24h ?? 0))]) : null;
    case 'jobs.sampler':
      return (
        [typeof d.database === 'string' ? t('قاعدة البيانات {0}', [formatTimestamp(d.database)]) : null, typeof d.application === 'string' ? t('الطلبات {0}', [formatTimestamp(d.application)]) : null]
          .filter(Boolean)
          .join(' · ') || null
      );
    case 'jobs.timers':
      return typeof d.failing === 'string' ? d.failing : typeof d.total === 'number' ? t('من {0}', [count(d.total)]) : null;
    case 'server.collector':
    case 'server.monitor':
      return typeof d.lastReadingAt === 'string' ? t('آخر قراءة {0}', [formatTimestamp(d.lastReadingAt)]) : null;
    case 'sec.cert':
      return typeof d.notAfter === 'string' ? t('تنتهي {0}', [formatTimestamp(d.notAfter)]) : null;
    case 'backup.created':
      return typeof d.name === 'string' ? [d.name, typeof d.size === 'number' ? bytes(d.size) : null].filter(Boolean).join(' · ') : null;
    case 'backup.verified':
      return c.state === 'healthy' ? t('فُحصت بـ pg_restore --list، والنسخة الثانية مطابقة لها') : null;
    case 'backup.offsite':
      return typeof d.name === 'string' ? d.name : null;
    case 'backup.restoreTested':
      if (typeof d.error === 'string') return d.error;
      return typeof d.at === 'string'
        ? t('{0} · {1} جدول · {2} ترحيل · استغرق {3} ث', [formatTimestamp(d.at), count(Number(d.tables ?? 0)), count(Number(d.migrations ?? 0)), count(Number(d.duration ?? 0))])
        : null;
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
