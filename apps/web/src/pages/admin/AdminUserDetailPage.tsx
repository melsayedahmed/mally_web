import { Activity, ArrowRight, CandlestickChart, Coins, CreditCard, Repeat, ScrollText, ShieldCheck, UserRound, Wallet } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { useToast } from '../../components/ui/Toast';
import { useAuth } from '../../state/auth';
import { Card, CardHeader } from '../../components/ui/Card';
import { EmptyState, ErrorState, LoadingRegion, SkeletonCards, SkeletonUserRows } from '../../components/ui/States';
import { useAdminMutations, useAdminUser } from '../../features/admin/hooks';
import { SupportPanel } from '../../features/admin/support';
import { ActivityList, AdminStat, count } from '../../features/admin/ui';
import { ApiError } from '../../lib/api';
import { formatTimestamp } from '../../lib/format';
import { planLabel, roleBadge, statusBadge } from './AdminUsersPage';
import { t } from '@pfm/shared';

export function AdminUserDetailPage() {
  const id = Number(useParams().id);
  const q = useAdminUser(id);
  const me = useAuth().user;
  const { setStatus } = useAdminMutations();
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);

  const back = (
    <Link to="/admin/users" className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700 hover:underline dark:text-brand-400">
      <ArrowRight className="size-4" aria-hidden />
      {t('كل المستخدمين')}
    </Link>
  );

  if (q.isError) {
    if (q.error instanceof ApiError && q.error.status === 404) {
      return (
        <Card>
          <EmptyState icon={<UserRound />} title={t('المستخدم غير موجود')} action={back} />
        </Card>
      );
    }
    return <ErrorState message={t('تعذر تحميل بيانات المستخدم')} onRetry={() => q.refetch()} />;
  }
  if (q.isPending)
    return (
      <LoadingRegion className="flex flex-col gap-4">
        <SkeletonUserRows rows={1} className="rounded-2xl border border-slate-200/80 bg-white py-2 dark:border-slate-800 dark:bg-slate-900" />
        <SkeletonCards count={8} />
      </LoadingRegion>
    );

  const { user, finances, recentActivity } = q.data;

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
                {user.phone ?? t('بدون رقم موبايل')}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {roleBadge(user.role)}
            {statusBadge(user.status)}
            {/* The server refuses one's own account and other administrators too; the button is only hidden for clarity. */}
            {user.role !== 'admin' && user.id !== me?.id && (
              <Button size="sm" variant={user.status === 'active' ? 'secondary' : 'primary'} className={user.status === 'active' ? 'text-rose-700 dark:text-rose-300' : undefined} onClick={() => setConfirming(true)}>
                {user.status === 'active' ? t('إيقاف الحساب') : t('إعادة تفعيل الحساب')}
              </Button>
            )}
          </div>
        </div>
        <dl className="grid gap-x-6 border-t border-slate-100 px-5 py-4 text-sm sm:grid-cols-2 lg:grid-cols-3 dark:border-slate-800/80">
          {[
            [t('تاريخ التسجيل'), formatTimestamp(user.createdAt)],
            [t('آخر تسجيل دخول'), user.lastLoginAt ? formatTimestamp(user.lastLoginAt) : '—'],
            [t('آخر نشاط'), user.lastActiveAt ? formatTimestamp(user.lastActiveAt) : '—'],
            [t('آخر تغيير لكلمة المرور'), user.passwordChangedAt ? formatTimestamp(user.passwordChangedAt) : '—'],
            [t('الجلسات النشطة'), count(user.activeSessions)],
            [t('الخطة'), planLabel(user.plan)],
          ].map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-3 border-b border-slate-100 py-2 last:border-0 sm:border-0 dark:border-slate-800/80">
              <dt className="text-slate-500">{k}</dt>
              <dd className="font-semibold text-slate-900 dark:text-white">{v}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
        <AdminStat label={t('سجلات الدخل والمصروفات والتحويلات')} icon={Activity} hint={t('{0} دخل · {1} مصروف · {2} تحويل', [count(finances.incomeCount), count(finances.expenseCount), count(finances.transferCount)])}>
          {count(finances.transactions)}
        </AdminStat>
        <AdminStat label={t('المحافظ')} icon={Wallet} accent="violet">
          {count(finances.wallets)}
        </AdminStat>
        <AdminStat label={t('عمليات شراء الذهب والفضة')} icon={Coins} accent="amber">
          {count(finances.goldPurchases)}
        </AdminStat>
        <AdminStat label={t('الشهادات')} icon={ScrollText} accent="sky">
          {count(finances.certificates)}
        </AdminStat>
        <AdminStat label={t('الالتزامات')} icon={Activity} accent="amber" hint={t('جمعيات · سلف · ديون')}>
          {count(finances.associations)} · {count(finances.loans)} · {count(finances.debts)}
        </AdminStat>
        <AdminStat label={t('بطاقات الائتمان')} icon={CreditCard} accent="rose" hint={t('{0} خطة تقسيط', [count(finances.installmentPlans)])}>
          {count(finances.creditCards)}
        </AdminStat>
        <AdminStat label={t('محافظ البورصة')} icon={CandlestickChart} accent="emerald" hint={t('{0} سحابة ادخار', [count(finances.clouds)])}>
          {count(finances.investmentPortfolios)}
        </AdminStat>
        <AdminStat label={t('معاملات متكررة')} icon={Repeat} accent="sky">
          {count(finances.recurring)}
        </AdminStat>
      </div>

      <p className="flex items-center gap-2 text-xs text-slate-500">
        <ShieldCheck className="size-3.5" aria-hidden />
        {t('تظهر للإدارة أعداد السجلات فقط، دون أي مبالغ أو أرصدة — البيانات المالية لكل مستخدم خاصة به.')}
      </p>

      <Card>
        <CardHeader title={t('آخر نشاط')} subtitle={t('الإجراءات فقط — بدون مبالغ')} icon={<Activity className="size-4" />} />
        <div className="p-5">
          <ActivityList items={recentActivity} showUser={false} empty={t('لا يوجد نشاط مسجل لهذا المستخدم')} />
        </div>
      </Card>

      {/* The server refuses support tools on one's own account and on other administrators'; hidden here for clarity. */}
      {user.role !== 'admin' && user.id !== me?.id ? (
        <SupportPanel userId={user.id} />
      ) : (
        <p className="flex items-center gap-2 text-xs text-slate-500">
          <ShieldCheck className="size-3.5" aria-hidden />
          {t('أدوات الدعم الفني لا تعمل على حسابك أنت ولا على حسابات المسؤولين.')}
        </p>
      )}

      <ConfirmDialog
        open={confirming}
        tone={user.status === 'active' ? 'danger' : 'primary'}
        title={user.status === 'active' ? t('إيقاف هذا الحساب؟') : t('إعادة تفعيل هذا الحساب؟')}
        message={
          user.status === 'active'
            ? t('تنتهي كل جلساته فوراً ولا يستطيع تسجيل الدخول حتى تعيد تفعيله. لا تُحذف أي بيانات. يُسجَّل الإجراء في سجل الأمان.')
            : t('يستطيع صاحب الحساب تسجيل الدخول مرة أخرى. يُسجَّل الإجراء في سجل الأمان.')
        }
        confirmLabel={user.status === 'active' ? t('إيقاف الحساب') : t('إعادة التفعيل')}
        busy={setStatus.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() =>
          setStatus.mutateAsync({ id: user.id, status: user.status === 'active' ? 'suspended' : 'active' }).then(
            (d) => {
              setConfirming(false);
              toast.success(d.user.status === 'suspended' ? t('تم إيقاف الحساب وإنهاء جلساته') : t('تمت إعادة تفعيل الحساب'));
            },
            (err: unknown) => {
              setConfirming(false);
              toast.error(err instanceof ApiError ? err.message : t('تعذر تغيير حالة الحساب'));
            },
          )
        }
      />
    </div>
  );
}
