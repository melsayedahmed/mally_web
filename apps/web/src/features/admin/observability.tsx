/**
 * The status page's detail and history sections (phases 2 and 3): the containers, network interfaces and disks
 * behind the server checks; request rates, latency percentiles and the slowest endpoints; error trends and the
 * latest server errors; the database over time; background jobs and data providers. Every figure comes from the
 * API as read; what could not be read says so (never drawn as zero or as healthy).
 */
import {
  type AdminSystemStatus,
  type ContainerReading,
  type EndpointStats,
  type HistoryRange,
  type MonitoringHistory,
  type RecentError,
  HISTORY_RANGES,
  appTimeZone,
  currentLanguage,
  formatNumber,
  t,
} from '@pfm/shared';
import { Activity, Boxes, Clock, Database, Gauge, HardDrive, ListChecks, Network, OctagonAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge, type BadgeTone, Card, CardHeader } from '../../components/ui/Card';
import { type Column, DataTable } from '../../components/ui/DataTable';
import { segment, segmented } from '../../components/ui/Filters';
import { EmptyState, ErrorState } from '../../components/ui/States';
import { cn } from '../../lib/cn';
import { formatTimestamp } from '../../lib/format';
import { isRtl } from '../../lib/locale';
import { MetricLine, type MetricSeries, SeriesLegend } from './charts';
import { ago, bytes, ms, rate } from './monitoring';
import { count } from './ui';

const C1 = 'var(--color-chart-net)';
const C2 = 'var(--color-chart-expense)';
const C3 = 'var(--color-chart-income)';

const pct = (v: number) => `${formatNumber(v, { maximumFractionDigits: 1 })}%`;
const num1 = (v: number) => formatNumber(v, { maximumFractionDigits: 1 });

/** The time axis' labels: hours for a day, dates (and hours) for a week or a month — in the application's time zone. */
function timeLabeler(range: HistoryRange): (iso: string) => string {
  const opts: Intl.DateTimeFormatOptions =
    range === '24h' ? { hour: '2-digit', minute: '2-digit' } : range === '7d' ? { day: 'numeric', month: 'short', hour: '2-digit' } : { day: 'numeric', month: 'short' };
  const f = new Intl.DateTimeFormat(currentLanguage() === 'en' ? 'en-GB' : 'ar-EG-u-nu-latn', { ...opts, timeZone: appTimeZone() });
  return (iso) => f.format(new Date(iso));
}

const RANGE_LABEL = (): Record<HistoryRange, string> => ({ '24h': t('24 ساعة'), '7d': t('7 أيام'), '30d': t('30 يوماً') });

export function RangePicker({ range, onChange }: { range: HistoryRange; onChange: (r: HistoryRange) => void }) {
  const labels = RANGE_LABEL();
  return (
    <div role="group" aria-label={t('مدة السجل التاريخي')} className={cn(segmented, 'w-fit')}>
      {HISTORY_RANGES.map((r) => (
        <button key={r} type="button" aria-pressed={range === r} onClick={() => onChange(r)} className={segment(range === r)}>
          {labels[r]}
        </button>
      ))}
    </div>
  );
}

/** A history chart in a card, with its legend, or why there is nothing to draw. */
function ChartCard({
  title,
  icon,
  points,
  series,
  format,
  range,
  empty,
}: {
  title: string;
  icon: ReactNode;
  points: { t: string }[];
  series: MetricSeries[];
  format: (v: number) => string;
  range: HistoryRange;
  empty: string;
}) {
  const has = series.some((s) => s.values.some((v) => v !== null));
  return (
    <Card>
      <CardHeader title={title} icon={icon} actions={series.length > 1 && has ? <SeriesLegend series={series} /> : undefined} />
      <div className="px-3 pb-4 pt-1 sm:px-5">
        {has ? (
          <MetricLine times={points.map((p) => p.t)} series={series} format={format} timeLabel={timeLabeler(range)} ariaLabel={title} rtl={isRtl()} />
        ) : (
          <EmptyState compact title={empty} />
        )}
      </div>
    </Card>
  );
}

