import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MailCheck, MailX } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { buttonClass } from '../../components/ui/Button';
import { Spinner } from '../../components/ui/States';
import { AuthLayout, FormAlert } from '../../features/auth/components';
import { ApiError, api } from '../../lib/api';
import { SESSION_KEY, useAuth } from '../../state/auth';
import { t } from '@pfm/shared';

/** The token arrives in the URL fragment (#token=…), which browsers never send to a server. */
function readToken(hash: string): string {
  return new URLSearchParams(hash.slice(1)).get('token') ?? '';
}

/** Opened from the verification email; works signed in or out (the link itself proves the address). */
export function VerifyEmailPage() {
  // Follows the address: opening another link while this page is open checks that link.
  const token = readToken(useLocation().hash);
  const { user } = useAuth();
  const qc = useQueryClient();
  const verify = useQuery({
    queryKey: ['auth', 'verify-email', token],
    queryFn: async () => {
      const res = await api.post<{ verified: true; alreadyVerified?: true }>('/auth/verify-email', { token });
      // Refresh the cached profile so the account page shows the new status.
      void qc.invalidateQueries({ queryKey: SESSION_KEY });
      return res;
    },
    enabled: token.length > 0,
    retry: false,
    staleTime: Infinity,
  });
  const next = user ? '/settings/account' : '/login';
  const nextLabel = user ? t('العودة إلى الحساب') : t('تسجيل الدخول');

  if (token && verify.isPending) {
    return (
      <AuthLayout icon={MailCheck} title={t('تأكيد البريد الإلكتروني')} subtitle={t('لحظات…')}>
        <Spinner label={t('جارٍ التحقق من الرابط…')} />
      </AuthLayout>
    );
  }
  if (!token || verify.isError) {
    const expired = verify.error instanceof ApiError && verify.error.code === 'RESET_LINK_EXPIRED';
    const message = verify.error instanceof ApiError ? verify.error.message : t('رابط التأكيد غير صالح أو ناقص.');
    return (
      <AuthLayout icon={MailX} title={expired ? t('انتهت صلاحية الرابط') : t('رابط غير صالح')} subtitle={t('اطلب رابطاً جديداً من صفحة الحساب في الإعدادات')}>
        <div className="flex flex-col gap-4">
          <FormAlert>{message}</FormAlert>
          <Link to={next} className={buttonClass('primary', 'md', 'h-11')}>
            {nextLabel}
          </Link>
        </div>
      </AuthLayout>
    );
  }
  const already = verify.data?.alreadyVerified === true;
  return (
    <AuthLayout icon={MailCheck} title={already ? t('بريدك مؤكَّد بالفعل') : t('تم تأكيد بريدك الإلكتروني')} subtitle={already ? t('استُخدم هذا الرابط من قبل، ولا حاجة لفعل شيء') : t('شكراً، بريدك مؤكَّد الآن')}>
      <div className="flex flex-col gap-4">
        <FormAlert tone="success">{t('أصبح بريدك الإلكتروني مؤكَّداً، وستصلك عليه رسائل الأمان واستعادة كلمة المرور.')}</FormAlert>
        <Link to={next} className={buttonClass('primary', 'md', 'h-11')}>
          {nextLabel}
        </Link>
      </div>
    </AuthLayout>
  );
}
