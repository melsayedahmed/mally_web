import { formatNumber, formatPercent } from '@pfm/shared';
import { Money, type RealizedGroup, type RealizedSale, addMonths, today } from '@pfm/shared';
import { formatMoney } from '../lib/money';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Coins, Download, Receipt } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { buttonClass } from '../components/ui/Button';
import { MoneyText } from '../components/ui/Card';
import { SearchBox, filterControl, segment, segmented } from '../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton, SkeletonCards, SkeletonTable } from '../components/ui/States';
import { type RealizedFilters, realizedCsvUrl, useRealized } from '../features/investments/hooks';
import { InvestmentSectionNav } from '../features/investments/section-nav';
import { ChangeText, formatPrice, formatQty } from '../features/investments/ui';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatShortDate } from '../lib/format';
import { t as tl } from '@pfm/shared';
import { appLocale } from '@pfm/shared';
import { StackedTable } from '../components/ui/StackedTable';

const panel = 'rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800';
const PAGE = 25;

const PERIODS = [
  { key: 'all', label: tl('كل الفترات') },
  { key: 'ytd', label: tl('هذا العام') },
  { key: 'last_year', label: tl('العام الماضي') },
  { key: '12m', label: tl('آخر 12 شهراً') },
  { key: 'custom', label: tl('فترة مخصصة') },
] as const;
type PeriodKey = (typeof PERIODS)[number]['key'];

function periodRange(key: PeriodKey, from: string, to: string): { from?: string; to?: string } {
  const t = today();
  const y = Number(t.slice(0, 4));
  if (key === 'ytd') return { from: `${y}-01-01`, to: t };
  if (key === 'last_year') return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
  if (key === '12m') return { from: addMonths(t, -12), to: t };
  if (key === 'custom') return { from: from || undefined, to: to || undefined };
  return {};
}

