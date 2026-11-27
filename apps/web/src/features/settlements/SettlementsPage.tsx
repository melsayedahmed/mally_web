import { DEBT_TYPE_LABELS, type DebtType, type SettlementDetail, type SettlementListItem, periodLabel } from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { HandCoins, Info, Landmark, Pencil, Plus, Trash2, Undo2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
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
import { useSettlementDetail, useSettlementList, useSettlementMutations, useSettlementOverview } from './hooks';
import { ProgressBar, SettlementDetailsModal } from './SettlementDetailsModal';
import { t } from '@pfm/shared';
import { FirstUseHint } from '../hints/FirstUseHint';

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
  if (q.isError) return <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر التحميل')} onRetry={() => q.refetch()} />;
  const o = q.data;
  return (
    <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
      <StatTile label={cfg.outstandingLabel} hint={<><span className="num">{o.openCount}</span> {kind === 'loan' ? t('سلفة مفتوحة') : t('دين مفتوح')}</>}>
        <MoneyText value={o.outstanding} />
      </StatTile>
      <StatTile label={t('متأخر عن موعده')} hint={kind === 'loan' ? t('تجاوز تاريخ الرد المتوقع') : t('تجاوز تاريخ السداد المتوقع')}>
        <span className={cn('num', o.overdueCount > 0 && 'text-rose-600')}>{o.overdueCount}</span>
      </StatTile>
      <StatTile label={`${cfg.periodPrincipalLabel} (${o.period.label})`} hint={<><span className="num">{o.period.principalCount}</span>{' '}{t('عملية')}</>}>
        <MoneyText value={o.period.principal} />
      </StatTile>
      <StatTile label={`${cfg.periodRepaidLabel} (${o.period.label})`} hint={<><span className="num">{o.period.repaidCount}</span>{' '}{t('عملية')}</>}>
        <MoneyText value={o.period.repaid} />
      </StatTile>
      {/* Installment loans (only when there are some): the contract still owed, the installments due, the cost of borrowing. */}
      {o.loans && o.loans.count > 0 && (
        <>
          <StatTile label={t('المتبقي بالعقود')} hint={t('الأصل المتبقي + الفوائد والرسوم المتبقية {0}', [formatMoney(o.loans.costsRemaining)])}>
            <MoneyText value={o.loans.contractRemaining} />
          </StatTile>
          <StatTile label={t('أقساط خلال 30 يوماً')} hint={<><span className="num">{o.loans.upcomingCount}</span>{' '}{t('قسط')}</>}>
            <MoneyText value={o.loans.upcomingAmount} />
          </StatTile>
          <StatTile label={t('أقساط متأخرة')} hint={<><span className="num">{o.loans.overdueCount}</span>{' '}{t('قسط')}</>}>
            <MoneyText value={o.loans.overdueAmount} className={o.loans.overdueCount > 0 ? 'text-rose-600' : undefined} />
          </StatTile>
          <StatTile label={t('فوائد ورسوم مدفوعة ({0})', [o.period.label])} hint={t('تُحتسب مصروفاً')}>
            <MoneyText value={o.loans.periodCosts} />
          </StatTile>
        </>
      )}
    </div>
  );
}

/** Editing an installment loan from the list: its recorded terms come with its details. */
function LoanFormLoader({ record, onClose }: { record: SettlementListItem; onClose: () => void }) {
  const q = useSettlementDetail('debt', record.id);
  if (!q.data) return null;
  return <SettlementFormModal kind="debt" record={record} loanTerms={q.data.loanTerms} onClose={onClose} />;
}

