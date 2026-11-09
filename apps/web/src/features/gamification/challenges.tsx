/**
 * Challenges center of the financial journey: the period's challenges
 * (daily, weekly, monthly, long-term), completed and expired ones, locked
 * ones with what unlocks them, the user's savings targets and the monthly
 * review. Progress is computed on the server from real records — nothing
 * here can complete a challenge.
 */
import { formatPercent } from '@pfm/shared';
import {
  CHALLENGE_CATEGORIES,
  CHALLENGE_CATEGORY_LABELS,
  CHALLENGE_DIFFICULTY_LABELS,
  CHALLENGE_KIND_LABELS,
  type ChallengeCategory,
  type ChallengeDifficulty,
  type ChallengeHistoryEntry,
  type ChallengeState,
  type GamificationSummary,
  type LockedChallenge,
  periodLabel,
  savingsGoalsSchema,
  today,
} from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { CalendarCheck2, CheckCircle2, ClipboardCheck, Clock, History, Lock, PiggyBank, ShieldCheck, Target } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Card, CardHeader } from '../../components/ui/Card';
import { MoneyField } from '../../components/ui/Field';
import { segment, segmented } from '../../components/ui/Filters';
import { EmptyState } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { useEntityForm } from '../settings/useEntityForm';
import { useCompleteMonthlyReview, useSaveSavingsGoals } from './hooks';
import { Progress, n } from './ui';
import { t } from '@pfm/shared';

const DIFFICULTY_TONE: Record<ChallengeDifficulty, string> = {
  easy: 'text-emerald-700 bg-emerald-50 ring-emerald-200 dark:text-emerald-300 dark:bg-emerald-500/10 dark:ring-emerald-500/25',
  medium: 'text-amber-700 bg-amber-50 ring-amber-200 dark:text-amber-300 dark:bg-amber-500/10 dark:ring-amber-500/25',
  hard: 'text-rose-700 bg-rose-50 ring-rose-200 dark:text-rose-300 dark:bg-rose-500/10 dark:ring-rose-500/25',
};
const chip = 'inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold ring-1 ring-inset';

const daysText = (d: number) => (d === 0 ? t('آخر يوم') : d === 1 ? t('متبقٍ يوم') : d === 2 ? t('متبقٍ يومان') : t('متبقٍ {0} {1}', [d, d <= 10 ? t('أيام') : t('يوماً')]));
const periodText = (key: string) => (/^\d{4}-\d{2}$/.test(key) ? periodLabel({ year: Number(key.slice(0, 4)), month: Number(key.slice(5, 7)) }) : key === 'once' ? '' : formatShortDate(key));
/** Just completed (this session's celebration). */
const fresh = (at: string | null) => at !== null && Date.now() - Date.parse(at) < 120_000;

function Meta({ category, difficulty, kind }: { category: ChallengeCategory; difficulty: ChallengeDifficulty; kind: ChallengeState['kind'] }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className={cn(chip, 'bg-slate-50 text-slate-600 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700')}>{CHALLENGE_CATEGORY_LABELS[category]}</span>
      <span className={cn(chip, DIFFICULTY_TONE[difficulty])}>{CHALLENGE_DIFFICULTY_LABELS[difficulty]}</span>
      <span className="text-[11px] font-semibold text-slate-400">{CHALLENGE_KIND_LABELS[kind]}</span>
    </div>
  );
}

