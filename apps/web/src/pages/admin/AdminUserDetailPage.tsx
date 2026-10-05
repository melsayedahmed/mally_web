import { Activity, ArrowRight, Coins, Landmark, Receipt, ScrollText, TrendingUp, UserRound, Wallet } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { EmptyState, ErrorState, SkeletonCards } from '../../components/ui/States';
import { useAdminUser } from '../../features/admin/hooks';
import { ActivityList, AdminStat, count } from '../../features/admin/ui';
import { ApiError } from '../../lib/api';
import { formatTimestamp } from '../../lib/format';
import { planLabel, roleBadge, statusBadge } from './AdminUsersPage';

export function AdminUserDetailPage() {
  const id = Number(useParams().id);
  const q = useAdminUser(id);

  const back = (
    <Link to="/admin/users" className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700 hover:underline dark:text-brand-400">
      <ArrowRight className="size-4" aria-hidden />
      كل المستخدمين
    </Link>
  );

  if (q.isError) {
    if (q.error instanceof ApiError && q.error.status === 404) {
      return (
        <Card>
          <EmptyState icon={<UserRound />} title="المستخدم غير موجود" action={back} />
        </Card>
      );
    }
    return <ErrorState message="تعذر تحميل بيانات المستخدم" onRetry={() => q.refetch()} />;
  }
  if (q.isPending) return <SkeletonCards count={8} />;

  const { user, finances, recentActivity } = q.data;
  const w = finances.wealth;

  return (
    <div className="flex flex-col gap-6">
      {back}
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-4 p-5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-brand-500/10 text-brand-600 dark:text-brand-400">
              <UserRound className="size-6" aria-hidden />
            </span>
            <div className="min-w-0">
              <p dir="ltr" className="truncate text-end text-lg font-extrabold text-slate-900 dark:text-white">
                {user.email}
              </p>
              <p dir="ltr" className="text-end text-sm text-slate-500">
                {user.phone ?? 'بدون رقم موبايل'}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {roleBadge(user.role)}
            {statusBadge(user.status)}
          </div>
        </div>
        <dl className="grid gap-x-6 border-t border-slate-100 px-5 py-4 text-sm sm:grid-cols-2 lg:grid-cols-3 dark:border-slate-800/80">
          {[
            ['تاريخ التسجيل', formatTimestamp(user.createdAt)],
            ['آخر تسجيل دخول', user.lastLoginAt ? formatTimestamp(user.lastLoginAt) : '—'],
            ['آخر نشاط', user.lastActiveAt ? formatTimestamp(user.lastActiveAt) : '—'],
            ['آخر تغيير لكلمة المرور', user.passwordChangedAt ? formatTimestamp(user.passwordChangedAt) : '—'],
            ['الجلسات النشطة', count(user.activeSessions)],
            ['الخطة', planLabel(user.plan)],
          ].map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-3 border-b border-slate-100 py-2 last:border-0 sm:border-0 dark:border-slate-800/80">
              <dt className="text-slate-500">{k}</dt>
              <dd className="font-semibold text-slate-900 dark:text-white">{v}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
        <AdminStat label="عدد المعاملات" icon={Activity} hint={`${count(finances.incomeCount)} دخل · ${count(finances.expenseCount)} مصروف · ${count(finances.transferCount)} تحويل`}>
          {count(finances.transactions)}
        </AdminStat>
        <AdminStat label="إجمالي الدخل" icon={TrendingUp} accent="emerald">
          <MoneyText value={finances.incomeTotal} />
        </AdminStat>
        <AdminStat label="إجمالي المصروفات" icon={Receipt} accent="rose">
          <MoneyText value={finances.expenseTotal} />
        </AdminStat>
        <AdminStat label="إجمالي الثروة المتتبَّعة" icon={Wallet} accent="brand">
          <MoneyText value={w.total} />
        </AdminStat>
        <AdminStat label="أرصدة المحافظ" icon={Landmark} accent="violet" hint="نقدية + بنوك + محافظ إلكترونية">
          <MoneyText value={w.liquid} />
        </AdminStat>
        <AdminStat label="الذهب" icon={Coins} accent="amber" hint={`${w.goldGrams} جم · ${count(finances.goldPurchases)} عملية شراء`}>
          <MoneyText value={w.gold} />
        </AdminStat>
        <AdminStat label="الشهادات" icon={ScrollText} accent="sky" hint={`${count(w.certificatesCount)} شهادة قائمة`}>
          <MoneyText value={w.certificates} />
        </AdminStat>
        <AdminStat label="الالتزامات" icon={Activity} accent="amber" hint="جمعيات · سلف · ديون">
          {count(finances.associations)} · {count(finances.loans)} · {count(finances.debts)}
        </AdminStat>
      </div>

      <Card>
        <CardHeader title="آخر نشاط" subtitle="الإجراءات فقط — بدون مبالغ" icon={<Activity className="size-4" />} />
        <div className="p-5">
          <ActivityList items={recentActivity} showUser={false} empty="لا يوجد نشاط مسجل لهذا المستخدم" />
        </div>
      </Card>
    </div>
  );
}