export function SettlementsPage({ kind }: { kind: SettlementKind }) {
  const cfg = SETTLEMENT_CONFIG[kind];
  const { period } = usePeriod();
  const toast = useToast();
  const wallets = useMasterList('wallets');
  const { remove } = useSettlementMutations(kind);

  const [dates, setDates] = useState<DateFilterState>(INITIAL_DATES);
  const [status, setStatus] = useState<'' | 'open' | 'settled'>('');
  const [debtType, setDebtType] = useState<'' | DebtType>('');
  const [walletId, setWalletId] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounced(searchInput.trim());
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' }>({ key: 'date', dir: 'desc' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  useEffect(() => setPage(1), [dates, period, status, walletId, search, debtType, pageSize]);

  const query = useMemo(
    () => ({
      ...dateFilterQuery(dates, period),
      status: status || undefined,
      debtType: debtType || undefined,
      walletId: walletId || undefined,
      search: search || undefined,
      sortBy: sort.key,
      sortDir: sort.dir,
      page,
      pageSize,
    }),
    [dates, period, status, debtType, walletId, search, sort, page, pageSize],
  );
  const list = useSettlementList(kind, query);
  const filtersActive = !!(status || debtType || walletId || searchInput || dates.mode !== 'all');

  const [form, setForm] = useState<{ record?: SettlementListItem; loanTerms?: SettlementDetail['loanTerms'] } | null>(null);
  // A calendar link (/debts?id=12) opens that record directly.
  const [searchParams] = useSearchParams();
  const [detailsId, setDetailsId] = useState<number | null>(() => Number(searchParams.get('id')) || null);
  const [repayFor, setRepayFor] = useState<SettlementListItem | null>(null);
  const [toDelete, setToDelete] = useState<SettlementListItem | null>(null);

  const confirmDelete = async () => {
    if (!toDelete) return;
    try {
      await remove.mutateAsync(toDelete.id);
      toast.success(t('تم حذف {0}', [cfg.noun]));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('تعذر الحذف'));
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
          {r.debtType === 'installment' && (
            <Badge tone="brand" dot={false}>
              {DEBT_TYPE_LABELS.installment}
            </Badge>
          )}
          {r.isOverdue && <Badge tone="danger">{t('متأخر')}</Badge>}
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
    { key: 'wallet', header: t('المحفظة'), hideOnMobile: true, render: (r) => r.walletName ?? <span className="text-xs text-slate-400">{t('بدون تأثير على المحافظ')}</span> },
    {
      key: 'principal',
      header: t('المبلغ'),
      align: 'end',
      sortValue: (r) => r.principal,
      render: (r) => <MoneyText value={r.principal} className="font-semibold text-slate-900 dark:text-white" />,
    },
    {
      key: 'remaining',
      header: t('المتبقي'),
      align: 'end',
      sortValue: (r) => r.remaining,
      render: (r) => (
        <div className="ms-auto flex w-32 flex-col items-end gap-1">
          <MoneyText value={r.remaining} className={r.status === 'settled' ? 'text-slate-400' : 'font-medium'} />
          <div className="w-full">
            <ProgressBar percent={r.settledPercent} settled={r.status === 'settled'} />
          </div>
          {r.loan && r.status === 'open' && (
            <span className="text-[11px] text-slate-500">
              {t('بالعقد')} <MoneyText value={r.loan.contractRemaining} />
            </span>
          )}
        </div>
      ),
    },
    {
      key: 'dueDate',
      header: cfg.dueLabel,
      hideOnMobile: true,
      sortValue: (r) => r.dueDate ?? '',
      // An installment loan: its next installment (the expected date of a simple debt otherwise).
      render: (r) => {
        const date = r.loan ? (r.loan.nextInstallment?.dueDate ?? null) : r.dueDate;
        return date ? (
          <span className="num text-slate-600 dark:text-slate-300" title={r.loan ? t('القسط القادم') : undefined}>
            {formatShortDate(date)}
          </span>
        ) : (
          <span className="text-slate-400">—</span>
        );
      },
    },
    { key: 'status', header: t('الحالة'), render: (r) => <StatusBadge domain={kind} value={r.status} /> },
    {
      key: 'actions',
      header: '',
      align: 'end',
      render: (r) => (
        <div className="flex justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
          {r.status === 'open' && (
            <Button size="sm" variant="ghost" aria-label={cfg.repayAction} title={cfg.repayAction} onClick={() => setRepayFor(r)} icon={<Undo2 className="size-4" />} />
          )}
          <Button size="sm" variant="ghost" aria-label={t('تعديل')} title={t('تعديل')} onClick={() => setForm({ record: r })} icon={<Pencil className="size-4" />} />
          <Button size="sm" variant="ghost" aria-label={t('حذف')} title={t('حذف')} onClick={() => setToDelete(r)} icon={<Trash2 className="size-4" />} />
        </div>
      ),
    },
  ];

  // The repayment form needs the detail shape; a list row has everything except the repayments list.
  const repayRecord = repayFor ? { ...repayFor, repayments: [] } : null;

  return (
    <div className="flex flex-col gap-6">
      {kind === 'loan' && <FirstUseHint id="loans" ready={list.isSuccess} />}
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
            <div role="radiogroup" aria-label={t('الحالة')} className={segmented}>
              {(
                [
                  ['', t('كل الحالات')],
                  ['open', kind === 'loan' ? t('لم تُرد') : t('لسه عليا')],
                  ['settled', kind === 'loan' ? t('تم ردها') : t('اتسددت')],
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
            {kind === 'debt' && (
              <div role="radiogroup" aria-label={t('نوع الدين')} className={segmented}>
                {(
                  [
                    ['', t('كل الأنواع')],
                    ['simple', DEBT_TYPE_LABELS.simple],
                    ['installment', DEBT_TYPE_LABELS.installment],
                  ] as const
                ).map(([v, label]) => (
                  <button key={v} type="button" role="radio" aria-checked={debtType === v} onClick={() => setDebtType(v)} className={segment(debtType === v)}>
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto]">
            <SearchBox value={searchInput} onChange={setSearchInput} placeholder={t('بحث بالاسم أو الملاحظات أو المبلغ…')} />
            <select aria-label={t('المحفظة')} value={walletId} onChange={(e) => setWalletId(e.target.value)} className={filterControl}>
              <option value="">{t('كل المحافظ')}</option>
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
                  setDebtType('');
                  setWalletId('');
                  setSearchInput('');
                }}
              >
                {t('مسح الفلاتر')}
              </Button>
            )}
          </div>
        </div>

        {list.data && list.data.total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/60 px-4 py-2 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-800/30">
            <span>
              {dates.mode === 'month' ? periodLabel(period) : dates.mode === 'year' ? t('سنة {0}', [period.year]) : dates.mode === 'range' ? t('النطاق المحدد') : t('كل الفترات')} ·{' '}
              <span className="num">{list.data.total}</span> {kind === 'loan' ? t('سلفة') : t('دين')}
            </span>
            <span className="flex gap-4">
              <span>
                {t('الإجمالي:')}{' '}<MoneyText value={list.data.totalPrincipal} className="font-semibold text-slate-800 dark:text-slate-100" />
              </span>
              <span>
                {t('المتبقي:')}{' '}<MoneyText value={list.data.totalRemaining} className="font-semibold text-slate-800 dark:text-slate-100" />
              </span>
            </span>
          </div>
        )}

        {list.isError ? (
          <ErrorState message={list.error instanceof ApiError ? list.error.message : t('حدث خطأ غير متوقع')} onRetry={() => list.refetch()} />
        ) : (
          <div className={cn('transition-opacity', list.isPlaceholderData && 'opacity-60')}>
            <DataTable
              rows={list.data?.items ?? []}
              columns={columns}
              rowKey={(r) => r.id}
              loading={list.isPending}
              onRowClick={(r) => setDetailsId(r.id)}
              mobile={{
                title: (r) => columns[0]!.render(r),
                subtitle: (r) => (
                  <>
                    {cfg.dateLabel} <span className="num">{formatShortDate(r.date)}</span> · {r.walletName ?? t('بدون تأثير على المحافظ')}
                  </>
                ),
                value: (r) => <MoneyText value={r.principal} />,
                valueSub: (r) => (
                  <>
                    {t('المتبقي')} <MoneyText value={r.remaining} className={r.status === 'settled' ? 'text-slate-400' : 'font-semibold text-slate-700 dark:text-slate-200'} />
                  </>
                ),
                extra: (r) => {
                  const due = r.loan ? (r.loan.nextInstallment?.dueDate ?? null) : r.dueDate;
                  return (
                    <span className="mt-1.5 flex flex-col gap-1.5">
                      <ProgressBar percent={r.settledPercent} settled={r.status === 'settled'} />
                      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                        <StatusBadge domain={kind} value={r.status} />
                        {due && (
                          <span>
                            {r.loan ? t('القسط القادم') : cfg.dueLabel} <span className="num font-semibold text-slate-700 dark:text-slate-200">{formatShortDate(due)}</span>
                          </span>
                        )}
                        {r.loan && r.status === 'open' && (
                          <span>
                            {t('بالعقد')} <MoneyText value={r.loan.contractRemaining} />
                          </span>
                        )}
                      </span>
                    </span>
                  );
                },
                actions: (r) => (
                  <>
                    {r.status === 'open' && (
                      <Button size="sm" variant="ghost" icon={<Undo2 className="size-4" />} onClick={() => setRepayFor(r)}>
                        {cfg.repayAction}
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => setForm({ record: r })}>
                      {t('تعديل')}
                    </Button>
                    <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setToDelete(r)}>
                      {t('حذف')}
                    </Button>
                  </>
                ),
              }}
              server={{ total: list.data?.total ?? 0, page, pageSize, sort, onSortChange: setSort, onPageChange: setPage, onPageSizeChange: setPageSize }}
              empty={
                filtersActive ? (
                  <EmptyState title={t('لا توجد نتائج')} description={t('لا توجد سجلات تطابق الفلاتر الحالية. غيّر الفلاتر أو امسحها لعرض كل السجلات.')} />
                ) : (
                  <EmptyState
                    icon={kind === 'loan' ? <HandCoins className="size-7" /> : <Landmark className="size-7" />}
                    title={kind === 'loan' ? t('لا توجد سلف') : t('لا توجد ديون')}
                    description={kind === 'loan' ? t('سجّل أي مبلغ أعطيته لشخص لتتابع رده.') : t('سجّل أي مبلغ اقترضته لتتابع سداده.')}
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

      {form &&
        (form.record?.debtType === 'installment' && form.loanTerms === undefined ? (
          <LoanFormLoader key={form.record.id} record={form.record} onClose={() => setForm(null)} />
        ) : (
          <SettlementFormModal key={form.record?.id ?? 'new'} kind={kind} record={form.record} loanTerms={form.loanTerms} onClose={() => setForm(null)} />
        ))}
      {repayRecord && <RepaymentFormModal kind={kind} record={repayRecord} onClose={() => setRepayFor(null)} />}
      {detailsId !== null && (
        <SettlementDetailsModal
          kind={kind}
          id={detailsId}
          onClose={() => setDetailsId(null)}
          onEdit={(record) => {
            setDetailsId(null);
            setForm({ record, loanTerms: record.loanTerms ?? null });
          }}
          onDelete={(record) => {
            setDetailsId(null);
            setToDelete(record);
          }}
        />
      )}
      <ConfirmDialog
        open={!!toDelete}
        title={t('حذف {0}', [cfg.noun])}
        message={
          toDelete
            ? t('سيتم حذف {0} ({1} — {2}) نهائياً{3}.\nستعود أرصدة المحافظ كما كانت قبل تسجيلها.', [cfg.noun, toDelete.personName, formatMoney(toDelete.principal), toDelete.repaymentsCount ? t(' مع {0} من عمليات {1} المرتبطة بها', [toDelete.repaymentsCount, cfg.repaymentNoun]) : ''])
            : ''
        }
        confirmLabel={t('حذف')}
        busy={remove.isPending}
        onConfirm={confirmDelete}
        onCancel={() => setToDelete(null)}
      />
    </div>
  );
}
