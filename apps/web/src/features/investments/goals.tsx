/**
 * Investment goals: a card per goal (current, target, remaining, a progress
 * bar, the target date and time left) and the create / edit form. Progress
 * is measured by the server from the same figures as the portfolio pages;
 * a goal is "completed" while it is reached and returns to active if the
 * figure falls again — unless you lock it as achieved.
 */
import {
  DIVIDEND_GOAL_PERIOD_LABELS,
  DIVIDEND_GOAL_PERIODS,
  type DividendGoalPeriod,
  INVESTMENT_GOAL_STATE_LABELS,
  INVESTMENT_GOAL_TYPE_HINTS,
  INVESTMENT_GOAL_TYPE_LABELS,
  INVESTMENT_GOAL_TYPES,
  type InvestmentGoal,
  type InvestmentGoalType,
  type InvestmentPortfolioSummary,
  investmentGoalSchema,
} from '@pfm/shared';
import { Archive, ArchiveRestore, Coins, Info, Lock, LockOpen, Pencil, PieChart, Trash2, TrendingUp, Wallet } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, type BadgeTone, MoneyText } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { useEntityForm } from '../settings/useEntityForm';
import { useInvestmentMutations } from './hooks';
import { ActionsMenu, type MenuAction } from './ui';
import { t as tl } from '@pfm/shared';
import { appLocale } from '@pfm/shared';

const TYPE_ICONS: Record<InvestmentGoalType, typeof Wallet> = { portfolio_value: Wallet, combined_value: PieChart, realized_profit: TrendingUp, dividend_income: Coins };
const STATE_TONES: Record<InvestmentGoal['state'], BadgeTone> = { active: 'brand', completed: 'success', archived: 'neutral' };

/** "80%" / "104.5%" — up to one decimal. */
export const goalPercent = (p: string | null) => (p === null ? '—' : `${Number(p).toLocaleString(appLocale(), { maximumFractionDigits: 1 })}%`);

/** Time left until the target date, in words. */
export function timeLeft(days: number | null): string | null {
  if (days === null) return null;
  if (days === 0) return tl('الموعد اليوم');
  const n = Math.abs(days);
  const span = n <= 60 ? `${n} ${n === 1 ? tl('يوم') : n === 2 ? tl('يومان') : n <= 10 ? tl('أيام') : tl('يوماً')}` : tl('{0} شهراً تقريباً', [Math.round(n / 30.44)]);
  return days > 0 ? tl('متبقٍ {0}', [span]) : tl('انتهى الموعد منذ {0}', [span]);
}

function scopeText(g: InvestmentGoal): string {
  if (g.goalType === 'portfolio_value') return g.portfolios[0]?.name ?? tl('المحفظة محذوفة');
  if (g.allPortfolios) return g.goalType === 'combined_value' ? tl('كل المحافظ النشطة') : tl('كل المحافظ');
  return g.portfolios.map((p) => p.name).join(tl('، '));
}

