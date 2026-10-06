/**
 * First-run wizard. The server stores every step (users.onboarding_*), so the
 * wizard resumes where the user left off after a refresh, sign-out or on
 * another device. Completing it is recorded server-side.
 */
import { type OnboardingState, type TrackingOption, initialPositionSchema, issuesToFieldErrors, onboardingProgressSchema } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, BellRing, Check, Coins, Landmark, LogOut, PartyPopper, ScrollText, Sparkles, TrendingUp, UserRound, Users, Wallet } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { Brand } from '../components/layout/Sidebar';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { MoneyField, SelectField, TextField } from '../components/ui/Field';
import { ErrorState } from '../components/ui/States';
import { FormAlert } from '../features/auth/components';
import { useNotificationPreferences, useSaveNotificationPreferences } from '../features/notifications/hooks';
import { DEFAULT_PREFS, type Prefs, PreferencesForm } from '../features/notifications/PreferencesForm';
import { ApiError, api } from '../lib/api';
import { cn } from '../lib/cn';
import { FullPageSpinner, useAuth } from '../state/auth';

const STEPS = ['مرحباً', 'بياناتك', 'ما تتابعه', 'أرصدتك الحالية', 'الإشعارات', 'جاهز'];

const COUNTRIES: [string, string][] = [
  ['EG', 'مصر'],
  ['SA', 'السعودية'],
  ['AE', 'الإمارات'],
  ['KW', 'الكويت'],
  ['QA', 'قطر'],
  ['JO', 'الأردن'],
  ['OM', 'عُمان'],
  ['BH', 'البحرين'],
  ['US', 'الولايات المتحدة'],
  ['GB', 'المملكة المتحدة'],
];

const TRACKING: { key: TrackingOption; label: string; hint: string; icon: typeof Wallet; emoji: string }[] = [
  { key: 'cash', label: 'النقدية', hint: 'الكاش والمحافظ', icon: Wallet, emoji: '💰' },
  { key: 'income_expenses', label: 'الدخل والمصروفات', hint: 'المرتب والمصاريف اليومية', icon: TrendingUp, emoji: '💳' },
  { key: 'gold', label: 'الذهب', hint: 'المشتريات وقيمتها الحالية', icon: Coins, emoji: '🟡' },
  { key: 'certificates', label: 'الشهادات البنكية', hint: 'العوائد ومواعيد الاستحقاق', icon: ScrollText, emoji: '🏦' },
  { key: 'investments', label: 'الاستثمارات', hint: 'الذهب والشهادات معاً', icon: Landmark, emoji: '📈' },
  { key: 'associations', label: 'الجمعيات', hint: 'الأقساط ودورك في القبض', icon: Users, emoji: '🤝' },
];

const STATE_KEY = ['onboarding'] as const;

