/**
 * The account's tasks beside the calendar: upcoming, overdue and completed, each with its actions (start, complete,
 * cancel, reopen, edit, delete). Works on phones: every row wraps, every action is a labelled button.
 */
import {
  type CalendarTask,
  TASK_CATEGORY_LABELS,
  TASK_LINK_LABELS,
  TASK_PRIORITY_LABELS,
  TASK_RECURRENCE_LABELS,
  TASK_STATUS_LABELS,
  type TaskState,
  type TaskView,
  t,
} from '@pfm/shared';
import { CheckCircle2, ListChecks, Pencil, Play, Plus, RotateCcw, Trash2, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Badge, type BadgeTone, Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { segment, segmented } from '../../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatDate } from '../../lib/format';
import { useTaskMutations, useTasks } from './hooks';

const STATE_TONE: Record<TaskState, BadgeTone> = { overdue: 'danger', today: 'warning', soon: 'brand', scheduled: 'neutral', completed: 'success', cancelled: 'neutral' };
const STATE_LABEL: Record<TaskState, () => string> = {
  overdue: () => t('متأخرة'),
  today: () => t('اليوم'),
  soon: () => t('قريباً'),
  scheduled: () => t('مجدولة'),
  completed: () => t('مكتملة'),
  cancelled: () => t('ملغاة'),
};
const PRIORITY_DOT = { low: 'bg-slate-300 dark:bg-slate-600', medium: 'bg-amber-400', high: 'bg-rose-500' } as const;

function TaskRow({ task, onEdit }: { task: CalendarTask; onEdit: (task: CalendarTask) => void }) {
  const toast = useToast();
  const m = useTaskMutations();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const open = task.status === 'not_started' || task.status === 'in_progress';
  const run = (p: Promise<unknown>, done: string) =>
    p.then(
      () => toast.success(done),
      (err: unknown) => toast.error(err instanceof ApiError ? err.message : t('تعذر تنفيذ العملية')),
    );
  const busy = m.complete.isPending || m.cancel.isPending || m.reopen.isPending || m.update.isPending || m.remove.isPending;
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-2 border-b border-slate-100 px-4 py-3 last:border-0 dark:border-slate-800" data-task={task.id}>
      <span className={cn('mt-1.5 size-2.5 shrink-0 rounded-full', PRIORITY_DOT[task.priority])} title={t('الأولوية: {0}', [TASK_PRIORITY_LABELS[task.priority]()])} aria-hidden />
      <div className="min-w-0 flex-1 basis-56">
        <p className={cn('break-words text-sm font-semibold text-slate-800 dark:text-slate-100', !open && 'text-slate-500 line-through decoration-slate-400/60 dark:text-slate-400')}>{task.title}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
          <span>
            {formatDate(task.date)}
            {task.time ? ` · ${task.time}` : ''}
          </span>
          {task.deadline && <span>{t('آخر موعد {0}', [formatDate(task.deadline)])}</span>}
          <span>{TASK_CATEGORY_LABELS[task.category]()}</span>
          {task.recurrence !== 'none' && <span>{TASK_RECURRENCE_LABELS[task.recurrence]()}</span>}
          {task.status === 'in_progress' && <span className="font-semibold text-brand-700 dark:text-brand-300">{TASK_STATUS_LABELS.in_progress()}</span>}
          {task.link && (
            <Link to={task.link.url} className="text-brand-700 underline-offset-2 hover:underline dark:text-brand-300">
              {TASK_LINK_LABELS[task.link.type]()}: {task.link.name ?? t('(محذوف)')}
            </Link>
          )}
        </p>
        {task.description && <p className="mt-1 line-clamp-2 break-words text-xs text-slate-500">{task.description}</p>}
      </div>
      <Badge tone={STATE_TONE[task.state]} dot={false}>
        {STATE_LABEL[task.state]()}
      </Badge>
      <div className="flex shrink-0 items-center gap-0.5">
        {open ? (
          <>
            <Button size="sm" variant="ghost" disabled={busy} aria-label={t('إكمال المهمة')} title={t('إكمال')} icon={<CheckCircle2 className="size-4 text-emerald-600" />} onClick={() => run(m.complete.mutateAsync(task.id), t('تم إكمال المهمة'))} />
            {task.status === 'not_started' && (
              <Button size="sm" variant="ghost" disabled={busy} aria-label={t('بدء التنفيذ')} title={t('بدء التنفيذ')} icon={<Play className="size-4" />} onClick={() => run(m.update.mutateAsync({ id: task.id, patch: { status: 'in_progress' } }), t('المهمة قيد التنفيذ'))} />
            )}
            <Button size="sm" variant="ghost" disabled={busy} aria-label={t('إلغاء المهمة')} title={t('إلغاء المهمة')} icon={<XCircle className="size-4" />} onClick={() => run(m.cancel.mutateAsync(task.id), t('تم إلغاء المهمة'))} />
            <Button size="sm" variant="ghost" disabled={busy} aria-label={t('تعديل المهمة')} title={t('تعديل')} icon={<Pencil className="size-4" />} onClick={() => onEdit(task)} />
          </>
        ) : (
          <Button size="sm" variant="ghost" disabled={busy} aria-label={t('إعادة فتح المهمة')} title={t('إعادة فتح')} icon={<RotateCcw className="size-4" />} onClick={() => run(m.reopen.mutateAsync(task.id), t('أُعيد فتح المهمة'))} />
        )}
        <Button size="sm" variant="ghost" disabled={busy} aria-label={t('حذف المهمة')} title={t('حذف')} icon={<Trash2 className="size-4 text-rose-600" />} onClick={() => setConfirmDelete(true)} />
      </div>
      <ConfirmDialog
        open={confirmDelete}
        title={t('حذف المهمة')}
        message={task.recurrence !== 'none' ? t('حذف «{0}»؟ المهمة متكررة: يتوقف تكرارها بحذف هذا الموعد، والمواعيد المكتملة تبقى في السجل.', [task.title]) : t('حذف «{0}»؟ لا يمكن التراجع.', [task.title])}
        confirmLabel={t('حذف')}
        busy={m.remove.isPending}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => run(m.remove.mutateAsync(task.id), t('تم حذف المهمة')).finally(() => setConfirmDelete(false))}
      />
    </li>
  );
}

