import { forgotPasswordSchema } from '@pfm/shared';
import { ArrowRight, KeyRound, MailCheck } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Button, buttonClass } from '../../components/ui/Button';
import { TextField } from '../../components/ui/Field';
import { AuthLayout, FormAlert, useAuthForm } from '../../features/auth/components';
import { api } from '../../lib/api';
import { t } from '@pfm/shared';

export function ForgotPasswordPage() {
  const [sentTo, setSentTo] = useState<string | null>(null);
  const { form, set, errors, formError, pending, submit } = useAuthForm({ email: '' });

  const onSubmit = submit(forgotPasswordSchema, async (data) => {
    await api.post('/auth/forgot-password', data);
    setSentTo(data.email);
  });

  const backToLogin = (
    <Link to="/login" className="inline-flex items-center gap-1 font-semibold text-brand-700 hover:underline dark:text-brand-400">
      <ArrowRight className="size-4" aria-hidden />
      {t('العودة لتسجيل الدخول')}
    </Link>
  );

  if (sentTo) {
    return (
      <AuthLayout icon={MailCheck} title={t('تفقد بريدك الإلكتروني')} subtitle={t('أرسلنا التعليمات إن كان البريد مسجلاً لدينا')} footer={backToLogin}>
        <div className="flex flex-col gap-4">
          {/* Same message whether or not the account exists: nobody can probe which emails are registered. */}
          <FormAlert tone="success">
            {t('إذا كان')}{' '}<span dir="ltr" className="font-semibold">{sentTo}</span>{' '}{t('مسجلاً لدينا فستصلك رسالة خلال دقائق فيها رابط لتعيين كلمة مرور جديدة. الرابط صالح لمدة ساعة ويُستخدم مرة واحدة.')}
          </FormAlert>
          <p className="text-[13px] leading-6 text-slate-500">{t('لم تصلك الرسالة؟ تفقد مجلد الرسائل غير المرغوب فيها، أو أعد المحاولة بعد قليل.')}</p>
          <button type="button" className={buttonClass('secondary', 'md', 'h-11')} onClick={() => setSentTo(null)}>
            {t('إرسال الرابط مرة أخرى')}
          </button>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout icon={KeyRound} title={t('نسيت كلمة المرور؟')} subtitle={t('أدخل بريدك وسنرسل لك رابطاً لتعيين كلمة مرور جديدة')} footer={backToLogin}>
      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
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
        <Button type="submit" loading={pending} className="h-11">
          {t('إرسال رابط إعادة التعيين')}
        </Button>
      </form>
    </AuthLayout>
  );
}