function Progress({ step }: { step: number }) {
  return (
    <div>
      <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
        <span>
          الخطوة {step} من {STEPS.length}
        </span>
        <span className="text-slate-700 dark:text-slate-300">{STEPS[step - 1]}</span>
      </div>
      <ol className="mt-2 flex gap-1.5" aria-label="مراحل الإعداد">
        {STEPS.map((label, i) => (
          <li key={label} className="flex-1" aria-current={i + 1 === step ? 'step' : undefined}>
            <span className={cn('block h-1.5 rounded-full transition-colors', i + 1 <= step ? 'bg-brand-500' : 'bg-slate-200 dark:bg-slate-800')} />
            <span className="sr-only">{label}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function StepHeader({ icon: Icon, title, subtitle }: { icon: typeof Wallet; title: string; subtitle: string }) {
  return (
    <div className="mb-6 flex items-start gap-3">
      <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600 ring-1 ring-inset ring-brand-200/70 dark:bg-brand-500/10 dark:text-brand-400 dark:ring-brand-500/20">
        <Icon className="size-5" aria-hidden />
      </span>
      <div>
        <h1 className="text-xl font-extrabold tracking-tight text-slate-900 dark:text-white">{title}</h1>
        <p className="mt-0.5 text-sm leading-6 text-slate-500">{subtitle}</p>
      </div>
    </div>
  );
}

function Footer({ onBack, children }: { onBack?: () => void; children: ReactNode }) {
  return (
    <div className="mt-8 flex flex-col-reverse gap-2 border-t border-slate-100 pt-5 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
      {onBack ? (
        <Button variant="ghost" icon={<ArrowRight className="size-4" />} onClick={onBack}>
          رجوع
        </Button>
      ) : (
        <span />
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row">{children}</div>
    </div>
  );
}

export function OnboardingPage() {
  const { user, updateUser, logout } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: STATE_KEY, queryFn: () => api.get<OnboardingState>('/onboarding'), staleTime: Infinity });
  const prefsQuery = useNotificationPreferences();
  const savePrefs = useSaveNotificationPreferences();
  const [error, setError] = useState<string | null>(null);

  const [profile, setProfile] = useState({ fullName: '', displayName: '', country: 'EG' });
  const [tracking, setTracking] = useState<TrackingOption[]>([]);
  const [position, setPosition] = useState({ cash: '', bank: '', goldGrams: '', goldValue: '' });
  const [positionErrors, setPositionErrors] = useState<Record<string, string>>({});
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);

  // Fill the forms from what the server already has (resume).
  useEffect(() => {
    if (!q.data) return;
    setProfile({ fullName: q.data.profile.fullName ?? '', displayName: q.data.profile.displayName ?? '', country: q.data.profile.country });
    setTracking(q.data.tracking);
  }, [q.data]);
  useEffect(() => {
    if (prefsQuery.data) {
      const { channels: _c, ...p } = prefsQuery.data;
      setPrefs(p);
    }
  }, [prefsQuery.data]);

  const progress = useMutation({
    mutationFn: (body: unknown) => api.put<OnboardingState>('/onboarding', body),
    onSuccess: (s) => {
      qc.setQueryData(STATE_KEY, s);
      if (user) updateUser({ ...user, onboarding: { completed: s.completed, step: s.step } });
      setError(null);
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : 'تعذر الحفظ، تحقق من الاتصال وحاول مرة أخرى'),
  });
  const positionSave = useMutation({
    mutationFn: (body: unknown) => api.post<{ state: OnboardingState; created: string[] }>('/onboarding/initial-position', body),
  });
  const complete = useMutation({
    mutationFn: () => api.post<OnboardingState>('/onboarding/complete', {}),
    onSuccess: (s) => {
      qc.setQueryData(STATE_KEY, s);
      if (user) updateUser({ ...user, onboarding: { completed: true, step: 6 } });
      navigate('/', { replace: true });
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : 'تعذر الحفظ، حاول مرة أخرى'),
  });

  if (user?.onboarding.completed) return <Navigate to="/" replace />;
  if (q.isPending) return <FullPageSpinner />;
  if (q.isError) return <ErrorState message="تعذر تحميل الإعداد" onRetry={() => q.refetch()} />;

  const state = q.data;
  const step = state.step;
  const go = (next: number, extra: Record<string, unknown> = {}) => {
    const body = { step: next, ...extra };
    const parsed = onboardingProgressSchema.safeParse(body);
    if (!parsed.success) return setError('تحقق من البيانات المدخلة');
    progress.mutate(parsed.data);
  };
  const busy = progress.isPending || positionSave.isPending || savePrefs.isPending || complete.isPending;

  const savePosition = async () => {
    const parsed = initialPositionSchema.safeParse(position);
    if (!parsed.success) return setPositionErrors(issuesToFieldErrors(parsed.error.issues));
    setPositionErrors({});
    const anything = Object.values(parsed.data).some(Boolean);
    try {
      if (anything && !state.initialPositionSaved) await positionSave.mutateAsync(parsed.data);
      go(5, anything ? {} : { initialPositionSkipped: true });
    } catch (e) {
      if (e instanceof ApiError && e.fields) setPositionErrors(e.fields);
      setError(e instanceof ApiError ? e.message : 'تعذر حفظ الأرصدة');
    }
  };

  return (
    <main className="relative min-h-dvh overflow-hidden px-4 py-8 sm:py-12">
      <div className="pointer-events-none absolute -top-40 left-1/2 size-[40rem] -translate-x-1/2 rounded-full bg-brand-500/10 blur-3xl" aria-hidden />
      <div className="relative mx-auto w-full max-w-2xl">
        <div className="mb-6 flex items-center justify-between">
          <Brand />
          <button type="button" onClick={logout} className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200">
            <LogOut className="size-4" aria-hidden />
            تسجيل الخروج
          </button>
        </div>
        <Card className="animate-fade-in p-5 sm:p-8">
          <Progress step={step} />
          <div className="mt-8">
            {error && (
              <div className="mb-5">
                <FormAlert>{error}</FormAlert>
              </div>
            )}

            {step === 1 && (
              <>
                <div className="text-center">
                  <p className="text-4xl" aria-hidden>
                    👋
                  </p>
                  <h1 className="mt-3 text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl dark:text-white">أهلاً بك في مساحتك المالية</h1>
                  <p className="mx-auto mt-2 max-w-md text-sm leading-7 text-slate-500">
                    «مالي» يساعدك على فهم وضعك المالي بوضوح — كل بياناتك خاصة بك وحدك.
                  </p>
                </div>
                <ul className="mt-8 grid gap-2.5 sm:grid-cols-2">
                  {[
                    [TrendingUp, 'تتبع الدخل والمصروفات'],
                    [Coins, 'إدارة الذهب وقيمته الحالية'],
                    [ScrollText, 'الشهادات البنكية وعوائدها'],
                    [Landmark, 'متابعة استثماراتك'],
                    [Users, 'الجمعيات والسلف والديون'],
                    [Sparkles, 'فهم وضعك المالي بالتقارير'],
                  ].map(([Icon, label]) => {
                    const I = Icon as typeof Wallet;
                    return (
                      <li key={label as string} className="flex items-center gap-3 rounded-xl bg-slate-50 px-3.5 py-3 text-sm font-semibold text-slate-700 dark:bg-slate-800/50 dark:text-slate-200">
                        <I className="size-4 shrink-0 text-brand-600 dark:text-brand-400" aria-hidden />
                        {label as string}
                      </li>
                    );
                  })}
                </ul>
                <Footer>
                  <Button className="h-11 px-6" loading={busy} onClick={() => go(2)}>
                    ابدأ الآن
                    <ArrowLeft className="size-4" aria-hidden />
                  </Button>
                </Footer>
              </>
            )}

            {step === 2 && (
              <>
                <StepHeader icon={UserRound} title="بياناتك الأساسية" subtitle="نستخدمها لتخصيص الواجهة فقط. كل الحقول اختيارية." />
                <div className="grid gap-4 sm:grid-cols-2">
                  <TextField label="الاسم بالكامل" autoComplete="name" value={profile.fullName} onChange={(e) => setProfile({ ...profile, fullName: e.target.value })} maxLength={100} />
                  <TextField label="الاسم الظاهر" hint="كيف نناديك في التطبيق" value={profile.displayName} onChange={(e) => setProfile({ ...profile, displayName: e.target.value })} maxLength={40} />
                  <SelectField label="الدولة" value={profile.country} onChange={(e) => setProfile({ ...profile, country: e.target.value })}>
                    {COUNTRIES.map(([code, name]) => (
                      <option key={code} value={code}>
                        {name}
                      </option>
                    ))}
                  </SelectField>
                  <TextField label="العملة" value="جنيه مصري (EGP)" disabled hint="الحسابات حالياً بالجنيه المصري؛ عملات أخرى لاحقاً." />
                </div>
                <Footer onBack={() => go(1)}>
                  <Button variant="secondary" disabled={busy} onClick={() => go(3)}>
                    تخطي
                  </Button>
                  <Button className="h-11 px-6" loading={busy} onClick={() => go(3, { profile })}>
                    متابعة
                  </Button>
                </Footer>
              </>
            )}

            {step === 3 && (
              <>
                <StepHeader icon={Sparkles} title="ماذا تريد أن تتابع؟" subtitle="اختر كل ما يناسبك — لن نطلب منك إدخال أي مبالغ الآن." />
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {TRACKING.map((t) => {
                    const on = tracking.includes(t.key);
                    return (
                      <button
                        key={t.key}
                        type="button"
                        aria-pressed={on}
                        onClick={() => setTracking(on ? tracking.filter((x) => x !== t.key) : [...tracking, t.key])}
                        className={cn(
                          'flex items-center gap-3 rounded-xl border p-3.5 text-start transition-colors',
                          on
                            ? 'border-brand-500 bg-brand-50/70 ring-2 ring-brand-500/20 dark:bg-brand-500/10'
                            : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700/80 dark:hover:bg-slate-800/40',
                        )}
                      >
                        <span className="text-2xl" aria-hidden>
                          {t.emoji}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-bold text-slate-900 dark:text-white">{t.label}</span>
                          <span className="block text-xs text-slate-500">{t.hint}</span>
                        </span>
                        <span className={cn('grid size-5 shrink-0 place-items-center rounded-md border', on ? 'border-brand-500 bg-brand-500 text-white' : 'border-slate-300 dark:border-slate-600')}>
                          {on && <Check className="size-3.5" aria-hidden />}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <Footer onBack={() => go(2)}>
                  <Button className="h-11 px-6" loading={busy} onClick={() => go(4, { tracking })}>
                    متابعة
                  </Button>
                </Footer>
              </>
            )}

            {step === 4 && (
              <>
                <StepHeader icon={Wallet} title="وضعك المالي الحالي" subtitle="اختياري تماماً — يمكنك التخطي وإضافة كل شيء لاحقاً." />
                {state.initialPositionSaved ? (
                  <FormAlert tone="success">تم حفظ أرصدتك الافتتاحية. يمكنك تعديلها من صفحات المحافظ والذهب.</FormAlert>
                ) : (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <MoneyField label="النقدية الحالية (كاش)" value={position.cash} onChange={(e) => setPosition({ ...position, cash: e.target.value })} error={positionErrors.cash} />
                    <MoneyField label="رصيد البنك الحالي" value={position.bank} onChange={(e) => setPosition({ ...position, bank: e.target.value })} error={positionErrors.bank} />
                    <TextField
                      label="الذهب (بالجرام)"
                      inputMode="decimal"
                      dir="ltr"
                      placeholder="0.000"
                      className="text-left"
                      value={position.goldGrams}
                      onChange={(e) => setPosition({ ...position, goldGrams: e.target.value })}
                      error={positionErrors.goldGrams}
                    />
                    <MoneyField
                      label="قيمة الذهب الحالية"
                      hint="يُسجَّل كرصيد ذهب بتاريخ اليوم بهذه القيمة"
                      value={position.goldValue}
                      onChange={(e) => setPosition({ ...position, goldValue: e.target.value })}
                      error={positionErrors.goldValue}
                    />
                    <p className="text-xs leading-5 text-slate-500 sm:col-span-2">
                      الشهادات البنكية تُضاف من صفحة الشهادات بتفاصيلها (العائد ومواعيد الاستحقاق) لتصلك تذكيراتها بدقة.
                    </p>
                  </div>
                )}
                <Footer onBack={() => go(3)}>
                  {!state.initialPositionSaved && (
                    <Button variant="secondary" disabled={busy} onClick={() => go(5, { initialPositionSkipped: true })}>
                      تخطي الآن
                    </Button>
                  )}
                  <Button className="h-11 px-6" loading={busy} onClick={state.initialPositionSaved ? () => go(5) : savePosition}>
                    {state.initialPositionSaved ? 'متابعة' : 'حفظ ومتابعة'}
                  </Button>
                </Footer>
              </>
            )}

            {step === 5 && (
              <>
                <StepHeader icon={BellRing} title="الإشعارات" subtitle="اختر التذكيرات التي تريدها. يمكنك تغييرها لاحقاً من الإعدادات." />
                <PreferencesForm value={prefs} onChange={setPrefs} emailAvailable={prefsQuery.data?.channels.email ?? false} pushAvailable={prefsQuery.data?.channels.push ?? false} />
                <Footer onBack={() => go(4)}>
                  <Button variant="secondary" disabled={busy} onClick={() => go(6)}>
                    تخطي
                  </Button>
                  <Button
                    className="h-11 px-6"
                    loading={busy}
                    onClick={async () => {
                      try {
                        await savePrefs.mutateAsync(prefs);
                        go(6);
                      } catch {
                        setError('تعذر حفظ تفضيلات الإشعارات');
                      }
                    }}
                  >
                    حفظ ومتابعة
                  </Button>
                </Footer>
              </>
            )}

            {step === 6 && (
              <>
                <div className="text-center">
                  <span className="mx-auto grid size-14 place-items-center rounded-2xl bg-brand-500/10 text-brand-600 dark:text-brand-400">
                    <PartyPopper className="size-7" aria-hidden />
                  </span>
                  <h1 className="mt-4 text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl dark:text-white">مساحتك المالية جاهزة 🎉</h1>
                  <p className="mt-2 text-sm text-slate-500">{state.profile.displayName ? `يا ${state.profile.displayName}، ` : ''}هذا ما أعددناه لك:</p>
                </div>
                <ul className="mt-6 flex flex-col gap-2 text-sm">
                  <li className="flex items-center gap-2 rounded-xl bg-slate-50 px-4 py-3 dark:bg-slate-800/50">
                    <Check className="size-4 text-brand-600" aria-hidden />
                    {state.tracking.length
                      ? `تتابع: ${state.tracking.map((k) => TRACKING.find((t) => t.key === k)?.label).join('، ')}`
                      : 'لم تحدد ما تتابعه — كل الميزات متاحة لك'}
                  </li>
                  <li className="flex items-center gap-2 rounded-xl bg-slate-50 px-4 py-3 dark:bg-slate-800/50">
                    <Check className="size-4 text-brand-600" aria-hidden />
                    {state.initialPositionSaved ? 'تم حفظ أرصدتك الافتتاحية' : 'الأرصدة الافتتاحية: ستضيفها لاحقاً'}
                  </li>
                  <li className="flex items-center gap-2 rounded-xl bg-slate-50 px-4 py-3 dark:bg-slate-800/50">
                    <Check className="size-4 text-brand-600" aria-hidden />
                    {`الإشعارات: ${[prefs.inAppCertificates && 'الشهادات', prefs.inAppFinancial && 'التذكيرات المالية', prefs.inAppGeneral && 'العامة'].filter(Boolean).join('، ') || 'تنبيهات الأمان فقط'}`}
                  </li>
                </ul>
                <Footer onBack={() => go(5)}>
                  <Button className="h-11 px-6" loading={complete.isPending} onClick={() => complete.mutate()}>
                    الذهاب إلى لوحة التحكم
                    <ArrowLeft className="size-4" aria-hidden />
                  </Button>
                </Footer>
              </>
            )}
          </div>
        </Card>
      </div>
    </main>
  );
}
