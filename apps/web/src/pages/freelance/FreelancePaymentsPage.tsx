/** Every payment obligation, filtered by status; each opens its full receipt and reversal history. */
import { FREELANCE_RECEIPT_METHOD_LABELS, type FreelanceObligation } from '@pfm/shared';
import { HandCoins, Tags, Trash2, Pencil, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Badge, Card, MoneyText } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { type Column, DataTable, cardFromColumns } from '../../components/ui/DataTable';
import { segment, segmented } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { TagFormModal } from '../../features/freelance/forms';
import { useFreelanceMutations, useFreelanceObligation, useFreelanceObligations, useFreelanceTags } from '../../features/freelance/hooks';
import { FreelanceNav } from '../../features/freelance/nav';
import { ObligationStatusBadge } from '../../features/freelance/ui';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { t as tl } from '@pfm/shared';

const FILTERS = [
  { key: 'open', label: tl('غير محصّلة'), test: (o: FreelanceObligation) => o.status !== 'paid' && o.status !== 'cancelled' },
  { key: 'upcoming', label: tl('قادمة ومستحقة'), test: (o: FreelanceObligation) => o.status === 'scheduled' || o.status === 'due' },
  { key: 'partially_paid', label: tl('مدفوعة جزئياً'), test: (o: FreelanceObligation) => o.status === 'partially_paid' || (o.status === 'overdue' && Number(o.collected) > 0) },
  { key: 'overdue', label: tl('متأخرة'), test: (o: FreelanceObligation) => o.status === 'overdue' },
  { key: 'paid', label: tl('مدفوعة'), test: (o: FreelanceObligation) => o.status === 'paid' },
  { key: 'cancelled', label: tl('ملغاة'), test: (o: FreelanceObligation) => o.status === 'cancelled' },
  { key: 'all', label: tl('الكل'), test: () => true },
] as const;

function ObligationDetails({ id, onClose }: { id: number; onClose: () => void }) {
  const q = useFreelanceObligation(id);
  const o = q.data;
  return (
    <Modal open onClose={onClose} variant="drawer" title={o ? o.description : tl('الدفعة')} description={o ? `${o.projectName} · ${o.clientName}` : undefined}>
      {q.isLoading ? (
        <Skeleton className="h-40" />
      ) : !o ? (
        <ErrorState message={tl('تعذر تحميل الدفعة')} onRetry={() => void q.refetch()} />
      ) : (
        <div className="flex flex-col gap-4">
          <dl className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 text-sm sm:grid-cols-4 dark:bg-slate-800/50">
            <div>
              <dt className="text-xs text-slate-500">{tl('المبلغ')}</dt>
              <dd className="font-semibold">
                <MoneyText value={o.amount} />
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">{tl('المحصّل')}</dt>
              <dd className="font-semibold text-emerald-700 dark:text-emerald-400">
                <MoneyText value={o.collected} />
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">{tl('المتبقي')}</dt>
              <dd className="font-semibold">
                <MoneyText value={o.remaining} />
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">{tl('الاستحقاق')}</dt>
              <dd className="flex flex-col gap-1">
                <span className="num">{formatShortDate(o.dueDate)}</span>
                <ObligationStatusBadge status={o.status} />
              </dd>
            </div>
          </dl>
          <section aria-label={tl('سجل التحصيل')}>
            <h3 className="mb-2 text-sm font-bold">{tl('التحصيلات والتراجعات')}</h3>
            {o.receipts.length === 0 ? (
              <EmptyState compact title={tl('لا تحصيلات بعد')} />
            ) : (
              <ol className="divide-y divide-slate-100 dark:divide-slate-800">
                {o.receipts.map((r) => (
                  <li key={r.id} className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm', r.reversedAt && 'opacity-70')}>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="num">{formatShortDate(r.date)}</span>
                        <Badge tone={r.method === 'wallet' ? 'brand' : 'neutral'} dot={false}>
                          {r.method === 'wallet' ? tl('إلى {0}', [r.walletName ?? tl('محفظة')]) : tl('بدون محفظة')}
                        </Badge>
                        {r.reversedAt && <Badge tone="neutral">{tl('تم التراجع عنه {0}', [formatTimestamp(r.reversedAt)])}</Badge>}
                      </span>
                      <span className="block text-xs text-slate-500">
                        {FREELANCE_RECEIPT_METHOD_LABELS[r.method]}
                        {r.reversalReason ? tl(' · السبب: {0}', [r.reversalReason]) : ''}
                      </span>
                    </span>
                    <MoneyText value={r.amount} className={cn('font-semibold', r.reversedAt && 'text-slate-400 line-through')} />
                  </li>
                ))}
              </ol>
            )}
          </section>
          <Link to={`/freelance/projects/${o.projectId}?tab=payments`} className="self-start text-sm font-semibold text-brand-700 hover:underline dark:text-brand-300">
            {tl('فتح المشروع لتسجيل تحصيل أو تراجع')}
          </Link>
        </div>
      )}
    </Modal>
  );
}

