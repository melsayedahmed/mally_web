import { Money, type TransferListItem, periodLabel, formatCount } from '@pfm/shared';
import { formatMoney } from '../lib/money';
import { ArrowLeft, ArrowLeftRight, GitMerge, Info, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '../components/ui/Button';
import { Card, MoneyText } from '../components/ui/Card';
import { CurrencyFilter, currenciesOf } from '../features/currency/ui';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { type Column, DataTable } from '../components/ui/DataTable';
import {
  type DateFilterState,
  DateModeFilter,
  SearchBox,
  dateFilterQuery,
  filterControl,
  initialDateFilter,
  useDebounced,
} from '../components/ui/Filters';
import { EmptyState, ErrorState } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { useMasterList } from '../features/settings/hooks';
import { useTransferMutations, useTransfers } from '../features/transfers/hooks';
import { TransferFormModal } from '../features/transfers/TransferFormModal';
import { ResultsSummary } from '../features/transactions/ResultsSummary';
import { transferDeletedMessage } from '../features/transactions/messages';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatDate, formatShortDate } from '../lib/format';
import { usePeriod } from '../state/period';
import { t as tl } from '@pfm/shared';
import { useInstruments } from '../features/instruments/hooks';
import { instrumentFilterOptions } from '../features/instruments/logic';
import { InstrumentFilter, InstrumentName } from '../features/instruments/ui';

/** The filter row's columns: search, wallet, then currency and instrument when offered (literal classes for Tailwind). */
const FILTER_GRID = ['sm:grid-cols-[1fr_auto_auto]', 'sm:grid-cols-[1fr_auto_auto_auto]', 'sm:grid-cols-[1fr_auto_auto_auto_auto]'] as const;


