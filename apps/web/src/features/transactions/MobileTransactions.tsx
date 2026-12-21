/**
 * «العمليات» on phones and tablets (the month's transactions, /current-month
 * below lg): one list, grouped by day, with search, type chips and a filter
 * sheet (Claude Design). Desktop keeps CurrentMonthPage's two tables.
 *
 * Nothing here computes money. Two existing sources feed it:
 * - «دخل» / «مصروفات»: the same server lists as the tables (search, wallet,
 *   currency, source/category and tags are filtered in the database), page
 *   after page; their totals come from the server.
 * - «الكل» / «تحويلات» / «سلف وديون»: the month's wallet movements (GET
 *   /ledger, the feed behind «أحدث العمليات»), filtered on screen by type,
 *   wallet, currency and the search text.
 * Income and expenses open their details (tags, edit, delete — the same
 * dialogs as the tables); every other movement opens the page that manages it.
 */
import {
  Money,
  type TagRef,
  WALLET_MOVEMENT_CLASS,
  WALLET_MOVEMENT_EFFECT,
  WALLET_MOVEMENT_LABELS,
  type WalletMovementKind,
  addDays,
  formatCount,
  periodLabel,
  t,
  today,
} from '@pfm/shared';
import type { PaymentInstrument } from '@pfm/shared';
import { ArrowLeftRight, Info, Lock, Plus, Search, SlidersHorizontal, X } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { useDebounced } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError, api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { MoneyCurrency } from '../../lib/currency';
import { formatDate, formatShortDate, formatWeekday } from '../../lib/format';
import { formatMoney } from '../../lib/money';
import { usePeriod } from '../../state/period';
import { CurrencyViewBar, useCurrencyView } from '../currency/view';
import { CurrencyAmounts, CurrencyTag, currenciesOf } from '../currency/ui';
import { ACCENTS, CLASS_ICON } from '../dashboard/sections';
import { type LedgerEntry, useLedger } from '../dashboard/hooks';
import { useMonthlyReport } from '../reports/hooks';
import { useMasterList } from '../settings/hooks';
import { TAG_STYLE, TagList, useTransactionTags } from '../tags/ui';
import { TX_CONFIG, type TxKind, type TxRow, refOf } from './config';
import { type TxQuery, useTxInfiniteList, useTxMutations } from './hooks';
import { txDeletedMessage } from './messages';
import { TransactionDetailsModal } from './TransactionDetailsModal';
import { type TxCarry, TransactionFormModal } from './TransactionFormModal';
import { useInstruments } from '../instruments/hooks';
import { instrumentFilterOptions, instrumentLabel } from '../instruments/logic';
import { InstrumentName } from '../instruments/ui';

type Chip = 'all' | 'expense' | 'income' | 'transfer' | 'settle';
const CHIPS: { id: Chip; label: () => string }[] = [
  { id: 'all', label: () => t('كل الحركات') },
  { id: 'expense', label: () => t('مصروفات') },
  { id: 'income', label: () => t('دخل') },
  { id: 'transfer', label: () => t('تحويلات') },
  { id: 'settle', label: () => t('سلف وديون') },
];
const isTxChip = (c: Chip): c is TxKind => c === 'income' || c === 'expense';
const LEDGER_KINDS: Partial<Record<Chip, readonly WalletMovementKind[]>> = {
  transfer: ['transfer_in', 'transfer_out'],
  settle: ['loan_given', 'loan_repayment_received', 'debt_received', 'debt_repayment'],
};
/** The page that manages a movement that is neither income nor an expense (as the app's search links it). */
const MOVEMENT_PAGE: Partial<Record<WalletMovementKind, string>> = {
  transfer_in: '/transfers',
  transfer_out: '/transfers',
  loan_given: '/loans',
  loan_repayment_received: '/loans',
  debt_received: '/debts',
  debt_repayment: '/debts',
  gold_purchase: '/gold',
  gold_sale: '/gold',
  certificate_purchase: '/certificates',
  certificate_redemption: '/certificates',
  association_payout: '/associations',
  investment_funding: '/investments',
  investment_return: '/investments',
  cloud_funding: '/investments/clouds',
  cloud_return: '/investments/clouds',
  card_external_payment: '/credit-cards',
  asset_payment: '/assets',
};
const PAGE_SIZE = 30;
/** GET /ledger returns at most this many movements (the newest). */
const LEDGER_LIMIT = 500;

