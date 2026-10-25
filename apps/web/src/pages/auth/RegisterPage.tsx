import { type SessionState, registerSchema } from '@pfm/shared';
import { pageLanguage } from '../../lib/locale';
import { Gift, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { APP_HOME } from '../../components/layout/navigation';
import { Button } from '../../components/ui/Button';
import { PasswordField, TextField } from '../../components/ui/Field';
import { AuthLayout, FormAlert, PasswordRules, useAuthForm } from '../../features/auth/components';
import { api } from '../../lib/api';
import { useAuth } from '../../state/auth';
import { captureReferral, clearReferral, pendingReferral } from '../../features/referrals/capture';
import { t } from '@pfm/shared';

export function RegisterPage() {
  const { signedIn } = useAuth();
  const navigate = useNavigate();
  const { form, set, errors, formError, pending, submit } = useAuthForm({ email: '', phone: '', password: '', confirmPassword: '' });
  // A friend's invitation (?ref= here, or kept from an earlier page): sent with the sign-up; the server decides.
  const [referralCode] = useState(() => captureReferral(globalThis.location?.search ?? '') ?? pendingReferral());

  const onSubmit = submit(registerSchema, async (data) => {
    signedIn(await api.post<SessionState>('/auth/register', { ...data, language: pageLanguage(), ...(referralCode ? { referralCode } : {}) }));
    clearReferral();
    navigate(APP_HOME, { replace: true });
  });

  return (
    <AuthLayout
      icon={UserPlus}
      title={t('إنشاء حساب جديد')}
      subtitle={t('مساحتك المالية الخاصة — بياناتك معزولة عن أي حساب آخر')}
      footer={
        <>
          {t('لديك حساب بالفعل؟{0}', [' '])}
          <Link to="/login" className="font-semibold text-brand-700 hover:underline dark:text-brand-400">
            {t('تسجيل الدخول')}
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        {formError && <FormAlert>{formError}</FormAlert>}
        {referralCode && (
          <p className="flex items-center gap-2 rounded-xl bg-brand-50 px-3 py-2 text-sm text-brand-800 dark:bg-brand-500/10 dark:text-brand-300" data-referral-invite>
            <Gift className="size-4 shrink-0" aria-hidden />
            {t('سجّلت بدعوة من صديق — أكّد بريدك بعد التسجيل لتُحتسب الدعوة.')}
          </p>
        )}
        <TextField
          label={t('البريد الإلكتروني')}
          type="email"
          inputMode="email"
          autoComplete="email"
          dir="ltr"
          autoFocus
          required
          value={form.email}
          onChange={set('email')}
          error={errors.email}
          className="text-left"
        />
        <TextField
          label={t('رقم الموبايل')}
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          dir="ltr"
          placeholder="01012345678"
          required
          value={form.phone}
          onChange={set('phone')}
          error={errors.phone}
          className="text-left"
        />
        <PasswordField label={t('كلمة المرور')} autoComplete="new-password" required value={form.password} onChange={set('password')} error={errors.password} />
        <PasswordRules password={form.password} />
        <PasswordField
          label={t('تأكيد كلمة المرور')}
          autoComplete="new-password"
          required
          value={form.confirmPassword}
          onChange={set('confirmPassword')}
          error={errors.confirmPassword}
        />
        <Button type="submit" loading={pending} className="mt-1 h-11">
          {t('إنشاء الحساب')}
        </Button>
        <p className="text-center text-xs leading-5 text-slate-500">
          {t('بإنشاء حسابك تقرّ بأنك اطّلعت على')}{' '}
          <Link to="/privacy" className="font-semibold text-brand-700 hover:underline dark:text-brand-300">
            {t('سياسة الخصوصية')}
          </Link>
          {t('، التي تشرح ما نجمعه وكيف نحميه.')}
        </p>
      </form>
    </AuthLayout>
  );
}