export function ChallengeCard({ c }: { c: ChallengeState }) {
  const pct = Math.min(100, Math.floor((c.progress / c.target) * 100));
  const celebrate = c.completed && fresh(c.completedAt);
  return (
    <article
      aria-label={c.title}
      className={cn(
        'flex flex-col gap-3 rounded-2xl border p-4 transition',
        c.completed ? 'border-brand-200 bg-brand-50/50 dark:border-brand-500/25 dark:bg-brand-500/[0.06]' : 'border-slate-200/80 bg-white dark:border-slate-800 dark:bg-slate-900',
        celebrate && 'motion-safe:animate-pop-in ring-2 ring-brand-400/50',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Meta category={c.category} difficulty={c.difficulty} kind={c.kind} />
          <h4 className="mt-1.5 text-[15px] font-bold text-slate-900 dark:text-white">{c.title}</h4>
        </div>
        <span className="shrink-0 rounded-full bg-brand-50 px-2 py-0.5 text-xs font-bold text-brand-700 ring-1 ring-inset ring-brand-200 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/30">+{n(c.xp)}</span>
      </div>
      <p className="text-[13px] leading-6 text-slate-600 dark:text-slate-400">{c.description}</p>
      <div className="mt-auto">
        <Progress value={pct} tone={c.completed ? 'brand' : 'amber'} label={`${c.title}: ${formatPercent(pct, { maximumFractionDigits: 0 })}`} />
        <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-slate-500">
          {c.completed ? (
            <span className="inline-flex items-center gap-1 font-bold text-brand-700 dark:text-brand-400">
              <CheckCircle2 className="size-3.5" aria-hidden />{' '}{t('مكتمل')}{c.completedAt && <> · {formatShortDate(c.completedAt.slice(0, 10))}</>}
            </span>
          ) : (
            <span className="tabular-nums">
              {n(c.progress)} / {n(c.target)} {c.unit} · {pct}%
            </span>
          )}
          {!c.completed && c.daysLeft !== null && (
            <span className="inline-flex items-center gap-1">
              <Clock className="size-3" aria-hidden />
              {c.kind === 'daily' ? t('ينتهي اليوم') : daysText(c.daysLeft)}
            </span>
          )}
        </div>
        {c.startsOn && c.endsOn && c.kind !== 'daily' && (
          <p className="mt-1 text-[11px] text-slate-400">
            {t('من')}{' '}<span className="num">{formatShortDate(c.startsOn)}</span>{' '}{t('إلى')}{' '}<span className="num">{formatShortDate(c.endsOn)}</span>
          </p>
        )}
        {c.settlesAfterPeriod && !c.completed && <p className="mt-1 text-[11px] text-slate-500">{t('يُحتسب عند نهاية الشهر من سجلاتك الفعلية.')}</p>}
      </div>
    </article>
  );
}

function LockedCard({ c }: { c: LockedChallenge }) {
  return (
    <article aria-label={t('{0} (مقفل)', [c.title])} className="flex gap-3 rounded-2xl border border-dashed border-slate-200 p-4 dark:border-slate-700">
      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-slate-100 text-slate-400 dark:bg-slate-800">
        <Lock className="size-4" aria-hidden />
      </span>
      <div className="min-w-0">
        <Meta category={c.category} difficulty={c.difficulty} kind={c.kind} />
        <h4 className="mt-1 text-sm font-bold text-slate-700 dark:text-slate-200">
          {c.title} <span className="text-xs font-semibold text-slate-400">+{n(c.xp)}</span>
        </h4>
        <p className="text-xs leading-5 text-slate-500">{c.description}</p>
        <p className="mt-1 text-xs font-semibold text-amber-700 dark:text-amber-400">{c.reason}</p>
      </div>
    </article>
  );
}

function HistoryList({ items }: { items: ChallengeHistoryEntry[] }) {
  if (!items.length) return <EmptyState compact icon={<History />} title={t('لا يوجد سجل بعد')} description={t('التحديات المكتملة والمنتهية تظهر هنا.')} />;
  return (
    <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200/80 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
      {items.map((h) => (
        <li key={`${h.key}-${h.periodKey}`} className="flex items-center gap-3 px-4 py-3 text-sm">
          <span className={cn('grid size-8 shrink-0 place-items-center rounded-full', h.status === 'completed' ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300' : 'bg-slate-100 text-slate-400 dark:bg-slate-800')}>
            {h.status === 'completed' ? <CheckCircle2 className="size-4" aria-hidden /> : <Clock className="size-4" aria-hidden />}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold text-slate-800 dark:text-slate-100">{h.title}</p>
            <p className="text-xs text-slate-500">
              {CHALLENGE_KIND_LABELS[h.kind]}
              {periodText(h.periodKey) && <> · {periodText(h.periodKey)}</>} · {CHALLENGE_CATEGORY_LABELS[h.category]}
            </p>
          </div>
          {h.status === 'completed' ? (
            <span className="text-xs font-bold text-brand-700 dark:text-brand-400">+{n(h.xp)}</span>
          ) : (
            <span className="text-xs tabular-nums text-slate-400">
              {t('انتهى · {0}/{1}', [n(h.progress), n(h.target)])}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- savings targets + monthly review

function SavingsGoalsCard({ s }: { s: GamificationSummary }) {
  const g = s.goals;
  const save = useSaveSavingsGoals();
  const [editing, setEditing] = useState(false);
  const { form, set, errors, submit } = useEntityForm({
    monthlySavingsTarget: g.monthlyTargetNext ? (g.monthlyTargetNext.amount ?? '') : (g.monthlySavingsTarget ?? ''),
    emergencyFundTarget: g.emergencyFundTarget ?? '',
  });
  const onSubmit = submit(
    savingsGoalsSchema,
    (data) => save.mutateAsync(data),
    t('تم حفظ أهداف الادخار'),
    () => setEditing(false),
    (f) => ({ monthlySavingsTarget: f.monthlySavingsTarget || null, emergencyFundTarget: f.emergencyFundTarget || null }),
  );
  return (
    <Card>
      <CardHeader
        title={t('أهداف الادخار')}
        subtitle={t('خاصة بك وحدك — لا تظهر في لوحة المتصدرين')}
        icon={<PiggyBank className="size-4" />}
        actions={
          !editing && (
            <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
              {g.monthlySavingsTarget || g.emergencyFundTarget ? t('تعديل') : t('تحديد الأهداف')}
            </Button>
          )
        }
      />
      <div className="flex flex-col gap-3 p-4 text-sm">
        {g.savingsWallets === 0 && (
          <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
            {t('حدد محفظة ادخار من{0}', [' '])}
            <Link to="/wallets" className="font-semibold underline">
              {t('المحافظ')}
            </Link>{t('{0}(تعديل المحفظة ← «محفظة ادخار») لتُحسب إيداعاتك في تحديات الادخار.', [' '])}
          </p>
        )}
        {editing ? (
          <form noValidate onSubmit={onSubmit} className="flex flex-col gap-3">
            <MoneyField
              label={t('هدف الادخار الشهري')}
              value={form.monthlySavingsTarget}
              onChange={(e) => set('monthlySavingsTarget', e.target.value)}
              error={errors.monthlySavingsTarget}
              hint={g.monthlySavingsTarget ? t('التغيير يسري من الشهر القادم.') : t('يسري من هذا الشهر. اتركه فارغاً لإلغائه.')}
            />
            <MoneyField
              label={t('مبلغ صندوق الطوارئ')}
              value={form.emergencyFundTarget}
              onChange={(e) => set('emergencyFundTarget', e.target.value)}
              error={errors.emergencyFundTarget}
              hint={t('يُحسب ما تدّخره بعد تحديده.')}
            />
            <div className="flex justify-end gap-2">
              <Button data-cancel variant="secondary" size="sm" onClick={() => setEditing(false)} disabled={save.isPending}>
                {t('إلغاء')}
              </Button>
              <Button type="submit" size="sm" loading={save.isPending}>
                {t('حفظ')}
              </Button>
            </div>
          </form>
        ) : (
          <dl className="flex flex-col gap-3">
            <div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">{t('ادّخرت هذا الشهر')}</dt>
                <dd className="font-semibold text-slate-800 dark:text-slate-100">
                  {formatMoney(g.savedThisMonth)}
                  {g.monthlySavingsTarget && <span className="text-xs font-normal text-slate-400"> / {formatMoney(g.monthlySavingsTarget)}</span>}
                </dd>
              </div>
              {g.monthlySavingsTarget && (
                <Progress
                  className="mt-1.5 h-1.5"
                  value={Math.max(0, Math.min(100, (Number(g.savedThisMonth) / Number(g.monthlySavingsTarget)) * 100))}
                  label={t('التقدم نحو هدف الشهر')}
                />
              )}
              {g.monthlyTargetNext && (
                <p className="mt-1 text-[11px] text-slate-400">
                  {t('من {0}:', [periodText(g.monthlyTargetNext.from)])}{' '}{g.monthlyTargetNext.amount ? formatMoney(g.monthlyTargetNext.amount) : t('بدون هدف')}
                </p>
              )}
            </div>
            <div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">{t('صندوق الطوارئ')}</dt>
                <dd className="font-semibold text-slate-800 dark:text-slate-100">
                  {g.emergencyFundTarget ? (
                    <>
                      {formatMoney(g.emergencySaved)} <span className="text-xs font-normal text-slate-400">/ {formatMoney(g.emergencyFundTarget)}</span>
                    </>
                  ) : (
                    <span className="text-xs font-normal text-slate-400">{t('غير محدد')}</span>
                  )}
                </dd>
              </div>
              {g.emergencyPercent !== null && <Progress className="mt-1.5 h-1.5" value={g.emergencyPercent} label={t('صندوق الطوارئ {0}%', [g.emergencyPercent])} />}
            </div>
          </dl>
        )}
      </div>
    </Card>
  );
}

function MonthlyReviewCard({ s }: { s: GamificationSummary }) {
  const toast = useToast();
  const review = useCompleteMonthlyReview();
  const month = today().slice(0, 7);
  const done = s.reviewedMonths.includes(month);
  return (
    <Card>
      <CardHeader title={t('المراجعة الشهرية')} icon={<ClipboardCheck className="size-4" />} />
      <div className="flex flex-col gap-3 p-4 text-[13px] leading-6 text-slate-600 dark:text-slate-400">
        <p>
          {t('راجع{0}', [' '])}
          <Link to="/reports/monthly" className="font-semibold text-brand-700 hover:underline dark:text-brand-300">
            {t('التقرير الشهري')}
          </Link>{t('{0}والميزانية والتزاماتك القادمة، ثم سجّل أنك أنهيت المراجعة.', [' '])}
        </p>
        {done ? (
          <p className="inline-flex items-center gap-1.5 font-semibold text-brand-700 dark:text-brand-400">
            <CalendarCheck2 className="size-4" aria-hidden />{' '}{t('أنهيت مراجعة {0}', [periodText(month)])}
          </p>
        ) : (
          <Button
            size="sm"
            icon={<CalendarCheck2 className="size-4" />}
            loading={review.isPending}
            onClick={() =>
              review.mutate(
                { year: Number(month.slice(0, 4)), month: Number(month.slice(5, 7)) },
                { onSuccess: () => toast.success(t('تم تسجيل مراجعة الشهر')), onError: (e) => toast.error(e instanceof ApiError ? e.message : t('تعذر الحفظ')) },
              )
            }
          >
            {t('أنهيت مراجعة {0}', [periodText(month)])}
          </Button>
        )}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- the center

const VIEWS = [
  ['active', t('النشطة')],
  ['daily', t('اليومية')],
  ['weekly', t('الأسبوعية')],
  ['monthly', t('الشهرية')],
  ['once', t('طويلة المدى')],
  ['completed', t('المكتملة')],
  ['locked', t('المقفلة')],
  ['history', t('السجل')],
] as const;
type View = (typeof VIEWS)[number][0];

export function ChallengesCenter({ s }: { s: GamificationSummary }) {
  const [view, setView] = useState<View>('active');
  const [category, setCategory] = useState<ChallengeCategory | ''>('');
  const byCategory = <T extends { category: ChallengeCategory }>(list: T[]) => (category ? list.filter((c) => c.category === category) : list);
  const current = byCategory(s.challenges);
  const list =
    view === 'active'
      ? current.filter((c) => !c.completed)
      : view === 'completed'
        ? current.filter((c) => c.completed)
        : view === 'daily' || view === 'weekly' || view === 'monthly' || view === 'once'
          ? current.filter((c) => c.kind === view)
          : [];
  const activeCount = s.challenges.filter((c) => !c.completed).length;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className={cn(segmented, 'max-w-full overflow-x-auto')} role="tablist" aria-label={t('عرض التحديات')}>
            {VIEWS.map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={view === k} className={cn(segment(view === k), 'whitespace-nowrap')} onClick={() => setView(k)}>
                {label}
                {k === 'active' && activeCount > 0 && <span className="ms-1 tabular-nums text-[11px] opacity-70">{activeCount}</span>}
              </button>
            ))}
          </div>
          <select
            aria-label={t('التصنيف')}
            value={category}
            onChange={(e) => setCategory(e.target.value as ChallengeCategory | '')}
            className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <option value="">{t('كل التصنيفات')}</option>
            {CHALLENGE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CHALLENGE_CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
        </div>

        {view === 'locked' ? (
          byCategory(s.lockedChallenges).length ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {byCategory(s.lockedChallenges).map((c) => (
                <LockedCard key={c.key} c={c} />
              ))}
            </div>
          ) : (
            <EmptyState compact icon={<ShieldCheck />} title={t('كل التحديات متاحة لك')} />
          )
        ) : view === 'history' ? (
          <HistoryList items={byCategory(s.challengeHistory)} />
        ) : list.length ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {list.map((c) => (
              <ChallengeCard key={`${c.key}-${c.periodKey}`} c={c} />
            ))}
          </div>
        ) : (
          <EmptyState
            compact
            icon={<Target />}
            title={view === 'completed' ? t('لم تكمل تحدياً في هذه الفترة بعد') : t('لا توجد تحديات هنا الآن')}
            description={view === 'active' ? t('أحسنت! أكملت كل تحديات الفترة الحالية.') : undefined}
          />
        )}
        <p className="text-xs leading-5 text-slate-500">
          {t('التقدم يُحسب تلقائياً من سجلاتك الفعلية ولا يمكن إكمال تحدٍّ يدوياً. كل مكافأة تُمنح مرة واحدة لكل فترة، ولا تُسحب بعد منحها. لا يكافئ أي تحدٍّ الاقتراض أو زيادة الصرف.')}
        </p>
      </div>
      <div className="flex flex-col gap-4">
        <SavingsGoalsCard s={s} />
        <MonthlyReviewCard s={s} />
      </div>
    </div>
  );
}
