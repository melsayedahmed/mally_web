import type { AdminRange } from '@pfm/shared';
import { ArrowLeftRight, Banknote, Coins, Landmark, Receipt, RefreshCw, ScrollText, ShieldCheck, TrendingUp, TriangleAlert, UserCheck, UserPlus, UserX, Users, Wallet } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Badge, Card, CardHeader, MoneyText, SectionTitle } from '../../components/ui/Card';
import { ErrorState, SkeletonCards } from '../../components/ui/States';
import { AssetDonut, TimeBars } from '../../features/admin/charts';
import { useAdminOverview, useUserGrowth } from '../../features/admin/hooks';
import { AdminActionList, AdminStat, ChartSkeleton, PrivacyNotice, RangeTabs, WarningList, count } from '../../features/admin/ui';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatTimestamp } from '../../lib/format';

const dayLabel = new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const monthLabel = new Intl.DateTimeFormat('ar-EG', { month: 'short', year: '2-digit', timeZone: 'UTC' });
const utc = (d: string) => new Date(`${d}T00:00:00Z`);
const linkClass = 'text-xs font-semibold text-brand-700 hover:underline dark:text-brand-400';

/** New accounts per day / week / month over a chosen period (from account creation dates). */
function UserGrowthCard() {
  const [range, setRange] = useState<AdminRange>('30d');
  const q = useUserGrowth(range);
  const bucket = q.data?.bucket ?? 'day';
  const total = q.data?.points.reduce((s, p) => s + p.registrations, 0) ?? 0;
  return (
    <Card>
      <CardHeader
        title="الحسابات الجديدة"
        subtitle={q.data ? `${count(total)} حساب جديد في الفترة · ${bucket === 'day' ? 'يومياً' : bucket === 'week' ? 'أسبوعياً' : 'شهرياً'}` : undefined}
        icon={<UserPlus className="size-4" />}
        actions={<RangeTabs value={range} onChange={setRange} options={['7d', '30d', '90d', '1y']} />}
      />
      <div className={cn('p-4 sm:p-5', q.isFetching && 'opacity-70 transition-opacity')}>
        {q.isPending ? (
          <ChartSkeleton />
        ) : q.isError ? (
          <ErrorState message="تعذر تحميل الحسابات الجديدة" onRetry={() => q.refetch()} />
        ) : (
          <TimeBars
            ariaLabel="عدد الحسابات الجديدة في كل فترة"
            points={q.data.points.map((p) => {
              const label = bucket === 'month' ? monthLabel.format(utc(p.start)) : dayLabel.format(utc(p.start));
              return {
                key: p.start,
                label,
                value: p.registrations,
                tooltip: (
                  <>
                    <p className="font-semibold">{bucket === 'week' ? `أسبوع ${label}` : label}</p>
                    <p className="mt-0.5">حسابات جديدة: {count(p.registrations)}</p>
                    <p className="text-slate-300">إجمالي الحسابات: {count(p.totalAccounts)}</p>
                  </>
                ),
              };
            })}
          />
        )}
      </div>
    </Card>
  );
}

/**
 * /admin — what needs attention first, then accounts, the users' recorded
 * money (aggregates only, withheld below the privacy threshold), record counts
 * and the latest administrator actions. Details live on the other admin pages.
 */