export function TransfersPage() {
  const { period } = usePeriod();
  const toast = useToast();
  const wallets = useMasterList('wallets');
  const { remove } = useTransferMutations();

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
  // Payment instrument on either side: its choices follow the chosen wallet.
  const instruments = useInstruments();
  const [instrumentId, setInstrumentId] = useState('');
  const chooseWallet = (id: string) => {
    setWalletId(id);
    if (instrumentId && !instrumentFilterOptions(instruments.data, id).some((i) => String(i.id) === instrumentId)) setInstrumentId('');
  };
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounced(searchInput.trim());
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' }>({ key: 'date', dir: 'desc' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  useEffect(() => setPage(1), [dates, period, walletId, currency, instrumentId, search, pageSize]);

  const query = useMemo(
    () => ({
      ...dateFilterQuery(dates, period),
      walletId: walletId || undefined,
      instrumentId: instrumentId || undefined,
      currency: currency || undefined,
      search: search || undefined,
      sortBy: sort.key,
      sortDir: sort.dir,
      page,
      pageSize,
    }),
    [dates, period, walletId, instrumentId, currency, search, sort, page, pageSize],
  );
  const list = useTransfers(query);
  const filtersActive = !!(walletId || instrumentId || currency || searchInput || dates.mode !== 'month');

  const [form, setForm] = useState<{ transfer?: TransferListItem } | null>(null);
  const [toDelete, setToDelete] = useState<TransferListItem | null>(null);

  const confirmDelete = async () => {
    if (!toDelete) return;
    try {
      await remove.mutateAsync(toDelete.id);
      toast.success(transferDeletedMessage(toDelete));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : tl('تعذر الحذف'));
    }
    setToDelete(null);
  };

  const columns: Column<TransferListItem>[] = [
    {
      key: 'date',
      header: tl('التاريخ'),
      sortValue: (t) => t.date,
      render: (t) => (
        <span className="num whitespace-nowrap text-slate-600 dark:text-slate-300" title={formatDate(t.date)}>
          {formatShortDate(t.date)}
        </span>
      ),
    },
    {
      key: 'route',
      header: tl('من ← إلى'),
      render: (t) => (
        <span className="flex flex-col items-start gap-0.5">
          <span className="inline-flex flex-wrap items-center gap-1.5 font-medium text-slate-800 dark:text-slate-100">
            {t.fromWalletName}
            <ArrowLeft className="size-3.5 text-slate-400" aria-label={tl('إلى')} />
            {t.toWalletName}
          </span>
          <TransferInstruments t={t} />
        </span>
      ),
    },
    { key: 'notes', header: tl('ملاحظات'), hideOnMobile: true, render: (t) => <span className="line-clamp-1 max-w-[16rem] text-slate-500">{t.notes ?? '—'}</span> },
    {
      key: 'amount',
      header: tl('المبلغ'),
      align: 'end',
      sortValue: (t) => t.amount,
      // Each side in its own wallet's currency; a conversion shows what arrived and the rate.
      render: (t) => (
        <span className="flex flex-col items-end">
          <MoneyText value={t.amount} currency={t.fromCurrency} className="font-semibold text-slate-900 dark:text-white" />
          <TransferLines t={t} />
        </span>
      ),
    },
    {
      key: 'actions',
      header: '',
      align: 'end',
      render: (t) => (
        <div className="flex justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
          {t.consolidationId ? (
            <MergeTransferNote />
          ) : (
            <>
              <Button size="sm" variant="ghost" aria-label={tl('تعديل')} title={tl('تعديل')} onClick={() => setForm({ transfer: t })} icon={<Pencil className="size-4" />} />
              <Button size="sm" variant="ghost" aria-label={tl('حذف')} title={tl('حذف')} onClick={() => setToDelete(t)} icon={<Trash2 className="size-4" />} />
            </>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="flex max-w-2xl items-start gap-2 text-sm leading-6 text-slate-500">
          <Info className="mt-1 size-4 shrink-0 text-brand-600" />
          {tl('التحويل يقلل رصيد المحفظة المحوَّل منها ويزيد رصيد المحفظة المحوَّل إليها بنفس المبلغ. لا يُحتسب دخلاً ولا مصروفاً؛ أما رسوم التحويل (إن فعّلتها للمحفظة من إعداداتها) فتُسجل مصروفاً تحت «رسوم التحويل» على المحفظة التي تدفعها.')}
        </p>
        <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
          {tl('تحويل جديد')}
        </Button>
      </div>

      <Card>
        <div className="flex flex-col gap-3 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
          <DateModeFilter value={dates} onChange={setDates} period={period} idPrefix="transfers" />
          <div className={cn('grid gap-2', FILTER_GRID[(currencies.length > 1 ? 1 : 0) + (instruments.data?.length ? 1 : 0)])}>
            <SearchBox value={searchInput} onChange={setSearchInput} placeholder={tl('بحث في الملاحظات أو أسماء المحافظ أو المبلغ…')} />
            <select aria-label={tl('المحفظة')} value={walletId} onChange={(e) => chooseWallet(e.target.value)} className={filterControl}>
              <option value="">{tl('كل المحافظ')}</option>
              {walletOptions.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
            <InstrumentFilter instruments={instruments.data} walletId={walletId} value={instrumentId} onChange={setInstrumentId} />
            <CurrencyFilter currencies={currencies} value={currency} onChange={chooseCurrency} />
            {filtersActive && (
              <Button
                variant="ghost"
                size="sm"
                className="h-9"
                icon={<X className="size-4" />}
                onClick={() => {
                  setDates(initialDateFilter);
                  setWalletId('');
                  setInstrumentId('');
                  setCurrency('');
                  setSearchInput('');
                }}
              >
                {tl('مسح الفلاتر')}
              </Button>
            )}
          </div>
        </div>

        {list.data && list.data.total > 0 && (
          <ResultsSummary
            scope={dates.mode === 'month' ? periodLabel(period) : dates.mode === 'year' ? tl('سنة {0}', [period.year]) : tl('النطاق المحدد')}
            count={tl('{0} تحويل', [formatCount(list.data.total)])}
            total={list.data.total}
            page={list.data.page}
            pageSize={list.data.pageSize}
            shown={list.data.items.length}
            totals={list.data.totals}
            note={tl('المبالغ المحوَّلة ·')}
          />
        )}

        {list.isError ? (
          <ErrorState message={list.error instanceof ApiError ? list.error.message : tl('حدث خطأ غير متوقع')} onRetry={() => list.refetch()} />
        ) : (
          <div className={cn('transition-opacity', list.isPlaceholderData && 'opacity-60')}>
            <DataTable
              rows={list.data?.items ?? []}
              columns={columns}
              rowKey={(t) => t.id}
              loading={list.isPending}
              onRowClick={(t) => !t.consolidationId && setForm({ transfer: t })}
              mobile={{
                title: (t) => (
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    {t.fromWalletName}
                    <ArrowLeft className="size-3.5 text-slate-400 ltr:rotate-180" aria-label={tl('إلى')} />
                    {t.toWalletName}
                  </span>
                ),
                subtitle: (t) => (
                  <>
                    <span className="num">{formatShortDate(t.date)}</span>
                    {t.notes && <span> · {t.notes}</span>}
                  </>
                ),
                value: (t) => <MoneyText value={t.amount} currency={t.fromCurrency} />,
                extra: (t) => (
                  <span className="mt-0.5 flex flex-col">
                    <TransferInstruments t={t} />
                    <TransferLines t={t} />
                  </span>
                ),
                actions: (t) =>
                  t.consolidationId ? (
                    <MergeTransferNote />
                  ) : (
                  <>
                    <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => setForm({ transfer: t })}>
                      {tl('تعديل')}
                    </Button>
                    <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setToDelete(t)}>
                      {tl('حذف')}
                    </Button>
                  </>
                ),
              }}
              server={{ total: list.data?.total ?? 0, page, pageSize, sort, onSortChange: setSort, onPageChange: setPage, onPageSizeChange: setPageSize }}
              empty={
                filtersActive ? (
                  <EmptyState title={tl('لا توجد نتائج')} description={tl('لا توجد تحويلات تطابق الفلاتر الحالية.')} />
                ) : (
                  <EmptyState
                    icon={<ArrowLeftRight className="size-7" />}
                    title={tl('لا توجد تحويلات في {0}', [periodLabel(period)])}
                    description={tl('انقل المال بين محافظك، مثل من الكاش إلى إنستاباي.')}
                    action={
                      <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
                        {tl('تحويل جديد')}
                      </Button>
                    }
                  />
                )
              }
            />
          </div>
        )}
      </Card>

      {form && <TransferFormModal key={form.transfer?.id ?? 'new'} transfer={form.transfer} onClose={() => setForm(null)} />}
      <ConfirmDialog
        open={!!toDelete}
        title={tl('حذف التحويل')}
        message={
          toDelete
            ? tl('سيتم حذف تحويل {0} من "{1}" إلى "{2}".\nسيعود المبلغ إلى "{3}" ويُخصم من "{4}".', [formatMoney(toDelete.amount, { currency: toDelete.fromCurrency }), toDelete.fromWalletName, toDelete.toWalletName, toDelete.fromWalletName, toDelete.toWalletName])
            : ''
        }
        confirmLabel={tl('حذف')}
        busy={remove.isPending}
        onConfirm={confirmDelete}
        onCancel={() => setToDelete(null)}
      />
    </div>
  );
}

/** Each side's payment instrument, under the route ("from: via InstaPay · to: via the wallet app"); nothing without one. */
function TransferInstruments({ t }: { t: TransferListItem }) {
  if (!t.fromInstrumentName && !t.toInstrumentName) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
      {t.fromInstrumentName && <InstrumentName name={`${t.fromWalletName}: ${t.fromInstrumentName}`} />}
      {t.toInstrumentName && <InstrumentName name={`${t.toWalletName}: ${t.toInstrumentName}`} />}
    </span>
  );
}

/** Under a transfer's amount: what arrived in a conversion (and at which rate), the fee and who paid it. */
function TransferLines({ t }: { t: TransferListItem }) {
  return (
    <>
    {t.toAmount && (
      <span className="text-[11px] text-sky-700 dark:text-sky-300">
        {tl('وصل')}{' '}<MoneyText value={t.toAmount} currency={t.toCurrency} />{' '}
        <span className="num">{tl('· بسعر 1 {0} = {1} {2}', [t.rateBase, t.exchangeRate, t.rateQuote])}</span>
        {t.rateWalletId && <span className="block text-slate-500">{tl('سعر «{0}» الخاص', [t.rateWalletId === t.fromWalletId ? t.fromWalletName : t.toWalletName])}</span>}
      </span>
    )}
    {Money.of(t.feeAmount).isPositive() && t.feePayer === 'source' && (
      <span className="text-[11px] text-amber-700 dark:text-amber-400">
        {tl('+ رسوم')}{' '}<MoneyText value={t.feeAmount} currency={t.fromCurrency} />{' '}{tl('· خُصم')}{' '}<MoneyText value={Money.of(t.amount).plus(t.feeAmount).toString()} currency={t.fromCurrency} />
      </span>
    )}
    {Money.of(t.feeAmount).isPositive() && t.feePayer === 'destination' && (
      <span className="text-[11px] text-amber-700 dark:text-amber-400">
        {tl('− رسوم')}{' '}<MoneyText value={t.feeAmount} currency={t.toCurrency} />{' '}{tl('· وصل')}{' '}<MoneyText value={Money.of(t.toAmount ?? t.amount).minus(t.feeAmount).toString()} currency={t.toCurrency} />
      </span>
    )}
    {!t.applyFee && !t.toAmount && <span className="text-[11px] text-slate-400">{tl('بدون رسوم')}</span>}
    </>
  );
}

/** A transfer a merge made (P1·S8): changed or removed only by undoing the merge, from the account's screen. */
export function MergeTransferNote() {
  return (
    <span className="inline-flex items-center gap-1 text-xs text-slate-500" title={tl('يتعدّل أو يتحذف بالتراجع عن الدمج فقط')}>
      <GitMerge className="size-3.5" aria-hidden />
      {tl('تحويل دمج')}
    </span>
  );
}
