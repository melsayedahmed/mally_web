import { type SettlementListItem, periodLabel } from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { HandCoins, Info, Landmark, Pencil, Plus, Trash2, Undo2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, Card, MoneyText } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { type Column, DataTable } from '../../components/ui/DataTable';
import { type DateFilterState, DateModeFilter, SearchBox, dateFilterQuery, filterControl, segment, segmented, useDebounced } from '../../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatDate, formatShortDate } from '../../lib/format';
import { usePeriod } from '../../state/period';
import { StatTile } from '../transactions/charts';
import { StatusBadge } from '../settings/components';
import { useMasterList } from '../settings/hooks';
import { SETTLEMENT_CONFIG, type SettlementKind } from './config';
import { RepaymentFormModal, SettlementFormModal } from './forms';
import { useSettlementList, useSettlementMutations, useSettlementOverview } from './hooks';
import { ProgressBar, SettlementDetailsModal } from './SettlementDetailsModal';

const PAGE_SIZE = 15;
// Outstanding records can be from any month, so the list starts unfiltered by date.
const INITIAL_DATES: DateFilterState = { mode: 'all', from: '', to: '' };

function Overview({ kind }: { kind: SettlementKind }) {
  const cfg = SETTLEMENT_CONFIG[kind];
  const { period } = usePeriod();
  const q = useSettlementOverview(kind, period);
  if (q.isPending) {
    return (
      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Card key={i} className="px-5 py-4">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="mt-3 h-7 w-28" />
          </Card>
        ))}
      </div>
    );
  }
  if (q.isError) return <ErrorState message={q.error instanceof ApiError ? q.error.message : 'تعذر التحميل'} onRetry={() => q.refetch()} />;
  const o = q.data;
  return (
    <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
      <StatTile label={cfg.outstandingLabel} hint={<><span className="num">{o.openCount}</span> {kind === 'loan' ? 'سلفة مفتوحة' : 'دين مفتوح'}</>}>
        <MoneyText value={o.outstanding} />
      </StatTile>
      <StatTile label="متأخر عن موعده" hint={kind === 'loan' ? 'تجاوز تاريخ الرد المتوقع' : 'تجاوز تاريخ السداد المتوقع'}>
        <span className={cn('num', o.overdueCount > 0 && 'text-rose-600')}>{o.overdueCount}</span>
      </StatTile>
      <StatTile label={`${cfg.periodPrincipalLabel} (${o.period.label})`} hint={<><span className="num">{o.period.principalCount}</span> عملية</>}>
        <MoneyText value={o.period.principal} />
      </StatTile>
      <StatTile label={`${cfg.periodRepaidLabel} (${o.period.label})`} hint={<><span className="num">{o.period.repaidCount}</span> عملية</>}>
        <MoneyText value={o.period.repaid} />
      </StatTile>
    </div>
  );
}

