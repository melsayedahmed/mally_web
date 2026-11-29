/**
 * Settings → الحساب: the signed-in account's name, email, phone, creation date,
 * password change, sign-out, signed-in devices and account deletion.
 */
import { type AccountProfile, changePasswordSchema, nameUpdateSchema, profileUpdateSchema } from '@pfm/shared';
import { BadgeCheck, CalendarDays, KeyRound, LogOut, Mail, Smartphone, UserRound } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Card, CardHeader } from '../../components/ui/Card';
import { PasswordField, TextField } from '../../components/ui/Field';
import { useToast } from '../../components/ui/Toast';
import { useFormGuard } from '../../components/ui/UnsavedChanges';
import { formatTimestamp } from '../../lib/format';
import { api } from '../../lib/api';
import { useAuth } from '../../state/auth';
import { GamificationWidget } from '../gamification/GamificationWidget';
import { DeleteAccountCard, EmailVerificationStatus, SessionsCard } from './AccountSecurity';
import { WidgetCard } from './WidgetCard';
import { MfaCard } from './MfaCard';
import { AvatarRow } from './avatar';
import { FormAlert, PasswordRules, useAuthForm } from '../auth/components';
import { t } from '@pfm/shared';
import { orDash } from '../../lib/display';

function InfoRow({ icon: Icon, label, children }: { icon: typeof Mail; label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 py-3">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
        <Icon className="size-4" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-xs text-slate-500">{label}</p>
        <div className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-white">{orDash(children)}</div>
      </div>
    </div>
  );
}

/** Full name + display name (the display name is what others see on the leaderboard when shown). */
function NameRow({ user }: { user: AccountProfile }) {
  const { updateUser } = useAuth();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const initial = { fullName: user.fullName ?? '', displayName: user.displayName ?? '' };
  const { form, set, errors, formError, pending, submit, setForm } = useAuthForm(initial);
  const formRef = useRef<HTMLFormElement>(null);
  const guard = useFormGuard(formRef, { enabled: editing, onDiscard: () => setEditing(false) });

  const onSave = submit(nameUpdateSchema, async (data) => {
    updateUser(await api.patch<AccountProfile>('/account/name', data));
    setEditing(false);
    toast.success(t('تم تحديث الاسم'));
  });

  return (
    <InfoRow icon={BadgeCheck} label={t('الاسم')}>
      {editing ? (
        <form ref={formRef} onSubmit={onSave} className="mt-1 flex flex-col gap-3" noValidate>
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label={t('الاسم الكامل')} autoComplete="name" autoFocus maxLength={100} value={form.fullName} onChange={set('fullName')} error={errors.fullName} />
            <TextField
              label={t('اسم العرض')}
              autoComplete="nickname"
              maxLength={40}
              value={form.displayName}
              onChange={set('displayName')}
              error={errors.displayName}
              hint={t('يظهر في التطبيق، وفي لوحة المتصدرين إن اخترت إظهار اسمك.')}
            />
          </div>
          {formError && <p className="text-xs text-rose-600 dark:text-rose-400">{formError}</p>}
          <div className="flex gap-2">
            <Button type="submit" loading={pending}>
              {t('حفظ')}
            </Button>
            <Button
              variant="secondary"
              onClick={() =>
                guard.cancel(() => {
                  setEditing(false);
                  setForm(initial);
                })
              }
            >
              {t('إلغاء')}
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate">{user.fullName || user.displayName || <span className="font-normal text-slate-400">{t('لم يُضف بعد')}</span>}</p>
            {user.displayName && user.fullName && <p className="truncate text-xs font-normal text-slate-500">{t('اسم العرض: {0}', [user.displayName])}</p>}
          </div>
          <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
            {user.fullName || user.displayName ? t('تعديل') : t('إضافة')}
          </Button>
        </div>
      )}
    </InfoRow>
  );
}