export function FreelancePaymentsPage() {
  const q = useFreelanceObligations();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['key']>('open');
  const [open, setOpen] = useState<number | null>(null);
  const rows = useMemo(() => (q.data ?? []).filter(FILTERS.find((f) => f.key === filter)!.test), [q.data, filter]);
  const columns: Column<FreelanceObligation>[] = [
    {
      key: 'description',
      header: tl('الدفعة'),
      sortValue: (o) => o.description,
      render: (o) => (
        <span className="flex min-w-0 flex-col">
          <span className="font-semibold text-slate-800 dark:text-slate-100">{o.description}</span>
          <span className="text-xs text-slate-500">
            {o.projectName} · {o.clientName}
          </span>
        </span>
      ),
    },
    { key: 'due', header: tl('الاستحقاق'), sortValue: (o) => o.dueDate, render: (o) => <span className="num">{formatShortDate(o.dueDate)}</span> },
    { key: 'status', header: tl('الحالة'), render: (o) => <ObligationStatusBadge status={o.status} /> },
    { key: 'amount', header: tl('المبلغ'), align: 'end', sortValue: (o) => Number(o.amount), render: (o) => <MoneyText value={o.amount} />, hideOnMobile: true },
    { key: 'collected', header: tl('المحصّل'), align: 'end', sortValue: (o) => Number(o.collected), render: (o) => <MoneyText value={o.collected} className="text-emerald-700 dark:text-emerald-400" />, hideOnMobile: true },
    { key: 'remaining', header: tl('المتبقي'), align: 'end', sortValue: (o) => Number(o.remaining), render: (o) => <MoneyText value={o.remaining} className="font-semibold" /> },
  ];
  return (
    <div className="flex flex-col gap-4">
      <FreelanceNav />
      <div role="radiogroup" aria-label={tl('تصفية الدفعات')} className={cn(segmented, 'w-max max-w-full overflow-x-auto')}>
        {FILTERS.map((f) => (
          <button key={f.key} type="button" role="radio" aria-checked={filter === f.key} className={cn(segment(filter === f.key), 'whitespace-nowrap px-3 py-1.5 text-sm')} onClick={() => setFilter(f.key)}>
            {f.label}
          </button>
        ))}
      </div>
      <Card>
        {q.isError ? (
          <ErrorState message={tl('تعذر تحميل الدفعات')} onRetry={() => void q.refetch()} />
        ) : (
          <DataTable
            rows={rows}
            columns={columns}
            mobile={cardFromColumns(columns, { title: 'description', subtitle: 'due', value: 'amount' })}
            rowKey={(o) => o.id}
            loading={q.isLoading}
            searchText={(o) => `${o.description} ${o.projectName} ${o.clientName}`}
            searchPlaceholder={tl('بحث بالدفعة أو المشروع أو العميل…')}
            initialSort={{ key: 'due', dir: 'asc' }}
            onRowClick={(o) => setOpen(o.id)}
            empty={<EmptyState icon={<HandCoins className="size-7" />} title={tl('لا دفعات هنا')} />}
          />
        )}
      </Card>
      {open !== null && <ObligationDetails id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

export function FreelanceTagsPage() {
  const q = useFreelanceTags();
  const m = useFreelanceMutations();
  const toast = useToast();
  const [form, setForm] = useState<{ tag?: NonNullable<typeof q.data>[number] } | null>(null);
  const [deleting, setDeleting] = useState<NonNullable<typeof q.data>[number] | null>(null);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <FreelanceNav />
        <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
          {tl('وسم جديد')}
        </Button>
      </div>
      <Card>
        {q.isLoading ? (
          <Skeleton className="m-5 h-24" />
        ) : q.isError ? (
          <ErrorState message={tl('تعذر تحميل الوسوم')} onRetry={() => void q.refetch()} />
        ) : !q.data?.length ? (
          <EmptyState icon={<Tags className="size-7" />} title={tl('لا وسوم بعد')} description={tl('وسوم قابلة لإعادة الاستخدام لتصنيف العملاء والمشاريع وتصفيتهم.')} />
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {q.data.map((t) => (
              <li key={t.id} className="flex items-center gap-3 px-5 py-3 text-sm">
                <span className="size-3 shrink-0 rounded-full" style={{ backgroundColor: t.color ?? '#64748b' }} aria-hidden />
                <span className="min-w-0 flex-1 font-semibold">{t.name}</span>
                <span className="text-xs text-slate-500">
                  {tl('{0} عميل · {1} مشروع', [t.clientCount, t.projectCount])}
                </span>
                <Button size="icon-sm" variant="ghost" aria-label={tl('تعديل {0}', [t.name])} icon={<Pencil className="size-4" />} onClick={() => setForm({ tag: t })} />
                <Button size="icon-sm" variant="ghost" aria-label={tl('حذف {0}', [t.name])} icon={<Trash2 className="size-4" />} onClick={() => setDeleting(t)} />
              </li>
            ))}
          </ul>
        )}
      </Card>
      {form && <TagFormModal tag={form.tag} onClose={() => setForm(null)} />}
      <ConfirmDialog
        open={deleting !== null}
        title={tl('حذف الوسم')}
        message={deleting ? tl('يُزال «{0}» من {1} عميل و{2} مشروع. لا يمس أي مشروع أو دفعة أو مبلغ.', [deleting.name, deleting.clientCount, deleting.projectCount]) : ''}
        confirmLabel={tl('حذف')}
        busy={m.deleteTag.isPending}
        onConfirm={() =>
          deleting &&
          void m.deleteTag.mutateAsync(deleting.id).then(
            () => (toast.success(tl('تم حذف الوسم')), setDeleting(null)),
            (e: unknown) => toast.error(e instanceof ApiError ? e.message : tl('تعذر الحذف')),
          )
        }
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