export function SettlementsPage({ kind }: { kind: SettlementKind }) {
  const cfg = SETTLEMENT_CONFIG[kind];
  const { period } = usePeriod();
  const toast = useToast();
  const wallets = useMasterList('wallets');
  const { remove } = useSettlementMutations(kind);

  const [dates, setDates] = useState<DateFilterState>(INITIAL_DATES);
  const [status, setStatus] = useState<'' | 'open' | 'settled'>('');
  const [walletId, setWalletId] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounced(searchInput.trim());
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' }>({ key: 'date', dir: 'desc' });
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [dates, period, status, walletId, search]);

  const query = useMemo(
    () => ({
      ...dateFilterQuery(dates, period),
      status: status || undefined,
      walletId: walletId || undefined,
      search: search || undefined,
      sortBy: sort.key,
      sortDir: sort.dir,
      page,
      pageSize: PAGE_SIZE,
    }),
    [dates, period, status, walletId, search, sort, page],
  );
  const list = useSettlementList(kind, query);
  const filtersActive = !!(status || walletId || searchInput || dates.mode !== 'all');

  const [form, setForm] = useState<{ record?: SettlementListItem } | null>(null);
  const [detailsId, setDetailsId] = useState<number | null>(null);
  const [repayFor, setRepayFor] = useState<SettlementListItem | null>(null);
  const [toDelete, setToDelete] = useState<SettlementListItem | null>(null);

  const confirmDelete = async () => {
    if (!toDelete) return;
    try {
      await remove.mutateAsync(toDelete.id);
      toast.success(`تم حذف ${cfg.noun}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'تعذر الحذف');
    }
    setToDelete(null);
  };

  const columns: Column<SettlementListItem>[] = [
    {
      key: 'person',
      header: cfg.personLabel,
      sortValue: (r) => r.personName,
      render: (r) => (
        <span className="flex flex-wrap items-center gap-2 font-medium text-slate-800 dark:text-slate-100">
          {r.personName}
          {r.isOverdue && <Badge tone="danger">متأخر</Badge>}
        </span>
      ),
    },
    {
      key: 'date',
      header: cfg.dateLabel,
      sortValue: (r) => r.date,
      render: (r) => (
        <span className="num whitespace-nowrap text-slate-600 dark:text-slate-300" title={formatDate(r.date)}>
          {formatShortDate(r.date)}
        </span>
      ),
    },
    { key: 'wallet', header: 'المحفظة', hideOnMobile: true, render: (r) => r.walletName ?? <span className="text-xs text-slate-400">بدون تأثير على المحافظ</span> },
    {
      key: 'principal',
      header: 'المبلغ',
      align: 'end',
      sortValue: (r) => r.principal,
      render: (r) => <MoneyText value={r.principal} className="font-semibold text-slate-900 dark:text-white" />,
    },
    {
      key: 'remaining',
      header: 'المتبقي',
      align: 'end',
      sortValue: (r) => r.remaining,
      render: (r) => (
        <div className="ms-auto flex w-32 flex-col items-end gap-1">
          <MoneyText value={r.remaining} className={r.status === 'settled' ? 'text-slate-400' : 'font-medium'} />
          <div className="w-full">
            <ProgressBar percent={r.settledPercent} settled={r.status === 'settled'} />
          </div>
        </div>
      ),
    },
    {
      key: 'dueDate',
      header: cfg.dueLabel,
      hideOnMobile: true,
      sortValue: (r) => r.dueDate ?? '',
      render: (r) => (r.dueDate ? <span className="num text-slate-600 dark:text-slate-300">{formatShortDate(r.dueDate)}</span> : <span className="text-slate-400">—</span>),
    },
    { key: 'status', header: 'الحالة', render: (r) => <StatusBadge domain={kind} value={r.status} /> },
    {
      key: 'actions',
      header: '',
      align: 'end',
      render: (r) => (
        <div className="flex justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
          {r.status === 'open' && (
            <Button size="sm" variant="ghost" aria-label={cfg.repayAction} title={cfg.repayAction} onClick={() => setRepayFor(r)} icon={<Undo2 className="size-4" />} />
          )}
          <Button size="sm" variant="ghost" aria-label="تعديل" title="تعديل" onClick={() => setForm({ record: r })} icon={<Pencil className="size-4" />} />
          <Button size="sm" variant="ghost" aria-label="حذف" title="حذف" onClick={() => setToDelete(r)} icon={<Trash2 className="size-4" />} />
        </div>
      ),
    },
  ];

  // The repayment form needs the detail shape; a list row has everything except the repayments list.
  const repayRecord = repayFor ? { ...repayFor, repayments: [] } : null;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="flex max-w-3xl items-start gap-2 text-sm leading-6 text-slate-500">
          <Info className="mt-1 size-4 shrink-0 text-brand-600" />
          {cfg.explanation}
        </p>
        <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
          {cfg.addLabel}
        </Button>
      </div>

      <Overview kind={kind} />

      <Card>
        <div className="flex flex-col gap-3 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <DateModeFilter value={dates} onChange={setDates} period={period} idPrefix={kind} allowAll />
            <div role="radiogroup" aria-label="الحالة" className={segmented}>
              {(
                [
                  ['', 'كل الحالات'],
                  ['open', kind === 'loan' ? 'لم تُرد' : 'لسه عليا'],
                  ['settled', kind === 'loan' ? 'تم ردها' : 'اتسددت'],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={status === v}
                  onClick={() => setStatus(v)}
                  className={segment(status === v)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto]">
            <SearchBox value={searchInput} onChange={setSearchInput} placeholder="بحث بالاسم أو الملاحظات أو المبلغ…" />
            <select aria-label="المحفظة" value={walletId} onChange={(e) => setWalletId(e.target.value)} className={filterControl}>
              <option value="">كل المحافظ</option>
              {(wallets.data ?? []).map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
            {filtersActive && (
              <Button
                variant="ghost"
                size="sm"
                className="h-9"
                icon={<X className="size-4" />}
                onClick={() => {
                  setDates(INITIAL_DATES);
                  setStatus('');
                  setWalletId('');
                  setSearchInput('');
                }}
              >
                مسح الفلاتر
              </Button>
            )}
          </div>
        </div>

        {list.data && list.data.total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/60 px-4 py-2 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-800/30">
            <span>
              {dates.mode === 'month' ? periodLabel(period) : dates.mode === 'year' ? `سنة ${period.year}` : dates.mode === 'range' ? 'النطاق المحدد' : 'كل الفترات'} ·{' '}
              <span className="num">{list.data.total}</span> {kind === 'loan' ? 'سلفة' : 'دين'}
            </span>
            <span className="flex gap-4">
              <span>
                الإجمالي: <MoneyText value={list.data.totalPrincipal} className="font-semibold text-slate-800 dark:text-slate-100" />
              </span>
              <span>
                المتبقي: <MoneyText value={list.data.totalRemaining} className="font-semibold text-slate-800 dark:text-slate-100" />
              </span>
            </span>
          </div>
        )}

        {list.isError ? (
          <ErrorState message={list.error instanceof ApiError ? list.error.message : 'حدث خطأ غير متوقع'} onRetry={() => list.refetch()} />
        ) : (
          <div className={cn('transition-opacity', list.isPlaceholderData && 'opacity-60')}>
            <DataTable
              rows={list.data?.items ?? []}
              columns={columns}
              rowKey={(r) => r.id}
              loading={list.isPending}
              onRowClick={(r) => setDetailsId(r.id)}
              server={{ total: list.data?.total ?? 0, page, pageSize: PAGE_SIZE, sort, onSortChange: setSort, onPageChange: setPage }}
              empty={
                filtersActive ? (
                  <EmptyState title="لا توجد نتائج" description="لا توجد سجلات تطابق الفلاتر الحالية." />
                ) : (
                  <EmptyState
                    icon={kind === 'loan' ? <HandCoins className="size-7" /> : <Landmark className="size-7" />}
                    title={kind === 'loan' ? 'لا توجد سلف' : 'لا توجد ديون'}
                    description={kind === 'loan' ? 'سجّل أي مبلغ أعطيته لشخص لتتابع رده.' : 'سجّل أي مبلغ اقترضته لتتابع سداده.'}
                    action={
                      <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
                        {cfg.addLabel}
                      </Button>
                    }
                  />
                )
              }
            />
          </div>
        )}
      </Card>

      {form && <SettlementFormModal key={form.record?.id ?? 'new'} kind={kind} record={form.record} onClose={() => setForm(null)} />}
      {repayRecord && <RepaymentFormModal kind={kind} record={repayRecord} onClose={() => setRepayFor(null)} />}
      {detailsId !== null && (
        <SettlementDetailsModal
          kind={kind}
          id={detailsId}
          onClose={() => setDetailsId(null)}
          onEdit={(record) => {
            setDetailsId(null);
            setForm({ record });
          }}
          onDelete={(record) => {
            setDetailsId(null);
            setToDelete(record);
          }}
        />
      )}
      <ConfirmDialog
        open={!!toDelete}
        title={`حذف ${cfg.noun}`}
        message={
          toDelete
            ? `سيتم حذف ${cfg.noun} (${toDelete.personName} — ${formatMoney(toDelete.principal)}) نهائياً${
                toDelete.repaymentsCount ? ` مع ${toDelete.repaymentsCount} من عمليات ${cfg.repaymentNoun} المرتبطة بها` : ''
              }.\nستعود أرصدة المحافظ كما كانت قبل تسجيلها.`
            : ''
        }
        confirmLabel="حذف"
        busy={remove.isPending}
        onConfirm={confirmDelete}
        onCancel={() => setToDelete(null)}
      />
    </div>
  );
}
