/**
 * Getting started («ابدأ هنا»), after the setup wizard:
 * - a checklist on the dashboard — a wallet, the first income and expense, a
 *   budget, one financial record — ticked from the account's own records, with
 *   the way to each, hidden with one click and shown again from Settings;
 * - a short tour of the main features, run once for a new account and
 *   replayed from Settings (/app?tour=1).
 * Both are kept on the account, so they resume on any device.
 */
import { type FirstUseHintId, GETTING_STARTED_STEPS, type GettingStartedState, type GettingStartedStep, type GettingStartedUpdate, t } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeftRight,
  Bell,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  History,
  Landmark,
  LayoutDashboard,
  type LucideIcon,
  PiggyBank,
  Search,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Button, buttonClass } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Modal } from '../../components/ui/Modal';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { isRtl } from '../../lib/locale';

const KEY = ['getting-started'] as const;

export const useGettingStarted = () => useQuery({ queryKey: KEY, queryFn: () => api.get<GettingStartedState>('/getting-started'), staleTime: 30_000 });

export function useGettingStartedUpdate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: GettingStartedUpdate) => api.patch<GettingStartedState>('/getting-started', input),
    onSuccess: (state) => qc.setQueryData(KEY, state),
  });
}

/**
 * First-use hints: remember one as shown — in the cache at once (a quick
 * return to the page doesn't show it again), then on the account. Calling it
 * again for the same hint does nothing. If saving fails, the hint stays
 * hidden for this session and may appear once more next time.
 */
export function useRememberHint() {
  const qc = useQueryClient();
  return useCallback(
    (id: FirstUseHintId) => {
      const current = qc.getQueryData<GettingStartedState>(KEY);
      if (!current || current.hintsSeen.includes(id)) return;
      qc.setQueryData<GettingStartedState>(KEY, { ...current, hintsSeen: [...current.hintsSeen, id] });
      api
        .patch<GettingStartedState>('/getting-started', { hintSeen: id })
        .then((state) => qc.setQueryData(KEY, state))
        .catch(() => undefined);
    },
    [qc],
  );
}

const STEPS: Record<GettingStartedStep, { icon: LucideIcon; title: string; hint: string; to: string; action: string }> = {
  wallet: { icon: Wallet, title: t('أضف محفظتك'), hint: t('كاش أو حساب بنكي برصيدها الحالي — منها تُحسب كل الأرصدة.'), to: '/settings/wallets', action: t('المحافظ') },
  income: { icon: TrendingUp, title: t('سجّل أول دخل'), hint: t('مرتب أو أي مبلغ دخل محفظتك.'), to: '/income', action: t('الدخل') },
  expense: { icon: TrendingDown, title: t('سجّل أول مصروف'), hint: t('أي مبلغ خرج — بتصنيفه، لترى أين تذهب فلوسك.'), to: '/expenses', action: t('المصروفات') },
  budget: { icon: PiggyBank, title: t('ضع ميزانية الشهر'), hint: t('حد لكل تصنيف، وتنبيه عند 25% و50% و75% و100%.'), to: '/budget', action: t('الميزانية') },
  record: {
    icon: Landmark,
    title: t('أضف سجلاً مالياً'),
    hint: t('شهادة بنكية أو جمعية أو ذهب أو سلفة أو دين أو بطاقة أو معاملة متكررة أو أصل.'),
    to: '/certificates',
    action: t('الشهادات'),
  },
};

