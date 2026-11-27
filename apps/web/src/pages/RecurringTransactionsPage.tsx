import {
  RECURRING_KIND_LABELS,
  RECURRING_STATUS_LABELS,
  type RecurringItem,
  type RecurringOccurrence,
  type RecurringStatus,
  frequencyLabel,
} from '@pfm/shared';
import { formatMoney } from '../lib/money';
import { AlertTriangle, ArrowLeft, Check, Info, Pause, Pencil, Play, Plus, Repeat, SkipForward, Square, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Button } from '../components/ui/Button';
import { Badge, type BadgeTone, Card, MoneyText } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { Modal } from '../components/ui/Modal';
import { Pager, usePaged } from '../components/ui/Pager';
import { EmptyState, ErrorState, Skeleton, SkeletonDetails } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { useRecurringDetail, useRecurringList, useRecurringMutations } from '../features/recurring/hooks';
import { RecurringFormModal } from '../features/recurring/RecurringFormModal';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatDate, formatShortDate } from '../lib/format';
import { t } from '@pfm/shared';

const STATUS_TONE: Record<RecurringStatus, BadgeTone> = { active: 'success', paused: 'warning', ended: 'neutral' };
const OCCURRENCE: Record<RecurringOccurrence['status'], { label: string; tone: BadgeTone }> = {
  created: { label: t('سُجِّلت'), tone: 'success' },
  pending: { label: t('بانتظار التأكيد'), tone: 'warning' },
  skipped: { label: t('تم التخطي'), tone: 'neutral' },
  failed: { label: t('تعذر التسجيل'), tone: 'danger' },
};
const FILTERS: { value: RecurringStatus | ''; label: string }[] = [
  { value: '', label: t('الكل') },
  { value: 'active', label: t('نشطة') },
  { value: 'paused', label: t('متوقفة') },
  { value: 'ended', label: t('منتهية') },
];
const TX_PATH = { income: '/income', expense: '/expenses', transfer: '/transfers' } as const;

const errorText = (err: unknown) => (err instanceof ApiError ? err.message : t('حدث خطأ غير متوقع'));

/** "من كاش ← تصنيف أكل" */
function Route({ r }: { r: RecurringItem }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1 text-xs text-slate-500">
      {r.kind === 'income' ? (
        <>
          {r.incomeSourceName} <ArrowLeft className="size-3" aria-label={t('إلى')} /> {r.walletName}
        </>
      ) : r.kind === 'expense' ? (
        <>
          {r.walletName} <ArrowLeft className="size-3" aria-label={t('إلى')} /> {r.categoryName}
        </>
      ) : (
        <>
          {r.walletName} <ArrowLeft className="size-3" aria-label={t('إلى')} /> {r.toWalletName}
        </>
      )}
    </span>
  );
}

function Amount({ r }: { r: RecurringItem }) {
  const sign = r.kind === 'income' ? 'text-emerald-600 dark:text-emerald-400' : r.kind === 'expense' ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-white';
  return <MoneyText value={r.amount} currency={r.currency} className={cn('font-bold', sign)} />;
}

