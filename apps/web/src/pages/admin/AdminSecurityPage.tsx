import type { SecurityEventItem } from '@pfm/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Badge, type BadgeTone, Card, CardHeader } from '../../components/ui/Card';
import { SelectField } from '../../components/ui/Field';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { api } from '../../lib/api';
import { formatTimestamp } from '../../lib/format';

export const KINDS: Record<string, { label: string; tone: BadgeTone }> = {
  login_succeeded: { label: 'تسجيل دخول', tone: 'success' },
  login_failed: { label: 'دخول فاشل', tone: 'warning' },
  logout: { label: 'تسجيل خروج', tone: 'neutral' },
  registered: { label: 'حساب جديد', tone: 'info' },
  password_changed: { label: 'تغيير كلمة المرور', tone: 'info' },
  password_reset_requested: { label: 'طلب استعادة كلمة المرور', tone: 'neutral' },
  password_reset_completed: { label: 'استعادة كلمة المرور', tone: 'info' },
  email_verification_sent: { label: 'إرسال رابط تأكيد البريد', tone: 'neutral' },
  email_verified: { label: 'تأكيد البريد', tone: 'success' },
  session_revoked: { label: 'إنهاء جلسة', tone: 'neutral' },
  other_sessions_revoked: { label: 'إنهاء الجلسات الأخرى', tone: 'neutral' },
  account_deleted: { label: 'حذف حساب', tone: 'danger' },
  account_delete_failed: { label: 'محاولة حذف حساب فاشلة', tone: 'warning' },
  rate_limited: { label: 'تجاوز حد المحاولات', tone: 'danger' },
  request_rejected: { label: 'طلب مرفوض', tone: 'danger' },
  admin_user_viewed: { label: 'مدير عرض حساباً', tone: 'brand' },
  admin_announcement: { label: 'إعلان من الإدارة', tone: 'brand' },
  admin_market_change: { label: 'تعديل بيانات البورصة', tone: 'brand' },
  admin_user_suspended: { label: 'إيقاف حساب', tone: 'danger' },
  admin_user_reactivated: { label: 'إعادة تفعيل حساب', tone: 'success' },
};

const PAGE = 50;

const DETAIL_LABELS: Record<string, string> = {
  device: 'الجهاز',
  location: 'المكان',
  revoked: 'جلسات منتهية',
  role: 'الدور',
  bucket: 'الحد',
  reason: 'السبب',
  method: 'الطلب',
  route: 'المسار',
  targetUserId: 'الحساب',
  kind: 'النوع',
  sessionId: 'رقم الجلسة',
  otherSessionsRevoked: 'إنهاء الجلسات الأخرى',
  sessionsRevoked: 'الجلسات المنتهية',
  sessionsEnded: 'الجلسات المنتهية',
};

/** Short, non-secret context (device, bucket, reason…). */
function detailText(d: Record<string, unknown>): string {
  return Object.entries(d)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${DETAIL_LABELS[k] ?? k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(' · ');
}

/** /admin/security — the security log (sign-ins, password and session changes, blocked requests). Pseudonymous by design. */
export function AdminSecurityPage() {
  const [kind, setKind] = useState('');
  const q = useInfiniteQuery({
    queryKey: ['admin', 'security-events', kind],
    queryFn: ({ pageParam }) => api.get<SecurityEventItem[]>('/admin/security-events', { limit: PAGE, before: pageParam, kind: kind || undefined }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => (last.length === PAGE ? last[last.length - 1]!.id : undefined),
    staleTime: 15_000,
  });
  const rows = q.data?.pages.flat() ?? [];

  return (
    <Card>
      <CardHeader
        title="سجل الأمان"
        subtitle="عمليات الدخول وتغييرات كلمة المرور والجلسات والطلبات المرفوضة. لا يُحفظ عنوان IP ولا كلمات مرور ولا روابط — العميل يظهر كرمز مجهّل فقط."
        icon={<ShieldCheck className="size-4" />}
      />
      <div className="border-b border-slate-100 px-5 py-4 dark:border-slate-800/80">
        <div className="max-w-xs">
          <SelectField label="نوع الحدث" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">كل الأحداث</option>
            {Object.entries(KINDS).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </SelectField>
        </div>
      </div>
      {q.isPending ? (
        <div className="flex flex-col gap-2 p-5">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : q.isError ? (
        <ErrorState message="تعذر تحميل سجل الأمان" onRetry={() => q.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState icon={<ShieldCheck />} title="لا توجد أحداث" description="لم يُسجَّل أي حدث من هذا النوع بعد." />
      ) : (
        <>
          <ul className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {rows.map((e) => {
              const k = KINDS[e.kind] ?? { label: e.kind, tone: 'neutral' as const };
              const detail = detailText(e.detail);
              return (
                <li key={e.id} className="flex flex-col gap-1 px-5 py-3 sm:flex-row sm:items-center sm:gap-4">
                  <div className="w-44 shrink-0">
                    <Badge tone={k.tone}>{k.label}</Badge>
                  </div>
                  <div className="min-w-0 flex-1 text-[13px]">
                    <p className="truncate font-semibold text-slate-800 dark:text-slate-100">
                      {e.userId ? (
                        e.userEmail ? (
                          <Link to={`/admin/users/${e.userId}`} className="hover:underline" dir="ltr">
                            {e.userEmail}
                          </Link>
                        ) : (
                          <span className="text-slate-500">حساب محذوف #{e.userId}</span>
                        )
                      ) : e.subjectHash ? (
                        <span className="text-slate-500">
                          بريد غير مسجّل <span dir="ltr" className="font-mono text-xs">{e.subjectHash}</span>
                        </span>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </p>
                    {detail && <p className="truncate text-xs text-slate-500">{detail}</p>}
                  </div>
                  <div className="shrink-0 text-xs text-slate-500 sm:text-end">
                    <p>{formatTimestamp(e.createdAt)}</p>
                    {e.clientHash && (
                      <p className="font-mono" dir="ltr" title="رمز مجهّل لعنوان العميل">
                        {e.clientHash}
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {q.hasNextPage && (
            <div className="border-t border-slate-100 px-5 py-4 dark:border-slate-800/80">
              <Button variant="secondary" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
                عرض المزيد
              </Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}