export function TasksPanel({ onAdd, onEdit }: { onAdd: () => void; onEdit: (task: CalendarTask) => void }) {
  const [view, setView] = useState<Exclude<TaskView, 'all'>>('upcoming');
  const q = useTasks(view);
  const counts = q.data?.counts;
  const tabs: [Exclude<TaskView, 'all'>, string, number | undefined][] = [
    ['upcoming', t('القادمة'), counts?.upcoming],
    ['overdue', t('المتأخرة'), counts?.overdue],
    ['completed', t('المكتملة'), counts?.completed],
  ];
  return (
    <Card aria-labelledby="tasks-title">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
        <h2 id="tasks-title" className="flex items-center gap-2 text-[15px] font-bold text-slate-900 dark:text-white">
          <ListChecks className="size-4 text-brand-600" aria-hidden />
          {t('المهام')}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <div className={cn(segmented, 'w-max')} role="radiogroup" aria-label={t('عرض المهام')}>
            {tabs.map(([v, label, n]) => (
              <button key={v} type="button" role="radio" aria-checked={view === v} className={segment(view === v)} onClick={() => setView(v)}>
                {label}
                {n !== undefined && n > 0 && <span className={cn('ms-1 num text-[11px]', v === 'overdue' && 'font-bold text-rose-600 dark:text-rose-400')}>({n})</span>}
              </button>
            ))}
          </div>
          <Button size="sm" icon={<Plus className="size-4" />} onClick={onAdd}>
            {t('مهمة جديدة')}
          </Button>
        </div>
      </div>
      {q.isLoading ? (
        <div className="p-4">
          <Skeleton className="h-14" />
        </div>
      ) : q.isError ? (
        <ErrorState message={t('تعذر تحميل المهام')} onRetry={() => void q.refetch()} />
      ) : q.data && q.data.tasks.length ? (
        <ul>{q.data.tasks.map((task) => <TaskRow key={task.id} task={task} onEdit={onEdit} />)}</ul>
      ) : (
        <EmptyState
          title={view === 'overdue' ? t('لا توجد مهام متأخرة') : view === 'completed' ? t('لا توجد مهام مكتملة بعد') : t('لا توجد مهام قادمة')}
          description={view === 'upcoming' ? t('أضف مكالمة أو اجتماعاً أو متابعة مشروع أو أي مهمة شخصية لتظهر في التقويم وتصلك تذكيراتها.') : undefined}
        />
      )}
    </Card>
  );
}