/** One line of the list, whatever it came from. */
interface Item {
  key: string;
  date: string;
  kind: WalletMovementKind;
  title: ReactNode;
  meta: ReactNode;
  currency: string;
  /** Signed: what the movement did to its wallet. */
  amount: string;
  inflow: boolean;
  tags?: readonly TagRef[];
  extra?: ReactNode;
  locked?: boolean;
  onOpen: () => void;
}

export function MobileTransactions() {
  const { period } = usePeriod();
  const navigate = useNavigate();
  const toast = useToast();
  const view = useCurrencyView();
  const report = useMonthlyReport(period, view.params);
  const wallets = useMasterList('wallets');
  const currencies = currenciesOf(wallets.data);

  // ------------------------------------------------------------ filters (the type stays in the address: back returns to it)
  const [params, setParams] = useSearchParams();
  const chip: Chip = CHIPS.some((c) => c.id === params.get('type')) ? (params.get('type') as Chip) : 'all';
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounced(searchInput.trim());
  const [walletId, setWalletId] = useState('');
  const [currency, setCurrency] = useState('');
  const [refId, setRefIdState] = useState('');
  // Expenses: a subcategory of the chosen category (another category lets it go).
  const [subId, setSubId] = useState('');
  const setRefId = (id: string) => {
    setRefIdState(id);
    setSubId('');
  };
  // Payment instrument (income and expenses): its choices follow the chosen wallet.
  const instruments = useInstruments();
  const [instrumentId, setInstrumentId] = useState('');
  const chooseWallet = (id: string) => {
    setWalletId(id);
    if (instrumentId && !instrumentFilterOptions(instruments.data, id).some((i) => String(i.id) === instrumentId)) setInstrumentId('');
  };
  const [tagIds, setTagIds] = useState<number[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const pickChip = (c: Chip) => {
    // A source belongs to income and a category to expenses; tags only to both.
    if (c !== chip) setRefId('');
    if (!isTxChip(c)) {
      setTagIds([]);
      setInstrumentId('');
    }
    const next = new URLSearchParams(params);
    if (c === 'all') next.delete('type');
    else next.set('type', c);
    setParams(next, { replace: true });
  };
  const chooseCurrency = (c: string) => {
    setCurrency(c);
    if (c && walletId && wallets.data?.find((w) => String(w.id) === walletId)?.currency !== c) setWalletId('');
  };
  const filterCount = (walletId ? 1 : 0) + (currency ? 1 : 0) + (refId ? 1 : 0) + (instrumentId ? 1 : 0) + (tagIds.length ? 1 : 0);
  const anyFilter = filterCount > 0 || !!searchInput;
  const clearFilters = () => {
    setWalletId('');
    setCurrency('');
    setRefId('');
    setInstrumentId('');
    setTagIds([]);
    setSearchInput('');
  };

  // ------------------------------------------------------------ data
  const txKind: TxKind = chip === 'income' ? 'income' : 'expense';
  const query = useMemo<TxQuery>(
    () => ({
      year: period.year,
      month: period.month,
      walletId: walletId || undefined,
      currency: currency || undefined,
      [TX_CONFIG[txKind].refField]: refId || undefined,
      ...(txKind === 'expense' && subId ? { subcategoryId: subId } : {}),
      instrumentId: instrumentId || undefined,
      search: search || undefined,
      tagIds: tagIds.length ? tagIds.join(',') : undefined,
      sortBy: 'date',
      sortDir: 'desc',
      pageSize: PAGE_SIZE,
    }),
    [period, walletId, currency, refId, subId, instrumentId, search, tagIds, txKind],
  );
  const list = useTxInfiniteList(txKind, query, isTxChip(chip));
  const ledger = useLedger(period);

  // ------------------------------------------------------------ dialogs
  const [details, setDetails] = useState<{ kind: TxKind; row: TxRow } | null>(null);
  const [form, setForm] = useState<{ kind: TxKind; row?: TxRow; carry?: TxCarry } | null>(null);
  const [toDelete, setToDelete] = useState<{ kind: TxKind; row: TxRow } | null>(null);
  const mutations = { income: useTxMutations('income'), expense: useTxMutations('expense') };
  const remove = toDelete ? mutations[toDelete.kind].remove : mutations.expense.remove;

  /** A movement of the ledger: income and expenses open here (their record is read first), the rest on their page. */
  const openMovement = (e: LedgerEntry) => {
    if (e.kind === 'income' || e.kind === 'expense') {
      api
        .get<TxRow>(`/${TX_CONFIG[e.kind].path}/${e.sourceId}`)
        .then((row) => setDetails({ kind: e.kind as TxKind, row }))
        .catch(() => toast.error(t('السجل غير موجود — ربما حُذف')));
      return;
    }
    navigate(MOVEMENT_PAGE[e.kind] ?? '/current-month');
  };

  const confirmDelete = async () => {
    if (!toDelete) return;
    try {
      await remove.mutateAsync(toDelete.row.id);
      toast.success(txDeletedMessage(toDelete.kind, toDelete.row));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('تعذر الحذف'));
    }
    setToDelete(null);
  };

  // ------------------------------------------------------------ the rows
  let items: Item[] = [];
  let total = 0;
  let capped = false;
  if (isTxChip(chip)) {
    const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
    total = list.data?.pages[0]?.total ?? 0;
    items = rows.map((r) => txItem(chip, r, () => setDetails({ kind: chip, row: r })));
  } else {
    const entries = ledger.data ?? [];
    capped = entries.length >= LEDGER_LIMIT;
    const kinds = LEDGER_KINDS[chip];
    const needle = foldText(search);
    items = entries
      .filter(
        (e) =>
          (!kinds || kinds.includes(e.kind)) &&
          (!walletId || String(e.walletId) === walletId) &&
          (!currency || e.currency === currency) &&
          (!needle || foldText(`${WALLET_MOVEMENT_LABELS[e.kind]} ${e.description ?? ''} ${e.walletName}`).includes(needle) || e.amount.includes(needle.replace(/,/g, ''))),
      )
      .map((e) => ledgerItem(e, () => openMovement(e)));
    total = items.length;
  }
  const loading = isTxChip(chip) ? list.isPending : ledger.isPending;
  const failed = isTxChip(chip) ? list.isError : ledger.isError;
  const error = isTxChip(chip) ? list.error : ledger.error;
  const refetch = () => (isTxChip(chip) ? list.refetch() : ledger.refetch());
  const dimmed = isTxChip(chip) ? list.isPlaceholderData : ledger.isPlaceholderData;
  const groups = groupByDay(items);

  return (
    <div className="flex flex-col gap-3.5">
      {/* Search + filters */}
      <div className="flex gap-2">
        <label className="flex h-12 min-w-0 flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-500/20 dark:border-slate-800 dark:bg-slate-900">
          <Search className="size-[18px] shrink-0 text-slate-400" aria-hidden />
          <span className="sr-only">{t('بحث في العمليات')}</span>
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={t('بحث بالاسم أو الملاحظة أو المبلغ')}
            className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-slate-900 outline-none placeholder:text-slate-400 dark:text-white [&::-webkit-search-cancel-button]:hidden"
          />
          {searchInput && (
            <button type="button" onClick={() => setSearchInput('')} aria-label={t('مسح البحث')} className="-me-1 grid size-8 shrink-0 place-items-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200">
              <X className="size-4" />
            </button>
          )}
        </label>
        <button
          type="button"
          onClick={() => setFiltersOpen(true)}
          aria-haspopup="dialog"
          aria-label={filterCount ? t('الفلاتر ({0} مفعّل)', [filterCount]) : t('الفلاتر')}
          className={cn(
            'relative grid size-12 shrink-0 place-items-center rounded-xl border transition-colors',
            filterCount ? 'border-brand-500 bg-brand-500/10 text-brand-700 dark:text-brand-400' : 'border-slate-200 bg-white text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300',
          )}
        >
          <SlidersHorizontal className="size-5" aria-hidden />
          {filterCount > 0 && (
            <span aria-hidden className="absolute -end-1.5 -top-1.5 grid size-5 place-items-center rounded-full bg-brand-600 text-[11px] font-bold text-white">
              {filterCount}
            </span>
          )}
        </button>
      </div>

      {/* Type */}
      <div role="group" aria-label={t('نوع العملية')} className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-0.5 [scrollbar-width:none] sm:-mx-6 sm:px-6">
        {CHIPS.map((c) => {
          const on = chip === c.id;
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => pickChip(c.id)}
              aria-pressed={on}
              className={cn(
                'h-10 shrink-0 whitespace-nowrap rounded-full border px-4 text-sm font-bold transition-colors',
                on ? 'border-transparent bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900' : 'border-slate-200 bg-white text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200',
              )}
            >
              {c.label()}
            </button>
          );
        })}
      </div>

      <MonthSummary report={report} period={periodLabel(period)} />

      {/* Results */}
      <div className="flex min-h-8 items-center justify-between gap-3">
        <p className="text-[13px] font-semibold text-slate-500 dark:text-slate-400" aria-live="polite">
          {loading ? ' ' : t('{0} عملية', [formatCount(total)])}
          {isTxChip(chip) && !loading && list.data?.pages[0] && total > 0 && (
            <>
              {' · '}
              <CurrencyAmounts amounts={list.data.pages[0].totals} className="font-bold text-slate-700 dark:text-slate-200" />
            </>
          )}
        </p>
        {anyFilter && (
          <button type="button" onClick={clearFilters} className="shrink-0 text-[13px] font-bold text-brand-700 dark:text-brand-400">
            {t('مسح الفلاتر')}
          </button>
        )}
      </div>

      {/* The movements feed has a limit: always said, and said loudly once it is reached. */}
      {!isTxChip(chip) && !loading && !failed && (
        <p
          role={capped ? 'alert' : undefined}
          className={cn(
            'flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs leading-5',
            capped ? 'bg-amber-50 font-semibold text-amber-800 dark:bg-amber-500/10 dark:text-amber-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-800/60 dark:text-slate-400',
          )}
        >
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            {capped
              ? t('وصل هذا الشهر إلى الحد: تُعرض أحدث {0} حركة فقط، والحركات الأقدم في الشهر لا تظهر هنا. اختر «مصروفات» أو «دخل» لعرض كل عملياتهما.', [formatCount(LEDGER_LIMIT)])
              : t('تعرض هذه القائمة حتى {0} حركة في الشهر، الأحدث أولاً. البحث هنا في الوصف واسم المحفظة؛ للبحث الكامل وكل العمليات اختر «مصروفات» أو «دخل».', [formatCount(LEDGER_LIMIT)])}
          </span>
        </p>
      )}

      {failed ? (
        <div className="rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <ErrorState message={error instanceof ApiError ? error.message : t('حدث خطأ غير متوقع')} onRetry={() => void refetch()} />
        </div>
      ) : loading ? (
        <div className="flex flex-col gap-3" aria-busy>
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-[220px] rounded-2xl" />
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-[150px] rounded-2xl" />
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          {anyFilter ? (
            <EmptyState
              icon={<Search />}
              title={t('لا توجد نتائج')}
              description={t('لا توجد عمليات تطابق الفلاتر الحالية. غيّر الفلاتر أو امسحها لعرض كل العمليات.')}
              action={
                <Button variant="secondary" onClick={clearFilters}>
                  {t('مسح الفلاتر')}
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={<ArrowLeftRight />}
              title={t('لا توجد عمليات في {0}', [periodLabel(period)])}
              description={t('سجّل دخلاً أو مصروفاً ليظهر هنا.')}
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button variant="secondary" icon={<Plus className="size-4" />} onClick={() => setForm({ kind: 'expense' })}>
                    {t('إضافة مصروف')}
                  </Button>
                  <Button variant="secondary" icon={<Plus className="size-4" />} onClick={() => setForm({ kind: 'income' })}>
                    {t('إضافة دخل')}
                  </Button>
                </div>
              }
            />
          )}
        </div>
      ) : (
        <div className={cn('flex flex-col gap-4 transition-opacity', dimmed && 'opacity-60')}>
          {groups.map((g) => (
            <section key={g.date} aria-label={g.label}>
              <h2 className="mb-2 flex items-center justify-between gap-2 px-1 text-[13px] font-bold text-slate-500 dark:text-slate-400">
                <span>{g.label}</span>
                <span className="font-semibold">{t('{0} عملية', [formatCount(g.items.length)])}</span>
              </h2>
              <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white dark:divide-slate-800/70 dark:border-slate-800 dark:bg-slate-900">
                {g.items.map((it) => (
                  <li key={it.key}>
                    <ItemRow item={it} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {isTxChip(chip) && list.hasNextPage && (
            <Button variant="secondary" className="w-full" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
              {t('عرض المزيد')}
            </Button>
          )}
        </div>
      )}

      <FilterSheet
        open={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        chip={chip}
        wallets={(wallets.data ?? []).filter((w) => !currency || w.currency === currency)}
        walletId={walletId}
        onWallet={chooseWallet}
        instruments={instrumentFilterOptions(instruments.data, walletId)}
        instrumentId={instrumentId}
        onInstrument={setInstrumentId}
        currencies={currencies}
        currency={currency}
        onCurrency={chooseCurrency}
        refId={refId}
        onRef={setRefId}
        subId={subId}
        onSub={setSubId}
        tagIds={tagIds}
        onTags={setTagIds}
        onClear={() => {
          setWalletId('');
          setCurrency('');
          setRefId('');
          setInstrumentId('');
          setTagIds([]);
        }}
        resultLabel={loading ? t('عرض النتائج') : t('عرض {0} نتيجة', [formatCount(total)])}
        view={view}
      />

      {form && (
        <TransactionFormModal
          key={`${form.kind}-${form.row?.id ?? 'new'}`}
          kind={form.kind}
          row={form.row}
          period={period}
          initial={form.carry}
          onSwitchKind={form.row ? undefined : (kind, carry) => setForm({ kind, carry })}
          onClose={() => setForm(null)}
        />
      )}
      {details && (
        <TransactionDetailsModal
          kind={details.kind}
          row={details.row}
          onClose={() => setDetails(null)}
          onEdit={() => {
            setForm(details);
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
        title={toDelete?.kind === 'income' ? t('حذف الدخل') : t('حذف المصروف')}
        message={
          toDelete
            ? t('سيتم حذف عملية بمبلغ {0} بتاريخ {1} ({2}).\n{3}', [
                formatMoney(toDelete.row.amount, { currency: toDelete.row.currency }),
                formatDate(toDelete.row.date),
                refOf(toDelete.row).name,
                TX_CONFIG[toDelete.kind].deleteHint,
              ])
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

// ---------------------------------------------------------------- the month's summary (same report as the desktop page)

function MonthSummary({ report, period }: { report: ReturnType<typeof useMonthlyReport>; period: string }) {
  const s = report.data?.summary;
  if (!s) return <Skeleton className="h-[92px] rounded-2xl" />;
  return (
    <MoneyCurrency currency={report.data?.view?.currency ?? undefined}>
      <section aria-label={t('ملخص {0}', [period])} className="rounded-2xl border border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="grid grid-cols-3 gap-2">
          <SummaryCell label={t('الدخل')}>
            <MoneyText value={s.totalIncome} className="text-emerald-600 dark:text-emerald-400" />
          </SummaryCell>
          <SummaryCell label={t('المصروفات')}>
            <MoneyText value={s.totalExpenses} className="text-rose-600 dark:text-rose-400" />
          </SummaryCell>
          <SummaryCell label={t('الصافي')}>
            <MoneyText value={s.net} signed colored />
          </SummaryCell>
        </div>
        <p className="mt-2 text-[11px] leading-5 text-slate-500">{t('صافي الشهر = الدخل − المصروفات · لا يشمل التحويلات والسلف والديون')}</p>
      </section>
    </MoneyCurrency>
  );
}

function SummaryCell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">{label}</span>
      <span className="truncate text-[15px] font-extrabold text-slate-900 min-[390px]:text-base dark:text-white">{children}</span>
    </div>
  );
}

// ---------------------------------------------------------------- rows

function ItemRow({ item }: { item: Item }) {
  const cls = WALLET_MOVEMENT_CLASS[item.kind];
  const Icon = CLASS_ICON[cls] ?? ArrowLeftRight;
  return (
    <MoneyCurrency currency={item.currency}>
      <button type="button" onClick={item.onOpen} className="flex min-h-[64px] w-full items-center gap-3 px-3.5 py-3 text-start transition-colors hover:bg-slate-50 active:bg-slate-100 dark:hover:bg-slate-800/50 dark:active:bg-slate-800">
        <span
          className={cn(
            'grid size-10 shrink-0 place-items-center rounded-xl',
            cls === 'income' ? ACCENTS.income : cls === 'expense' ? ACCENTS.expense : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400',
          )}
          aria-hidden
        >
          <Icon className="size-5" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5 text-[15px] font-bold text-slate-900 dark:text-white">
            <span className="truncate">{item.title}</span>
            {item.locked && <Lock className="size-3.5 shrink-0 text-slate-400" aria-label={t('مرتبط بوحدة أخرى')} />}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-slate-500">{item.meta}</span>
          {item.tags && item.tags.length > 0 && <TagList tags={item.tags} className="mt-0.5" />}
          {item.extra}
        </span>
        <MoneyText
          value={item.amount}
          signed
          className={cn('shrink-0 text-[15px] font-extrabold', item.inflow ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-800 dark:text-slate-100')}
        />
      </button>
    </MoneyCurrency>
  );
}

const signed = (amount: string, inflow: boolean) => (inflow ? amount : Money.of(amount).negated().toString());

/** Income or an expense from its list (amounts in its wallet's currency). */
function txItem(kind: TxKind, r: TxRow, onOpen: () => void): Item {
  const ref = refOf(r);
  const inflow = kind === 'income';
  // A transfer fee shows what left the wallet (transfer + fee); the fee alone is the expense.
  const transferFee = 'transferAmount' in r && r.transferAmount !== null ? r : null;
  const shown = transferFee?.outgoingTotal ?? r.amount;
  let extra: ReactNode = null;
  if ('feeAmount' in r && Money.of(r.feeAmount).isPositive()) {
    extra = (
      <span className="text-[11px] text-amber-700 dark:text-amber-400">
        {t('+ رسوم')} <MoneyText value={r.feeAmount} /> {t('· الخصم')} <MoneyText value={Money.of(r.amount).plus(r.feeAmount).toString()} />
      </span>
    );
  } else if ('parentAmount' in r && r.linkedTo === 'expense_fee' && r.parentAmount) {
    extra = (
      <span className="text-[11px] text-slate-500">
        {t('رسوم على مصروف')} <MoneyText value={r.parentAmount} />
      </span>
    );
  } else if (transferFee) {
    extra = (
      <span className="text-[11px] text-slate-500">
        {transferFee.outgoingTotal ? (
          <>
            {t('تحويل')} <MoneyText value={transferFee.transferAmount!} /> {t('+ رسوم')} <MoneyText value={r.amount} />
          </>
        ) : (
          <>
            {t('رسوم من تحويل')} <MoneyText value={transferFee.transferAmount!} />
          </>
        )}
      </span>
    );
  }
  const note = r.notes ?? r.description;
  return {
    key: `${kind}-${r.id}`,
    date: r.date,
    kind,
    title: (
      <span className="inline-flex min-w-0 items-center gap-1.5">
        {ref.color && <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: ref.color }} aria-hidden />}
        <span className="truncate">{ref.label}</span>
      </span>
    ),
    meta: (
      <>
        <span className="shrink-0">{r.walletName}</span>
        <CurrencyTag currency={r.currency} />
        <InstrumentName name={r.instrumentName} className="shrink-0" />
        {note && <span className="truncate">· {note}</span>}
      </>
    ),
    currency: r.currency,
    amount: signed(shown, inflow),
    inflow,
    tags: r.tags,
    extra,
    locked: !!r.linkedTo,
    onOpen,
  };
}

/** Any wallet movement of the month (as «أحدث العمليات» shows it). */
function ledgerItem(e: LedgerEntry, onOpen: () => void): Item {
  const inflow = WALLET_MOVEMENT_EFFECT[e.kind] === 1;
  let extra: ReactNode = null;
  if (e.expenseFee && e.kind === 'expense') {
    extra = (
      <span className="text-[11px] text-amber-700 dark:text-amber-400">
        {t('+ رسوم')} <MoneyText value={e.expenseFee} /> {t('· إجمالي الخصم')} <MoneyText value={Money.of(e.amount).plus(e.expenseFee).toString()} />
      </span>
    );
  } else if (e.transferFee && e.kind === 'transfer_out' && e.transferFeePayer === 'source') {
    extra = (
      <span className="text-[11px] text-amber-700 dark:text-amber-400">
        {t('+ رسوم')} <MoneyText value={e.transferFee} /> {t('· إجمالي الخارج')} <MoneyText value={Money.of(e.amount).plus(e.transferFee).toString()} />
      </span>
    );
  }
  return {
    key: `${e.kind}-${e.sourceId}`,
    date: e.date,
    kind: e.kind,
    title: (
      <>
        {WALLET_MOVEMENT_LABELS[e.kind]}
        {e.description && <span className="font-normal text-slate-500"> · {e.description}</span>}
      </>
    ),
    meta: (
      <>
        <span className="truncate">{e.walletName}</span>
        <CurrencyTag currency={e.currency} />
      </>
    ),
    currency: e.currency,
    amount: signed(e.amount, inflow),
    inflow,
    extra,
    onOpen,
  };
}

/** Newest day first; each day keeps the order it came in (newest first). */
function groupByDay(items: Item[]): { date: string; label: string; items: Item[] }[] {
  const now = today();
  const yesterday = addDays(now, -1);
  const groups: { date: string; label: string; items: Item[] }[] = [];
  for (const it of items) {
    let g = groups.find((x) => x.date === it.date);
    if (!g) {
      const day = it.date === now ? t('اليوم') : it.date === yesterday ? t('أمس') : formatWeekday(it.date);
      g = { date: it.date, label: `${day} · ${formatShortDate(it.date)}`, items: [] };
      groups.push(g);
    }
    g.items.push(it);
  }
  return groups.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/** Search text, case- and Arabic-letter-variant-insensitive. */
function foldText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .trim();
}

// ---------------------------------------------------------------- filter sheet

function FilterSheet({
  open,
  onClose,
  chip,
  wallets,
  walletId,
  onWallet,
  instruments,
  instrumentId,
  onInstrument,
  currencies,
  currency,
  onCurrency,
  refId,
  onRef,
  subId,
  onSub,
  tagIds,
  onTags,
  onClear,
  resultLabel,
  view,
}: {
  open: boolean;
  onClose: () => void;
  chip: Chip;
  wallets: { id: number; name: string; currency: string }[];
  walletId: string;
  onWallet: (id: string) => void;
  instruments: PaymentInstrument[];
  instrumentId: string;
  onInstrument: (id: string) => void;
  currencies: string[];
  currency: string;
  onCurrency: (c: string) => void;
  refId: string;
  onRef: (id: string) => void;
  subId: string;
  onSub: (id: string) => void;
  tagIds: number[];
  onTags: (ids: number[]) => void;
  onClear: () => void;
  resultLabel: string;
  view: ReturnType<typeof useCurrencyView>;
}) {
  const kind: TxKind | null = isTxChip(chip) ? chip : null;
  const refs = useMasterList(kind === 'income' ? 'income-sources' : 'categories');
  const tags = useTransactionTags();
  return (
    <Modal
      open={open}
      onClose={onClose}
      guard={false}
      title={t('الفلاتر')}
      footer={
        <>
          <Button variant="secondary" onClick={onClear}>
            {t('مسح')}
          </Button>
          <Button onClick={onClose}>{resultLabel}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <ChipGroup label={t('المحفظة')}>
          <FilterChip on={!walletId} onClick={() => onWallet('')}>
            {t('كل المحافظ')}
          </FilterChip>
          {wallets.map((w) => (
            <FilterChip key={w.id} on={walletId === String(w.id)} onClick={() => onWallet(String(w.id))}>
              {w.name}
              {currencies.length > 1 && <CurrencyTag currency={w.currency} />}
            </FilterChip>
          ))}
        </ChipGroup>
        {currencies.length > 1 && (
          <ChipGroup label={t('العملة')}>
            <FilterChip on={!currency} onClick={() => onCurrency('')}>
              {t('كل العملات')}
            </FilterChip>
            {currencies.map((c) => (
              <FilterChip key={c} on={currency === c} onClick={() => onCurrency(c)}>
                {c}
              </FilterChip>
            ))}
          </ChipGroup>
        )}
        {kind ? (
          <>
            <ChipGroup label={TX_CONFIG[kind].refLabel}>
              <FilterChip on={!refId} onClick={() => onRef('')}>
                {TX_CONFIG[kind].refPlaceholder}
              </FilterChip>
              {(refs.data ?? []).map((o) => (
                <FilterChip key={o.id} on={refId === String(o.id)} onClick={() => onRef(String(o.id))}>
                  {'color' in o && o.color && <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: o.color }} aria-hidden />}
                  {o.name}
                </FilterChip>
              ))}
            </ChipGroup>
            {(() => {
              const subs = kind === 'expense' ? ((refs.data as { id: number; subcategories?: { id: number; name: string }[] }[] | undefined)?.find((c) => String(c.id) === refId)?.subcategories ?? []) : [];
              return subs.length > 0 ? (
                <ChipGroup label={t('التصنيف الفرعي')}>
                  <FilterChip on={!subId} onClick={() => onSub('')}>
                    {t('كل التصنيفات الفرعية')}
                  </FilterChip>
                  {subs.map((o) => (
                    <FilterChip key={o.id} on={subId === String(o.id)} onClick={() => onSub(String(o.id))}>
                      {o.name}
                    </FilterChip>
                  ))}
                </ChipGroup>
              ) : null;
            })()}
            {instruments.length > 0 && (
              <ChipGroup label={t('وسيلة الدفع')}>
                <FilterChip on={!instrumentId} onClick={() => onInstrument('')}>
                  {t('كل وسائل الدفع')}
                </FilterChip>
                {instruments.map((i) => (
                  <FilterChip key={i.id} on={instrumentId === String(i.id)} onClick={() => onInstrument(String(i.id))}>
                    {instrumentLabel(i)}
                  </FilterChip>
                ))}
              </ChipGroup>
            )}
            {(tags.data?.length ?? 0) > 0 && (
              <ChipGroup label={t('الوسوم')}>
                {tags.data!.map((tag) => {
                  const on = tagIds.includes(tag.id);
                  return (
                    <FilterChip key={tag.id} on={on} onClick={() => onTags(on ? tagIds.filter((x) => x !== tag.id) : [...tagIds, tag.id])}>
                      <span className={cn('size-2.5 shrink-0 rounded-full', TAG_STYLE[tag.color].dot)} aria-hidden />
                      {tag.name}
                    </FilterChip>
                  );
                })}
              </ChipGroup>
            )}
          </>
        ) : (
          <p className="rounded-xl bg-slate-50 px-3 py-2.5 text-xs leading-5 text-slate-500 dark:bg-slate-800/50">{t('التصنيف ومصدر الدخل والوسوم متاحة عند اختيار «مصروفات» أو «دخل».')}</p>
        )}
        <div className="flex flex-col gap-2">
          <span className="text-sm font-bold text-slate-700 dark:text-slate-200">{t('ملخص الشهر')}</span>
          <CurrencyViewBar view={view} />
        </div>
      </div>
    </Modal>
  );
}

function ChipGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2">
      <span className="text-sm font-bold text-slate-700 dark:text-slate-200">{label}</span>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}

function FilterChip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        'inline-flex h-10 items-center gap-1.5 rounded-full border px-3.5 text-sm font-semibold transition-colors',
        on ? 'border-brand-500 bg-brand-500/10 text-brand-800 dark:text-brand-300' : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200',
      )}
    >
      {children}
    </button>
  );
}