/** The dashboard checklist (shown until done or hidden). */
export function GettingStartedCard() {
  const state = useGettingStarted();
  const update = useGettingStartedUpdate();
  const s = state.data;
  if (!s?.showChecklist) return null;
  const percent = Math.round((s.done / s.total) * 100);
  return (
    <Card className="overflow-hidden" data-getting-started>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-5 py-4 dark:border-slate-800/80">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-500/15 text-brand-700 dark:text-brand-400">
            <Sparkles className="size-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <h2 className="font-bold text-slate-900 dark:text-white">{t('ابدأ هنا')}</h2>
            <p className="text-[13px] text-slate-500 dark:text-slate-400">{t('{0} من {1} خطوات — يتقدم وحده مع ما تسجله.', [s.done, s.total])}</p>
          </div>
        </div>
        <Button variant="ghost" size="sm" icon={<X className="size-4" />} loading={update.isPending} onClick={() => update.mutate({ dismissed: true })}>
          {t('إخفاء')}
        </Button>
      </div>
      <div className="px-5 pt-4">
        <div
          className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={s.total}
          aria-valuenow={s.done}
          aria-label={t('التقدم')}
        >
          <div className="h-full rounded-full bg-brand-500 transition-[width]" style={{ width: `${percent}%` }} />
        </div>
      </div>
      <ol className="grid gap-2 p-4 sm:grid-cols-2 lg:grid-cols-5">
        {GETTING_STARTED_STEPS.map((k) => {
          const step = STEPS[k];
          const done = s.steps[k];
          const Icon = step.icon;
          return (
            <li key={k} className={cn('flex flex-col gap-2 rounded-xl border p-3', done ? 'border-emerald-200 bg-emerald-50/60 dark:border-emerald-500/20 dark:bg-emerald-500/[0.06]' : 'border-slate-200 dark:border-slate-800')}>
              <div className="flex items-center gap-2">
                {done ? <CheckCircle2 className="size-5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-label={t('تم')} /> : <Circle className="size-5 shrink-0 text-slate-300 dark:text-slate-600" aria-label={t('لم يتم بعد')} />}
                <Icon className="size-4 shrink-0 text-slate-400" aria-hidden />
                <span className={cn('text-sm font-semibold', done ? 'text-slate-500 line-through dark:text-slate-400' : 'text-slate-800 dark:text-slate-100')}>{step.title}</span>
              </div>
              <p className="text-xs leading-5 text-slate-500 dark:text-slate-400">{step.hint}</p>
              {!done && (
                <Link to={step.to} className={cn(buttonClass('secondary', 'sm'), 'mt-auto self-start')}>
                  {step.action}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

const TOUR: { icon: LucideIcon; title: string; body: string }[] = [
  { icon: LayoutDashboard, title: t('لوحة التحكم'), body: t('صورة شهرك في نظرة: الدخل والمصروفات والادخار، وأرصدة المحافظ والالتزامات، والتنبيهات المهمة.') },
  { icon: ArrowLeftRight, title: t('الدخل والمصروفات والتحويلات'), body: t('سجّل كل عملية في محفظتها؛ الأرصدة والتقارير تُحسب منها وحدها. زر «+» العائم يضيف أي عملية من أي صفحة.') },
  { icon: PiggyBank, title: t('الميزانية'), body: t('ضع حداً لكل تصنيف كل شهر، وتابع ما صرفته منه مع تنبيه عند الاقتراب منه.') },
  { icon: Landmark, title: t('سجلاتك المالية'), body: t('الشهادات وعوائدها، والجمعيات، والسلف والديون، والأقساط وبطاقات الائتمان، والذهب والأصول — كل منها بمواعيده وتذكيراته.') },
  { icon: Bell, title: t('الإشعارات والتذكيرات'), body: t('تذكيرات الأقساط والميزانية والشهادات والجمعيات والمعاملات المتكررة في مكان واحد، مع ما قرأته وما لم تقرأه.') },
  { icon: Search, title: t('البحث وسجل النشاط'), body: t('ابحث في كل سجلاتك من أعلى الصفحة أو بـ Ctrl+K، وراجع في «سجل النشاط» كل ما أضفته أو عدّلته أو حذفته.') },
];

/** The feature tour: by itself once for a new account, or on /app?tour=1 (replay from Settings). */
export function FeatureTour() {
  const state = useGettingStarted();
  const update = useGettingStartedUpdate();
  const [params, setParams] = useSearchParams();
  const replay = params.get('tour') === '1';
  const [open, setOpen] = useState(false);
  const [i, setI] = useState(0);

  useEffect(() => {
    if (replay || state.data?.showTour) {
      setI(0);
      setOpen(true);
    }
  }, [replay, state.data?.showTour]);

  const close = () => {
    setOpen(false);
    if (replay) {
      const next = new URLSearchParams(params);
      next.delete('tour');
      setParams(next, { replace: true });
    }
    if (!state.data?.tourSeen) update.mutate({ tourSeen: true });
  };

  const step = TOUR[i]!;
  const Icon = step.icon;
  const last = i === TOUR.length - 1;
  const Back = isRtl() ? ChevronRight : ChevronLeft;
  return (
    <Modal
      open={open}
      onClose={close}
      title={t('جولة سريعة في مالي')}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button variant="ghost" onClick={close}>
            {last ? t('إغلاق') : t('تخطي الجولة')}
          </Button>
          <div className="flex gap-2">
            {i > 0 && (
              <Button variant="secondary" icon={<Back className="size-4" />} onClick={() => setI(i - 1)}>
                {t('السابق')}
              </Button>
            )}
            <Button onClick={() => (last ? close() : setI(i + 1))}>{last ? t('ابدأ الاستخدام') : t('التالي')}</Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col items-center gap-4 py-2 text-center" aria-live="polite">
        <span className="grid size-16 place-items-center rounded-2xl bg-brand-500/15 text-brand-700 dark:text-brand-400">
          <Icon className="size-8" aria-hidden />
        </span>
        <div>
          <p className="text-xs font-semibold text-slate-400">{t('{0} من {1}', [i + 1, TOUR.length])}</p>
          <h3 className="mt-1 text-lg font-bold text-slate-900 dark:text-white">{step.title}</h3>
          <p className="mt-2 text-sm leading-7 text-slate-600 dark:text-slate-300">{step.body}</p>
        </div>
        <div className="flex gap-1.5" aria-hidden>
          {TOUR.map((_, k) => (
            <span key={k} className={cn('h-1.5 rounded-full transition-all', k === i ? 'w-6 bg-brand-500' : 'w-1.5 bg-slate-300 dark:bg-slate-700')} />
          ))}
        </div>
        {last && (
          <p className="flex items-center gap-1.5 text-xs text-slate-500">
            <History className="size-3.5" aria-hidden />
            {t('يمكنك إعادة الجولة في أي وقت من الإعدادات ← عن المنصة.')}
          </p>
        )}
      </div>
    </Modal>
  );
}

/** Settings: replay the tour, and bring the checklist back. */
export function GettingStartedSettings() {
  const state = useGettingStarted();
  const update = useGettingStartedUpdate();
  const s = state.data;
  return (
    <Card className="p-5">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-500/15 text-brand-700 dark:text-brand-400">
          <Sparkles className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="font-bold text-slate-900 dark:text-white">{t('ابدأ هنا')}</h3>
          <p className="mt-1 text-sm leading-6 text-slate-500 dark:text-slate-400">
            {s ? t('{0} من {1} خطوات البداية تمت.', [s.done, s.total]) : t('جولة سريعة في المزايا وقائمة بخطوات البداية.')}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Link to="/app?tour=1" className={buttonClass('secondary', 'sm')}>
              {t('إعادة الجولة')}
            </Link>
            {s && s.dismissed && !s.complete && (
              <Button size="sm" variant="secondary" loading={update.isPending} onClick={() => update.mutate({ dismissed: false })}>
                {t('إظهار قائمة البداية')}
              </Button>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}