/** The history section's frame: the range, and loading / unavailable states. */
export function HistorySection({
  range,
  onRange,
  query,
  children,
}: {
  range: HistoryRange;
  onRange: (r: HistoryRange) => void;
  query: { data?: MonitoringHistory; isPending: boolean; isError: boolean; refetch: () => unknown };
  children: (h: MonitoringHistory) => ReactNode;
}) {
  return (
    <section aria-label={t('السجل التاريخي')} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">{t('السجل التاريخي')}</h2>
        <RangePicker range={range} onChange={onRange} />
      </div>
      {query.isError ? (
        <ErrorState message={t('تعذر تحميل السجل التاريخي')} onRetry={() => query.refetch()} />
      ) : query.isPending || !query.data ? (
        <div className="h-52 animate-pulse rounded-2xl bg-slate-100 dark:bg-slate-800/60" aria-busy="true" aria-label={t('جارٍ التحميل…')} />
      ) : (
        children(query.data)
      )}
    </section>
  );
}

const statusTone = (c: ContainerReading): BadgeTone =>
  c.status !== 'running' ? 'danger' : c.health === null ? 'neutral' : c.health === 'healthy' ? 'success' : c.health === 'starting' ? 'info' : 'danger';
const statusText = (c: ContainerReading) =>
  c.status !== 'running' ? t('متوقفة ({0})', [c.status]) : c.health === null ? t('تعمل') : c.health === 'healthy' ? t('تعمل · سليمة') : c.health === 'starting' ? t('تبدأ') : t('تعمل · غير سليمة');

// ---------------------------------------------------------------- infrastructure