export function GoalCard({ goal: g, onEdit }: { goal: InvestmentGoal; onEdit: () => void }) {
  const { goalAction, removeGoal } = useInvestmentMutations();
  const toast = useToast();
  const [deleting, setDeleting] = useState(false);
  const Icon = TYPE_ICONS[g.goalType];
  const p = g.progress;
  const reachedLive = g.status === 'active' && g.state === 'completed';
  const run = (action: 'lock' | 'unlock' | 'archive' | 'restore', done: string) =>
    goalAction.mutateAsync({ id: g.id, action }).then(
      () => toast.success(done),
      (err: unknown) => toast.error(err instanceof ApiError ? err.message : tl('تعذر التنفيذ')),
    );
  const actions: MenuAction[] = [
    { key: 'edit', label: tl('تعديل'), icon: <Pencil />, onSelect: onEdit },
    ...(reachedLive ? [{ key: 'lock', label: tl('تثبيت كمُنجز'), icon: <Lock />, onSelect: () => run('lock', tl('تم تثبيت الهدف كمُنجز')) }] : []),
    ...(g.status === 'locked' ? [{ key: 'unlock', label: tl('إلغاء التثبيت'), icon: <LockOpen />, onSelect: () => run('unlock', tl('عاد الهدف للمتابعة')) }] : []),
    g.status === 'archived'
      ? { key: 'restore', label: tl('استعادة'), icon: <ArchiveRestore />, onSelect: () => run('restore', tl('تمت استعادة الهدف')) }
      : { key: 'archive', label: tl('أرشفة'), icon: <Archive />, onSelect: () => run('archive', tl('تمت أرشفة الهدف')) },
    { key: 'delete', label: tl('حذف'), icon: <Trash2 />, danger: true, onSelect: () => setDeleting(true) },
  ];
  const when = timeLeft(p.daysLeft);
  const late = p.daysLeft !== null && p.daysLeft < 0 && g.state === 'active';

  return (
    <article aria-labelledby={`goal-${g.id}`} className={cn('flex min-w-0 flex-col gap-3 rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800', g.state === 'archived' && 'opacity-75')}>
      <header className="flex items-start gap-3">
        <span className={cn('grid size-9 shrink-0 place-items-center rounded-xl', g.state === 'completed' ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300' : 'bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-300')}>
          <Icon className="size-4.5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h3 id={`goal-${g.id}`} className="truncate font-bold text-slate-900 dark:text-white">
            {g.name}
          </h3>
          <p className="truncate text-xs text-slate-500">
            {INVESTMENT_GOAL_TYPE_LABELS[g.goalType]}
            {g.dividendPeriod ? ` · ${DIVIDEND_GOAL_PERIOD_LABELS[g.dividendPeriod]}` : ''} · {scopeText(g)}
          </p>
        </div>
        <Badge tone={STATE_TONES[g.state]}>
          {g.status === 'locked' && <Lock className="size-3" aria-hidden />}
          {INVESTMENT_GOAL_STATE_LABELS[g.state]}
        </Badge>
        <ActionsMenu label={tl('إجراءات {0}', [g.name])} actions={actions} className="-me-1.5 -mt-1" />
      </header>

      <div>
        <p className="flex flex-wrap items-baseline gap-x-2">
          {p.current === null ? <span className="text-lg font-bold text-slate-400">{tl('غير متاح')}</span> : <MoneyText value={p.current} className="text-xl font-bold text-slate-900 dark:text-white" />}
          <span className="text-xs text-slate-500">
            {tl('من')}{' '}<MoneyText value={g.targetAmount} />
          </span>
        </p>
        <div
          role="progressbar"
          aria-label={tl('نسبة الإنجاز: {0}', [g.name])}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(p.bar)}
          aria-valuetext={p.percent === null ? tl('غير متاح') : goalPercent(p.percent)}
          className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"
        >
          <div className={cn('h-full rounded-full transition-[width]', g.state === 'completed' ? 'bg-emerald-500' : g.state === 'archived' ? 'bg-slate-400' : 'bg-brand-600 dark:bg-brand-400')} style={{ width: `${p.bar}%` }} />
        </div>
        <p className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
          <span className="num font-bold">{goalPercent(p.percent)}</span>
          {p.remaining !== null && (
            <span>
              {p.reached ? (
                tl('بلغ المستهدف')
              ) : (
                <>
                  {tl('المتبقي')}{' '}<MoneyText value={p.remaining} className="font-semibold" />
                </>
              )}
            </span>
          )}
        </p>
      </div>

      {(g.targetDate || g.status === 'locked' || reachedLive) && (
        <div className="flex flex-col gap-1 text-xs text-slate-500">
          {g.targetDate && (
            <p className={cn(late && 'font-semibold text-amber-700 dark:text-amber-300')}>
              {tl('الموعد المستهدف {0}{1}', [formatShortDate(g.targetDate), when ? ` · ${when}` : ''])}
            </p>
          )}
          {g.status === 'locked' && g.lockedAt && g.lockedAmount && (
            <p>
              {tl('مثبّت كمُنجز منذ {0} عند', [formatShortDate(g.lockedAt.slice(0, 10))])}{' '}<MoneyText value={g.lockedAmount} />
            </p>
          )}
          {reachedLive && <p>{tl('بلغ المستهدف الآن، وقد يتغير مع الأسعار. ثبّته كمُنجز من القائمة إن أردت.')}</p>}
        </div>
      )}

      {g.caveats.length > 0 && (
        <ul className="flex flex-col gap-1 text-[11px] leading-5 text-amber-700 dark:text-amber-300">
          {g.caveats.map((c) => (
            <li key={c} className="flex items-start gap-1.5">
              <Info className="mt-0.5 size-3 shrink-0" aria-hidden /> {c}
            </li>
          ))}
        </ul>
      )}

      <details className="group mt-auto text-[11px] leading-5 text-slate-500">
        <summary className="w-fit cursor-pointer select-none font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white">{tl('كيف يُحسب؟')}</summary>
        <p className="mt-1">{g.basis}</p>
        {g.notes && <p className="mt-1 whitespace-pre-line text-slate-600 dark:text-slate-300">{tl('ملاحظاتك: {0}', [g.notes])}</p>}
      </details>

      <ConfirmDialog
        open={deleting}
        title={tl('حذف «{0}»؟', [g.name])}
        message={tl('يُحذف الهدف فقط. لا تتأثر أي محفظة أو عملية أو رصيد.')}
        confirmLabel={tl('حذف')}
        busy={removeGoal.isPending}
        onCancel={() => setDeleting(false)}
        onConfirm={() =>
          removeGoal.mutateAsync(g.id).then(
            () => (setDeleting(false), toast.success(tl('تم حذف الهدف'))),
            (err: unknown) => (setDeleting(false), toast.error(err instanceof ApiError ? err.message : tl('تعذر الحذف'))),
          )
        }
      />
    </article>
  );
}

// ---------------------------------------------------------------- form

export function GoalModal({ goal, portfolios, onClose }: { goal?: InvestmentGoal; portfolios: InvestmentPortfolioSummary[]; onClose: () => void }) {
  const { createGoal, updateGoal } = useInvestmentMutations();
  const { form, set, errors, submit } = useEntityForm({
    name: goal?.name ?? '',
    goalType: (goal?.goalType ?? 'portfolio_value') as InvestmentGoalType,
    targetAmount: goal?.targetAmount ?? '',
    targetDate: goal?.targetDate ?? '',
    startDate: goal?.startDate ?? '',
    dividendPeriod: (goal?.dividendPeriod ?? 'monthly_average') as DividendGoalPeriod,
    portfolioIds: goal?.portfolios.map((p) => p.id) ?? (portfolios.length === 1 ? [portfolios[0]!.portfolio.id] : []),
    notes: goal?.notes ?? '',
  });
  const busy = createGoal.isPending || updateGoal.isPending;
  const t = form.goalType;
  const single = t === 'portfolio_value';
  // Archived portfolios only where history counts (realized profit, dividends), or already selected.
  const choices = portfolios.filter((s) => s.portfolio.status === 'active' || t === 'realized_profit' || t === 'dividend_income' || form.portfolioIds.includes(s.portfolio.id));
  const prepare = (f: typeof form) => ({
    ...f,
    dividendPeriod: f.goalType === 'dividend_income' ? f.dividendPeriod : null,
    portfolioIds: f.goalType === 'portfolio_value' ? f.portfolioIds.slice(0, 1) : f.portfolioIds,
  });
  const onSubmit = submit(
    investmentGoalSchema,
    (data) => (goal ? updateGoal.mutateAsync({ id: goal.id, body: data }) : createGoal.mutateAsync(data)),
    goal ? tl('تم حفظ الهدف') : tl('تمت إضافة الهدف'),
    onClose,
    prepare,
  );
  const toggle = (id: number) => set('portfolioIds', form.portfolioIds.includes(id) ? form.portfolioIds.filter((x) => x !== id) : [...form.portfolioIds, id]);
  const amountLabel = t === 'dividend_income' ? (form.dividendPeriod === 'monthly_average' ? tl('الدخل الشهري المستهدف') : tl('إجمالي التوزيعات المستهدف')) : t === 'realized_profit' ? tl('صافي الربح المحقق المستهدف') : tl('القيمة المستهدفة');

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      title={goal ? tl('تعديل {0}', [goal.name]) : tl('هدف استثماري جديد')}
      description={tl('الهدف للمتابعة فقط: لا يسجّل عمليات ولا يحرّك أي رصيد.')}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {tl('إلغاء')}
          </Button>
          <Button type="submit" form="goal-form" loading={busy}>
            {goal ? tl('حفظ') : tl('إضافة')}
          </Button>
        </>
      }
    >
      <form id="goal-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <TextField label={tl('اسم الهدف')} required maxLength={80} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} placeholder={tl('مثال: محفظة بقيمة 100 ألف')} />
        <SelectField label={tl('نوع الهدف')} required value={t} onChange={(e) => set('goalType', e.target.value as InvestmentGoalType)} error={errors.goalType} hint={INVESTMENT_GOAL_TYPE_HINTS[t]}>
          {INVESTMENT_GOAL_TYPES.map((x) => (
            <option key={x} value={x}>
              {INVESTMENT_GOAL_TYPE_LABELS[x]}
            </option>
          ))}
        </SelectField>
        {t === 'dividend_income' && (
          <SelectField label={tl('فترة الحساب')} required value={form.dividendPeriod} onChange={(e) => set('dividendPeriod', e.target.value as DividendGoalPeriod)} error={errors.dividendPeriod}>
            {DIVIDEND_GOAL_PERIODS.map((x) => (
              <option key={x} value={x}>
                {DIVIDEND_GOAL_PERIOD_LABELS[x]}
              </option>
            ))}
          </SelectField>
        )}
        <MoneyField label={amountLabel} required value={form.targetAmount} onChange={(e) => set('targetAmount', e.target.value)} error={errors.targetAmount} />

        {single ? (
          <SelectField label={tl('المحفظة')} required value={String(form.portfolioIds[0] ?? '')} onChange={(e) => set('portfolioIds', e.target.value ? [Number(e.target.value)] : [])} error={errors.portfolioIds}>
            <option value="">{tl('اختر المحفظة')}</option>
            {choices.map((s) => (
              <option key={s.portfolio.id} value={s.portfolio.id}>
                {s.portfolio.name}
                {s.portfolio.status === 'archived' ? tl(' (مؤرشفة)') : ''}
              </option>
            ))}
          </SelectField>
        ) : (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">{tl('المحافظ')}</legend>
            <p className="text-xs text-slate-500">{form.portfolioIds.length === 0 ? (t === 'combined_value' ? tl('بدون اختيار: كل المحافظ النشطة.') : tl('بدون اختيار: كل المحافظ.')) : tl('{0} محفظة مختارة.', [form.portfolioIds.length])}</p>
            <div className="flex flex-wrap gap-2">
              {choices.map((s) => {
                const on = form.portfolioIds.includes(s.portfolio.id);
                return (
                  <label
                    key={s.portfolio.id}
                    className={cn(
                      'flex cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-sm ring-1 transition has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-brand-500',
                      on ? 'bg-brand-50 font-semibold text-brand-800 ring-brand-300 dark:bg-brand-500/10 dark:text-brand-200 dark:ring-brand-500/40' : 'text-slate-600 ring-slate-200 hover:bg-slate-50 dark:text-slate-300 dark:ring-slate-700 dark:hover:bg-slate-800',
                    )}
                  >
                    <input type="checkbox" className="size-4 accent-brand-600" checked={on} onChange={() => toggle(s.portfolio.id)} />
                    {s.portfolio.name}
                    {s.portfolio.status === 'archived' && <span className="text-xs font-normal text-slate-400">{tl('(مؤرشفة)')}</span>}
                  </label>
                );
              })}
            </div>
            {errors.portfolioIds && <p className="text-xs text-rose-600 dark:text-rose-400">{errors.portfolioIds}</p>}
          </fieldset>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          {(t === 'realized_profit' || (t === 'dividend_income' && form.dividendPeriod === 'since_start')) && (
            <TextField
              type="date"
              label={t === 'realized_profit' ? tl('احسب المبيعات من تاريخ') : tl('تاريخ البدء')}
              required={t === 'dividend_income'}
              value={form.startDate}
              onChange={(e) => set('startDate', e.target.value)}
              error={errors.startDate}
              hint={t === 'realized_profit' ? tl('اختياري؛ بدون تاريخ تُحسب كل المبيعات.') : undefined}
            />
          )}
          <TextField type="date" label={tl('الموعد المستهدف (اختياري)')} value={form.targetDate} onChange={(e) => set('targetDate', e.target.value)} error={errors.targetDate} />
        </div>
        <TextAreaField label={tl('ملاحظات (اختياري)')} rows={2} maxLength={500} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}
