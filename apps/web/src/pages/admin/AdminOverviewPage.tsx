import { Activity, ArrowLeftRight, Banknote, CalendarPlus, Coins, Database, HeartPulse, Landmark, Receipt, ScrollText, TrendingUp, UserCheck, Users, Wallet } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Badge, Card, CardHeader, MoneyText, SectionTitle } from '../../components/ui/Card';
import { ErrorState, SkeletonCards } from '../../components/ui/States';
import { AssetDonut, GroupedBars, SeriesLegend } from '../../features/admin/charts';
import { useActivity, useAdminOverview, useMonthlyActivity } from '../../features/admin/hooks';
import { ActivityList, AdminStat, ChartSkeleton, PrivacyNotice, count } from '../../features/admin/ui';
import { ApiError } from '../../lib/api';
import { formatTimestamp } from '../../lib/format';

const monthLabel = new Intl.DateTimeFormat('ar-EG', { month: 'short', timeZone: 'UTC' });
export const MONTHLY_SERIES = [
  { key: 'income', label: 'الدخل', color: 'var(--color-chart-income)' },
  { key: 'expenses', label: 'المصروفات', color: 'var(--color-chart-expense)' },
  { key: 'transfers', label: 'التحويلات', color: 'var(--color-chart-net)' },
];

export function MonthlyActivityCard() {
  const monthly = useMonthlyActivity();
  return (
    <Card>
      <CardHeader title="نشاط المعاملات الشهري" subtitle="عدد السجلات حسب تاريخ المعاملة — آخر 12 شهراً" icon={<Activity className="size-4" />} actions={<SeriesLegend series={MONTHLY_SERIES} />} />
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
              label: monthLabel.format(new Date(`${m.month}T00:00:00Z`)),
              values: { income: m.income, expenses: m.expenses, transfers: m.transfers },
            }))}
          />
        )}
      </div>
    </Card>
  );
}

