/**
 * Savings goals: each goal's progress and pace, contributions and
 * withdrawals with their history, and pause / complete / cancel / reopen.
 * Amounts stay in each goal's own currency (totals per currency).
 */
import {
  GOAL_ACTIONS_BY_STATUS,
  GOAL_ENTRY_LABELS,
  GOAL_STATUS_LABELS,
  type GoalAction,
  type GoalEntryKind,
  type GoalItem,
  type GoalStatus,
  t,
} from '@pfm/shared';
import { ArrowDownToLine, ArrowUpFromLine, CalendarClock, Flag, Goal, Pencil, Plus, Trash2, TrendingUp } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Button } from '../components/ui/Button';
import { Badge, type BadgeTone, Card, CardHeader, MoneyText } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { Modal } from '../components/ui/Modal';
import { EmptyState, ErrorState, Skeleton, SkeletonCards } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { EntryFormModal, GoalFormModal, Note } from '../features/goals/forms';
import { useGoal, useGoalMutations, useGoals } from '../features/goals/hooks';
import { Segmented } from '../features/payday/forms';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatDate } from '../lib/format';
import { formatMoney } from '../lib/money';

type Filter = 'open' | 'completed' | 'cancelled' | 'all';

const STATUS_TONE: Record<GoalStatus, BadgeTone> = { active: 'brand', paused: 'warning', completed: 'success', cancelled: 'neutral' };

const ACTION_LABELS: Record<GoalAction, () => string> = {
  pause: () => t('إيقاف مؤقت'),
  resume: () => t('استئناف'),
  complete: () => t('تحديد كمكتمل'),
  cancel: () => t('إلغاء الهدف'),
  reopen: () => t('إعادة فتح'),
};

const clamp = (percent: string) => Math.min(100, Math.max(0, Number(percent)));

function Progress({ goal, large = false }: { goal: GoalItem; large?: boolean }) {
  const done = goal.figures.reached;
  return (
    <div className={cn('overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800', large ? 'h-3' : 'h-2')} role="progressbar" aria-valuenow={clamp(goal.figures.percent)} aria-valuemin={0} aria-valuemax={100} aria-label={goal.name}>
      <div className={cn('h-full rounded-full transition-[width]', done ? 'bg-emerald-500' : goal.status === 'active' ? 'bg-brand-600 dark:bg-brand-500' : 'bg-slate-400')} style={{ width: `${clamp(goal.figures.percent)}%` }} />
    </div>
  );
}

/** "In 120 days" / "Today" / "12 days ago". */
function daysText(days: number) {
  return days === 0 ? t('اليوم') : days > 0 ? t('باقٍ {0} يوم', [days]) : t('منذ {0} يوم', [-days]);
}

function PaceLine({ goal }: { goal: GoalItem }) {
  const f = goal.figures;
  if (f.reached) return <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">{t('وصلت إلى هدفك 🎉')}</p>;
  if (goal.status !== 'active') return null;
  if (f.requiredMonthly)
    return (
      <p className="text-xs text-slate-500">
        {t('تحتاج شهرياً')}: <MoneyText value={f.requiredMonthly} currency={goal.currency} className="font-semibold text-slate-700 dark:text-slate-200" />
      </p>
    );
  if (f.daysLeft !== null && f.daysLeft < 0) return <p className="text-xs font-semibold text-rose-600 dark:text-rose-400">{t('فات الموعد المستهدف')}</p>;
  return null;
}

function GoalCard({ goal, onOpen, onEntry }: { goal: GoalItem; onOpen: () => void; onEntry: (kind: GoalEntryKind) => void }) {
  const f = goal.figures;
  return (
    <Card className="flex flex-col gap-4 p-5" data-goal={goal.id}>
      <button type="button" onClick={onOpen} className="flex flex-col gap-3 text-start">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="truncate text-[15px] font-bold text-slate-900 dark:text-white">{goal.name}</h3>
            {goal.targetDate && (
              <p className="mt-0.5 flex items-center gap-1 text-xs text-slate-500">
                <CalendarClock className="size-3.5" aria-hidden />
                {formatDate(goal.targetDate)}
                {f.daysLeft !== null && goal.status === 'active' && !f.reached && <span>· {daysText(f.daysLeft)}</span>}
              </p>
            )}
          </div>
          <Badge tone={STATUS_TONE[goal.status]}>{GOAL_STATUS_LABELS[goal.status]()}</Badge>
        </div>
        <div className="flex items-end justify-between gap-2">
          <div>
            <MoneyText value={f.saved} currency={goal.currency} className="text-xl font-extrabold text-slate-900 dark:text-white" />
            <p className="text-xs text-slate-500">
              {t('من أصل')} <MoneyText value={goal.targetAmount} currency={goal.currency} />
            </p>
          </div>
          <span className="num text-lg font-bold text-slate-700 dark:text-slate-200">{Math.floor(Number(f.percent))}%</span>
        </div>
        <Progress goal={goal} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-slate-500">
            {t('المتبقي')}: <MoneyText value={f.remaining} currency={goal.currency} className="font-semibold text-slate-700 dark:text-slate-200" />
          </p>
          <PaceLine goal={goal} />
        </div>
      </button>
      {goal.status !== 'cancelled' && (
        <div className="flex gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
          {goal.status === 'active' && (
            <Button size="sm" icon={<ArrowDownToLine className="size-4" />} onClick={() => onEntry('contribution')}>
              {t('إيداع')}
            </Button>
          )}
          <Button size="sm" variant="secondary" icon={<ArrowUpFromLine className="size-4" />} onClick={() => onEntry('withdrawal')} disabled={!Number(f.saved)}>
            {t('سحب')}
          </Button>
        </div>
      )}
    </Card>
  );
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/50">
      <p className="text-xs text-slate-500">{label}</p>
      <div className="mt-1 text-sm font-bold text-slate-900 dark:text-white">{children}</div>
    </div>
  );
}

