import { Money, formatCount, periodLabel } from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { Lock, Pencil, Plus, Tag as TagIcon, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Card, MoneyText } from '../../components/ui/Card';
import { MoneyCurrency } from '../../lib/currency';
import { CurrencyFilter, CurrencyTag, currenciesOf } from '../currency/ui';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { type Column, DataTable, type MobileCard } from '../../components/ui/DataTable';
import {
  type DateFilterState,
  DateModeFilter,
  SearchBox,
  dateFilterQuery,
  filterControl,
  initialDateFilter,
  useDebounced,
} from '../../components/ui/Filters';
import { EmptyState, ErrorState } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError, api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatDate, formatShortDate } from '../../lib/format';
import { usePeriod } from '../../state/period';
import { useMasterList } from '../settings/hooks';
import { TX_CONFIG, type TxKind, type TxRow, refOf } from './config';
import { type TxQuery, useTxList, useTxMutations } from './hooks';
import { TransactionDetailsModal } from './TransactionDetailsModal';
import { TransactionFormModal } from './TransactionFormModal';
import { ResultsSummary } from './ResultsSummary';
import { TagFilter, TagList } from '../tags/ui';
import { RecordTagsDialog } from '../tags/RecordTagsDialog';
import { txDeletedMessage } from './messages';
import { t } from '@pfm/shared';
import { FirstUseHint } from '../hints/FirstUseHint';
import { useInstruments } from '../instruments/hooks';
import { instrumentFilterOptions } from '../instruments/logic';
import { InstrumentFilter, InstrumentName } from '../instruments/ui';

/** The filter row's columns: search, reference, wallet, tags, then currency and instrument when offered (literal classes for Tailwind). */
const FILTER_GRID = ['sm:grid-cols-[1fr_auto_auto_auto_auto]', 'sm:grid-cols-[1fr_auto_auto_auto_auto_auto]', 'sm:grid-cols-[1fr_auto_auto_auto_auto_auto_auto]'] as const;

const control = filterControl;

const isTransferFee = (r: TxRow): r is Extract<TxRow, { transferAmount: unknown }> => 'transferAmount' in r && r.transferAmount !== null;

/** Every amount of a row is in its wallet's currency. */
function AmountCell({ row }: { row: TxRow }) {
  return (
    <MoneyCurrency currency={row.currency}>
      <AmountFigures row={row} />
    </MoneyCurrency>
  );
}

/**
 * A transfer fee shows the whole operation — what left the wallet (transfer +
 * fee) — with the breakdown; only the fee is spending and only it is summed.
 */
function AmountFigures({ row: r }: { row: TxRow }) {
  // An expense with its fee: the expense stays its own amount; the fee is its own row (counted once).
  if ('feeAmount' in r && Money.of(r.feeAmount).isPositive()) {
    return (
      <span className="flex flex-col items-end">
        <MoneyText value={r.amount} className="font-semibold text-slate-900 dark:text-white" />
        <span className="whitespace-nowrap text-[11px] text-amber-700 dark:text-amber-400">
          {t('+ رسوم')}{' '}<MoneyText value={r.feeAmount} />{' '}{t('· الخصم')}{' '}<MoneyText value={Money.of(r.amount).plus(r.feeAmount).toString()} />
        </span>
      </span>
    );
  }
  if ('parentAmount' in r && r.linkedTo === 'expense_fee' && r.parentAmount) {
    return (
      <span className="flex flex-col items-end">
        <MoneyText value={r.amount} className="font-semibold text-slate-900 dark:text-white" />
        <span className="whitespace-nowrap text-[11px] text-slate-500">
          {t('رسوم على مصروف')}{' '}<MoneyText value={r.parentAmount} />
        </span>
      </span>
    );
  }
  if (!isTransferFee(r)) return <MoneyText value={r.amount} className="font-semibold text-slate-900 dark:text-white" />;
  return (
    <span className="flex flex-col items-end">
      <MoneyText value={r.outgoingTotal ?? r.amount} className="font-semibold text-slate-900 dark:text-white" />
      <span className="whitespace-nowrap text-[11px] text-slate-500">
        {r.outgoingTotal ? (
          <>
            {t('تحويل')}{' '}<MoneyText value={r.transferAmount!} />{' '}{t('+ رسوم')}{' '}<MoneyText value={r.amount} />
          </>
        ) : (
          <>
            {t('رسوم من تحويل')}{' '}<MoneyText value={r.transferAmount!} />
          </>
        )}
      </span>
    </span>
  );
}

/**
 * `lockPeriod` pins the list to the selected month/year (Current Month page):
 * the date-mode filter is hidden and the period selector is the only date control.
 */