export function AdminOverviewPage() {
  const q = useAdminOverview();

  if (q.isError) {
    return <ErrorState message={q.error instanceof ApiError ? q.error.message : 'تعذر تحميل لوحة الإدارة'} onRetry={() => q.refetch()} />;
  }
  if (q.isPending) {
    return (
      <div className="flex flex-col gap-6">
        <SkeletonCards count={1} cardClassName="h-24" className="sm:grid-cols-1 lg:grid-cols-1" />
        <SkeletonCards count={3} className="lg:grid-cols-3" />
        <SkeletonCards count={4} cardClassName="h-40" />
      </div>
    );
  }
  const { users, wealth, transactions, financialPrivacy, warnings, adminActions } = q.data;
  /** A money total, or a dash while platform totals are withheld for privacy. */
  const money = (v: string | null) => (v === null ? <span className="text-slate-400">—</span> : <MoneyText value={v} />);
  const critical = warnings.filter((w) => w.severity === 'critical').length;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-500">المجاميع المالية محسوبة في {formatTimestamp(q.data.generatedAt)} · الحسابات والتنبيهات والإجراءات لحظية</p>
        <Button size="sm" variant="secondary" icon={<RefreshCw className="size-4" />} loading={q.isFetching} onClick={() => q.refetch()}>
          تحديث
        </Button>
      </div>

      {/* ------------------------------------------------ attention */}
      <Card>
        <CardHeader
          title="يحتاج انتباهاً"
          subtitle="من سجلات المهام وقاعدة البيانات والبريد ومزامنة الأسعار"
          icon={<TriangleAlert className="size-4" />}
          actions={
            warnings.length ? (
              <Badge tone={critical ? 'danger' : 'warning'}>{count(warnings.length)}</Badge>
            ) : (
              <Badge tone="success">لا شيء</Badge>
            )
          }
        />
        <WarningList warnings={warnings} />
      </Card>

      {/* ------------------------------------------------ accounts */}
      <section className="flex flex-col gap-3">
        <SectionTitle
          title="الحسابات"
          actions={
            <Link to="/admin/users" className={linkClass}>
              كل الحسابات
            </Link>
          }
        />
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-3">
          <AdminStat label="إجمالي الحسابات" icon={Users} hint={`منها ${count(users.admins)} مدير`} to="/admin/users">
            {count(users.total)}
          </AdminStat>
          <AdminStat
            label="الحسابات النشطة"
            icon={UserCheck}
            accent="emerald"
            hint={`غير موقوفة واستُخدمت خلال آخر ${users.activeWindowDays} يوماً`}
            to="/admin/users?activity=active"
          >
            {count(users.active)}
          </AdminStat>
          <AdminStat label="الحسابات الموقوفة" icon={UserX} accent="rose" hint="لا تستطيع تسجيل الدخول" to="/admin/users?status=suspended">
            {count(users.suspended)}
          </AdminStat>
        </div>
        <UserGrowthCard />
      </section>

      {/* ------------------------------------------------ users' money (aggregate) */}
      <section className="flex flex-col gap-3">
        <SectionTitle
          title="أموال المستخدمين المسجلة"
          subtitle="مجموع ما سجله كل المستخدمين بنفس قواعد شاشاتهم. هي أموالهم وليست أصول المنصة ولا إيراداتها، وليست صافي ثروة: لا تشمل الأسهم ولا السلف ولا الديون."
        />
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
              <AdminStat label="المحافظ الأخرى" icon={Wallet} accent="sky" hint="محافظ إلكترونية وبطاقات وأخرى">
                <MoneyText value={wealth.wallets} />
              </AdminStat>
              <AdminStat
                label="الذهب (القيمة الحالية)"
                icon={Coins}
                accent="amber"
                hint={`${wealth.goldGrams} جم${wealth.goldUnvaluedCount ? ` · ${count(wealth.goldUnvaluedCount)} قطعة بلا سعر محسوبة بتكلفتها` : ''}`}
              >
                <MoneyText value={wealth.gold} />
              </AdminStat>
              <AdminStat label="الشهادات القائمة" icon={ScrollText} accent="rose" hint={`${count(wealth.certificatesCount)} شهادة · بأصل المبلغ`}>
                <MoneyText value={wealth.certificates} />
              </AdminStat>
            </div>
            <Card>
              <CardHeader title="التوزيع" subtitle="نسبة كل نوع من المجموع" icon={<Coins className="size-4" />} />
              <div className="p-5">
                <AssetDonut
                  centerLabel="المجموع"
                  centerValue={<MoneyText value={wealth.total} />}
                  slices={[
                    { key: 'cash', label: 'النقدية', value: wealth.cash, color: 'var(--color-asset-cash)' },
                    { key: 'bank', label: 'البنوك', value: wealth.bank, color: 'var(--color-asset-bank)' },
                    { key: 'wallets', label: 'المحافظ الأخرى', value: wealth.wallets, color: 'var(--color-asset-wallets)' },
                    { key: 'gold', label: 'الذهب', value: wealth.gold, color: 'var(--color-asset-gold)' },
                    { key: 'certificates', label: 'الشهادات', value: wealth.certificates, color: 'var(--color-asset-certificates)' },
                  ]}
                />
              </div>
            </Card>
          </div>
        )}
      </section>

      {/* ------------------------------------------------ records */}
      <section className="flex flex-col gap-3">
        <SectionTitle
          title="السجلات"
          subtitle="ما سجله المستخدمون منذ البداية — عدد السجلات ومجموع مبالغها"
          actions={
            <Link to="/admin/analytics" className={linkClass}>
              النشاط الشهري واستخدام الميزات
            </Link>
          }
        />
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
          <AdminStat label="كل السجلات" icon={ArrowLeftRight} hint="دخل ومصروفات وتحويلات">
            {count(transactions.count)}
          </AdminStat>
          <AdminStat label="الدخل" icon={TrendingUp} accent="emerald" hint={`${count(transactions.incomeCount)} سجل`}>
            {money(transactions.incomeTotal)}
          </AdminStat>
          <AdminStat label="المصروفات" icon={Receipt} accent="rose" hint={`${count(transactions.expenseCount)} سجل`}>
            {money(transactions.expenseTotal)}
          </AdminStat>
          <AdminStat label="التحويلات بين المحافظ" icon={ArrowLeftRight} accent="sky" hint={`${count(transactions.transferCount)} تحويل`}>
            {money(transactions.transferTotal)}
          </AdminStat>
        </div>
      </section>

      {/* ------------------------------------------------ admin actions */}
      <Card>
        <CardHeader
          title="آخر الإجراءات الإدارية"
          subtitle="إيقاف الحسابات وإعادة تفعيلها والإعلانات وتعديلات البورصة"
          icon={<ShieldCheck className="size-4" />}
          actions={
            <Link to="/admin/security" className={linkClass}>
              سجل الأمان
            </Link>
          }
        />
        <div className="px-5 pb-3">
          <AdminActionList items={adminActions} />
        </div>
      </Card>
    </div>
  );
}
