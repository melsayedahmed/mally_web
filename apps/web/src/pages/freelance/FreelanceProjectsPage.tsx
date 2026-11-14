/** Projects: a table or a Kanban board by status; filter by status, client, tag; archived apart. */
import { FREELANCE_PROJECT_STATUSES, FREELANCE_PROJECT_STATUS_LABELS, type FreelanceProjectSummary } from '@pfm/shared';
import { FolderKanban, LayoutList, Plus, SquareKanban } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Card, MoneyText } from '../../components/ui/Card';
import { type Column, DataTable, cardFromColumns } from '../../components/ui/DataTable';
import { filterControl, segment, segmented } from '../../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { ProjectFormModal } from '../../features/freelance/forms';
import { useFreelanceClients, useFreelanceProjects, useFreelanceTags } from '../../features/freelance/hooks';
import { FreelanceNav } from '../../features/freelance/nav';
import { PaymentStatusBadge, PriorityBadge, ProgressBar, ProjectStatusBadge, TagChips } from '../../features/freelance/ui';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { readStored, writeStored } from '../../lib/storage';
import { t as tl } from '@pfm/shared';

const PRIORITY_ORDER = { urgent: 0, high: 1, medium: 2, low: 3 } as const;

function Deadline({ p }: { p: FreelanceProjectSummary }) {
  if (!p.deadline) return <span className="text-slate-400">—</span>;
  const late = p.daysToDeadline! < 0 && !['completed', 'cancelled'].includes(p.status);
  return <span className={cn('num', late && 'font-semibold text-rose-600 dark:text-rose-400')}>{formatShortDate(p.deadline)}</span>;
}