function GoalDetailsModal({ id, onClose, onEdit, onEntry }: { id: number; onClose: () => void; onEdit: (g: GoalItem) => void; onEntry: (g: GoalItem, kind: GoalEntryKind) => void }) {
  const toast = useToast();
  const q = useGoal(id);
  const { setStatus, remove, removeEntry } = useGoalMutations();
  const [confirm, setConfirm] = useState<{ kind: 'goal' } | { kind: 'entry'; entryId: number } | null>(null);
  const g = q.data;
  const fail = (e: unknown) => toast.error(e instanceof ApiError ? e.message : t('تعذر الحفظ'));
  const act = (action: GoalAction) =>
    setStatus.mutate({ id, action }, { onSuccess: () => toast.success(t('تم تحديث حالة الهدف')), onError: fail });
  const f = g?.figures;
  return (
    <Modal open onClose={onClose} size="lg" title={g?.name ?? t('الهدف')} description={g?.description ?? undefined}>
      {q.isError ? (
        <ErrorState message={t('تعذر تحميل الهدف')} onRetry={() => q.refetch()} />
      ) : !g || !f ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <div className="flex items-end justify-between gap-2">
              <div>
                <MoneyText value={f.saved} currency={g.currency} className="text-2xl font-extrabold text-slate-900 dark:text-white" />
                <span className="ms-1 text-sm text-slate-500">
                  {t('من أصل')} <MoneyText value={g.targetAmount} currency={g.currency} />
                </span>
              </div>
              <Badge tone={STATUS_TONE[g.status]}>{GOAL_STATUS_LABELS[g.status]()}</Badge>
            </div>
            <Progress goal={g} large />
            <p className="num text-xs text-slate-500">{t('{0}% من الهدف', [f.percent])}</p>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label={t('المتبقي')}>
              <MoneyText value={f.remaining} currency={g.currency} />
            </Stat>
            <Stat label={t('الموعد المستهدف')}>{g.targetDate ? formatDate(g.targetDate) : t('بدون موعد')}</Stat>
            <Stat label={t('تحتاج يومياً')}>{f.requiredDaily ? <MoneyText value={f.requiredDaily} currency={g.currency} /> : '—'}</Stat>
            <Stat label={t('تحتاج شهرياً')}>{f.requiredMonthly ? <MoneyText value={f.requiredMonthly} currency={g.currency} /> : '—'}</Stat>
          </div>

          {g.status === 'active' && !f.reached && (
            <Note>
              {f.averageMonthly
                ? f.projectedDate
                  ? f.onTrack === false
                    ? t('بمعدل ادخارك الحالي ({0} شهرياً) تصل في {1} — بعد موعدك. زد ادخارك الشهري لتصل في الموعد.', [formatMoneyText(f.averageMonthly, g.currency), formatDate(f.projectedDate)])
                    : t('بمعدل ادخارك الحالي ({0} شهرياً) تصل في {1}.', [formatMoneyText(f.averageMonthly, g.currency), formatDate(f.projectedDate)])
                  : t('سجّل إيداعات أكثر لنقدّر متى تصل.')
                : g.targetDate
                  ? t('ادخر المبلغ الشهري المطلوب لتصل في موعدك؛ سنقدّر موعد وصولك بعد أسبوع من الإيداعات.')
                  : t('أضف موعداً مستهدفاً لنحسب لك ما تحتاجه يومياً وشهرياً.')}
            </Note>
          )}

          <section aria-label={t('مراحل الهدف')}>
            <h3 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-slate-800 dark:text-slate-100">
              <Flag className="size-4" aria-hidden />
              {t('مراحل الهدف')}
            </h3>
            <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {f.milestones.map((m) => (
                <li key={m.percent} className={cn('rounded-xl p-3 ring-1 ring-inset', m.reached ? 'bg-emerald-50 ring-emerald-200 dark:bg-emerald-500/10 dark:ring-emerald-500/20' : 'ring-slate-200 dark:ring-slate-800')}>
                  <p className="num text-sm font-bold text-slate-900 dark:text-white">{m.percent}%</p>
                  <MoneyText value={m.amount} currency={g.currency} className="text-xs text-slate-500" />
                  <p className="mt-1 text-[11px] leading-5 text-slate-500">
                    {m.reached ? (m.reachedOn ? t('تحققت في {0}', [formatDate(m.reachedOn)]) : t('بلغتها')) : m.expectedOn ? t('متوقعة في {0}', [formatDate(m.expectedOn)]) : t('لم تتحقق بعد')}
                  </p>
                </li>
              ))}
            </ol>
          </section>

          <div className="flex flex-wrap gap-2">
            {g.status === 'active' && (
              <Button size="sm" icon={<ArrowDownToLine className="size-4" />} onClick={() => onEntry(g, 'contribution')}>
                {t('إيداع')}
              </Button>
            )}
            {g.status !== 'cancelled' && (
              <Button size="sm" variant="secondary" icon={<ArrowUpFromLine className="size-4" />} onClick={() => onEntry(g, 'withdrawal')} disabled={!Number(f.saved)}>
                {t('سحب')}
              </Button>
            )}
            <Button size="sm" variant="secondary" icon={<Pencil className="size-4" />} onClick={() => onEdit(g)}>
              {t('تعديل')}
            </Button>
            {GOAL_ACTIONS_BY_STATUS[g.status].map((a) => (
              <Button key={a} size="sm" variant={a === 'cancel' ? 'ghost' : 'secondary'} onClick={() => act(a)} loading={setStatus.isPending && setStatus.variables?.action === a}>
                {ACTION_LABELS[a]()}
              </Button>
            ))}
            {g.entries === 0 && (
              <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setConfirm({ kind: 'goal' })}>
                {t('حذف')}
              </Button>
            )}
          </div>

          <section aria-label={t('سجل الإيداعات والسحوبات')}>
            <h3 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t('سجل الإيداعات والسحوبات')}</h3>
            {g.history.length === 0 ? (
              <EmptyState compact icon={<TrendingUp />} title={t('لا إيداعات بعد')} description={t('سجّل أول إيداع لترى تقدمك هنا.')} />
            ) : (
              <ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-inset ring-slate-200 dark:divide-slate-800 dark:ring-slate-800">
                {g.history.map((e) => (
                  <li key={e.id} className="flex items-center gap-3 px-3 py-2.5">
                    <span className={cn('grid size-8 shrink-0 place-items-center rounded-lg', e.kind === 'contribution' ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10' : 'bg-amber-50 text-amber-600 dark:bg-amber-500/10')}>
                      {e.kind === 'contribution' ? <ArrowDownToLine className="size-4" /> : <ArrowUpFromLine className="size-4" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                        {GOAL_ENTRY_LABELS[e.kind]()}
                        {e.walletName && <span className="font-normal text-slate-500"> · {e.kind === 'contribution' ? t('من {0}', [e.walletName]) : t('إلى {0}', [e.walletName])}</span>}
                      </p>
                      <p className="truncate text-xs text-slate-500">
                        {formatDate(e.date)}
                        {e.notes ? ` · ${e.notes}` : ''}
                        {!e.transferId ? ` · ${t('تسجيل فقط')}` : ''}
                      </p>
                    </div>
                    <div className="text-end">
                      <MoneyText value={e.kind === 'contribution' ? e.amount : `-${e.amount}`} signed currency={g.currency} className={cn('text-sm font-bold', e.kind === 'contribution' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400')} />
                      <p className="text-[11px] text-slate-400">
                        {t('الرصيد')}: <MoneyText value={e.savedAfter} currency={g.currency} />
                      </p>
                    </div>
                    <Button size="icon-sm" variant="ghost" aria-label={t('حذف')} title={t('حذف')} onClick={() => setConfirm({ kind: 'entry', entryId: e.id })}>
                      <Trash2 className="size-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.kind === 'goal' ? t('حذف الهدف؟') : t('حذف العملية؟')}
        message={
          confirm?.kind === 'goal'
            ? t('يُحذف الهدف نهائياً. (الهدف الذي له إيداعات يُلغى بدلاً من حذفه ليبقى سجله.)')
            : t('تُحذف العملية من سجل الهدف، ومعها التحويل الذي سجّلته إن وجد — فتعود أرصدة المحافظ كما كانت.')
        }
        confirmLabel={t('حذف')}
        busy={remove.isPending || removeEntry.isPending}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (confirm?.kind === 'goal')
            remove.mutate(id, {
              onSuccess: () => {
                toast.success(t('تم حذف الهدف'));
                onClose();
              },
              onError: fail,
              onSettled: () => setConfirm(null),
            });
          else if (confirm?.kind === 'entry')
            removeEntry.mutate({ id, entryId: confirm.entryId }, { onSuccess: () => toast.success(t('تم حذف العملية من الهدف')), onError: fail, onSettled: () => setConfirm(null) });
        }}
      />
    </Modal>
  );
}

const formatMoneyText = (value: string, currency: string) => formatMoney(value, { currency });

export function GoalsPage() {
  const q = useGoals();
  const [searchParams] = useSearchParams();
  const [filter, setFilter] = useState<Filter>('open');
  const [form, setForm] = useState<{ goal?: GoalItem } | null>(null);
  const [entry, setEntry] = useState<{ goal: GoalItem; kind: GoalEntryKind } | null>(null);
  // A calendar link (/goals?goal=12) opens that goal directly.
  const [detailsId, setDetailsId] = useState<number | null>(() => Number(searchParams.get('goal')) || null);

  const goals = q.data?.goals ?? [];
  const shown = goals.filter((g) => (filter === 'all' ? true : filter === 'open' ? g.status === 'active' || g.status === 'paused' : g.status === filter));
  const add = (
    <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
      {t('هدف جديد')}
    </Button>
  );

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm leading-6 text-slate-500">{t('ادخر لما يهمك — سيارة أو هاتف أو صندوق طوارئ — وتابع تقدمك وما تحتاجه شهرياً لتصل في موعدك. الهدف منفصل عن أرصدة محافظك إلا إذا نقلت المال إليه بتحويل.')}</p>
        {goals.length > 0 && add}
      </div>

      {q.isLoading ? (
        <SkeletonCards count={3} cardClassName="h-48" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" />
      ) : q.isError ? (
        <ErrorState message={t('تعذر تحميل الأهداف')} onRetry={() => q.refetch()} />
      ) : goals.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Goal />}
            title={t('ابدأ أول هدف ادخار')}
            description={t('حدد ما تدخر له ومبلغه وموعده — سنحسب ما تحتاجه يومياً وشهرياً، ونتابع تقدمك مع كل إيداع. يمكنك ربطه بمحفظة لتنقل المال إليها فعلاً.')}
            action={add}
          />
        </Card>
      ) : (
        <>
          {q.data!.totals.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {q.data!.totals.map((tot) => (
                <Card key={tot.currency} className="p-4">
                  <p className="text-xs font-semibold text-slate-500">{t('أهدافك المفتوحة ({0}) — {1}', [tot.goals, tot.currency])}</p>
                  <div className="mt-2 flex items-end justify-between gap-2">
                    <MoneyText value={tot.saved} currency={tot.currency} className="text-xl font-extrabold text-slate-900 dark:text-white" />
                    <span className="text-xs text-slate-500">
                      {t('من أصل')} <MoneyText value={tot.target} currency={tot.currency} />
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    {t('المتبقي')}: <MoneyText value={tot.remaining} currency={tot.currency} />
                  </p>
                </Card>
              ))}
            </div>
          )}
          <Card>
            <CardHeader
              title={t('الأهداف')}
              actions={
                <Segmented
                  label={t('عرض')}
                  value={filter}
                  onChange={setFilter}
                  options={[
                    { value: 'open', label: t('الجارية') },
                    { value: 'completed', label: t('المكتملة') },
                    { value: 'cancelled', label: t('الملغاة') },
                    { value: 'all', label: t('الكل') },
                  ]}
                />
              }
            />
            <div className="p-4">
              {shown.length === 0 ? (
                <EmptyState compact icon={<Goal />} title={t('لا أهداف هنا')} description={t('غيّر العرض لترى أهدافك الأخرى.')} />
              ) : (
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {shown.map((g) => (
                    <GoalCard key={g.id} goal={g} onOpen={() => setDetailsId(g.id)} onEntry={(kind) => setEntry({ goal: g, kind })} />
                  ))}
                </div>
              )}
            </div>
          </Card>
        </>
      )}

      {form && <GoalFormModal goal={form.goal} onClose={() => setForm(null)} />}
      {entry && <EntryFormModal goal={entry.goal} kind={entry.kind} onClose={() => setEntry(null)} />}
      {detailsId !== null && !form && !entry && (
        <GoalDetailsModal id={detailsId} onClose={() => setDetailsId(null)} onEdit={(g) => setForm({ goal: g })} onEntry={(g, kind) => setEntry({ goal: g, kind })} />
      )}
    </div>
  );
}
