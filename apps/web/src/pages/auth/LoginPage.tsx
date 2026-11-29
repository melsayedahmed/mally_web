import { type SessionState, loginSchema, mfaVerifySchema } from '@pfm/shared';
import { LogIn, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { Button } from '../../components/ui/Button';
import { PasswordField, TextField } from '../../components/ui/Field';
import { AuthLayout, FormAlert, useAuthForm } from '../../features/auth/components';
import { ApiError, api } from '../../lib/api';
import { safeNext, useAuth } from '../../state/auth';
import { t } from '@pfm/shared';

export function LoginPage() {
  const { signedIn } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { form, set, errors, formError, pending, submit } = useAuthForm({ email: '', password: '' });
  const reason = new URLSearchParams(location.search).get('reason');
  // Two-factor sign-in: the password was right; the session comes once the code is given (security audit 2026-11-29).
  const [challenge, setChallenge] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);

  const done = (session: SessionState) => {
    signedIn(session);
    navigate(safeNext(location.search), { replace: true });
  };

  const onSubmit = submit(loginSchema, async (data) => {
    const session = await api.post<SessionState>('/auth/login', data);
    setExpired(false);
    if (session.mfaChallenge) setChallenge(session.mfaChallenge);
    else done(session);
  });

  if (challenge) {
    return (
      <MfaStep
        challenge={challenge}
        onSignedIn={done}
        onExpired={() => {
          setChallenge(null);
          setExpired(true);
        }}
      />
    );
  }

  return (
    <AuthLayout
      icon={LogIn}
      title={t('تسجيل الدخول')}
      subtitle={t('أهلاً بعودتك، سجّل الدخول لمتابعة أموالك')}
      footer={
        <>
          {t('ليس لديك حساب؟{0}', [' '])}
          <Link to="/register" className="font-semibold text-brand-700 hover:underline dark:text-brand-400">
            {t('إنشاء حساب جديد')}
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        {reason === 'reset' && <FormAlert tone="success">{t('تم تغيير كلمة المرور. سجّل الدخول بكلمة المرور الجديدة.')}</FormAlert>}
        {reason === 'deleted' && <FormAlert tone="success">{t('تم حذف حسابك وكل بياناته نهائياً.')}</FormAlert>}
        {expired && <FormAlert>{t('انتهت خطوة التحقق، سجّل الدخول مرة أخرى.')}</FormAlert>}
        {formError && <FormAlert>{formError}</FormAlert>}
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
        <div className="flex flex-col gap-1.5">
          <PasswordField label={t('كلمة المرور')} autoComplete="current-password" required value={form.password} onChange={set('password')} error={errors.password} />
          <Link to="/forgot-password" className="self-start text-xs font-semibold text-brand-700 hover:underline dark:text-brand-400">
            {t('نسيت كلمة المرور؟')}
          </Link>
        </div>
        <Button type="submit" loading={pending} className="mt-1 h-11">
          {t('دخول')}
        </Button>
      </form>
    </AuthLayout>
  );
}

/** The sign-in's second step: the authenticator app's code, or one of the recovery codes. */
function MfaStep({ challenge, onSignedIn, onExpired }: { challenge: string; onSignedIn: (s: SessionState) => void; onExpired: () => void }) {
  const [recovery, setRecovery] = useState(false);
  const { form, set, errors, formError, pending, submit, setForm, setErrors } = useAuthForm({ code: '', recoveryCode: '' });
  const onSubmit = submit(mfaVerifySchema, async (data) => {
    try {
      onSignedIn(await api.post<SessionState>('/auth/mfa', { challenge, ...data }));
    } catch (err) {
      if (err instanceof ApiError && err.code === 'MFA_CHALLENGE_INVALID') return onExpired();
      throw err;
    }
  });
  return (
    <AuthLayout icon={ShieldCheck} title={t('التحقق بخطوتين')} subtitle={recovery ? t('أدخل أحد رموز الاسترداد التي حفظتها عند التفعيل') : t('أدخل الرمز المكوّن من 6 أرقام من تطبيق المصادقة')}>
      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        {formError && <FormAlert>{formError}</FormAlert>}
        {recovery ? (
          <TextField
            label={t('رمز الاسترداد')}
            autoComplete="off"
            dir="ltr"
            autoFocus
            required
            value={form.recoveryCode}
            onChange={set('recoveryCode')}
            error={errors.recoveryCode}
            className="text-left font-mono uppercase"
            placeholder="XXXXX-XXXXX"
          />
        ) : (
          <TextField
            label={t('رمز التحقق')}
            inputMode="numeric"
            autoComplete="one-time-code"
            dir="ltr"
            autoFocus
            required
            maxLength={7}
            value={form.code}
            onChange={set('code')}
            error={errors.code}
            className="text-left font-mono tracking-widest"
            placeholder="123456"
          />
        )}
        <Button type="submit" loading={pending} className="mt-1 h-11">
          {t('تحقق ودخول')}
        </Button>
        <button
          type="button"
          className="self-start text-xs font-semibold text-brand-700 hover:underline dark:text-brand-400"
          onClick={() => {
            setRecovery((r) => !r);
            setForm({ code: '', recoveryCode: '' });
            setErrors({});
          }}
        >
          {recovery ? t('استخدم رمز تطبيق المصادقة') : t('لا أستطيع الوصول إلى التطبيق؟ استخدم رمز استرداد')}
        </button>
      </form>
    </AuthLayout>
  );
}
