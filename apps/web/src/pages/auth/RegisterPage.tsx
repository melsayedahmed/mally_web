import { type SessionState, registerSchema } from '@pfm/shared';
import { UserPlus } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { Button } from '../../components/ui/Button';
import { PasswordField, TextField } from '../../components/ui/Field';
import { AuthLayout, FormAlert, PasswordRules, useAuthForm } from '../../features/auth/components';
import { api } from '../../lib/api';
import { useAuth } from '../../state/auth';

export function RegisterPage() {
  const { signedIn } = useAuth();
  const navigate = useNavigate();
  const { form, set, errors, formError, pending, submit } = useAuthForm({ email: '', phone: '', password: '', confirmPassword: '' });

  const onSubmit = submit(registerSchema, async (data) => {
    signedIn(await api.post<SessionState>('/auth/register', data));
    navigate('/', { replace: true });
  });

  return (
    <AuthLayout
      icon={UserPlus}
      title="إنشاء حساب جديد"
      subtitle="مساحتك المالية الخاصة — بياناتك لا يراها أحد غيرك"
      footer={
        <>
          لديك حساب بالفعل؟{' '}
          <Link to="/login" className="font-semibold text-brand-700 hover:underline dark:text-brand-400">
            تسجيل الدخول
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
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
        <TextField
          label="رقم الموبايل"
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
        <PasswordField label="كلمة المرور" autoComplete="new-password" required value={form.password} onChange={set('password')} error={errors.password} />
        <PasswordRules password={form.password} />
        <PasswordField
          label="تأكيد كلمة المرور"
          autoComplete="new-password"
          required
          value={form.confirmPassword}
          onChange={set('confirmPassword')}
          error={errors.confirmPassword}
        />
        <Button type="submit" loading={pending} className="mt-1 h-11">
          إنشاء الحساب
        </Button>
      </form>
    </AuthLayout>
  );
}