export function AdminOverviewPage() {
  const q = useAdminOverview();
  const activity = useActivity(8);

  if (q.isError) {
    return <ErrorState message={q.error instanceof ApiError ? q.error.message : 'تعذر تحميل لوحة الإدارة'} onRetry={() => q.refetch()} />;
  }
  if (q.isPending) {
    return (
      <div className="flex flex-col gap-6">
        <SkeletonCards count={5} className="xl:grid-cols-5" />
        <SkeletonCards count={4} cardClassName="h-40" />
      </div>
    );
  }
  const { users, wealth, transactions, health, subscriptions, financialPrivacy } = q.data;
  /** A money total, or a dash while platform totals are withheld for privacy. */
  const money = (v: string | null) => (v === null ? <span className="text-slate-400">—</span> : <MoneyText value={v} />);

  return (
    <div className="flex flex-col gap-8">
      {/* ------------------------------------------------ users */}
      <section className="flex flex-col gap-3">
        <SectionTitle title="المستخدمون" subtitle={`آخر تحديث ${formatTimestamp(q.data.generatedAt)}`} />
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-5">
          <AdminStat label="إجمالي الحسابات" icon={Users} hint={`${count(users.admins)} مدير · ${count(users.suspended)} موقوف`}>
            {count(users.total)}
          </AdminStat>
          <AdminStat label="المستخدمون النشطون" icon={UserCheck} accent="emerald" hint={`نشاط خلال آخر ${users.activeWindowDays} يوماً`}>
            {count(users.active)}
          </AdminStat>
          <AdminStat label="جدد اليوم" icon={CalendarPlus} accent="sky">
            {count(users.newToday)}
          </AdminStat>
          <AdminStat label="جدد آخر 7 أيام" icon={CalendarPlus} accent="violet">
            {count(users.newLast7Days)}
          </AdminStat>
          <AdminStat label="جدد هذا الشهر" icon={CalendarPlus} accent="amber">
            {count(users.newThisMonth)}
          </AdminStat>
        </div>
      </section>

      {/* ------------------------------------------------ wealth */}
      <section className="flex flex-col gap-3">
        <SectionTitle title="ثروة المنصة المتتبَّعة" subtitle="مجاميع لكل الحسابات بنفس قواعد حساب لوحة كل مستخدم — بدون أي بيانات فردية" />
        {wealth === null ? (
          <PrivacyNotice privacy={financialPrivacy} />
        ) : (
        <div className="grid gap-3 lg:grid-cols-[1fr_1.1fr]">
          <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
            <AdminStat label="النقدية" icon={Banknote} accent="emerald">
              <MoneyText value={wealth.cash} />
            </AdminStat>
            <AdminStat label="أرصدة البنوك" icon={Landmark} accent="violet">
              <MoneyText value={wealth.bank} />
            </AdminStat>
            <AdminStat label="المحافظ الإلكترونية" icon={Wallet} accent="sky" hint="محافظ إلكترونية وبطاقات وأخرى">
              <MoneyText value={wealth.wallets} />
            </AdminStat>
            <AdminStat
              label="الذهب"
              icon={Coins}
              accent="amber"
              hint={`${wealth.goldGrams} جم${wealth.goldUnvaluedCount ? ` · ${count(wealth.goldUnvaluedCount)} عملية بلا سعر (محسوبة بسعر الشراء)` : ''}`}
            >
              <MoneyText value={wealth.gold} />
            </AdminStat>
            <AdminStat label="الشهادات البنكية" icon={ScrollText} accent="rose" hint={`${count(wealth.certificatesCount)} شهادة قائمة`}>
              <MoneyText value={wealth.certificates} />
            </AdminStat>
            <AdminStat label="إجمالي الاستثمارات" icon={TrendingUp} accent="brand" hint="الذهب + الشهادات">
              <MoneyText value={wealth.investments} />
            </AdminStat>
          </div>
          <Card>
            <CardHeader title="توزيع الأصول" subtitle="نسبة كل نوع من إجمالي الثروة المتتبَّعة" icon={<Coins className="size-4" />} />
            <div className="p-5">
              <AssetDonut
                centerLabel="إجمالي الثروة"
                centerValue={<MoneyText value={wealth.total} />}
                slices={[
                  { key: 'cash', label: 'النقدية', value: wealth.cash, color: 'var(--color-asset-cash)' },
                  { key: 'bank', label: 'البنوك', value: wealth.bank, color: 'var(--color-asset-bank)' },
                  { key: 'wallets', label: 'المحافظ الإلكترونية', value: wealth.wallets, color: 'var(--color-asset-wallets)' },
                  { key: 'gold', label: 'الذهب', value: wealth.gold, color: 'var(--color-asset-gold)' },
                  { key: 'certificates', label: 'الشهادات', value: wealth.certificates, color: 'var(--color-asset-certificates)' },
                ]}
              />
            </div>
          </Card>
        </div>
        )}
      </section>

      {/* ------------------------------------------------ transactions */}
      <section className="flex flex-col gap-3">
        <SectionTitle title="إحصاءات المعاملات" subtitle="كل السجلات المسجلة على المنصة" />
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-5">
          <AdminStat label="إجمالي المعاملات" icon={Activity}>
            {count(transactions.count)}
          </AdminStat>
          <AdminStat label="إجمالي الدخل" icon={TrendingUp} accent="emerald" hint={`${count(transactions.incomeCount)} سجل`}>
            {money(transactions.incomeTotal)}
          </AdminStat>
          <AdminStat label="إجمالي المصروفات" icon={Receipt} accent="rose" hint={`${count(transactions.expenseCount)} سجل`}>
            {money(transactions.expenseTotal)}
          </AdminStat>
          <AdminStat label="إجمالي التحويلات" icon={ArrowLeftRight} accent="sky" hint={`${count(transactions.transferCount)} تحويل`}>
            {money(transactions.transferTotal)}
          </AdminStat>
          <AdminStat label="إجمالي الحركة المالية" icon={Activity} accent="violet" hint="الدخل + المصروفات + التحويلات">
            {money(transactions.activityTotal)}
          </AdminStat>
        </div>
        <MonthlyActivityCard />
      </section>

      {/* ------------------------------------------------ health, plans, activity */}
      <section className="grid gap-3 lg:grid-cols-3">
        <Card>
          <CardHeader
            title="حالة المنصة"
            icon={<HeartPulse className="size-4" />}
            actions={<Badge tone={health.status === 'ok' ? 'success' : 'danger'}>{health.status === 'ok' ? 'تعمل' : 'متعثرة'}</Badge>}
          />
          <dl className="divide-y divide-slate-100 px-5 text-sm dark:divide-slate-800/80">
            {(
              [
              ['زمن استجابة قاعدة البيانات', health.databaseLatencyMs === null ? '—' : `${health.databaseLatencyMs} مللي ثانية`],
              ['حجم قاعدة البيانات', health.databaseSizeBytes === null ? 'غير متاح' : `${(health.databaseSizeBytes / 1024 / 1024).toFixed(1)} ميجابايت`],
              ['السجلات المالية', count(health.records)],
              ['إجمالي المعاملات', count(transactions.count)],
              ['إصدار قاعدة البيانات', <span dir="ltr" key="v">{health.schemaVersion ?? '—'}</span>],
              ['البريد الإلكتروني', health.emailConfigured ? 'مفعّل' : 'غير مفعّل (روابط إعادة التعيين لا تُرسل)'],
              ['المساعد الذكي', health.aiConfigured ? 'مفعّل' : 'غير مفعّل (لا يوجد مزود ذكاء اصطناعي)'],
              ['البيئة', health.environment === 'production' ? 'الإنتاج' : 'التطوير'],
              ] as [string, ReactNode][]
            ).map(([k, v]) => (
              <div key={k} className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-slate-500">{k}</dt>
                <dd className="text-end font-semibold text-slate-900 dark:text-white">{v}</dd>
              </div>
            ))}
          </dl>
        </Card>
        <Card>
          <CardHeader title="الخطط والاشتراكات" subtitle="جاهزة للخطط المدفوعة — لا يوجد نظام دفع بعد" icon={<Database className="size-4" />} />
          <div className="flex flex-col gap-4 p-5">
            <ul className="grid grid-cols-2 gap-2 text-sm">
              {(
                [
                  ['free', 'مجاني'],
                  ['trial', 'تجريبي'],
                  ['pro', 'Pro'],
                  ['premium', 'Premium'],
                ] as const
              ).map(([k, label]) => (
                <li key={k} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-800/50">
                  <span className="text-slate-500">{label}</span>
                  <span className="font-bold text-slate-900 dark:text-white">{count(users.plans[k])}</span>
                </li>
              ))}
            </ul>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="text-xs text-slate-500">الإيراد الشهري المتكرر (MRR)</dt>
                <dd className="mt-0.5 font-bold text-slate-900 dark:text-white">
                  <MoneyText value={subscriptions.mrr} />
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">الإيراد السنوي (ARR)</dt>
                <dd className="mt-0.5 font-bold text-slate-900 dark:text-white">
                  <MoneyText value={subscriptions.arr} />
                </dd>
              </div>
            </dl>
          </div>
        </Card>
        <Card>
          <CardHeader
            title="أحدث النشاط"
            icon={<Activity className="size-4" />}
            actions={
              <Link to="/admin/analytics" className="text-xs font-semibold text-brand-700 hover:underline dark:text-brand-400">
                عرض الكل
              </Link>
            }
          />
          <div className="p-5">
            {activity.isPending ? <ChartSkeleton /> : <ActivityList items={activity.data?.pages[0] ?? []} />}
          </div>
        </Card>
      </section>
    </div>
  );
}
