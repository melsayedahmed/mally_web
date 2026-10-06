import { type SessionState, loginSchema } from '@pfm/shared';
import { LogIn } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router';
import { Button } from '../../components/ui/Button';
import { PasswordField, TextField } from '../../components/ui/Field';
import { AuthLayout, FormAlert, useAuthForm } from '../../features/auth/components';
import { api } from '../../lib/api';
import { safeNext, useAuth } from '../../state/auth';

export function LoginPage() {
  const { signedIn } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { form, set, errors, formError, pending, submit } = useAuthForm({ email: '', password: '' });
  const reason = new URLSearchParams(location.search).get('reason');

  const onSubmit = submit(loginSchema, async (data) => {
    signedIn(await api.post<SessionState>('/auth/login', data));
    navigate(safeNext(location.search), { replace: true });
  });

  return (
    <AuthLayout
      icon={LogIn}
      title="تسجيل الدخول"
      subtitle="أهلاً بعودتك، سجّل الدخول لمتابعة أموالك"
      footer={
        <>
          ليس لديك حساب؟{' '}
          <Link to="/register" className="font-semibold text-brand-700 hover:underline dark:text-brand-400">
            إنشاء حساب جديد
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        {reason === 'reset' && <FormAlert tone="success">تم تغيير كلمة المرور. سجّل الدخول بكلمة المرور الجديدة.</FormAlert>}
        {reason === 'deleted' && <FormAlert tone="success">تم حذف حسابك وكل بياناته نهائياً.</FormAlert>}
        {formError && <FormAlert>{formError}</FormAlert>}
        <TextField
          label="البريد الإلكتروني"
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
          <PasswordField label="كلمة المرور" autoComplete="current-password" required value={form.password} onChange={set('password')} error={errors.password} />
          <Link to="/forgot-password" className="self-start text-xs font-semibold text-brand-700 hover:underline dark:text-brand-400">
            نسيت كلمة المرور؟
          </Link>
        </div>
        <Button type="submit" loading={pending} className="mt-1 h-11">
          دخول
        </Button>
      </form>
    </AuthLayout>
  );
}
