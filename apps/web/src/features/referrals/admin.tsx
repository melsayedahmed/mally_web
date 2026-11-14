/**
 * Administrators: referral numbers, the referrers (with rewards reached but
 * not granted, which «منح المستحق» grants — idempotent and logged) and the
 * latest referrals (referred emails shortened).
 */
import { t } from '@pfm/shared';
import { Card, CardHeader } from '../../components/ui/Card';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { formatTimestamp } from '../../lib/format';
import { useAdminReferrals, useLadderBackfill, useReprocessReferrals } from './hooks';
import { StackedTable } from '../../components/ui/StackedTable';

export function AdminReferrals() {
  const q = useAdminReferrals();
  const reprocess = useReprocessReferrals();
  const toast = useToast();
  if (q.isError) return <ErrorState message={t('تعذر التحميل')} onRetry={() => q.refetch()} />;
  if (q.isPending) return <Skeleton className="h-72" />;
  const { totals, referrers, recent } = q.data;
  const cards: [string, number][] = [
    [t('إحالات'), totals.referrals],
    [t('تسجيلات ناجحة'), totals.registrations],
    [t('بانتظار تأكيد البريد'), totals.awaitingEmail],
    [t('اشتراكات Pro مدفوعة'), totals.paid],
    [t('مكافآت التسجيلات'), totals.rewardsRegistrations],
    [t('مكافآت الاشتراكات'), totals.rewardsPaid],
    [t('شهور Pro ممنوحة'), totals.monthsGranted],
  ];
  const grant = (userId: number) =>
    reprocess.mutateAsync(userId).then(
      (r) => toast.success(r.granted ? t('مُنحت {0} مكافأة', [r.granted]) : t('لا توجد مكافآت مستحقة')),
      (e) => toast.error(e instanceof ApiError ? e.message : t('تعذر تنفيذ العملية')),
    );
  return (
    <div className="flex flex-col gap-4" data-admin-referrals>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
        {cards.map(([label, value]) => (
          <Card key={label} className="p-4">
            <p className="text-xs text-slate-500">{label}</p>
            <p className="num mt-1 text-lg font-bold text-slate-900 dark:text-white">{value}</p>
          </Card>
        ))}
      </div>
      <Card>
        <CardHeader title={t('المُحيلون')} subtitle={t('«مستحقة» = مكافآت وصل لها الحساب ولم تُمنح بعد (يجب أن تكون صفراً).')} />
        {referrers.length === 0 ? (
          <EmptyState compact title={t('لا توجد إحالات بعد')} />
        ) : (
          <StackedTable className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs text-slate-500">
                <tr className="border-b border-slate-100 dark:border-slate-800">
                  {[t('الحساب'), t('ناجحة'), t('بانتظار التأكيد'), t('مدفوعة'), t('مكافآت'), t('مستحقة'), t('آخر إحالة'), ''].map((h, i) => (
                    <th key={i} className="px-4 py-2 text-start font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {referrers.map((r) => (
                  <tr key={r.userId}>
                    <td className="px-4 py-2" dir="ltr">
                      {r.email}
                    </td>
                    <td className="num px-4 py-2">{r.registrations}</td>
                    <td className="num px-4 py-2">{r.awaitingEmail}</td>
                    <td className="num px-4 py-2" title={t('مؤهلة / كل المدفوعة')}>
                      {r.paidEligible === r.paid ? r.paid : `${r.paidEligible} / ${r.paid}`}
                    </td>
                    <td className="num px-4 py-2">{r.rewardsRegistrations + r.rewardsPaid}</td>
                    <td className={`num px-4 py-2 ${r.pending > 0 ? 'font-bold text-amber-600' : ''}`}>{r.pending}</td>
                    <td className="px-4 py-2 text-xs text-slate-500">{formatTimestamp(r.lastReferralAt)}</td>
                    <td className="px-4 py-2">
                      {r.pending > 0 && (
                        <button type="button" disabled={reprocess.isPending} onClick={() => grant(r.userId)} className="rounded-lg border border-slate-200 px-2 py-1 text-xs font-semibold hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">
                          {t('منح المستحق')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </StackedTable>
        )}
      </Card>
      <LadderBackfill />
      <Card>
        <CardHeader title={t('أحدث الإحالات')} subtitle={t('بريد الحساب المُحال مختصر لحماية خصوصيته')} />
        {recent.length === 0 ? (
          <EmptyState compact title={t('لا توجد إحالات بعد')} />
        ) : (
          <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
            {recent.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2">
                <span dir="ltr">{x.referrer}</span>
                <span className="text-slate-400">←</span>
                <span dir="ltr" className="text-slate-600 dark:text-slate-300">
                  {x.referred ?? t('حساب محذوف')}
                </span>
                <span className="ms-auto text-xs text-slate-500">
                  {formatTimestamp(x.createdAt)}
                  {' · '}
                  {x.paidAt ? t('اشترك في Pro') : x.qualifiedAt ? t('تسجيل ناجح') : t('بانتظار تأكيد البريد')}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

/** Dry run of the paid ladder (read only): what «منح المستحق» would grant per account, and paid referrals to review. */
function LadderBackfill() {
  const q = useLadderBackfill();
  if (!q.data) return null;
  const rows = q.data.rows.filter((r) => r.rungsReached > r.rungsRecorded || r.unlinked > 0);
  const { totals } = q.data;
  return (
    <Card data-ladder-backfill>
      <CardHeader
        title={t('معاينة مكافآت الاشتراكات المدفوعة')}
        subtitle={t('معاينة فقط — لا يُمنح شيء هنا. المكافآت السابقة تُحتسب من المستحق ولا تُلغى. {0} حساب · {1} شهر مستحق · {2} للمراجعة', [totals.accounts, totals.monthsToGrant, totals.flagged])}
      />
      {rows.length === 0 ? (
        <EmptyState compact title={t('لا توجد مكافآت مستحقة أو حالات للمراجعة')} />
      ) : (
        <StackedTable className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-xs text-slate-500">
              <tr className="border-b border-slate-100 dark:border-slate-800">
                {[t('الحساب'), t('مؤهلة'), t('اشتراك ملغى'), t('للمراجعة'), t('شهور سابقة'), t('مراحل'), t('شهور مستحقة')].map((h) => (
                  <th key={h} className="px-4 py-2 text-start font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {rows.map((r) => (
                <tr key={r.userId}>
                  <td className="px-4 py-2" dir="ltr">
                    {r.email}
                  </td>
                  <td className="num px-4 py-2">{r.eligible}</td>
                  <td className="num px-4 py-2">{r.revoked}</td>
                  <td className={`num px-4 py-2 ${r.unlinked > 0 ? 'font-bold text-amber-600' : ''}`}>{r.unlinked}</td>
                  <td className="num px-4 py-2">{r.paidMonths}</td>
                  <td className="num px-4 py-2" dir="ltr">
                    {r.rungsRecorded} → {r.rungsReached}
                  </td>
                  <td className="num px-4 py-2 font-semibold">{r.monthsToGrant}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </StackedTable>
      )}
    </Card>
  );
}