const pct = (p: string | null) => formatPercent(p, { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' });
const monthLabel = (key: string) => new Intl.DateTimeFormat(appLocale(), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${key}-01T00:00:00Z`));

type SortKey = 'date' | 'realized' | 'returnPercent' | 'proceeds';

function Kpi({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-slate-500">{label}</p>
      <div className="mt-0.5 text-lg font-bold text-slate-900 dark:text-white">{children}</div>
      {hint && <p className="text-[11px] text-slate-500">{hint}</p>}
    </div>
  );
}

function GroupTable({ groups, label }: { groups: RealizedGroup[]; label: string }) {
  if (!groups.length) return <p className="px-4 py-6 text-center text-sm text-slate-500 sm:px-5">{tl('لا توجد بيانات كافية.')}</p>;
  return (
    <StackedTable className="relative overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">{tl('{0} — المبالغ بالجنيه المصري', [label])}</caption>
        <thead className="bg-slate-50/80 text-xs text-slate-500 dark:bg-slate-800/40 dark:text-slate-400">
          <tr>
            <th scope="col" className="px-3 py-2 ps-4 text-start font-medium sm:ps-5">
              {label}
            </th>
            <th scope="col" className="px-3 py-2 text-end font-medium">
              {tl('عمليات')}
            </th>
            <th scope="col" className="hidden whitespace-nowrap px-3 py-2 text-end font-medium sm:table-cell">
              {tl('أرباح')}
            </th>
            <th scope="col" className="hidden whitespace-nowrap px-3 py-2 text-end font-medium sm:table-cell">
              {tl('خسائر')}
            </th>
            <th scope="col" className="whitespace-nowrap px-3 py-2 pe-4 text-end font-medium sm:pe-5">
              {tl('الصافي (ج.م)')}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {groups.map((g) => (
            <tr key={g.key}>
              <td className="max-w-56 truncate px-3 py-2.5 ps-4 font-semibold text-slate-800 sm:ps-5 dark:text-slate-100">{/^\d{4}-\d{2}$/.test(g.key) ? monthLabel(g.key) : g.label}</td>
              <td className="num [direction:rtl] px-3 py-2.5 text-end">{g.sales}</td>
              <td className="hidden px-3 py-2.5 text-end sm:table-cell">
                <MoneyText value={g.profit} className="text-xs text-slate-600 dark:text-slate-300" />
              </td>
              <td className="hidden px-3 py-2.5 text-end sm:table-cell">
                <MoneyText value={g.loss} className="text-xs text-slate-600 dark:text-slate-300" />
              </td>
              <td className="px-3 py-2.5 pe-4 text-end font-semibold sm:pe-5">
                <ChangeText value={g.net} bare className="justify-end" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </StackedTable>
  );
}

function SortHeader({ k, sort, setSort, children }: { k: SortKey; sort: { key: SortKey; desc: boolean }; setSort: (s: { key: SortKey; desc: boolean }) => void; children: React.ReactNode }) {
  const on = sort.key === k;
  return (
    <th scope="col" aria-sort={on ? (sort.desc ? 'descending' : 'ascending') : 'none'} className="whitespace-nowrap px-3 py-2.5 text-end font-medium">
      <button type="button" onClick={() => setSort({ key: k, desc: on ? !sort.desc : true })} className="inline-flex items-center gap-1 hover:text-slate-800 focus-visible:outline-2 focus-visible:outline-brand-500 dark:hover:text-slate-200">
        {children}
        {on ? sort.desc ? <ArrowDown className="size-3" aria-hidden /> : <ArrowUp className="size-3" aria-hidden /> : null}
      </button>
    </th>
  );
}

function Symbol({ row }: { row: RealizedSale }) {
  if (!row.symbol) return null;
  return (
    <span className="num text-xs text-slate-500" dir="ltr" title={row.symbolVerified ? tl('رمز من القائمة الموثقة') : tl('رمز أدخلته بنفسك')}>
      {row.symbol}
      {row.symbolVerified ? ' ✓' : ''}
    </span>
  );
}

/**
 * /investments/realized — profit and loss from completed sales only
 * (weighted-average cost, after selling fees and taxes), separate from
 * unrealized gains and dividends. Filters live in the URL; the CSV export
 * uses exactly the same filters.
 */
export function RealizedReportPage() {
  const [params, setParams] = useSearchParams();
  const period = (PERIODS.some((p) => p.key === params.get('period')) ? params.get('period') : 'all') as PeriodKey;
  const filters: RealizedFilters = {
    portfolioId: Number(params.get('portfolio')) || undefined,
    assetId: Number(params.get('stock')) || undefined,
    result: (['profit', 'loss'].includes(params.get('result') ?? '') ? params.get('result') : 'all') as RealizedFilters['result'],
    ...periodRange(period, params.get('from') ?? '', params.get('to') ?? ''),
  };
  const q = useRealized(filters);
  const setParam = (k: string, v: string | null) =>
    setParams(
      (p) => {
        if (v) p.set(k, v);
        else p.delete(k);
        if (k === 'portfolio') p.delete('stock');
        return p;
      },
      { replace: true },
    );
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'date', desc: true });
  const [page, setPage] = useState(0);
  const [view, setView] = useState<'byPortfolio' | 'byStock' | 'byMonth' | 'byYear'>('byStock');

  const rows = useMemo(() => {
    const text = search.trim().toLowerCase();
    const list = (q.data?.rows ?? []).filter((r) => !text || r.assetName.toLowerCase().includes(text) || (r.symbol ?? '').toLowerCase().includes(text) || r.portfolioName.toLowerCase().includes(text));
    const val = (r: RealizedSale) => (sort.key === 'date' ? r.date : Number(r[sort.key] ?? -Infinity));
    return [...list].sort((a, b) => {
      const x = val(a);
      const y = val(b);
      const c = x < y ? -1 : x > y ? 1 : b.transactionId - a.transactionId;
      return sort.desc ? -c : c;
    });
  }, [q.data, search, sort]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const current = Math.min(page, pages - 1);
  const visible = rows.slice(current * PAGE, current * PAGE + PAGE);

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <InvestmentSectionNav />
      {q.data && q.data.rows.length > 0 && (
        <a href={realizedCsvUrl(filters)} download className={buttonClass('secondary', 'sm')}>
          <Download className="size-4" aria-hidden />{' '}{tl('تصدير CSV')}
        </a>
      )}
    </div>
  );

  if (q.isPending) {
    return (
      <div className="flex flex-col gap-5" aria-busy="true" aria-label={tl('جارٍ تحميل التقرير')}>
        {header}
        <Skeleton className="h-12 rounded-2xl" />
        <SkeletonCards count={4} cardClassName="h-24" />
        <SkeletonTable rows={6} columns={5} />
      </div>
    );
  }
  if (q.isError) {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <div className={panel}>
          <ErrorState message={q.error instanceof ApiError ? q.error.message : tl('تعذر تحميل التقرير')} onRetry={() => q.refetch()} />
        </div>
      </div>
    );
  }
  const d = q.data;
  const t = d.summary.totals;
  const stocks = d.assets.filter((a) => !filters.portfolioId || a.portfolioId === filters.portfolioId);
  const anySales = d.firstSaleDate !== null;
  const filtered = Boolean(filters.portfolioId || filters.assetId || filters.result !== 'all' || period !== 'all' || search);

  return (
    <div className="flex flex-col gap-5">
      {header}

      <div>
        <h1 className="text-lg font-bold text-slate-900 dark:text-white">{tl('الأرباح والخسائر المحققة')}</h1>
        <p className="text-xs leading-5 text-slate-500">{tl('نتائج البيع الفعلي فقط: صافي المتحصل بعد الرسوم والضرائب ناقص متوسط تكلفة الأسهم المباعة. لا تشمل الأرباح غير المحققة ولا التوزيعات.')}</p>
      </div>

      {/* Filters: one row above the figures. */}
      <section aria-label={tl('تصفية التقرير')} className={cn(panel, 'flex flex-wrap items-end gap-3 p-3 sm:p-4')}>
        <label className="flex min-w-36 flex-1 flex-col gap-1 text-xs text-slate-500 sm:flex-none">
          {tl('المحفظة')}
          <select className={filterControl} value={filters.portfolioId ?? ''} onChange={(e) => setParam('portfolio', e.target.value || null)}>
            <option value="">{tl('كل المحافظ')}</option>
            {d.portfolios.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.archived ? tl(' (مؤرشفة)') : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-36 flex-1 flex-col gap-1 text-xs text-slate-500 sm:flex-none">
          {tl('السهم')}
          <select className={filterControl} value={filters.assetId ?? ''} onChange={(e) => setParam('stock', e.target.value || null)} disabled={!stocks.length}>
            <option value="">{tl('كل الأسهم')}</option>
            {stocks.map((a) => (
              <option key={`${a.portfolioId}:${a.id}`} value={a.id}>
                {a.name}
                {a.symbol ? ` (${a.symbol})` : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-36 flex-1 flex-col gap-1 text-xs text-slate-500 sm:flex-none">
          {tl('الفترة')}
          <select className={filterControl} value={period} onChange={(e) => setParam('period', e.target.value === 'all' ? null : e.target.value)}>
            {PERIODS.map((p) => (
              <option key={p.key} value={p.key}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        {period === 'custom' && (
          <>
            <label className="flex flex-col gap-1 text-xs text-slate-500">
              {tl('من')}
              <input type="date" className={filterControl} value={params.get('from') ?? ''} max={params.get('to') || undefined} onChange={(e) => setParam('from', e.target.value || null)} />
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate-500">
              {tl('إلى')}
              <input type="date" className={filterControl} value={params.get('to') ?? ''} min={params.get('from') || undefined} onChange={(e) => setParam('to', e.target.value || null)} />
            </label>
          </>
        )}
        <div className="flex flex-col gap-1 text-xs text-slate-500">
          <span id="result-filter">{tl('النتيجة')}</span>
          <div role="radiogroup" aria-labelledby="result-filter" className={segmented}>
            {(
              [
                ['all', tl('الكل')],
                ['profit', tl('أرباح')],
                ['loss', tl('خسائر')],
              ] as const
            ).map(([k, label]) => (
              <button key={k} type="button" role="radio" aria-checked={filters.result === k} onClick={() => setParam('result', k === 'all' ? null : k)} className={cn(segment(filters.result === k), 'h-8 px-3 text-sm')}>
                {label}
              </button>
            ))}
          </div>
        </div>
        {filtered && (
          <button type="button" onClick={() => (setParams({}, { replace: true }), setSearch(''))} className="mb-2 text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300">
            {tl('مسح التصفية')}
          </button>
        )}
        {q.isFetching && <span className="mb-2 text-xs text-slate-400">{tl('جارٍ التحديث…')}</span>}
      </section>

      {!anySales ? (
        <div className={panel}>
          <EmptyState icon={<Receipt />} title={tl('لا توجد عمليات بيع بعد')} description={tl('عند تسجيل بيع أسهم في أي محفظة يظهر هنا ربحه أو خسارته المحققة بعد الرسوم والضرائب ومتوسط التكلفة.')} />
        </div>
      ) : (
        <>
          <section aria-label={tl('ملخص النتائج')} className={cn(panel, 'grid grid-cols-2 gap-x-4 gap-y-4 p-4 sm:p-5 lg:grid-cols-5')}>
            <div className="col-span-2 lg:col-span-1">
              <p className="text-xs text-slate-500">{tl('صافي الربح / الخسارة المحققة')}</p>
              <ChangeText value={t.net} className="mt-0.5 text-2xl font-bold" />
              <p className="text-[11px] text-slate-500">
                {t.returnPercent ? tl('{0} من تكلفة الأسهم المباعة', [pct(t.returnPercent)]) : ''}
              </p>
            </div>
            <Kpi label={tl('إجمالي الأرباح')}>
              <MoneyText value={t.profit} className="text-emerald-700 dark:text-emerald-400" />
            </Kpi>
            <Kpi label={tl('إجمالي الخسائر')}>
              <MoneyText value={t.loss} className="text-rose-600 dark:text-rose-400" />
            </Kpi>
            <Kpi label={tl('رسوم وضرائب البيع')} hint={tl('رسوم {0} · ضرائب {1}', [formatNumber(t.fees, { minimumFractionDigits: 2 }), formatNumber(t.taxes, { minimumFractionDigits: 2 })])}>
              <MoneyText value={Money.of(t.fees).plus(t.taxes).toString()} />
            </Kpi>
            <Kpi label={tl('عمليات البيع')} hint={tl('إجمالي البيع {0}', [formatMoney(t.gross)])}>
              <span className="num">{t.sales}</span>
            </Kpi>
          </section>

          <section aria-labelledby="breakdown-title" className={panel}>
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4 sm:px-5">
              <h2 id="breakdown-title" className="text-base font-bold text-slate-900 dark:text-white">
                {tl('التفصيل')}
              </h2>
              <div role="tablist" aria-label={tl('تفصيل النتائج')} className={cn(segmented, 'max-w-full overflow-x-auto')}>
                {(
                  [
                    ['byStock', tl('حسب السهم')],
                    ['byPortfolio', tl('حسب المحفظة')],
                    ['byMonth', tl('شهرياً')],
                    ['byYear', tl('سنوياً')],
                  ] as const
                ).map(([k, label]) => (
                  <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setView(k)} className={cn(segment(view === k), 'whitespace-nowrap px-3 py-1.5')}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="mt-3 border-t border-slate-100 dark:border-slate-800">
              <GroupTable groups={d.summary[view]} label={view === 'byStock' ? tl('السهم') : view === 'byPortfolio' ? tl('المحفظة') : view === 'byMonth' ? tl('الشهر') : tl('السنة')} />
            </div>
          </section>

          <section aria-labelledby="sales-title" className={panel}>
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-4 sm:px-5">
              <h2 id="sales-title" className="text-base font-bold text-slate-900 dark:text-white">
                {tl('عمليات البيع')}{' '}<span className="num text-sm font-medium text-slate-500">({rows.length})</span>
              </h2>
              {d.rows.length > 5 && (
                <div className="w-full sm:w-64">
                  <SearchBox value={search} onChange={(v) => (setSearch(v), setPage(0))} placeholder={tl('بحث بالسهم أو الرمز أو المحفظة')} />
                </div>
              )}
            </div>
            {rows.length === 0 ? (
              <EmptyState compact icon={<Receipt />} title={tl('لا توجد عمليات بيع لهذه التصفية')} />
            ) : (
              <>
                {/* Phones and tablets (under 1024px): the list below; the table from the desktop up. */}
                <div className="relative hidden overflow-x-auto lg:block">
                  <table className="w-full border-t border-slate-100 text-sm dark:border-slate-800">
                    <caption className="sr-only">{tl('عمليات البيع المكتملة — المبالغ بالجنيه المصري')}</caption>
                    <thead className="bg-slate-50/80 text-xs text-slate-500 dark:bg-slate-800/40 dark:text-slate-400">
                      <tr>
                        <th scope="col" aria-sort={sort.key === 'date' ? (sort.desc ? 'descending' : 'ascending') : 'none'} className="whitespace-nowrap px-3 py-2.5 ps-5 text-start font-medium">
                          <button type="button" onClick={() => setSort({ key: 'date', desc: sort.key === 'date' ? !sort.desc : true })} className="inline-flex items-center gap-1 hover:text-slate-800 dark:hover:text-slate-200">
                            {tl('التاريخ')}
                            {sort.key === 'date' ? sort.desc ? <ArrowDown className="size-3" aria-hidden /> : <ArrowUp className="size-3" aria-hidden /> : null}
                          </button>
                        </th>
                        <th scope="col" className="px-3 py-2.5 text-start font-medium">
                          {tl('السهم')}
                        </th>
                        <th scope="col" className="px-3 py-2.5 text-end font-medium">
                          {tl('الكمية')}
                        </th>
                        <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-end font-medium">
                          {tl('سعر البيع')}
                        </th>
                        <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-end font-medium">
                          {tl('إجمالي البيع')}
                        </th>
                        <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-end font-medium">
                          {tl('التكلفة')}
                        </th>
                        <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-end font-medium">
                          {tl('رسوم وضرائب')}
                        </th>
                        <SortHeader k="realized" sort={sort} setSort={setSort}>
                          {tl('الصافي (ج.م)')}
                        </SortHeader>
                        <SortHeader k="returnPercent" sort={sort} setSort={setSort}>
                          {tl('العائد')}
                        </SortHeader>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {visible.map((r) => (
                        <tr key={r.transactionId} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/30">
                          <td className="whitespace-nowrap px-3 py-2.5 ps-5 text-slate-600 dark:text-slate-300">{formatShortDate(r.date)}</td>
                          <td className="px-3 py-2.5">
                            <p className="flex items-baseline gap-1.5">
                              <span className="max-w-44 truncate font-semibold text-slate-900 dark:text-white">{r.assetName}</span>
                              <Symbol row={r} />
                            </p>
                            <p className="max-w-52 truncate text-[11px] text-slate-500">
                              {r.kind === 'rights_sale' ? tl('بيع حقوق اكتتاب (بلا تكلفة) · ') : r.kind === 'cash_in_lieu' ? tl('نقدية كسور أسهم · ') : ''}
                              {r.portfolioName}
                              {r.portfolioArchived ? tl(' (مؤرشفة)') : ''}
                            </p>
                          </td>
                          <td className="num [direction:rtl] px-3 py-2.5 text-end">{formatQty(r.quantity)}</td>
                          <td className="num [direction:rtl] px-3 py-2.5 text-end">{formatPrice(r.unitPrice)}</td>
                          <td className="px-3 py-2.5 text-end">
                            <MoneyText value={r.gross} className="text-xs" />
                          </td>
                          <td className="px-3 py-2.5 text-end" title={tl('متوسط التكلفة {0} للسهم', [formatPrice(r.averageCost)])}>
                            <MoneyText value={r.costOfSold} className="text-xs" />
                          </td>
                          <td className="px-3 py-2.5 text-end">
                            <MoneyText value={Money.of(r.fees).plus(r.taxes).toString()} className="text-xs text-slate-500" />
                          </td>
                          <td className="px-3 py-2.5 text-end font-semibold">
                            <ChangeText value={r.realized} bare className="justify-end" />
                          </td>
                          <td className="num [direction:rtl] whitespace-nowrap px-3 py-2.5 pe-5 text-end text-xs text-slate-600 dark:text-slate-300">{pct(r.returnPercent)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <ul className="divide-y divide-slate-100 border-t border-slate-100 lg:hidden dark:divide-slate-800 dark:border-slate-800" aria-label={tl('عمليات البيع')}>
                  {visible.map((r) => (
                    <li key={r.transactionId} className="flex flex-col gap-1 px-4 py-3">
                      <p className="flex items-baseline justify-between gap-2">
                        <span className="flex min-w-0 items-baseline gap-1.5">
                          <span className="truncate font-semibold text-slate-900 dark:text-white">{r.assetName}</span>
                          <Symbol row={r} />
                          {r.kind === 'rights_sale' && <span className="shrink-0 text-[11px] text-slate-500">{tl('بيع حقوق')}</span>}
                        </span>
                        <ChangeText value={r.realized} className="shrink-0 text-sm font-bold" />
                      </p>
                      <p className="flex flex-wrap justify-between gap-x-3 text-xs text-slate-500">
                        <span>
                          {formatShortDate(r.date)} · <span className="num">{formatQty(r.quantity)}</span>{' '}{tl('سهم ×')}{' '}<span className="num">{formatPrice(r.unitPrice)}</span>
                        </span>
                        <span className="num">{pct(r.returnPercent)}</span>
                      </p>
                      <p className="flex flex-wrap justify-between gap-x-3 text-[11px] text-slate-500">
                        <span>
                          {tl('التكلفة')}{' '}<MoneyText value={r.costOfSold} />{' '}{tl('· رسوم وضرائب')}{' '}<MoneyText value={Money.of(r.fees).plus(r.taxes).toString()} />
                        </span>
                        <span className="truncate">{r.portfolioName}</span>
                      </p>
                    </li>
                  ))}
                </ul>
                {pages > 1 && (
                  <nav aria-label={tl('صفحات عمليات البيع')} className="flex items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-xs text-slate-500 sm:px-5 dark:border-slate-800">
                    <span>
                      <span className="num">{current * PAGE + 1}</span>–<span className="num">{Math.min(rows.length, (current + 1) * PAGE)}</span>{' '}{tl('من')}{' '}<span className="num">{rows.length}</span>
                    </span>
                    <span className="flex gap-1">
                      <button type="button" className={buttonClass('secondary', 'sm')} disabled={current === 0} onClick={() => setPage(current - 1)} aria-label={tl('الصفحة السابقة')}>
                        <ChevronRight className="size-4" aria-hidden />
                      </button>
                      <button type="button" className={buttonClass('secondary', 'sm')} disabled={current >= pages - 1} onClick={() => setPage(current + 1)} aria-label={tl('الصفحة التالية')}>
                        <ChevronLeft className="size-4" aria-hidden />
                      </button>
                    </span>
                  </nav>
                )}
              </>
            )}
          </section>
        </>
      )}

      <section aria-labelledby="dividends-title" className={cn(panel, 'p-4 sm:p-5')}>
        <h2 id="dividends-title" className="flex items-center gap-2 text-base font-bold text-slate-900 dark:text-white">
          <Coins className="size-4 text-slate-500" aria-hidden />{' '}{tl('التوزيعات المستلمة')}
        </h2>
        <p className="text-xs text-slate-500">{tl('دخل منفصل عن أرباح البيع ولا يدخل في الأرقام أعلاه — لنفس المحفظة والسهم والفترة.')}</p>
        {d.dividends.count === 0 ? (
          <p className="mt-3 text-sm text-slate-500">{tl('لا توجد توزيعات مستلمة في هذا النطاق.')}</p>
        ) : (
          <div className="mt-3 flex flex-wrap items-end gap-x-8 gap-y-3">
            <Kpi label={tl('صافي التوزيعات')} hint={tl('{0} عملية · ضرائب {1} · رسوم {2}', [d.dividends.count, Number(d.dividends.taxes).toFixed(2), Number(d.dividends.fees).toFixed(2)])}>
              <MoneyText value={d.dividends.net} />
            </Kpi>
            {d.dividends.byPortfolio.length > 1 &&
              d.dividends.byPortfolio.map((p) => (
                <Kpi key={p.portfolioId} label={p.portfolioName}>
                  <MoneyText value={p.net} className="text-base" />
                </Kpi>
              ))}
          </div>
        )}
      </section>

      <p className="text-[11px] leading-5 text-slate-500">
        {tl('طريقة الحساب: متوسط التكلفة المرجّح — رسوم وضرائب الشراء ضمن التكلفة، ورسوم وضرائب البيع تُخصم من المتحصل. العمليات المعكوسة لا تُحسب، والمصحَّحة تظهر بقيمتها بعد التصحيح (والأصل محفوظ في سجل العمليات). التصدير يطابق التصفية المعروضة')}{search ? tl(' (عدا البحث النصي)') : ''}.
      </p>
    </div>
  );
}
