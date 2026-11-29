/**
 * Administrators' two-factor checks (security audit 2026-11-29, H4). When an admin route answers MFA_STEP_UP_REQUIRED,
 * the code is asked for here and the session is re-checked (POST /api/account/mfa/verify); the admin then repeats the
 * action. MFA_ENROLLMENT_REQUIRED / MFA_REQUIRED explain what to do instead (enable it, or sign in again with it).
 */
import { mfaVerifySchema } from '@pfm/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { MFA_EVENT, api } from '../../lib/api';
import { FormAlert, useAuthForm } from '../auth/components';
import { t } from '@pfm/shared';

type Need = 'MFA_STEP_UP_REQUIRED' | 'MFA_ENROLLMENT_REQUIRED' | 'MFA_REQUIRED';

export function MfaPrompt() {
  const [need, setNeed] = useState<Need | null>(null);
  const qc = useQueryClient();
  const toast = useToast();
  const f = useAuthForm({ code: '', recoveryCode: '' });
  useEffect(() => {
    const on = (e: Event) => setNeed((e as CustomEvent<Need>).detail);
    window.addEventListener(MFA_EVENT, on);
    return () => window.removeEventListener(MFA_EVENT, on);
  }, []);
  const close = () => {
    setNeed(null);
    f.setForm({ code: '', recoveryCode: '' });
  };
  const verify = f.submit(mfaVerifySchema, async (data) => {
    await api.post('/account/mfa/verify', data);
    close();
    toast.success(t('تم التحقق. أعد تنفيذ الإجراء.'));
    void qc.invalidateQueries();
  });

  if (!need) return null;
  if (need !== 'MFA_STEP_UP_REQUIRED') {
    return (
      <Modal open onClose={close} title={t('التحقق بخطوتين مطلوب')} footer={<Button onClick={close}>{t('حسناً')}</Button>}>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          {need === 'MFA_ENROLLMENT_REQUIRED'
            ? t('صفحات الإدارة تحتاج تفعيل التحقق بخطوتين لحسابك أولاً.')
            : t('سجّل الخروج ثم سجّل الدخول من جديد بالتحقق بخطوتين للوصول إلى صفحات الإدارة.')}
        </p>
        {need === 'MFA_ENROLLMENT_REQUIRED' && (
          <Link to="/settings/account" onClick={close} className="mt-3 inline-block text-sm font-semibold text-brand-700 hover:underline dark:text-brand-400">
            {t('فتح الإعدادات ← الحساب')}
          </Link>
        )}
      </Modal>
    );
  }
  return (
    <Modal open onClose={close} title={t('تأكيد بالتحقق بخطوتين')} description={t('أدخل الرمز من تطبيق المصادقة لتأكيد هذا الإجراء الإداري.')}>
      <form onSubmit={verify} className="flex flex-col gap-3" noValidate>
        {f.formError && <FormAlert>{f.formError}</FormAlert>}
        <TextField
          label={t('رمز التحقق')}
          inputMode="numeric"
          autoComplete="one-time-code"
          dir="ltr"
          autoFocus
          required
          maxLength={7}
          value={f.form.code}
          onChange={f.set('code')}
          error={f.errors.code}
          className="text-left font-mono tracking-widest"
        />
        <div>
          <Button type="submit" loading={f.pending}>
            {t('تحقق')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
