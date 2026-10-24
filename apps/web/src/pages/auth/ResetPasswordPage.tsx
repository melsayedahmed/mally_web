import { resetPasswordSchema } from '@pfm/shared';
import { useQuery } from '@tanstack/react-query';
import { LinkIcon, LockKeyhole } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Button, buttonClass } from '../../components/ui/Button';
import { PasswordField } from '../../components/ui/Field';
import { Spinner } from '../../components/ui/States';
import { AuthLayout, FormAlert, PasswordRules, useAuthForm } from '../../features/auth/components';
import { ApiError, api } from '../../lib/api';
import { t } from '@pfm/shared';

/** The token arrives in the URL fragment (#token=…), which browsers never send to a server. */
function readToken(): string {
  return new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '';
}

export function ResetPasswordPage() {
  const navigate = useNavigate();
  const [token] = useState(readToken);
  const check = useQuery({
    queryKey: ['auth', 'reset-check', token],
    queryFn: () => api.post('/auth/reset-password/check', { token }),
    enabled: token.length > 0,
    retry: false,
    staleTime: Infinity,
  });
  const { form, set, errors, formError, pending, submit } = useAuthForm({ token, password: '', confirmPassword: '' });

  const onSubmit = submit(resetPasswordSchema, async (data) => {
    await api.post('/auth/reset-password', data);
    // Every session was signed out; sign in again with the new password.
    navigate('/login?reason=reset', { replace: true });
  });

  const invalid = !token || check.isError;
  if (invalid) {
    const expired = check.error instanceof ApiError && check.error.code === 'RESET_LINK_EXPIRED';
    const message = check.error instanceof ApiError ? check.error.message : t('رابط إعادة التعيين غير صالح أو ناقص. اطلب رابطاً جديداً.');
    return (
      <AuthLayout icon={LinkIcon} title={expired ? t('انتهت صلاحية الرابط') : t('رابط غير صالح')} subtitle={t('روابط إعادة التعيين صالحة لمدة ساعة ومرة واحدة فقط')}>
        <div className="flex flex-col gap-4">
          <FormAlert>{message}</FormAlert>
          <Link to="/forgot-password" className={buttonClass('primary', 'md', 'h-11')}>
            {t('طلب رابط جديد')}
          </Link>
          <Link to="/login" className="text-center text-sm font-semibold text-brand-700 hover:underline dark:text-brand-400">
            {t('العودة لتسجيل الدخول')}
          </Link>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout icon={LockKeyhole} title={t('تعيين كلمة مرور جديدة')} subtitle={t('اختر كلمة مرور قوية لم تستخدمها من قبل')}>
      {check.isPending ? (
        <Spinner label={t('جارٍ التحقق من الرابط…')} />
      ) : (
        <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
          {formError && <FormAlert>{formError}</FormAlert>}
          <PasswordField
            label={t('كلمة المرور الجديدة')}
            autoComplete="new-password"
            autoFocus
            required
            value={form.password}
            onChange={set('password')}
            error={errors.password}
          />
          <PasswordRules password={form.password} />
          <PasswordField
            label={t('تأكيد كلمة المرور')}
            autoComplete="new-password"
            required
            value={form.confirmPassword}
            onChange={set('confirmPassword')}
            error={errors.confirmPassword ?? errors.token}
          />
          <Button type="submit" loading={pending} className="mt-1 h-11">
            {t('حفظ كلمة المرور')}
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}
