import { PASSWORD_MIN_LENGTH, issuesToFieldErrors } from '@pfm/shared';
import { AlertCircle, Check, Languages, type LucideIcon } from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import type { z } from 'zod';
import { Brand } from '../../components/layout/Sidebar';
import { Card } from '../../components/ui/Card';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { applyLanguage, pageLanguage } from '../../lib/locale';
import { t } from '@pfm/shared';

/** Centered card used by sign-in, registration and password reset. */
export function AuthLayout({
  icon: Icon,
  title,
  subtitle,
  children,
  footer,
}: {
  icon: LucideIcon;
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <main className="relative grid min-h-dvh place-items-center overflow-hidden px-4 py-10">
      {/* Soft brand glow behind the card, same palette as the app. */}
      <div
        className="pointer-events-none absolute -top-40 left-1/2 size-[36rem] -translate-x-1/2 rounded-full bg-brand-500/10 blur-3xl dark:bg-brand-400/10"
        aria-hidden
      />
      <div className="relative w-full max-w-md animate-fade-in">
        <div className="mb-6 flex justify-center">
          <Brand />
        </div>
        <Card className="p-6 sm:p-8">
          <div className="mb-6 flex items-center gap-3">
            <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600 ring-1 ring-inset ring-brand-200/70 dark:bg-brand-500/10 dark:text-brand-400 dark:ring-brand-500/20">
              <Icon className="size-5" aria-hidden />
            </div>
            <div className="min-w-0">
              <h1 className="text-lg font-extrabold tracking-tight text-slate-900 dark:text-white">{title}</h1>
              <p className="text-[13px] leading-5 text-slate-500">{subtitle}</p>
            </div>
          </div>
          {children}
        </Card>
        {footer && <div className="mt-5 text-center text-sm text-slate-500">{footer}</div>}
        <LanguageSwitch />
        <p className="mt-3 text-center text-xs">
          <Link to="/privacy" className="text-slate-500 underline-offset-4 hover:text-slate-700 hover:underline dark:hover:text-slate-300">
            {t('سياسة الخصوصية')}
          </Link>
        </p>
      </div>
    </main>
  );
}

/** Before signing in: the interface language on this device (each name in its own language). */
export function LanguageSwitch() {
  const other = pageLanguage() === 'ar' ? { code: 'en' as const, name: 'English' } : { code: 'ar' as const, name: 'العربية' };
  return (
    <div className="mt-4 flex justify-center">
      <button
        type="button"
        lang={other.code}
        onClick={() => applyLanguage(other.code)}
        className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-800 dark:hover:text-slate-200"
      >
        <Languages className="size-4" aria-hidden />
        {other.name}
      </button>
    </div>
  );
}

/** A form-level message (wrong credentials, expired link, network error…). */
export function FormAlert({ children, tone = 'error' }: { children: ReactNode; tone?: 'error' | 'success' }) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-2 rounded-xl border px-3.5 py-3 text-[13px] leading-6',
        tone === 'error'
          ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300'
          : 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300',
      )}
    >
      {tone === 'error' ? <AlertCircle className="mt-1 size-4 shrink-0" aria-hidden /> : <Check className="mt-1 size-4 shrink-0" aria-hidden />}
      <div>{children}</div>
    </div>
  );
}

/** Live checklist of the password rules the server enforces. */
export function PasswordRules({ password }: { password: string }) {
  const rules = [
    { ok: password.length >= PASSWORD_MIN_LENGTH, label: t('{0} أحرف على الأقل', [PASSWORD_MIN_LENGTH]) },
    { ok: /\p{L}/u.test(password), label: t('حرف واحد على الأقل') },
    { ok: /\p{N}/u.test(password), label: t('رقم واحد على الأقل') },
  ];
  const passed = rules.filter((r) => r.ok).length;
  return (
    <div className="-mt-1.5" aria-live="polite">
      <div className="flex gap-1" aria-hidden>
        {rules.map((_, i) => (
          <span
            key={i}
            className={cn(
              'h-1 flex-1 rounded-full transition-colors',
              i < passed ? (passed === rules.length ? 'bg-brand-500' : 'bg-amber-400') : 'bg-slate-200 dark:bg-slate-800',
            )}
          />
        ))}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {rules.map((r) => (
          <li key={r.label} className={cn('flex items-center gap-1', r.ok ? 'text-brand-700 dark:text-brand-400' : 'text-slate-400')}>
            <Check className={cn('size-3.5', !r.ok && 'opacity-30')} aria-hidden />
            {r.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Form state for the account forms: validates with the same schema the server
 * uses, then calls the API; server field errors land on the fields, anything
 * else becomes a form-level message.
 */
export function useAuthForm<F extends Record<string, string>>(initial: F) {
  const [form, setForm] = useState<F>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const set = (key: keyof F) => (e: { target: { value: string } }) => {
    const value = e.target.value;
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((x) => ({ ...x, [key as string]: '' }));
    setFormError(null);
  };

  const submit =
    <S extends z.ZodType>(schema: S, action: (data: z.output<S>) => Promise<void>) =>
    async (e: FormEvent) => {
      e.preventDefault();
      if (pending) return;
      const parsed = schema.safeParse(form);
      if (!parsed.success) {
        setErrors(issuesToFieldErrors(parsed.error.issues));
        return;
      }
      setPending(true);
      setFormError(null);
      try {
        await action(parsed.data);
      } catch (err) {
        if (err instanceof ApiError && err.fields && Object.keys(err.fields).length) setErrors(err.fields);
        else setFormError(err instanceof ApiError ? err.message : t('حدث خطأ غير متوقع، حاول مرة أخرى'));
      } finally {
        setPending(false);
      }
    };

  return { form, setForm, set, errors, setErrors, formError, setFormError, pending, submit };
}