export function FreelanceProjectsPage() {
  const q = useFreelanceProjects();
  const clients = useFreelanceClients();
  const tags = useFreelanceTags();
  const navigate = useNavigate();
  const [view, setView] = useState<'table' | 'board'>(() => readStored<'table' | 'board'>('pfm.freelance.view', 'table'));
  const [status, setStatus] = useState('');
  const [clientId, setClientId] = useState('');
  const [tagId, setTagId] = useState('');
  const [archived, setArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const rows = useMemo(
    () =>
      (q.data ?? []).filter(
        (p) =>
          (archived ? p.archivedAt : !p.archivedAt) &&
          (!status || p.status === status) &&
          (!clientId || String(p.clientId) === clientId) &&
          (!tagId || p.tags.some((t) => String(t.id) === tagId)),
      ),
    [q.data, archived, status, clientId, tagId],
  );
  const pickView = (v: 'table' | 'board') => {
    setView(v);
    writeStored('pfm.freelance.view', v);
  };
  const columns: Column<FreelanceProjectSummary>[] = [
    {
      key: 'name',
      header: tl('المشروع'),
      sortValue: (p) => p.name,
      render: (p) => (
        <span className="flex min-w-0 flex-col gap-1">
          <span className="font-semibold text-slate-800 dark:text-slate-100">{p.name}</span>
          <span className="text-xs text-slate-500">
            {p.clientName}
            {p.serviceType ? ` · ${p.serviceType}` : ''}
          </span>
          <TagChips tags={p.tags} />
        </span>
      ),
    },
    { key: 'status', header: tl('الحالة'), sortValue: (p) => FREELANCE_PROJECT_STATUSES.indexOf(p.status), render: (p) => <ProjectStatusBadge status={p.status} /> },
    { key: 'priority', header: tl('الأولوية'), sortValue: (p) => PRIORITY_ORDER[p.priority], render: (p) => <PriorityBadge priority={p.priority} />, hideOnMobile: true },
    { key: 'deadline', header: tl('الموعد النهائي'), sortValue: (p) => p.deadline ?? '9999', render: (p) => <Deadline p={p} />, hideOnMobile: true },
    { key: 'progress', header: tl('التقدم'), sortValue: (p) => p.progress ?? -1, render: (p) => <ProgressBar value={p.progress} label={tl('تقدم {0}', [p.name])} />, hideOnMobile: true },
    { key: 'contract', header: tl('التعاقد'), align: 'end', sortValue: (p) => Number(p.agreedAmount), render: (p) => <MoneyText value={p.agreedAmount} />, hideOnMobile: true },
    {
      key: 'outstanding',
      header: tl('المحصّل / المتبقي'),
      align: 'end',
      sortValue: (p) => Number(p.figures.outstanding),
      render: (p) => (
        <span className="flex flex-col items-end gap-0.5">
          <MoneyText value={p.figures.collected} className="text-emerald-700 dark:text-emerald-400" />
          <MoneyText value={p.figures.outstanding} className="text-xs text-slate-500" />
          <PaymentStatusBadge status={p.figures.paymentStatus} />
        </span>
      ),
    },
  ];
  const filters = (
    <div className="flex flex-wrap gap-2">
      <select aria-label={tl('الحالة')} className={filterControl} value={status} onChange={(e) => setStatus(e.target.value)}>
        <option value="">{tl('كل الحالات')}</option>
        {FREELANCE_PROJECT_STATUSES.map((s) => (
          <option key={s} value={s}>
            {FREELANCE_PROJECT_STATUS_LABELS[s]}
          </option>
        ))}
      </select>
      <select aria-label={tl('العميل')} className={filterControl} value={clientId} onChange={(e) => setClientId(e.target.value)}>
        <option value="">{tl('كل العملاء')}</option>
        {(clients.data ?? []).map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <select aria-label={tl('الوسم')} className={filterControl} value={tagId} onChange={(e) => setTagId(e.target.value)}>
        <option value="">{tl('كل الوسوم')}</option>
        {(tags.data ?? []).map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>
      <select aria-label={tl('الأرشيف')} className={filterControl} value={archived ? '1' : ''} onChange={(e) => setArchived(e.target.value === '1')}>
        <option value="">{tl('المشاريع الحالية')}</option>
        <option value="1">{tl('المؤرشفة')}</option>
      </select>
    </div>
  );
  const empty = (
    <EmptyState
      icon={<FolderKanban className="size-7" />}
      title={tl('لا مشاريع هنا')}
      description={tl('أضف مشروعاً بقيمته ومراحله، ثم دفعاته المتوقعة.')}
      action={
        <Button icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
          {tl('مشروع جديد')}
        </Button>
      }
    />
  );
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <FreelanceNav />
        <div className="flex items-center gap-2">
          <div role="radiogroup" aria-label={tl('طريقة العرض')} className={segmented}>
            <button type="button" role="radio" aria-checked={view === 'table'} className={cn(segment(view === 'table'), 'flex items-center gap-1 px-2.5 py-1 text-xs')} onClick={() => pickView('table')}>
              <LayoutList className="size-4" aria-hidden />{' '}{tl('جدول')}
            </button>
            <button type="button" role="radio" aria-checked={view === 'board'} className={cn(segment(view === 'board'), 'flex items-center gap-1 px-2.5 py-1 text-xs')} onClick={() => pickView('board')}>
              <SquareKanban className="size-4" aria-hidden />{' '}{tl('لوحة')}
            </button>
          </div>
          <Button icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
            {tl('مشروع جديد')}
          </Button>
        </div>
      </div>
      {q.isError ? (
        <ErrorState message={tl('تعذر تحميل المشاريع')} onRetry={() => void q.refetch()} />
      ) : view === 'table' ? (
        <Card>
          <DataTable
            rows={rows}
            columns={columns}
            mobile={cardFromColumns(columns, { title: 'name', value: 'contract' })}
            rowKey={(p) => p.id}
            loading={q.isLoading}
            searchText={(p) => `${p.name} ${p.clientName} ${p.serviceType ?? ''} ${p.tags.map((t) => t.name).join(' ')}`}
            searchPlaceholder={tl('بحث باسم المشروع أو العميل…')}
            initialSort={{ key: 'deadline', dir: 'asc' }}
            onRowClick={(p) => navigate(`/freelance/projects/${p.id}`)}
            toolbar={filters}
            empty={empty}
          />
        </Card>
      ) : (
        <>
          {filters}
          {q.isLoading ? (
            <Skeleton className="h-64" />
          ) : rows.length === 0 ? (
            <Card>{empty}</Card>
          ) : (
            <div className="-mx-4 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0">
              <div className="grid w-max auto-cols-[16rem] grid-flow-col gap-3 sm:w-auto sm:auto-cols-fr">
                {FREELANCE_PROJECT_STATUSES.filter((s) => !status || s === status).map((s) => {
                  const list = rows.filter((p) => p.status === s);
                  return (
                    <section key={s} aria-label={FREELANCE_PROJECT_STATUS_LABELS[s]} className="flex min-w-0 flex-col gap-2 rounded-xl bg-slate-100/70 p-2 dark:bg-slate-900/60">
                      <h3 className="flex items-center justify-between px-1 text-xs font-bold text-slate-600 dark:text-slate-300">
                        {FREELANCE_PROJECT_STATUS_LABELS[s]} <span className="num text-slate-400">{list.length}</span>
                      </h3>
                      {list.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => navigate(`/freelance/projects/${p.id}`)}
                          className="flex flex-col gap-1.5 rounded-lg bg-white p-3 text-start text-sm shadow-xs ring-1 ring-slate-200/70 transition hover:ring-brand-300 dark:bg-slate-900 dark:ring-slate-800"
                        >
                          <span className="font-semibold text-slate-800 dark:text-slate-100">{p.name}</span>
                          <span className="text-xs text-slate-500">{p.clientName}</span>
                          <span className="flex flex-wrap items-center gap-1.5">
                            <PriorityBadge priority={p.priority} />
                            <PaymentStatusBadge status={p.figures.paymentStatus} />
                          </span>
                          <ProgressBar value={p.progress} label={tl('تقدم {0}', [p.name])} />
                          <span className="flex items-center justify-between gap-2 text-xs text-slate-500">
                            <Deadline p={p} />
                            <MoneyText value={p.figures.outstanding} />
                          </span>
                        </button>
                      ))}
                    </section>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
      {creating && <ProjectFormModal onClose={() => setCreating(false)} onSaved={(id) => navigate(`/freelance/projects/${id}`)} />}
    </div>
  );
}
