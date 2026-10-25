/**
 * Settings → الحساب, security parts: email verification status, the devices
 * signed in to the account (with sign-out per device), and permanent account
 * deletion.
 */
import { ACCOUNT_DELETE_CONFIRMATION, type AccountSession, deleteAccountSchema } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Laptop, LogOut, MonitorSmartphone, ShieldAlert, Smartphone, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, Card, CardHeader } from '../../components/ui/Card';
import { PasswordField, TextField } from '../../components/ui/Field';
import { ErrorState, Spinner } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError, api } from '../../lib/api';
import { formatTimestamp } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { useAppConfig } from '../../state/config';
import { FormAlert, useAuthForm } from '../auth/components';
import { t } from '@pfm/shared';

const errorText = (err: unknown) => (err instanceof ApiError ? err.message : t('حدث خطأ غير متوقع، حاول مرة أخرى'));

/** "مؤكَّد" badge, or a button that (re)sends the verification link — only when the server can send email. */
export function EmailVerificationStatus({ verified }: { verified: boolean }) {
  const config = useAppConfig();
  const toast = useToast();
  const [sent, setSent] = useState(false);
  const send = useMutation({
    mutationFn: () => api.post('/account/email-verification', {}),
    onSuccess: () => {
      setSent(true);
      toast.success(t('تم إرسال رابط التأكيد إلى بريدك'));
    },
    onError: (err) => toast.error(errorText(err)),
  });

  if (verified) return <Badge tone="success">{t('مؤكَّد')}</Badge>;
  if (!config?.features.email) return <Badge tone="neutral">{t('غير مؤكَّد')}</Badge>;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Badge tone="warning">{t('غير مؤكَّد')}</Badge>
      <Button size="sm" variant="secondary" loading={send.isPending} onClick={() => send.mutate()}>
        {sent ? t('إعادة الإرسال') : t('إرسال رابط التأكيد')}
      </Button>
    </span>
  );
}

const SESSIONS_KEY = ['account', 'sessions'] as const;

function deviceIcon(device: string | null) {
  if (device && /Android|iOS/.test(device)) return Smartphone;
  if (device) return Laptop;
  return MonitorSmartphone;
}

export function SessionsCard() {
  const toast = useToast();
  const qc = useQueryClient();
  const { signedOut } = useAuth();
  const sessions = useQuery({ queryKey: SESSIONS_KEY, queryFn: () => api.get<AccountSession[]>('/account/sessions') });

  const revoke = useMutation({
    mutationFn: (id: number) => api.delete<{ revoked: true; signedOut: boolean }>(`/account/sessions/${id}`),
    onSuccess: (res) => {
      if (res.signedOut) return signedOut();
      toast.success(t('تم تسجيل الخروج من الجهاز'));
      void qc.invalidateQueries({ queryKey: SESSIONS_KEY });
    },
    onError: (err) => toast.error(errorText(err)),
  });
  const revokeOthers = useMutation({
    mutationFn: () => api.post<{ revoked: number }>('/account/sessions/revoke-others', {}),
    onSuccess: (res) => {
      toast.success(res.revoked ? t('تم تسجيل الخروج من {0}', [res.revoked === 1 ? t('جهاز واحد') : t('{0} أجهزة', [res.revoked])]) : t('لا توجد أجهزة أخرى'));
      void qc.invalidateQueries({ queryKey: SESSIONS_KEY });
    },
    onError: (err) => toast.error(errorText(err)),
  });

  const others = sessions.data?.filter((s) => !s.current).length ?? 0;
  return (
    <Card>
      <CardHeader title={t('الأجهزة المسجّلة')} subtitle={t('كل جهاز دخلت منه إلى حسابك ولم تسجّل خروجه')} icon={<MonitorSmartphone className="size-4" />} />
      {sessions.isPending ? (
        <div className="p-5">
          <Spinner />
        </div>
      ) : sessions.isError ? (
        <div className="p-5">
          <ErrorState message={errorText(sessions.error)} onRetry={() => sessions.refetch()} />
        </div>
      ) : (
        <>
          <ul className="divide-y divide-slate-100 px-5 dark:divide-slate-800/80">
            {sessions.data.map((s) => {
              const Icon = deviceIcon(s.device);
              return (
                <li key={s.id} className="flex items-center gap-3 py-3">
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                    <Icon className="size-4" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                      <span className="truncate">{s.device ?? t('جهاز غير معروف')}</span>
                      {s.current && <Badge tone="brand">{t('هذا الجهاز')}</Badge>}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {t('{0}آخر استخدام {1}', [s.location ? `${s.location} · ` : '', formatTimestamp(s.lastSeenAt)])}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<LogOut className="size-4" />}
                    loading={revoke.isPending && revoke.variables === s.id}
                    disabled={revoke.isPending}
                    onClick={() => revoke.mutate(s.id)}
                    aria-label={s.current ? t('تسجيل الخروج من هذا الجهاز') : t('تسجيل الخروج من {0}', [s.device ?? t('الجهاز')])}
                  >
                    {t('خروج')}
                  </Button>
                </li>
              );
            })}
          </ul>
          {others > 0 && (
            <div className="border-t border-slate-100 px-5 py-4 dark:border-slate-800/80">
              <Button variant="secondary" loading={revokeOthers.isPending} onClick={() => revokeOthers.mutate()}>
                {t('تسجيل الخروج من كل الأجهزة الأخرى')}
              </Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

export function DeleteAccountCard() {
  const { signedOut } = useAuth();
  const [open, setOpen] = useState(false);
  const { form, set, errors, formError, pending, submit, setForm } = useAuthForm({ password: '', confirmation: '' });

  const onSubmit = submit(deleteAccountSchema, async (data) => {
    await api.post('/account/delete', data);
    signedOut('deleted');
  });

  return (
    <Card className="border-rose-200 dark:border-rose-500/25">
      <CardHeader title={t('حذف الحساب')} subtitle={t('حذف نهائي للحساب وكل بياناته المالية — لا يمكن التراجع عنه')} icon={<ShieldAlert className="size-4 text-rose-600" />} />
      <div className="p-5">
        {!open ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm leading-7 text-slate-600 dark:text-slate-300">
              {t('سيتم حذف حسابك وكل ما سجلته: الدخل والمصروفات والمحافظ والتحويلات والقروض والجمعيات والذهب والفضة والشهادات والتقارير والتقدم. ننصحك بتصدير نسخة من بياناتك أولاً من صفحة الاستيراد والتصدير.')}
            </p>
            <div>
              <Button variant="danger" icon={<Trash2 className="size-4" />} onClick={() => setOpen(true)}>
                {t('حذف حسابي')}
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
            {formError && <FormAlert>{formError}</FormAlert>}
            <PasswordField label={t('كلمة المرور الحالية')} autoComplete="current-password" required autoFocus value={form.password} onChange={set('password')} error={errors.password} />
            <TextField
              label={t('اكتب «{0}» للتأكيد', [ACCOUNT_DELETE_CONFIRMATION])}
              required
              autoComplete="off"
              value={form.confirmation}
              onChange={set('confirmation')}
              error={errors.confirmation}
            />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="danger" loading={pending} disabled={form.confirmation.trim() !== ACCOUNT_DELETE_CONFIRMATION}>
                {t('حذف الحساب نهائياً')}
              </Button>
              <Button
                variant="secondary"
                disabled={pending}
                onClick={() => {
                  setOpen(false);
                  setForm({ password: '', confirmation: '' });
                }}
              >
                {t('إلغاء')}
              </Button>
            </div>
          </form>
        )}
      </div>
    </Card>
  );
}