function ProfileCard({ user }: { user: AccountProfile }) {
  const { updateUser, logout, loggingOut } = useAuth();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const { form, set, errors, formError, pending, submit, setForm } = useAuthForm({ phone: user.phone ?? '', currentPassword: '' });
  const formRef = useRef<HTMLFormElement>(null);
  const guard = useFormGuard(formRef, { enabled: editing, onDiscard: () => setEditing(false) });

  const onSave = submit(profileUpdateSchema, async (data) => {
    updateUser(await api.patch<AccountProfile>('/account', data));
    setEditing(false);
    toast.success(t('تم تحديث رقم الموبايل'));
  });

  return (
    <Card>
      <CardHeader title={t('بيانات الحساب')} subtitle={t('بياناتك المالية خاصة بهذا الحساب وحده')} icon={<UserRound className="size-4" />} />
      <div className="divide-y divide-slate-100 px-5 dark:divide-slate-800/80">
        <AvatarRow user={user} />
        <NameRow user={user} />
        <InfoRow icon={Mail} label={t('البريد الإلكتروني')}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span dir="ltr" className="min-w-0 truncate">
              {user.email}
            </span>
            <EmailVerificationStatus verified={user.emailVerified} />
          </div>
        </InfoRow>
        <InfoRow icon={Smartphone} label={t('رقم الموبايل')}>
          {editing ? (
            <form ref={formRef} onSubmit={onSave} className="mt-1 flex flex-col gap-3 sm:flex-row sm:items-start" noValidate>
              <div className="flex-1">
                <TextField
                  label={t('رقم الموبايل الجديد')}
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  dir="ltr"
                  autoFocus
                  value={form.phone}
                  onChange={set('phone')}
                  error={errors.phone ?? formError ?? undefined}
                  className="text-left"
                />
                <PasswordField
                  label={t('كلمة المرور الحالية')}
                  autoComplete="current-password"
                  required
                  value={form.currentPassword}
                  onChange={set('currentPassword')}
                  error={errors.currentPassword}
                  className="mt-3"
                />
              </div>
              <div className="flex gap-2 sm:mt-6">
                <Button type="submit" loading={pending}>
                  {t('حفظ')}
                </Button>
                <Button
                  variant="secondary"
                  onClick={() =>
                    guard.cancel(() => {
                      setEditing(false);
                      setForm({ phone: user.phone ?? '', currentPassword: '' });
                    })
                  }
                >
                  {t('إلغاء')}
                </Button>
              </div>
            </form>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span dir="ltr">{user.phone ?? '—'}</span>
              <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
                {user.phone ? t('تعديل') : t('إضافة')}
              </Button>
            </div>
          )}
        </InfoRow>
        <InfoRow icon={CalendarDays} label={t('تاريخ إنشاء الحساب')}>
          {formatTimestamp(user.createdAt)}
        </InfoRow>
        <InfoRow icon={KeyRound} label={t('آخر تغيير لكلمة المرور')}>
          {user.passwordChangedAt ? formatTimestamp(user.passwordChangedAt) : '—'}
        </InfoRow>
      </div>
      <div className="border-t border-slate-100 px-5 py-4 dark:border-slate-800/80">
        <Button variant="secondary" icon={<LogOut className="size-4" />} loading={loggingOut} onClick={logout}>
          {t('تسجيل الخروج')}
        </Button>
      </div>
    </Card>
  );
}

function ChangePasswordCard() {
  const { updateUser } = useAuth();
  const toast = useToast();
  const [done, setDone] = useState(false);
  const { form, set, errors, formError, pending, submit, setForm } = useAuthForm({ currentPassword: '', password: '', confirmPassword: '' });
  const formRef = useRef<HTMLFormElement>(null);
  const { markSaved } = useFormGuard(formRef);

  const onSubmit = submit(changePasswordSchema, async (data) => {
    updateUser(await api.post<AccountProfile>('/account/change-password', data));
    setForm({ currentPassword: '', password: '', confirmPassword: '' });
    markSaved();
    setDone(true);
    toast.success(t('تم تغيير كلمة المرور'));
  });

  return (
    <Card>
      <CardHeader title={t('تغيير كلمة المرور')} subtitle={t('سيتم تسجيل الخروج من كل الأجهزة الأخرى')} icon={<KeyRound className="size-4" />} />
      <form ref={formRef} onSubmit={onSubmit} className="flex flex-col gap-4 p-5" noValidate>
        {done && <FormAlert tone="success">{t('تم تغيير كلمة المرور بنجاح، وتم تسجيل الخروج من الأجهزة الأخرى. ستظل مسجلاً على هذا الجهاز.')}</FormAlert>}
        {formError && <FormAlert>{formError}</FormAlert>}
        <PasswordField
          label={t('كلمة المرور الحالية')}
          autoComplete="current-password"
          required
          value={form.currentPassword}
          onChange={(e) => {
            setDone(false);
            set('currentPassword')(e);
          }}
          error={errors.currentPassword}
        />
        <PasswordField label={t('كلمة المرور الجديدة')} autoComplete="new-password" required value={form.password} onChange={set('password')} error={errors.password} />
        <PasswordRules password={form.password} />
        <PasswordField
          label={t('تأكيد كلمة المرور الجديدة')}
          autoComplete="new-password"
          required
          value={form.confirmPassword}
          onChange={set('confirmPassword')}
          error={errors.confirmPassword}
        />
        <div>
          <Button type="submit" loading={pending}>
            {t('تغيير كلمة المرور')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

export function AccountSection() {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <div className="grid gap-6 lg:grid-cols-2 lg:items-start">
      <div className="lg:col-span-2">
        <GamificationWidget />
      </div>
      <ProfileCard user={user} />
      <ChangePasswordCard />
      <MfaCard />
      <SessionsCard />
      <WidgetCard />
      <DeleteAccountCard />
    </div>
  );
}
