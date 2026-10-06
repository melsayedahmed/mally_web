import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MailCheck, MailX } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { buttonClass } from '../../components/ui/Button';
import { Spinner } from '../../components/ui/States';
import { AuthLayout, FormAlert } from '../../features/auth/components';
import { ApiError, api } from '../../lib/api';
import { SESSION_KEY, useAuth } from '../../state/auth';

/** The token arrives in the URL fragment (#token=…), which browsers never send to a server. */
function readToken(): string {
  return new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '';
}

/** Opened from the verification email; works signed in or out (the link itself proves the address). */
export function VerifyEmailPage() {
  const [token] = useState(readToken);
  const { user } = useAuth();
  const qc = useQueryClient();
  const verify = useQuery({
    queryKey: ['auth', 'verify-email', token],
    queryFn: async () => {
      const res = await api.post<{ verified: true }>('/auth/verify-email', { token });
      // Refresh the cached profile so the account page shows the new status.
      void qc.invalidateQueries({ queryKey: SESSION_KEY });
      return res;
    },
    enabled: token.length > 0,
    retry: false,
    staleTime: Infinity,
  });
  const next = user ? '/settings/account' : '/login';
  const nextLabel = user ? 'العودة إلى الحساب' : 'تسجيل الدخول';

  if (token && verify.isPending) {
    return (
      <AuthLayout icon={MailCheck} title="تأكيد البريد الإلكتروني" subtitle="لحظات…">
        <Spinner label="جارٍ التحقق من الرابط…" />
      </AuthLayout>
    );
  }
  if (!token || verify.isError) {
    const expired = verify.error instanceof ApiError && verify.error.code === 'RESET_LINK_EXPIRED';
    const message = verify.error instanceof ApiError ? verify.error.message : 'رابط التأكيد غير صالح أو ناقص.';
    return (
      <AuthLayout icon={MailX} title={expired ? 'انتهت صلاحية الرابط' : 'رابط غير صالح'} subtitle="اطلب رابطاً جديداً من صفحة الحساب في الإعدادات">
        <div className="flex flex-col gap-4">
          <FormAlert>{message}</FormAlert>
          <Link to={next} className={buttonClass('primary', 'md', 'h-11')}>
            {nextLabel}
          </Link>
        </div>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout icon={MailCheck} title="تم تأكيد بريدك الإلكتروني" subtitle="شكراً، بريدك مؤكَّد الآن">
      <div className="flex flex-col gap-4">
        <FormAlert tone="success">أصبح بريدك الإلكتروني مؤكَّداً، وستصلك عليه رسائل الأمان واستعادة كلمة المرور.</FormAlert>
        <Link to={next} className={buttonClass('primary', 'md', 'h-11')}>
          {nextLabel}
        </Link>
      </div>
    </AuthLayout>
  );
}