function DetailsModal({ id, onClose, onEdit }: { id: number; onClose: () => void; onEdit: (r: RecurringItem) => void }) {
  const toast = useToast();
  const q = useRecurringDetail(id);
  const { occurrence } = useRecurringMutations();
  const act = (occId: number, action: 'confirm' | 'skip') =>
    occurrence.mutate(
      { id: occId, action },
      { onSuccess: () => toast.success(action === 'confirm' ? t('تم تسجيل العملية') : t('تم تخطي الموعد')), onError: (err) => toast.error(errorText(err)) },
    );
  const r = q.data;
  const history = usePaged(r?.occurrences ?? []);
  return (
    <Modal
      open
      onClose={onClose}
      variant="drawer"
      title={r?.name ?? t('المعاملة المتكررة')}
      description={r ? `${RECURRING_KIND_LABELS[r.kind]} · ${frequencyLabel(r.frequency, r.interval)}` : undefined}
      footer={
        r && (
          <Button variant="secondary" icon={<Pencil className="size-4" />} onClick={() => onEdit(r)}>
            {t('تعديل')}
          </Button>
        )
      }
    >
      {q.isPending ? (
        <SkeletonDetails />
      ) : q.isError ? (
        <ErrorState message={errorText(q.error)} onRetry={() => q.refetch()} />
      ) : (
        r && (
          <div className="flex flex-col gap-5">
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <p className="text-xs text-slate-500">{t('المبلغ')}</p>
                <Amount r={r} />
              </div>
              <div>
                <p className="text-xs text-slate-500">{t('الحالة')}</p>
                <Badge tone={STATUS_TONE[r.status]}>{RECURRING_STATUS_LABELS[r.status]}</Badge>
              </div>
              <div className="col-span-2">
                <Route r={r} />
              </div>
              <div>
                <p className="text-xs text-slate-500">{t('تاريخ البداية')}</p>
                <p className="num font-semibold">{formatDate(r.startDate)}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500">{t('الانتهاء')}</p>
                <p className="font-semibold">{r.endDate ? formatDate(r.endDate) : r.maxOccurrences ? t('بعد {0} مرة', [r.maxOccurrences]) : t('بدون')}</p>
              </div>
              <div className="col-span-2">
                <p className="text-xs text-slate-500">{t('عند حلول الموعد')}</p>
                <p className="font-semibold">{r.autoCreate ? t('تُسجَّل تلقائياً') : t('تذكير للتأكيد')}</p>
              </div>
            </div>
            {r.lastError && (
              <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-[13px] leading-6 text-rose-700 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300">
                <AlertTriangle className="mt-1 size-4 shrink-0" aria-hidden />
                <span>{t('{0} عدّل المعاملة أو المحفظة ثم استأنفها.', [r.lastError])}</span>
              </div>
            )}
            {r.upcoming.length > 0 && (
              <section>
                <h3 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t('المواعيد القادمة')}</h3>
                <ul className="flex flex-wrap gap-1.5">
                  {r.upcoming.map((d) => (
                    <li key={d} className="num rounded-lg bg-slate-100 px-2 py-1 text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                      {formatDate(d)}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <section>
              <h3 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t('السجل')}</h3>
              {r.occurrences.length === 0 ? (
                <p className="text-sm text-slate-500">{t('لم يحن أي موعد بعد.')}</p>
              ) : (
                <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-700">
                  {history.visible.map((o) => (
                    <li key={o.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-sm">
                      <span className="num w-28 shrink-0 text-slate-700 dark:text-slate-200">{formatShortDate(o.date)}</span>
                      <Badge tone={OCCURRENCE[o.status].tone}>{OCCURRENCE[o.status].label}</Badge>
                      {o.error && <span className="w-full text-xs text-rose-600 dark:text-rose-400">{o.error}</span>}
                      <span className="ms-auto flex gap-1">
                        {o.status === 'created' && o.transactionId && (
                          <Link to={TX_PATH[r.kind]} className="text-xs font-semibold text-brand-700 hover:underline dark:text-brand-400">
                            {t('عرض')}
                          </Link>
                        )}
                        {(o.status === 'pending' || o.status === 'failed') && (
                          <>
                            <Button size="sm" icon={<Check className="size-4" />} loading={occurrence.isPending && occurrence.variables?.id === o.id && occurrence.variables.action === 'confirm'} disabled={occurrence.isPending} onClick={() => act(o.id, 'confirm')}>
                              {t('تسجيل')}
                            </Button>
                            <Button size="sm" variant="ghost" icon={<X className="size-4" />} disabled={occurrence.isPending} onClick={() => act(o.id, 'skip')}>
                              {t('تخطي')}
                            </Button>
                          </>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <Pager {...history.pager} className="mt-2 rounded-xl border-0 px-0" />
            </section>
          </div>
        )
      )}
    </Modal>
  );
}

/** /recurring-transactions — schedules that record income, expenses and transfers on their dates. */
export function RecurringTransactionsPage() {
  const toast = useToast();
  const [status, setStatus] = useState<RecurringStatus | ''>('');
  const list = useRecurringList(status || undefined);
  const { action, remove } = useRecurringMutations();
  const [searchParams] = useSearchParams();
  // A notification link (/recurring-transactions?id=5) opens that schedule.
  const [detailsId, setDetailsId] = useState<number | null>(() => Number(searchParams.get('id')) || null);
  const [form, setForm] = useState<{ item?: RecurringItem } | null>(null);
  const [toDelete, setToDelete] = useState<RecurringItem | null>(null);

  const run = (r: RecurringItem, a: 'pause' | 'resume' | 'end' | 'skip-next') =>
    action.mutate(
      { id: r.id, action: a },
      {
        onSuccess: () =>
          toast.success({ pause: t('تم الإيقاف المؤقت'), resume: t('تم الاستئناف — تبدأ من الموعد القادم'), end: t('تم إنهاء المعاملة'), 'skip-next': t('تم تخطي الموعد القادم') }[a]),
        onError: (err) => toast.error(errorText(err)),
      },
    );
  const confirmDelete = () => {
    if (!toDelete) return;
    remove.mutate(toDelete.id, {
      onSuccess: () => toast.success(t('تم حذف المعاملة المتكررة')),
      onError: (err) => toast.error(errorText(err)),
      onSettled: () => setToDelete(null),
    });
  };

  const rows = list.data ?? [];
  const pending = rows.reduce((n, r) => n + r.pendingCount, 0);
  const problems = rows.filter((r) => r.lastError);
  const listPage = usePaged(rows, { initialSize: 25, resetKey: status });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="flex max-w-2xl items-start gap-2 text-sm leading-6 text-slate-500">
          <Info className="mt-1 size-4 shrink-0 text-brand-600" />
          {t('المعاملات المتكررة تُسجَّل في مواعيدها على الخادم، حتى لو لم تفتح التطبيق. العمليات التي تُنشئها عمليات عادية يمكنك تعديلها أو حذفها، وحذف المعاملة المتكررة لا يحذف ما سُجِّل منها.')}
        </p>
        <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
          {t('معاملة متكررة جديدة')}
        </Button>
      </div>

      {(pending > 0 || problems.length > 0) && (
        <div className="flex flex-col gap-2">
          {pending > 0 && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-[13px] leading-6 text-amber-800 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-300" role="status">
              <AlertTriangle className="mt-1 size-4 shrink-0" aria-hidden />
              {pending === 1 ? t('موعد واحد ينتظر تأكيدك') : t('{0} مواعيد تنتظر تأكيدك', [pending])}{' '}{t('— افتح المعاملة لتسجيلها أو تخطيها.')}
            </div>
          )}
          {problems.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setDetailsId(r.id)}
              className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-start text-[13px] leading-6 text-rose-700 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300"
            >
              <AlertTriangle className="mt-1 size-4 shrink-0" aria-hidden />
              <span>
                {t('«{0}» متوقفة: {1}', [r.name, r.lastError])}
              </span>
            </button>
          ))}
        </div>
      )}

      <Card>
        <div className="flex flex-wrap gap-1 border-b border-slate-100 px-4 py-3 dark:border-slate-800" role="tablist" aria-label={t('الحالة')}>
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              role="tab"
              aria-selected={status === f.value}
              onClick={() => setStatus(f.value)}
              className={cn(
                'h-8 rounded-lg px-3 text-sm font-semibold transition-colors',
                status === f.value ? 'bg-brand-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800',
              )}
            >
              {f.label}
            </button>
          ))}
        </div>

        {list.isPending ? (
          <div className="flex flex-col gap-2 p-4">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : list.isError ? (
          <ErrorState message={errorText(list.error)} onRetry={() => list.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<Repeat className="size-7" />}
            title={status ? t('لا توجد معاملات بهذه الحالة') : t('لا توجد معاملات متكررة بعد')}
            description={t('أضف المرتب أو الإيجار أو الاشتراكات مرة واحدة، وستُسجَّل تلقائياً في مواعيدها.')}
            action={
              !status && (
                <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
                  {t('معاملة متكررة جديدة')}
                </Button>
              )
            }
          />
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {listPage.visible.map((r) => (
              <li key={r.id} className={cn('flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center', r.status === 'ended' && 'opacity-70')}>
                <button type="button" className="flex min-w-0 flex-1 items-start gap-3 text-start" onClick={() => setDetailsId(r.id)}>
                  <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                    <Repeat className="size-4" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-semibold text-slate-900 dark:text-white">{r.name}</span>
                      <Badge tone={STATUS_TONE[r.status]}>{RECURRING_STATUS_LABELS[r.status]}</Badge>
                      {!r.autoCreate && <Badge tone="info">{t('بالتأكيد')}</Badge>}
                      {r.pendingCount > 0 && <Badge tone="warning">{t('{0} بانتظار التأكيد', [r.pendingCount])}</Badge>}
                    </span>
                    <span className="mt-0.5 block text-xs text-slate-500">
                      {RECURRING_KIND_LABELS[r.kind]} · {frequencyLabel(r.frequency, r.interval)}
                      {r.nextDate ? t(' · القادم {0}', [formatShortDate(r.nextDate)]) : ''}
                    </span>
                    <Route r={r} />
                  </span>
                  <Amount r={r} />
                </button>
                <div className="flex shrink-0 justify-end gap-0.5">
                  {r.status === 'active' && (
                    <>
                      <Button size="sm" variant="ghost" title={t('تخطي الموعد القادم')} aria-label={t('تخطي الموعد القادم')} icon={<SkipForward className="size-4" />} onClick={() => run(r, 'skip-next')} disabled={action.isPending} />
                      <Button size="sm" variant="ghost" title={t('إيقاف مؤقت')} aria-label={t('إيقاف مؤقت')} icon={<Pause className="size-4" />} onClick={() => run(r, 'pause')} disabled={action.isPending} />
                    </>
                  )}
                  {r.status === 'paused' && (
                    <Button size="sm" variant="ghost" title={t('استئناف')} aria-label={t('استئناف')} icon={<Play className="size-4" />} onClick={() => run(r, 'resume')} disabled={action.isPending} />
                  )}
                  {r.status !== 'ended' && (
                    <Button size="sm" variant="ghost" title={t('إنهاء')} aria-label={t('إنهاء')} icon={<Square className="size-4" />} onClick={() => run(r, 'end')} disabled={action.isPending} />
                  )}
                  <Button size="sm" variant="ghost" title={t('تعديل')} aria-label={t('تعديل')} icon={<Pencil className="size-4" />} onClick={() => setForm({ item: r })} />
                  <Button size="sm" variant="ghost" title={t('حذف')} aria-label={t('حذف')} icon={<Trash2 className="size-4" />} onClick={() => setToDelete(r)} />
                </div>
              </li>
            ))}
          </ul>
        )}
        <Pager {...listPage.pager} />
      </Card>

      {detailsId !== null && (
        <DetailsModal
          id={detailsId}
          onClose={() => setDetailsId(null)}
          onEdit={(r) => {
            setDetailsId(null);
            setForm({ item: r });
          }}
        />
      )}
      {form && <RecurringFormModal key={form.item?.id ?? 'new'} item={form.item} onClose={() => setForm(null)} />}
      <ConfirmDialog
        open={!!toDelete}
        title={t('حذف المعاملة المتكررة')}
        message={toDelete ? t('سيتم حذف «{0}» ({1}) ولن تُسجَّل مواعيدها القادمة.\nالعمليات التي سُجِّلت منها سابقاً ستبقى كما هي.', [toDelete.name, formatMoney(toDelete.amount, { currency: toDelete.currency })]) : ''}
        confirmLabel={t('حذف')}
        busy={remove.isPending}
        onConfirm={confirmDelete}
        onCancel={() => setToDelete(null)}
      />
    </div>
  );
}