export function ServerDetails({ s }: { s: AdminSystemStatus }) {
  const d = s.details;
  const containerCols: Column<ContainerReading>[] = [
    { key: 'name', header: t('الحاوية'), render: (c) => <span dir="ltr" className="font-medium">{c.name}</span>, sortValue: (c) => c.name },
    { key: 'state', header: t('الحالة'), render: (c) => <Badge tone={statusTone(c)}>{statusText(c)}</Badge> },
    { key: 'cpu', header: t('المعالج'), align: 'end', render: (c) => (c.cpuPct === null ? '—' : pct(c.cpuPct)), sortValue: (c) => c.cpuPct ?? -1 },
    {
      key: 'mem',
      header: t('الذاكرة'),
      align: 'end',
      render: (c) => (c.memUsedBytes === null ? '—' : c.memLimitBytes ? t('{0} من {1}', [bytes(c.memUsedBytes), bytes(c.memLimitBytes)]) : bytes(c.memUsedBytes)),
      sortValue: (c) => c.memUsedBytes ?? -1,
    },
    { key: 'restarts', header: t('إعادات التشغيل'), align: 'end', render: (c) => count(c.restarts), sortValue: (c) => c.restarts },
    { key: 'started', header: t('تعمل منذ'), render: (c) => (c.startedAt ? <span title={formatTimestamp(c.startedAt)}>{ago(c.startedAt)}</span> : '—'), hideOnMobile: true },
    { key: 'image', header: t('الصورة'), render: (c) => <span dir="ltr" className="text-xs text-slate-500">{c.image ?? '—'}</span>, hideOnMobile: true },
  ];
  return (
    <div className="flex flex-col gap-5">
      <Card>
        <CardHeader title={t('حاويات Docker')} subtitle={t('الحالة واستخدام الموارد من فاحص الخادم (كل 5 دقائق)')} icon={<Boxes className="size-4" />} />
        {d.containers === null ? (
          <EmptyState compact title={t('غير متاح — فاحص الخادم لم يقرأ الحاويات')} />
        ) : (
          <DataTable rows={d.containers} columns={containerCols} rowKey={(c) => c.name} pageSize={10} />
        )}
      </Card>
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('واجهات الشبكة')} subtitle={t('الواجهات الفعلية فقط · المعدل منذ القراءة السابقة')} icon={<Network className="size-4" />} />
          {!d.network || d.network.length === 0 ? (
            <EmptyState compact title={t('غير متاح')} />
          ) : (
            <ul className="px-5 py-2 text-sm">
              {d.network.map((n) => (
                <li key={n.name} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 py-2 last:border-0 dark:border-slate-800/80">
                  <span dir="ltr" className="font-medium">{n.name}</span>
                  <span className="text-xs text-slate-600 dark:text-slate-300">
                    {t('استقبال {0} · إرسال {1} · أخطاء {2} · مفقود {3}', [n.rxBps === null ? '—' : rate(n.rxBps), n.txBps === null ? '—' : rate(n.txBps), count(n.errors), count(n.drops)])}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader title={t('الأقراص')} subtitle={d.os?.name ? `${d.os.name}${d.os.kernel ? ` · ${d.os.kernel}` : ''}` : t('القراءة والكتابة ونسبة الانشغال')} icon={<HardDrive className="size-4" />} />
          {!d.diskIo || d.diskIo.length === 0 ? (
            <EmptyState compact title={t('غير متاح')} />
          ) : (
            <ul className="px-5 py-2 text-sm">
              {d.diskIo.map((x) => (
                <li key={x.name} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 py-2 last:border-0 dark:border-slate-800/80">
                  <span dir="ltr" className="font-medium">{x.name}</span>
                  <span className="text-xs text-slate-600 dark:text-slate-300">
                    {t('قراءة {0} · كتابة {1} · انشغال {2}', [x.readBps === null ? '—' : rate(x.readBps), x.writeBps === null ? '—' : rate(x.writeBps), x.utilPct === null ? '—' : pct(x.utilPct)])}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

export function ServerHistory({ h }: { h: MonitoringHistory }) {
  if (!h.hostAvailable) return <EmptyState title={t('سجل الخادم غير متاح')} description={t('مجمّع بيانات الخادم غير مُثبَّت هنا أو لم يكتب سجله بعد.')} />;
  const p = h.host;
  const empty = t('لا توجد قراءات في هذه المدة');
  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <ChartCard
        title={t('المعالج والذاكرة والقرص (%)')}
        icon={<Gauge className="size-4" />}
        points={p}
        range={h.range}
        format={pct}
        empty={empty}
        series={[
          { key: 'cpu', label: t('المعالج'), color: C1, values: p.map((x) => x.cpuPct) },
          { key: 'mem', label: t('الذاكرة'), color: C2, values: p.map((x) => x.memoryPct) },
          { key: 'disk', label: t('القرص'), color: C3, values: p.map((x) => x.diskPct) },
        ]}
      />
      <ChartCard title={t('الحمل (دقيقة واحدة)')} icon={<Activity className="size-4" />} points={p} range={h.range} format={num1} empty={empty} series={[{ key: 'load', label: t('الحمل'), color: C1, values: p.map((x) => x.load1) }]} />
      <ChartCard
        title={t('حركة الشبكة')}
        icon={<Network className="size-4" />}
        points={p}
        range={h.range}
        format={rate}
        empty={empty}
        series={[
          { key: 'rx', label: t('استقبال'), color: C1, values: p.map((x) => x.netRxBps) },
          { key: 'tx', label: t('إرسال'), color: C2, values: p.map((x) => x.netTxBps) },
        ]}
      />
      <ChartCard
        title={t('قراءة وكتابة القرص')}
        icon={<HardDrive className="size-4" />}
        points={p}
        range={h.range}
        format={rate}
        empty={empty}
        series={[
          { key: 'read', label: t('قراءة'), color: C1, values: p.map((x) => x.diskReadBps) },
          { key: 'write', label: t('كتابة'), color: C2, values: p.map((x) => x.diskWriteBps) },
        ]}
      />
    </div>
  );
}

// ---------------------------------------------------------------- database

export function DatabaseHistory({ h }: { h: MonitoringHistory }) {
  const p = h.database;
  const empty = t('لا توجد عينات بعد — تُحفظ عينة كل 5 دقائق');
  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <ChartCard title={t('الاتصالات المفتوحة')} icon={<Database className="size-4" />} points={p} range={h.range} format={num1} empty={empty} series={[{ key: 'c', label: t('الاتصالات'), color: C1, values: p.map((x) => x.connections) }]} />
      <ChartCard title={t('المعاملات في الدقيقة')} icon={<Activity className="size-4" />} points={p} range={h.range} format={num1} empty={empty} series={[{ key: 'x', label: t('المعاملات'), color: C2, values: p.map((x) => x.transactionsPerMin) }]} />
      <ChartCard title={t('نسبة القراءة من الذاكرة')} icon={<Gauge className="size-4" />} points={p} range={h.range} format={pct} empty={empty} series={[{ key: 'h', label: t('نسبة القراءة من الذاكرة'), color: C3, values: p.map((x) => x.cacheHitPct) }]} />
      <ChartCard title={t('حجم قاعدة البيانات')} icon={<HardDrive className="size-4" />} points={p} range={h.range} format={bytes} empty={empty} series={[{ key: 's', label: t('الحجم'), color: C1, values: p.map((x) => x.sizeBytes) }]} />
    </div>
  );
}

// ---------------------------------------------------------------- application performance

function Stat({ label, value, hint, warn = false }: { label: string; value: ReactNode; hint?: string; warn?: boolean }) {
  return (
    <div className="rounded-xl bg-slate-50 px-4 py-3 dark:bg-slate-800/50">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="num mt-1 text-lg font-bold text-slate-900 dark:text-white">{value}</p>
      {hint && <p className={warn ? 'mt-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300' : 'mt-0.5 text-[11px] text-slate-400'}>{hint}</p>}
    </div>
  );
}

/** The last hour's figures (the same the checks are computed from). */
export function LiveRequests({ s }: { s: AdminSystemStatus }) {
  const h = s.details.http;
  if (!h) return <EmptyState compact title={t('لا تُقاس الطلبات في هذه البيئة')} />;
  const window = t('آخر {0} دقيقة', [count(h.windowMinutes)]);
  const opt = (v: number | null, above = false) => (v === null ? '—' : above ? t('أكثر من {0}', [ms(v)]) : ms(v));
  const codes = Object.entries(h.codes).sort(([a], [b]) => Number(a) - Number(b));
  // Older API versions send none of these.
  const sample = h.lowSample ? t('عينة صغيرة: {0} طلب فقط', [count(h.requests)]) : t('من {0} طلب', [count(h.requests)]);
  return (
    <Card>
      <CardHeader title={t('الطلبات الآن')} subtitle={t('{0} · آخر فحص {1}', [window, ago(h.checkedAt)])} icon={<Activity className="size-4" />} />
      <div className="grid gap-3 p-5 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label={t('الطلبات')} value={count(h.requests)} hint={t('{0} طلب/دقيقة', [num1(h.perMinute)])} />
        <Stat label={t('المتوسط')} value={opt(h.avgMs)} />
        <Stat label={t('الوسيط p50')} value={opt(h.p50Ms, h.p50Above)} />
        <Stat label="p95" value={opt(h.p95Ms, h.p95Above)} hint={h.requests > 0 ? sample : undefined} warn={h.lowSample} />
        <Stat label="p99" value={opt(h.p99Ms, h.p99Above)} />
        <Stat label={t('الأبطأ')} value={opt(h.maxMs)} hint={h.requests > 0 ? t('طلب واحد، وليس نسبة') : undefined} />
      </div>
      {(h.eventLoop || h.pool) && (
        <div className="grid gap-3 px-5 pb-5 sm:grid-cols-2 lg:grid-cols-4">
          {h.eventLoop && (
            <>
              <Stat label={t('تأخر حلقة الأحداث p99')} value={ms(h.eventLoop.p99Ms)} hint={t('المتوسط {0}', [ms(h.eventLoop.meanMs)])} />
              <Stat label={t('أقصى تأخر لحلقة الأحداث')} value={ms(h.eventLoop.maxMs)} />
            </>
          )}
          {h.pool && (
            <>
              <Stat label={t('أقصى اتصالات مستخدمة')} value={t('{0} من {1}', [count(h.pool.peakInUse), count(h.pool.size)])} />
              <Stat label={t('أقصى طلبات تنتظر اتصالاً')} value={count(h.pool.peakWaiting)} warn={h.pool.peakWaiting > 0} />
            </>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2 px-5 pb-5 text-xs">
        {codes.length === 0 ? (
          <span className="text-slate-500">{t('لا توجد طلبات في آخر ساعة')}</span>
        ) : (
          codes.map(([code, n]) => (
            <Badge key={code} tone={code.startsWith('5') ? 'danger' : code.startsWith('4') ? 'warning' : 'neutral'} dot={false}>
              <span dir="ltr" className="num">
                {code}
              </span>
              <span className="ms-1.5 num">{count(n)}</span>
            </Badge>
          ))
        )}
      </div>
    </Card>
  );
}

export function PerformanceHistory({ h }: { h: MonitoringHistory }) {
  const p = h.application;
  const empty = t('لا توجد عينات بعد — تُحفظ عينة كل 5 دقائق');
  const cols: Column<EndpointStats>[] = [
    {
      key: 'route',
      header: t('المسار'),
      render: (e) => (
        <span dir="ltr" className="font-mono text-xs">
          <b>{e.method}</b> {e.route}
        </span>
      ),
      sortValue: (e) => e.route,
    },
    { key: 'n', header: t('الطلبات'), align: 'end', render: (e) => count(e.requests), sortValue: (e) => e.requests },
    {
      key: 'p95',
      header: 'p95',
      align: 'end',
      render: (e) => (e.p95Ms === null ? '—' : e.p95Above ? t('أكثر من {0}', [ms(e.p95Ms)]) : ms(e.p95Ms)),
      sortValue: (e) => (e.p95Ms ?? -1) + (e.p95Above ? 0.5 : 0),
    },
    { key: 'avg', header: t('المتوسط'), align: 'end', render: (e) => (e.avgMs === null ? '—' : ms(e.avgMs)), sortValue: (e) => e.avgMs ?? -1, hideOnMobile: true },
    { key: 'max', header: t('الأبطأ'), align: 'end', render: (e) => (e.maxMs === null ? '—' : ms(e.maxMs)), sortValue: (e) => e.maxMs ?? -1, hideOnMobile: true },
    { key: 'e4', header: '4xx', align: 'end', render: (e) => count(e.errors4xx), sortValue: (e) => e.errors4xx, hideOnMobile: true },
    { key: 'e5', header: '5xx', align: 'end', render: (e) => <span className={e.errors5xx ? 'text-rose-700 dark:text-rose-300' : undefined}>{count(e.errors5xx)}</span>, sortValue: (e) => e.errors5xx },
  ];
  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-5 xl:grid-cols-2">
        <ChartCard title={t('الطلبات في الدقيقة')} icon={<Activity className="size-4" />} points={p} range={h.range} format={num1} empty={empty} series={[{ key: 'rpm', label: t('طلب/دقيقة'), color: C1, values: p.map((x) => x.perMinute) }]} />
        <ChartCard
          title={t('زمن الاستجابة')}
          icon={<Clock className="size-4" />}
          points={p}
          range={h.range}
          format={ms}
          empty={empty}
          series={[
            { key: 'p50', label: 'p50', color: C3, values: p.map((x) => x.p50Ms) },
            { key: 'p95', label: 'p95', color: C1, values: p.map((x) => x.p95Ms) },
            { key: 'p99', label: 'p99', color: C2, values: p.map((x) => x.p99Ms) },
          ]}
        />
      </div>
      <Card>
        <CardHeader
          title={t('أبطأ المسارات')}
          subtitle={t('مرتبة حسب p95 · آخر {0} يوم كحد أقصى · المسارات بقوالبها (بدون معرّفات أو بيانات)', [count(Math.max(1, h.endpointsDays))])}
          icon={<Gauge className="size-4" />}
        />
        {h.endpoints.length === 0 ? <EmptyState compact title={empty} /> : <DataTable rows={h.endpoints} columns={cols} rowKey={(e) => `${e.method} ${e.route}`} pageSize={10} initialSort={{ key: 'p95', dir: 'desc' }} />}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- errors

export function ErrorHistory({ h }: { h: MonitoringHistory }) {
  const p = h.application;
  const cols: Column<RecentError>[] = [
    { key: 'at', header: t('الوقت'), render: (e) => <span title={formatTimestamp(e.at)}>{formatTimestamp(e.at)}</span>, sortValue: (e) => e.at },
    {
      key: 'route',
      header: t('المسار'),
      render: (e) => (
        <span dir="ltr" className="font-mono text-xs">
          <b>{e.method}</b> {e.route}
        </span>
      ),
    },
    { key: 'status', header: t('الحالة'), align: 'end', render: (e) => <Badge tone="danger" dot={false}><span className="num">{e.status}</span></Badge>, sortValue: (e) => e.status },
    { key: 'code', header: t('الرمز'), render: (e) => <span dir="ltr" className="font-mono text-xs">{e.code}</span>, hideOnMobile: true },
  ];
  return (
    <div className="flex flex-col gap-5">
      <ChartCard
        title={t('الأخطاء والطلبات المتوقفة')}
        icon={<OctagonAlert className="size-4" />}
        points={p}
        range={h.range}
        format={(v) => count(Math.round(v))}
        empty={t('لا توجد عينات بعد — تُحفظ عينة كل 5 دقائق')}
        series={[
          { key: 'e5', label: '5xx', color: C2, values: p.map((x) => x.errors5xx) },
          { key: 'e4', label: '4xx', color: C1, values: p.map((x) => x.errors4xx) },
          { key: 'to', label: t('مهلة/إلغاء'), color: C3, values: p.map((x) => x.timeouts) },
        ]}
      />
      <Card>
        <CardHeader title={t('آخر أخطاء الخادم')} subtitle={t('المسار والحالة ورمز الخطأ فقط — بدون رسائل أو بيانات أو مستخدمين')} icon={<ListChecks className="size-4" />} />
        {h.recentErrors.length === 0 ? <EmptyState compact title={t('لا توجد أخطاء خادم في هذه المدة')} /> : <DataTable rows={h.recentErrors} columns={cols} rowKey={(e) => `${e.at}|${e.method}|${e.route}|${e.status}`} pageSize={10} />}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- background jobs and integrations

export function JobsDetails({ s }: { s: AdminSystemStatus }) {
  const d = s.details;
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card>
        <CardHeader title={t('مزودو البيانات الخارجيون')} subtitle={t('آخر تشغيل لكل مزود خلال 7 أيام')} icon={<Network className="size-4" />} />
        {!d.providers || d.providers.length === 0 ? (
          <EmptyState compact title={t('لا توجد تشغيلات خلال 7 أيام')} />
        ) : (
          <ul className="px-5 py-2 text-sm">
            {d.providers.map((p) => (
              <li key={`${p.provider}|${p.kind}`} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 py-2 last:border-0 dark:border-slate-800/80">
                <span dir="ltr" className="font-medium">
                  {p.provider} · {p.kind}
                </span>
                <span className="flex items-center gap-2 text-xs text-slate-500">
                  <span title={formatTimestamp(p.at)}>{ago(p.at)}</span>
                  <Badge tone={p.status === 'ok' ? 'success' : p.status === 'partial' ? 'warning' : 'danger'}>{p.status === 'ok' ? t('نجح') : p.status === 'partial' ? t('جزئي') : t('فشل')}</Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card>
        <CardHeader title={t('مهام الخادم المجدولة')} subtitle={t('مؤقتات systemd الخاصة بـ Mally')} icon={<Clock className="size-4" />} />
        {!d.timers || d.timers.length === 0 ? (
          <EmptyState compact title={t('غير متاح')} />
        ) : (
          <ul className="px-5 py-2 text-sm">
            {d.timers.map((tm) => (
              <li key={tm.unit} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 py-2 last:border-0 dark:border-slate-800/80">
                <span dir="ltr" className="font-medium">
                  {tm.unit}
                </span>
                <span className="flex items-center gap-2 text-xs text-slate-500">
                  {tm.lastRunAt ? <span title={formatTimestamp(tm.lastRunAt)}>{ago(tm.lastRunAt)}</span> : t('لم يعمل بعد')}
                  <Badge tone={!tm.active ? 'danger' : tm.result === 'success' ? 'success' : tm.result === null ? 'neutral' : 'warning'}>
                    {!tm.active ? t('المؤقت متوقف') : tm.result === 'success' ? t('نجح') : (tm.result ?? t('غير معروف'))}
                  </Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
