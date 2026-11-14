import { type MasterStatus } from '@pfm/shared';
import { Plus } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { type Column, DataTable } from '../../components/ui/DataTable';
import { EmptyState, ErrorState } from '../../components/ui/States';
import { ApiError } from '../../lib/api';
import { RowActions, StatusBadge, type StatusFilterValue, StatusFilter, matchesStatus, useRowActions } from './components';
import { type MasterResource, type MasterRowMap, useMasterList } from './hooks';
import { t } from '@pfm/shared';

type BaseRow = { id: number; name: string; status: MasterStatus; usageCount: number; isSystem?: boolean };

export interface MasterSectionProps<R extends MasterResource> {
  resource: R;
  title: string;
  description: string;
  /** Singular noun used in messages, e.g. "التصنيف". */
  noun: string;
  addLabel: string;
  emptyIcon: ReactNode;
  emptyDescription: string;
  columns: Column<MasterRowMap[R]>[];
  searchText: (row: MasterRowMap[R]) => string;
  /** Omit to keep the server order (e.g. category sort order). */
  initialSortKey?: string;
  renderForm: (row: MasterRowMap[R] | undefined, onClose: () => void) => ReactNode;
  summary?: (rows: MasterRowMap[R][]) => ReactNode;
  confirmWarning?: (row: BaseRow, action: 'deactivate' | 'archive' | 'delete') => string | null;
}

/** Table + filters + add/edit/status actions for one kind of master data. */
export function MasterSection<R extends MasterResource>(props: MasterSectionProps<R>) {
  const { data, isPending, isError, error, refetch } = useMasterList(props.resource);
  const rows = useMemo(() => (data ?? []) as (MasterRowMap[R] & BaseRow)[], [data]);
  const [filter, setFilter] = useState<StatusFilterValue>('current');
  const [form, setForm] = useState<{ row?: MasterRowMap[R] } | null>(null);
  const actions = useRowActions(props.resource, props.noun, props.confirmWarning);

  const visible = useMemo(() => rows.filter((r) => matchesStatus(r.status, filter)), [rows, filter]);
  const [first, ...rest] = props.columns;

  const columns: Column<MasterRowMap[R]>[] = [
    ...props.columns,
    {
      key: 'status',
      header: t('الحالة'),
      sortValue: (r) => (r as BaseRow).status,
      render: (r) => <StatusBadge domain="master" value={(r as BaseRow).status} />,
    },
    {
      key: 'actions',
      header: '',
      align: 'end',
      render: (r) => (
        <RowActions row={r as BaseRow} onEdit={() => setForm({ row: r })} onAction={(a) => actions.request(r as BaseRow, a)} />
      ),
    },
  ];

  return (
    <section className="flex flex-col gap-4" aria-label={props.title}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">{props.title}</h2>
          <p className="mt-0.5 max-w-2xl text-sm text-slate-500">{props.description}</p>
        </div>
        <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
          {props.addLabel}
        </Button>
      </div>

      {props.summary && !isPending && !isError && props.summary(rows)}

      <Card>
        {isError ? (
          <ErrorState message={error instanceof ApiError ? error.message : t('حدث خطأ غير متوقع')} onRetry={() => refetch()} />
        ) : (
          <DataTable
            rows={visible}
            columns={columns}
            rowKey={(r) => r.id}
            loading={isPending}
            searchText={props.searchText}
            searchPlaceholder={t('بحث بالاسم…')}
            initialSort={props.initialSortKey ? { key: props.initialSortKey, dir: 'asc' } : undefined}
            rowClassName={(r) => ((r as BaseRow).status === 'archived' ? 'opacity-60' : undefined)}
            mobile={{
              // Phones and tablets: the name, every other column as «label: value», the status and the same actions.
              title: (r) => first?.render(r),
              extra: (r) => (
                <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                  <StatusBadge domain="master" value={(r as BaseRow).status} />
                  {rest.map((c) => (
                    <span key={c.key} className="inline-flex items-center gap-1">
                      <span>{c.header}:</span>
                      <span className="font-semibold text-slate-700 dark:text-slate-200">{c.render(r)}</span>
                    </span>
                  ))}
                </span>
              ),
              actions: (r) => <RowActions row={r as BaseRow} onEdit={() => setForm({ row: r })} onAction={(a) => actions.request(r as BaseRow, a)} />,
            }}
            toolbar={<StatusFilter value={filter} onChange={setFilter} rows={rows} />}
            empty={
              rows.length === 0 ? (
                <EmptyState
                  icon={props.emptyIcon}
                  title={t('لا توجد بيانات بعد')}
                  description={props.emptyDescription}
                  action={
                    <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
                      {props.addLabel}
                    </Button>
                  }
                />
              ) : (
                <EmptyState title={t('لا توجد عناصر بهذه الحالة')} description={t('غيّر عامل التصفية لعرض عناصر أخرى.')} />
              )
            }
          />
        )}
      </Card>

      {form && props.renderForm(form.row, () => setForm(null))}
      {actions.dialog}
    </section>
  );
}
