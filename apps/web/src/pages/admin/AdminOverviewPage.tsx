import type { AdminRange } from '@pfm/shared';
import { ArrowLeftRight, Banknote, Coins, Landmark, Receipt, RefreshCw, ScrollText, ShieldCheck, TrendingUp, TriangleAlert, UserCheck, UserPlus, UserX, Users, Wallet } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Badge, Card, CardHeader, MoneyText, SectionTitle } from '../../components/ui/Card';
import { ErrorState, SkeletonCards } from '../../components/ui/States';
import { AssetDonut, TimeBars } from '../../features/admin/charts';
import { AiUsageSection } from '../../features/admin/ai-usage';
import { useAdminOverview, useUserGrowth } from '../../features/admin/hooks';
import { AdminActionList, AdminStat, ChartSkeleton, PrivacyNotice, RangeTabs, WarningList, count } from '../../features/admin/ui';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatTimestamp } from '../../lib/format';
import { t } from '@pfm/shared';
import { appLocale } from '@pfm/shared';

const dayLabel = new Intl.DateTimeFormat(appLocale('ar-EG'), { day: 'numeric', month: 'short', timeZone: 'UTC' });
const monthLabel = new Intl.DateTimeFormat(appLocale('ar-EG'), { month: 'short', year: '2-digit', timeZone: 'UTC' });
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
        title={t('الحسابات الجديدة')}
        subtitle={q.data ? t('{0} حساب جديد في الفترة · {1}', [count(total), bucket === 'day' ? t('يومياً') : bucket === 'week' ? t('أسبوعياً') : t('شهرياً')]) : undefined}
        icon={<UserPlus className="size-4" />}
        actions={<RangeTabs value={range} onChange={setRange} options={['7d', '30d', '90d', '1y']} />}
      />
      <div className={cn('p-4 sm:p-5', q.isFetching && 'opacity-70 transition-opacity')}>
        {q.isPending ? (
          <ChartSkeleton />
        ) : q.isError ? (
          <ErrorState message={t('تعذر تحميل الحسابات الجديدة')} onRetry={() => q.refetch()} />
        ) : (
          <TimeBars
            ariaLabel={t('عدد الحسابات الجديدة في كل فترة')}
            points={q.data.points.map((p) => {
              const label = bucket === 'month' ? monthLabel.format(utc(p.start)) : dayLabel.format(utc(p.start));
              return {
                key: p.start,
                label,
                value: p.registrations,
                tooltip: (
                  <>
                    <p className="font-semibold">{bucket === 'week' ? t('أسبوع {0}', [label]) : label}</p>
                    <p className="mt-0.5">{t('حسابات جديدة: {0}', [count(p.registrations)])}</p>
                    <p className="text-slate-300">{t('إجمالي الحسابات: {0}', [count(p.totalAccounts)])}</p>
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
    return <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل لوحة الإدارة')} onRetry={() => q.refetch()} />;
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
        <p className="text-sm text-slate-500">{t('المجاميع المالية محسوبة في {0} · الحسابات والتنبيهات والإجراءات لحظية', [formatTimestamp(q.data.generatedAt)])}</p>
        <Button size="sm" variant="secondary" icon={<RefreshCw className="size-4" />} loading={q.isFetching} onClick={() => q.refetch()}>
          {t('تحديث')}
        </Button>
      </div>

      {/* ------------------------------------------------ attention */}
      <Card>
        <CardHeader
          title={t('يحتاج انتباهاً')}
          subtitle={t('من سجلات المهام وقاعدة البيانات والبريد ومزامنة الأسعار')}
          icon={<TriangleAlert className="size-4" />}
          actions={
            warnings.length ? (
              <Badge tone={critical ? 'danger' : 'warning'}>{count(warnings.length)}</Badge>
            ) : (
              <Badge tone="success">{t('لا شيء')}</Badge>
            )
          }
        />
        <WarningList warnings={warnings} />
      </Card>

      {/* ------------------------------------------------ accounts */}
      <section className="flex flex-col gap-3">
        <SectionTitle
          title={t('الحسابات')}
          actions={
            <Link to="/admin/users" className={linkClass}>
              {t('كل الحسابات')}
            </Link>
          }
        />
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-3">
          <AdminStat label={t('إجمالي الحسابات')} icon={Users} hint={t('منها {0} مدير', [count(users.admins)])} to="/admin/users">
            {count(users.total)}
          </AdminStat>
          <AdminStat
            label={t('الحسابات النشطة')}
            icon={UserCheck}
            accent="emerald"
            hint={t('غير موقوفة واستُخدمت خلال آخر {0} يوماً', [users.activeWindowDays])}
            to="/admin/users?activity=active"
          >
            {count(users.active)}
          </AdminStat>
          <AdminStat label={t('الحسابات الموقوفة')} icon={UserX} accent="rose" hint={t('لا تستطيع تسجيل الدخول')} to="/admin/users?status=suspended">
            {count(users.suspended)}
          </AdminStat>
        </div>
        <UserGrowthCard />
      </section>

      {/* ------------------------------------------------ assistant (counts only) */}
      <AiUsageSection />

      {/* ------------------------------------------------ users' money (aggregate) */}
      <section className="flex flex-col gap-3">
        <SectionTitle
          title={t('أموال المستخدمين المسجلة')}
          subtitle={t('مجموع ما سجله كل المستخدمين بنفس قواعد شاشاتهم. هي أموالهم وليست أصول المنصة ولا إيراداتها، وليست صافي ثروة: لا تشمل الأسهم ولا السلف ولا الديون.')}
        />
        {wealth === null ? (
          <PrivacyNotice privacy={financialPrivacy} />
        ) : (
          <div className="grid gap-3 lg:grid-cols-[1fr_1.1fr]">
            <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
              <AdminStat label={t('النقدية')} icon={Banknote} accent="emerald">
                <MoneyText value={wealth.cash} />
              </AdminStat>
              <AdminStat label={t('أرصدة البنوك')} icon={Landmark} accent="violet">
                <MoneyText value={wealth.bank} />
              </AdminStat>
              <AdminStat label={t('المحافظ الأخرى')} icon={Wallet} accent="sky" hint={t('محافظ إلكترونية وبطاقات وأخرى')}>
                <MoneyText value={wealth.wallets} />
              </AdminStat>
              <AdminStat
                label={t('الذهب (القيمة الحالية)')}
                icon={Coins}
                accent="amber"
                hint={t('{0} جم{1}', [wealth.goldGrams, wealth.goldUnvaluedCount ? t(' · {0} قطعة بلا سعر محسوبة بتكلفتها', [count(wealth.goldUnvaluedCount)]) : ''])}
              >
                <MoneyText value={wealth.gold} />
              </AdminStat>
              <AdminStat
                label={t('الفضة (القيمة الحالية)')}
                icon={Coins}
                accent="violet"
                hint={t('{0} جم{1}', [wealth.silverGrams, wealth.silverUnvaluedCount ? t(' · {0} قطعة بلا سعر محسوبة بتكلفتها', [count(wealth.silverUnvaluedCount)]) : ''])}
              >
                <MoneyText value={wealth.silver} />
              </AdminStat>
              <AdminStat label={t('الشهادات القائمة')} icon={ScrollText} accent="rose" hint={t('{0} شهادة · بأصل المبلغ', [count(wealth.certificatesCount)])}>
                <MoneyText value={wealth.certificates} />
              </AdminStat>
            </div>
            <Card>
              <CardHeader title={t('التوزيع')} subtitle={t('نسبة كل نوع من المجموع')} icon={<Coins className="size-4" />} />
              <div className="p-5">
                <AssetDonut
                  centerLabel={t('المجموع')}
                  centerValue={<MoneyText value={wealth.total} />}
                  slices={[
                    { key: 'cash', label: t('النقدية'), value: wealth.cash, color: 'var(--color-asset-cash)' },
                    { key: 'bank', label: t('البنوك'), value: wealth.bank, color: 'var(--color-asset-bank)' },
                    { key: 'wallets', label: t('المحافظ الأخرى'), value: wealth.wallets, color: 'var(--color-asset-wallets)' },
                    { key: 'gold', label: t('الذهب'), value: wealth.gold, color: 'var(--color-asset-gold)' },
                    { key: 'silver', label: t('الفضة'), value: wealth.silver, color: 'var(--color-asset-silver)' },
                    { key: 'certificates', label: t('الشهادات'), value: wealth.certificates, color: 'var(--color-asset-certificates)' },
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
          title={t('السجلات')}
          subtitle={t('ما سجله المستخدمون منذ البداية — عدد السجلات ومجموع مبالغها')}
          actions={
            <Link to="/admin/analytics" className={linkClass}>
              {t('النشاط الشهري واستخدام الميزات')}
            </Link>
          }
        />
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
          <AdminStat label={t('كل السجلات')} icon={ArrowLeftRight} hint={t('دخل ومصروفات وتحويلات')}>
            {count(transactions.count)}
          </AdminStat>
          <AdminStat label={t('الدخل')} icon={TrendingUp} accent="emerald" hint={t('{0} سجل', [count(transactions.incomeCount)])}>
            {money(transactions.incomeTotal)}
          </AdminStat>
          <AdminStat label={t('المصروفات')} icon={Receipt} accent="rose" hint={t('{0} سجل', [count(transactions.expenseCount)])}>
            {money(transactions.expenseTotal)}
          </AdminStat>
          <AdminStat label={t('التحويلات بين المحافظ')} icon={ArrowLeftRight} accent="sky" hint={t('{0} تحويل', [count(transactions.transferCount)])}>
            {money(transactions.transferTotal)}
          </AdminStat>
        </div>
      </section>

      {/* ------------------------------------------------ admin actions */}
      <Card>
        <CardHeader
          title={t('آخر الإجراءات الإدارية')}
          subtitle={t('إيقاف الحسابات وإعادة تفعيلها والإعلانات وتعديلات البورصة')}
          icon={<ShieldCheck className="size-4" />}
          actions={
            <Link to="/admin/security" className={linkClass}>
              {t('سجل الأمان')}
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
