/**
 * Settings → الحساب: two-factor sign-in (security audit 2026-11-29, H4). Turn it on with an authenticator app
 * (Google Authenticator, Microsoft Authenticator, 1Password…): the password again, the setup key, a first code, then
 * the recovery codes (shown once). Turning it off or renewing the codes needs the password and a code.
 */
import { type MfaRecoveryCodes, type MfaSetup, type MfaStatus, mfaDisableSchema, mfaEnableSchema, mfaSetupSchema } from '@pfm/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Download, ShieldCheck, ShieldOff } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, Card, CardHeader } from '../../components/ui/Card';
import { PasswordField, TextField } from '../../components/ui/Field';
import { ErrorState, SkeletonList } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError, api } from '../../lib/api';
import { formatTimestamp } from '../../lib/format';
import { FormAlert, useAuthForm } from '../auth/components';
import { t } from '@pfm/shared';

export const MFA_KEY = ['account', 'mfa'] as const;

/** "ABCD EFGH …": easier to type into the app. */
const grouped = (secret: string) => secret.replace(/(.{4})/g, '$1 ').trim();

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const toast = useToast();
  const text = codes.join('\n');
  const download = () => {
    const url = URL.createObjectURL(new Blob([`Mally recovery codes\n\n${text}\n`], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mally-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="flex flex-col gap-3">
      <FormAlert tone="success">{t('احفظ رموز الاسترداد في مكان آمن الآن: لن تظهر مرة أخرى. كل رمز يعمل مرة واحدة إذا فقدت هاتفك.')}</FormAlert>
      <ul dir="ltr" className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 p-3 font-mono text-sm dark:border-slate-700">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={() => void navigator.clipboard?.writeText(text).then(() => toast.success(t('تم النسخ')))}>
          <Copy className="size-4" /> {t('نسخ')}
        </Button>
        <Button size="sm" variant="secondary" onClick={download}>
          <Download className="size-4" /> {t('تنزيل')}
        </Button>
        <Button size="sm" onClick={onDone}>
          {t('حفظتها')}
        </Button>
      </div>
    </div>
  );
}

function Enrol({ onDone }: { onDone: (codes: string[]) => void }) {
  const [setup, setSetup] = useState<MfaSetup | null>(null);
  const pw = useAuthForm({ password: '' });
  const code = useAuthForm({ code: '' });
  const start = pw.submit(mfaSetupSchema, async (data) => setSetup(await api.post<MfaSetup>('/account/mfa/setup', data)));
  const confirm = code.submit(mfaEnableSchema, async (data) => onDone((await api.post<MfaRecoveryCodes>('/account/mfa/enable', data)).recoveryCodes));

  if (!setup) {
    return (
      <form onSubmit={start} className="flex flex-col gap-3" noValidate>
        {pw.formError && <FormAlert>{pw.formError}</FormAlert>}
        <PasswordField label={t('كلمة المرور الحالية')} autoComplete="current-password" required value={pw.form.password} onChange={pw.set('password')} error={pw.errors.password} />
        <div>
          <Button type="submit" loading={pw.pending}>
            {t('متابعة')}
          </Button>
        </div>
      </form>
    );
  }
  return (
    <form onSubmit={confirm} className="flex flex-col gap-3" noValidate>
      <ol className="list-decimal space-y-2 ps-5 text-sm text-slate-600 dark:text-slate-300">
        <li>{t('افتح تطبيق المصادقة على هاتفك واختر إضافة حساب بمفتاح الإعداد (أو افتح الرابط من الهاتف).')}</li>
        <li>
          {t('مفتاح الإعداد:')}{' '}
          <code dir="ltr" className="select-all rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs dark:bg-slate-800">
            {grouped(setup.secret)}
          </code>{' '}
          <a href={setup.otpauthUri} className="text-xs font-semibold text-brand-700 hover:underline dark:text-brand-400">
            {t('فتح في تطبيق المصادقة')}
          </a>
        </li>
        <li>{t('أدخل الرمز المكوّن من 6 أرقام الذي يظهر في التطبيق.')}</li>
      </ol>
      {code.formError && <FormAlert>{code.formError}</FormAlert>}
      <TextField
        label={t('رمز التحقق')}
        inputMode="numeric"
        autoComplete="one-time-code"
        dir="ltr"
        required
        maxLength={7}
        value={code.form.code}
        onChange={code.set('code')}
        error={code.errors.code}
        className="text-left font-mono tracking-widest"
      />
      <div>
        <Button type="submit" loading={code.pending}>
          {t('تفعيل')}
        </Button>
      </div>
    </form>
  );
}

/** Password + a code (or a recovery code): turn off, or renew the recovery codes. */
function Confirmed({ label, danger, onSubmit }: { label: string; danger?: boolean; onSubmit: (data: { password: string; code?: string; recoveryCode?: string }) => Promise<void> }) {
  const f = useAuthForm({ password: '', code: '', recoveryCode: '' });
  const submit = f.submit(mfaDisableSchema, async (data) => onSubmit(data));
  return (
    <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
      {f.formError && <FormAlert>{f.formError}</FormAlert>}
      <PasswordField label={t('كلمة المرور الحالية')} autoComplete="current-password" required value={f.form.password} onChange={f.set('password')} error={f.errors.password} />
      <TextField
        label={t('رمز التحقق أو رمز استرداد')}
        autoComplete="one-time-code"
        dir="ltr"
        required
        value={f.form.code || f.form.recoveryCode}
        onChange={(e) => {
          const v = e.target.value;
          const recovery = /[a-zA-Z]/.test(v);
          f.setForm((x) => ({ ...x, code: recovery ? '' : v, recoveryCode: recovery ? v : '' }));
          f.setErrors({});
        }}
        error={f.errors.code || f.errors.recoveryCode}
        className="text-left font-mono"
      />
      <div>
        <Button type="submit" variant={danger ? 'danger' : 'primary'} loading={f.pending}>
          {label}
        </Button>
      </div>
    </form>
  );
}

export function MfaCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const status = useQuery({ queryKey: MFA_KEY, queryFn: () => api.get<MfaStatus>('/account/mfa') });
  const [mode, setMode] = useState<'idle' | 'enrol' | 'disable' | 'renew'>('idle');
  const [codes, setCodes] = useState<string[] | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: MFA_KEY });
  const s = status.data;

  return (
    <Card>
      <CardHeader
        title={t('التحقق بخطوتين')}
        subtitle={t('رمز من تطبيق المصادقة على هاتفك مع كلمة المرور عند كل تسجيل دخول')}
        icon={<ShieldCheck className="size-4" />}
        actions={s ? <Badge tone={s.enabled ? 'success' : s.required ? 'warning' : 'neutral'}>{s.enabled ? t('مفعّل') : t('غير مفعّل')}</Badge> : undefined}
      />
      <div className="flex flex-col gap-4 p-5">
        {status.isLoading && <SkeletonList rows={2} />}
        {status.isError && <ErrorState message={status.error instanceof ApiError ? status.error.message : t('حدث خطأ غير متوقع، حاول مرة أخرى')} onRetry={() => void status.refetch()} />}
        {codes && (
          <RecoveryCodes
            codes={codes}
            onDone={() => {
              setCodes(null);
              setMode('idle');
            }}
          />
        )}
        {s && !codes && (
          <>
            {s.required && !s.enabled && <FormAlert>{t('حسابك حساب مدير: صفحات الإدارة تحتاج تفعيل التحقق بخطوتين.')}</FormAlert>}
            {s.enabled && (
              <p className="text-sm text-slate-600 dark:text-slate-300">
                {t('مفعّل منذ {0}. رموز الاسترداد المتبقية: {1}.', [s.enabledAt ? formatTimestamp(s.enabledAt) : '—', s.recoveryCodesLeft])}
              </p>
            )}
            {mode === 'idle' && !s.enabled && (
              <div>
                <Button onClick={() => setMode('enrol')}>
                  <ShieldCheck className="size-4" /> {t('تفعيل التحقق بخطوتين')}
                </Button>
              </div>
            )}
            {mode === 'idle' && s.enabled && (
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => setMode('renew')}>
                  {t('رموز استرداد جديدة')}
                </Button>
                <Button variant="danger" onClick={() => setMode('disable')}>
                  <ShieldOff className="size-4" /> {t('إيقاف')}
                </Button>
              </div>
            )}
            {mode === 'enrol' && (
              <Enrol
                onDone={(c) => {
                  setCodes(c);
                  void refresh();
                  toast.success(t('تم تفعيل التحقق بخطوتين'));
                }}
              />
            )}
            {mode === 'renew' && (
              <Confirmed
                label={t('إنشاء رموز جديدة')}
                onSubmit={async (data) => {
                  setCodes((await api.post<MfaRecoveryCodes>('/account/mfa/recovery-codes', data)).recoveryCodes);
                  void refresh();
                }}
              />
            )}
            {mode === 'disable' && (
              <Confirmed
                danger
                label={t('إيقاف التحقق بخطوتين')}
                onSubmit={async (data) => {
                  await api.post<MfaStatus>('/account/mfa/disable', data);
                  setMode('idle');
                  void refresh();
                  toast.success(t('تم إيقاف التحقق بخطوتين'));
                }}
              />
            )}
            {mode !== 'idle' && (
              <button type="button" className="self-start text-xs font-semibold text-slate-500 hover:underline" onClick={() => setMode('idle')}>
                {t('إلغاء')}
              </button>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