export function TransactionsTable({ kind, lockPeriod = false }: { kind: TxKind; lockPeriod?: boolean }) {
  const cfg = TX_CONFIG[kind];
  const { period } = usePeriod();
  const toast = useToast();
  const wallets = useMasterList('wallets');
  const refs = useMasterList(cfg.refResource);
  const { remove } = useTxMutations(kind);

  // ------------------------------------------------------------ filters
  const [dates, setDates] = useState<DateFilterState>(initialDateFilter);
  const [walletId, setWalletId] = useState('');
  const [currency, setCurrency] = useState('');
  const currencies = currenciesOf(wallets.data);
  // A currency shows only its wallets; a wallet in another one is let go.
  const walletOptions = (wallets.data ?? []).filter((w) => !currency || w.currency === currency);
  const chooseCurrency = (c: string) => {
    setCurrency(c);
    if (c && walletId && wallets.data?.find((w) => String(w.id) === walletId)?.currency !== c) setWalletId('');
  };
  const [refId, setRefIdState] = useState('');
  // Expenses: a subcategory of the chosen category (another category lets it go).
  const [subId, setSubId] = useState('');
  const setRefId = (id: string) => {
    setRefIdState(id);
    setSubId('');
  };
  const subOptions = kind === 'expense' ? ((refs.data as { id: number; subcategories?: { id: number; name: string }[] }[] | undefined)?.find((c) => String(c.id) === refId)?.subcategories ?? []) : [];
  // Payment instrument (either kind's own): its choices follow the chosen wallet.
  const instruments = useInstruments();
  const [instrumentId, setInstrumentId] = useState('');
  const chooseWallet = (id: string) => {
    setWalletId(id);
    if (instrumentId && !instrumentFilterOptions(instruments.data, id).some((i) => String(i.id) === instrumentId)) setInstrumentId('');
  };
  const [tagIds, setTagIds] = useState<number[]>([]);
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounced(searchInput.trim());
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' }>({ key: 'date', dir: 'desc' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const query = useMemo<TxQuery>(
    () => ({
      ...dateFilterQuery(dates, period),
      walletId: walletId || undefined,
      currency: currency || undefined,
      [cfg.refField]: refId || undefined,
      ...(subId ? { subcategoryId: subId } : {}),
      instrumentId: instrumentId || undefined,
      search: search || undefined,
      tagIds: tagIds.length ? tagIds.join(',') : undefined,
      sortBy: sort.key,
      sortDir: sort.dir,
      page,
      pageSize,
    }),
    [dates, period, walletId, currency, refId, subId, instrumentId, tagIds, search, sort, page, pageSize, cfg.refField],
  );

  // Any filter change goes back to page 1.
  useEffect(() => setPage(1), [dates, period, walletId, currency, refId, subId, instrumentId, tagIds, search, pageSize]);

  const list = useTxList(kind, query);
  const mode = dates.mode;
  const filtersActive = !!(walletId || currency || refId || instrumentId || tagIds.length || searchInput || mode !== 'month');

  const clearFilters = () => {
    setDates(initialDateFilter);
    setWalletId('');
    setCurrency('');
    setRefId('');
    setInstrumentId('');
    setTagIds([]);
    setSearchInput('');
  };

  // ------------------------------------------------------------ dialogs
  const [form, setForm] = useState<{ row?: TxRow } | null>(null);
  const [details, setDetails] = useState<TxRow | null>(null);
  const [toDelete, setToDelete] = useState<TxRow | null>(null);
  const [tagging, setTagging] = useState<TxRow | null>(null);

  // ?open=<id> (from search or the activity log): that record's details, wherever its date falls; the link is then dropped.
  const [params, setParams] = useSearchParams();
  const openId = Number(params.get('open'));
  useEffect(() => {
    if (!Number.isInteger(openId) || openId <= 0) return;
    let cancelled = false;
    api
      .get<TxRow>(`/${cfg.path}/${openId}`)
      .then((row) => !cancelled && setDetails(row))
      .catch(() => !cancelled && toast.error(t('السجل غير موجود — ربما حُذف')))
      .finally(() => {
        if (cancelled) return;
        const next = new URLSearchParams(params);
        next.delete('open');
        setParams(next, { replace: true });
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per link
  }, [openId]);

  const confirmDelete = async () => {
    if (!toDelete) return;
    try {
      await remove.mutateAsync(toDelete.id);
      toast.success(txDeletedMessage(kind, toDelete));
      setToDelete(null);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('تعذر الحذف'));
      setToDelete(null);
    }
  };

  // Tags / edit / delete — icon-only in the desktop table, labelled under a phone card.
  const rowActions = (r: TxRow, labelled = false) => (
    <>
      {/* Tags are only labels: even a record managed elsewhere can carry them. */}
      <Button size="sm" variant="ghost" aria-label={t('الوسوم')} title={t('الوسوم')} onClick={() => setTagging(r)} icon={<TagIcon className="size-4" />}>
        {labelled ? t('الوسوم') : undefined}
      </Button>
      {!r.linkedTo && (
        <>
          <Button size="sm" variant="ghost" aria-label={t('تعديل')} title={t('تعديل')} onClick={() => setForm({ row: r })} icon={<Pencil className="size-4" />}>
            {labelled ? t('تعديل') : undefined}
          </Button>
          <Button size="sm" variant="ghost" aria-label={t('حذف')} title={t('حذف')} onClick={() => setToDelete(r)} icon={<Trash2 className="size-4" />}>
            {labelled ? t('حذف') : undefined}
          </Button>
        </>
      )}
    </>
  );

  // Phones and tablets: one card per record — the same fields, details on tap, actions underneath.
  const mobileCard: MobileCard<TxRow> = {
    title: (r) => {
      const ref = refOf(r);
      return (
        <span className="inline-flex min-w-0 items-center gap-2">
          {ref.color && <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: ref.color }} aria-hidden />}
          <span className="min-w-0 truncate">{ref.label}</span>
          {r.linkedTo && <Lock className="size-3.5 shrink-0 text-slate-400" aria-label={t('مرتبط بوحدة أخرى')} />}
        </span>
      );
    },
    subtitle: (r) => (
      <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <span className="num" title={formatDate(r.date)}>{formatShortDate(r.date)}</span>
        <span aria-hidden>·</span>
        <span className="inline-flex items-center gap-1">
          {r.walletName}
          <CurrencyTag currency={r.currency} />
        </span>
        <InstrumentName name={r.instrumentName} />
      </span>
    ),
    value: (r) => <AmountCell row={r} />,
    extra: (r) => (
      <>
        {(r.notes ?? r.description) && <span className="line-clamp-2 text-xs text-slate-500">{r.notes ?? r.description}</span>}
        {r.tags.length > 0 && (
          <span className="mt-0.5 flex flex-wrap gap-1">
            <TagList tags={r.tags} />
          </span>
        )}
      </>
    ),
    actions: (r) => rowActions(r, true),
  };

  // ------------------------------------------------------------ columns
  const columns: Column<TxRow>[] = [
    {
      key: 'date',
      header: t('التاريخ'),
      sortValue: (r) => r.date,
      render: (r) => (
        <span className="num whitespace-nowrap text-slate-600 dark:text-slate-300" title={formatDate(r.date)}>
          {formatShortDate(r.date)}
        </span>
      ),
    },
    {
      key: cfg.refSortKey,
      header: cfg.refLabel,
      sortValue: (r) => refOf(r).name,
      render: (r) => {
        const ref = refOf(r);
        return (
          <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="inline-flex items-center gap-2 font-medium text-slate-800 dark:text-slate-100">
              {ref.color && <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: ref.color }} aria-hidden />}
              {ref.label}
              {r.linkedTo && <Lock className="size-3.5 text-slate-400" aria-label={t('مرتبط بوحدة أخرى')} />}
            </span>
            {/* A few tags beside the name, then "+N". */}
            <TagList tags={r.tags} />
          </span>
        );
      },
    },
    {
      key: 'wallet',
      header: t('المحفظة'),
      sortValue: (r) => r.walletName,
      hideOnMobile: true,
      render: (r) => (
        <span className="flex flex-col items-start gap-0.5">
          <span className="inline-flex items-center gap-1.5">
            {r.walletName}
            <CurrencyTag currency={r.currency} />
          </span>
          <InstrumentName name={r.instrumentName} />
        </span>
      ),
    },
    {
      key: 'notes',
      header: t('ملاحظات'),
      hideOnMobile: true,
      render: (r) => <span className="line-clamp-1 max-w-[16rem] text-slate-500">{r.notes ?? r.description ?? '—'}</span>,
    },
    {
      key: 'amount',
      header: t('المبلغ'),
      align: 'end',
      sortValue: (r) => r.amount,
      render: (r) => <AmountCell row={r} />,
    },
    {
      key: 'actions',
      header: '',
      align: 'end',
      render: (r) => (
        <div className="flex justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
          {rowActions(r)}
        </div>
      ),
    },
  ];

  const scopeLabel = mode === 'month' ? periodLabel(period) : mode === 'year' ? t('سنة {0}', [period.year]) : t('النطاق المحدد');

  return (
    <section aria-label={t('سجل {0}', [cfg.noun])} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">{kind === 'income' ? t('سجل الدخل') : t('سجل المصروفات')}</h2>
        <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
          {cfg.addLabel}
        </Button>
      </div>
      {/* Filtering helps once there are records to filter. */}
      <FirstUseHint id="transactions" ready={!!list.data && list.data.total > 0} />

      <Card>
        {/* Filters — one row above the table */}
        <div className="flex flex-col gap-3 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
          {!lockPeriod && <DateModeFilter value={dates} onChange={setDates} period={period} idPrefix={kind} />}
          <div className={cn('grid gap-2', FILTER_GRID[(currencies.length > 1 ? 1 : 0) + (instruments.data?.length ? 1 : 0)])}>
            <SearchBox value={searchInput} onChange={setSearchInput} placeholder={t('بحث في الملاحظات أو الأسماء أو المبلغ…')} />
            <select aria-label={cfg.refLabel} value={refId} onChange={(e) => setRefId(e.target.value)} className={control}>
              <option value="">{cfg.refPlaceholder}</option>
              {(refs.data ?? []).map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
            {subOptions.length > 0 && (
              <select aria-label={t('التصنيف الفرعي')} value={subId} onChange={(e) => setSubId(e.target.value)} className={control}>
                <option value="">{t('كل التصنيفات الفرعية')}</option>
                {subOptions.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            )}
            <select aria-label={t('المحفظة')} value={walletId} onChange={(e) => chooseWallet(e.target.value)} className={control}>
              <option value="">{t('كل المحافظ')}</option>
              {walletOptions.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
            <TagFilter value={tagIds} onChange={setTagIds} />
            <InstrumentFilter instruments={instruments.data} walletId={walletId} value={instrumentId} onChange={setInstrumentId} />
            <CurrencyFilter currencies={currencies} value={currency} onChange={chooseCurrency} />
            {filtersActive && (
              <Button variant="ghost" size="sm" className="h-9" icon={<X className="size-4" />} onClick={clearFilters}>
                {t('مسح الفلاتر')}
              </Button>
            )}
          </div>
        </div>

        {list.data && list.data.total > 0 && (
          <ResultsSummary
            scope={scopeLabel}
            count={t('{0} عملية', [formatCount(list.data.total)])}
            total={list.data.total}
            page={list.data.page}
            pageSize={list.data.pageSize}
            shown={list.data.items.length}
            totals={list.data.totals}
            note={list.data.items.some(isTransferFee) ? t('رسوم التحويل تُحتسب في الإجمالي بقيمة الرسوم فقط ·') : undefined}
          />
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
              onRowClick={setDetails}
              mobile={mobileCard}
              server={{
                total: list.data?.total ?? 0,
                page,
                pageSize,
                sort,
                onSortChange: setSort,
                onPageChange: setPage,
                onPageSizeChange: setPageSize,
              }}
              empty={
                filtersActive ? (
                  <EmptyState title={t('لا توجد نتائج')} description={t('لا توجد عمليات تطابق الفلاتر الحالية. غيّر الفلاتر أو امسحها لعرض كل العمليات.')} />
                ) : (
                  <EmptyState
                    title={kind === 'income' ? t('لا يوجد دخل في {0}', [periodLabel(period)]) : t('لا توجد مصروفات في {0}', [periodLabel(period)])}
                    description={kind === 'income' ? t('سجّل أول دخل لهذا الشهر.') : t('سجّل أول مصروف لهذا الشهر.')}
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

      {form && <TransactionFormModal key={form.row?.id ?? 'new'} kind={kind} row={form.row} period={period} onClose={() => setForm(null)} />}
      {tagging && <RecordTagsDialog kind={kind} record={tagging} onClose={() => setTagging(null)} />}
      {details && (
        <TransactionDetailsModal
          kind={kind}
          row={details}
          onClose={() => setDetails(null)}
          onEdit={() => {
            setForm({ row: details });
            setDetails(null);
          }}
          onDelete={() => {
            setToDelete(details);
            setDetails(null);
          }}
        />
      )}
      <ConfirmDialog
        open={!!toDelete}
        title={kind === 'income' ? t('حذف الدخل') : t('حذف المصروف')}
        message={
          toDelete
            ? t('سيتم حذف عملية بمبلغ {0} بتاريخ {1} ({2}).\n{3}', [formatMoney(toDelete.amount, { currency: toDelete.currency }), formatDate(toDelete.date), refOf(toDelete).name, cfg.deleteHint])
            : ''
        }
        confirmLabel={t('حذف')}
        busy={remove.isPending}
        onConfirm={confirmDelete}
        onCancel={() => setToDelete(null)}
      />
    </section>
  );
}
