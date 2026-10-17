import type { AdminRange } from '@pfm/shared';
import { Activity, ChartLine, LayoutGrid } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { EmptyState, ErrorState } from '../../components/ui/States';
import { GroupedBars, SeriesLegend, WealthLine } from '../../features/admin/charts';
import { useActivity, useFeatureUsage, useMonthlyActivity, useWealthHistory } from '../../features/admin/hooks';
import { ActivityList, ChartSkeleton, FEATURE_LABELS, PrivacyNotice, RangeTabs, count } from '../../features/admin/ui';
import { formatDate } from '../../lib/format';

const dayLabel = new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const shortMonth = new Intl.DateTimeFormat('ar-EG', { month: 'short', timeZone: 'UTC' });
const utc = (d: string) => new Date(`${d}T00:00:00Z`);

const MONTHLY_SERIES = [
  { key: 'income', label: 'الدخل', color: 'var(--color-chart-income)' },
  { key: 'expenses', label: 'المصروفات', color: 'var(--color-chart-expense)' },
  { key: 'transfers', label: 'التحويلات', color: 'var(--color-chart-net)' },
];

function MonthlyActivityCard() {
  const monthly = useMonthlyActivity();
  return (
    <Card>
      <CardHeader title="نشاط التسجيل الشهري" subtitle="عدد السجلات حسب تاريخ المعاملة — آخر 12 شهراً" icon={<Activity className="size-4" />} actions={<SeriesLegend series={MONTHLY_SERIES} />} />
      <div className="p-4 sm:p-5">
        {monthly.isPending ? (
          <ChartSkeleton />
        ) : monthly.isError ? (
          <ErrorState message="تعذر تحميل النشاط الشهري" onRetry={() => monthly.refetch()} />
        ) : (
          <GroupedBars
            ariaLabel="عدد سجلات الدخل والمصروفات والتحويلات لكل شهر"
            series={MONTHLY_SERIES}
            groups={monthly.data.map((m) => ({
              key: m.month,
              label: shortMonth.format(utc(m.month)),
              values: { income: m.income, expenses: m.expenses, transfers: m.transfers },
            }))}
          />
        )}
      </div>
    </Card>
  );
}

function WealthHistoryCard() {
  const [range, setRange] = useState<AdminRange>('30d');
  const q = useWealthHistory(range);
  return (
    <Card>
      <CardHeader
        title="أموال المستخدمين المسجلة عبر الوقت"
        subtitle={
          q.data?.trackingSince
            ? `مجموع النقدية والبنوك والمحافظ والذهب والشهادات لكل الحسابات · لقطة يومية منذ ${formatDate(q.data.trackingSince)} — لا تُعاد صياغة أيام سابقة`
            : 'يبدأ التسجيل اليومي من اليوم'
        }
        icon={<ChartLine className="size-4" />}
        actions={<RangeTabs value={range} onChange={setRange} options={['30d', '90d', '1y']} />}
      />
      <div className="p-4 sm:p-5">
        {q.isPending ? (
          <ChartSkeleton />
        ) : q.isError ? (
          <ErrorState message="تعذر تحميل تاريخ الثروة" onRetry={() => q.refetch()} />
        ) : q.data.privacy.suppressed && q.data.points.length === 0 ? (
          <PrivacyNotice privacy={q.data.privacy} />
        ) : q.data.points.length === 0 ? (
          <EmptyState compact icon={<ChartLine />} title="لا توجد لقطات بعد" description="تُسجَّل لقطة لإجمالي الثروة كل يوم، فيظهر المنحنى مع الأيام." />
        ) : (
          <>
            {q.data.points.length === 1 && (
              <p className="mb-3 text-xs text-slate-500">
                أول لقطة: <MoneyText value={q.data.points[0]!.total} /> — يكتمل المنحنى مع تسجيل لقطة كل يوم.
              </p>
            )}
            <WealthLine ariaLabel="مجموع أموال المستخدمين المسجلة لكل يوم" points={q.data.points.map((p) => ({ key: p.day, label: dayLabel.format(utc(p.day)), value: p.total }))} />
          </>
        )}
      </div>
    </Card>
  );
}

function FeatureUsageCard() {
  const q = useFeatureUsage();
  return (
    <Card>
      <CardHeader title="الميزات الأكثر استخداماً" subtitle="نسبة الحسابات التي استخدمت كل ميزة (من السجلات الفعلية أو الإجراءات المسجلة)" icon={<LayoutGrid className="size-4" />} />
      <div className="p-4 sm:p-5">
        {q.isPending ? (
          <ChartSkeleton />
        ) : q.isError ? (
          <ErrorState message="تعذر تحميل استخدام الميزات" onRetry={() => q.refetch()} />
        ) : (
          <ul className="flex flex-col gap-3">
            {q.data.map((f) => (
              <li key={f.feature}>
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="font-semibold text-slate-800 dark:text-slate-100">{FEATURE_LABELS[f.feature] ?? f.feature}</span>
                  <span className="text-xs text-slate-500">
                    {count(f.users)} مستخدم · {count(f.records)} {f.source === 'records' ? 'سجل' : 'إجراء'}
                    {f.viewers > 0 && ` · فتحها ${count(f.viewers)}`}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center gap-3">
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" aria-hidden>
                    <div className="h-full rounded-full bg-brand-500 transition-[width] duration-500" style={{ width: `${Math.min(100, Number(f.usersPercent))}%` }} />
                  </div>
                  <span className="num w-14 text-end text-sm font-bold text-slate-900 dark:text-white">{f.usersPercent}%</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

function ActivityTimelineCard() {
  const q = useActivity(20);
  const items = q.data?.pages.flat() ?? [];
  return (
    <Card>
      <CardHeader title="نشاط المستخدمين" subtitle="الإجراء فقط — بدون مبالغ أو تفاصيل مالية" icon={<Activity className="size-4" />} />
      <div className="p-5">
        {q.isPending ? (
          <ChartSkeleton />
        ) : q.isError ? (
          <ErrorState message="تعذر تحميل النشاط" onRetry={() => q.refetch()} />
        ) : (
          <>
            <ActivityList items={items} />
            {q.hasNextPage && (
              <Button variant="secondary" className="mt-4 w-full" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
                عرض المزيد
              </Button>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

export function AdminAnalyticsPage() {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 xl:grid-cols-2">
        <MonthlyActivityCard />
        <WealthHistoryCard />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <FeatureUsageCard />
        <ActivityTimelineCard />
      </div>
    </div>
  );
}
