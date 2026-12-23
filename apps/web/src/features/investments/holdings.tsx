/**
 * The holdings table — the centre of a portfolio page. Every stock of the
 * selected portfolio is one row of one continuous table (compact rows on
 * phones), with search, sorting, a gain / loss filter, totals and a compact
 * actions menu per row. Gains and losses carry an arrow and a sign, never
 * colour alone; a missing or old price is said in words next to the price.
 */
import { INVESTMENT_TX_LABELS, type InvestmentHolding, type InvestmentPortfolioDetail, type InvestmentTransaction, Money, toPercentString } from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { ArrowDown, ArrowUp, ArrowUpDown, BadgeCheck, Bell, BellPlus, Coins, Eye, Pencil, Plus, Receipt, SearchX, ShoppingCart, Tag, Trash2, TrendingDown, Undo2 } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, MoneyText } from '../../components/ui/Card';
import { SearchBox, filterControl, segment, segmented } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { EmptyState } from '../../components/ui/States';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { priceStamp } from './price-stamp';
import { RecordedPrices } from './recorded-prices';
import { AlertsPanel } from './alerts';
import { PriceChartPanel } from './price-chart';
import { ActionsMenu, ChangeText, type MenuAction, Monogram, PercentPill, PriceMeta, PriceSource, PriceText, formatPrice, formatQty } from './ui';
import { t as tl } from '@pfm/shared';

export type HoldingAction = { type: 'buy' | 'sell' | 'price' | 'dividend' | 'edit' | 'delete' | 'details' | 'alert'; assetId: number } | { type: 'addStock' };

type Status = 'open' | 'closed' | 'new';
type SortKey = 'name' | 'quantity' | 'avg' | 'price' | 'cost' | 'value' | 'pl' | 'pct';
type Filter = 'all' | 'gain' | 'loss' | 'closed';

interface Row {
  h: InvestmentHolding;
  status: Status;
  /** Unrealized P/L on the shares held (realized for a closed position); null when it cannot be known. */
  pl: string | null;
  pct: string | null;
}

const collator = new Intl.Collator('ar');
const amount = (v: string) => formatMoney(v, { withCurrency: false });
const normalize = (s: string) => s.toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').trim();

function sortValue(r: Row, key: SortKey): string | number | null {
  const n = (v: string | null) => (v === null ? null : Number(v));
  switch (key) {
    case 'name':
      return r.h.asset.name;
    case 'quantity':
      return Number(r.h.quantity);
    case 'avg':
      return n(r.h.averageCost);
    case 'price':
      return n(r.h.price?.price ?? null);
    case 'cost':
      return Number(r.h.costBasis);
    case 'value':
      return r.status === 'open' ? Number(r.h.marketValue) : null;
    case 'pl':
      return n(r.pl);
    case 'pct':
      return n(r.pct);
  }
}

export function buildRows(d: InvestmentPortfolioDetail): Row[] {
  const byHoldings = d.portfolio.valuationMode === 'holdings';
  const bought = new Set(d.transactions.filter((t) => !t.reversedAt && t.type === 'buy' && t.assetId !== null).map((t) => t.assetId));
  // Stocks added but never traded have no holding yet: show them as empty rows so they can be bought.
  const held = new Set(d.holdings.map((h) => h.asset.id));
  const untraded: InvestmentHolding[] = d.assets
    .filter((a) => !held.has(a.id))
    .map((asset) => ({
      asset,
      assetId: asset.id,
      quantity: '0',
      averageCost: null,
      costBasis: '0.00',
      price: null,
      marketValue: '0.00',
      priced: false,
      unrealized: null,
      unrealizedPercent: null,
      realized: '0.00',
      dividends: '0.00',
      fees: '0.00',
      taxes: '0.00',
      totalReturn: null,
      open: false,
      costPending: false,
      manualPrice: null,
      providerQuote: null,
    }));
  return [...d.holdings, ...untraded].map((h) => {
    const status: Status = h.open ? 'open' : bought.has(h.asset.id) ? 'closed' : 'new';
    return {
      h,
      status,
      pl: status === 'open' ? (byHoldings ? h.unrealized : null) : status === 'closed' ? h.realized : null,
      pct: status === 'open' && byHoldings ? h.unrealizedPercent : null,
    };
  });
}

function rowActions(r: Row, act: (a: HoldingAction) => void, active: boolean): MenuAction[] {
  const id = r.h.asset.id;
  return [
    { key: 'details', label: tl('التفاصيل والسجل'), icon: <Eye />, onSelect: () => act({ type: 'details', assetId: id }) },
    { key: 'buy', label: tl('شراء'), icon: <ShoppingCart />, onSelect: () => act({ type: 'buy', assetId: id }), disabled: !active },
    { key: 'sell', label: tl('بيع'), icon: <TrendingDown />, onSelect: () => act({ type: 'sell', assetId: id }), disabled: !active || r.status !== 'open' },
    // A listed stock's price arrives automatically: nothing to type.
    ...(r.h.asset.autoPrices ? [] : [{ key: 'price', label: tl('تحديث السعر'), icon: <Tag />, onSelect: () => act({ type: 'price', assetId: id }), disabled: !active }]),
    { key: 'dividend', label: tl('تسجيل توزيعات'), icon: <Coins />, onSelect: () => act({ type: 'dividend', assetId: id }), disabled: !active },
    { key: 'alert', label: tl('تنبيه سعر'), icon: <BellPlus />, onSelect: () => act({ type: 'alert', assetId: id }), disabled: !active },
    { key: 'edit', label: tl('تعديل بيانات السهم'), icon: <Pencil />, onSelect: () => act({ type: 'edit', assetId: id }), disabled: !active },
    // Only a stock with nothing recorded yet (the server also checks dividends, actions and journal notes).
    ...(r.status === 'new' ? [{ key: 'delete', label: tl('حذف السهم'), icon: <Trash2 />, onSelect: () => act({ type: 'delete', assetId: id }), danger: true, disabled: !active }] : []),
  ];
}

function StockName({ r, onOpen, alerts = 0 }: { r: Row; onOpen: () => void; alerts?: number }) {
  const a = r.h.asset;
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Monogram name={a.name} symbol={a.symbol} />
      <div className="min-w-0">
        <button type="button" onClick={onOpen} className="block max-w-full truncate text-start font-semibold text-slate-900 hover:underline focus-visible:underline focus-visible:outline-none dark:text-white">
          {a.name}
        </button>
        <p className="flex items-center gap-1.5 text-xs text-slate-500">
          {a.symbol ? (
            <span className="num font-semibold tracking-wide" dir="ltr">
              {a.symbol}
            </span>
          ) : (
            <span className="text-slate-400">{tl('بدون رمز')}</span>
          )}
          {a.security && <BadgeCheck className="size-3.5 text-sky-600 dark:text-sky-400" aria-label={tl('رمز من القائمة الموثقة')} />}
          {r.status === 'closed' && <span className="rounded bg-slate-100 px-1 text-[10px] font-semibold text-slate-500 dark:bg-slate-800">{tl('مُغلق')}</span>}
          {r.status === 'new' && <span className="rounded bg-slate-100 px-1 text-[10px] font-semibold text-slate-500 dark:bg-slate-800">{tl('لم يُشترَ بعد')}</span>}
          {alerts > 0 && (
            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-brand-700 dark:text-brand-300" title={tl('{0} تنبيه سعر نشط', [alerts])}>
              <Bell className="size-3" aria-hidden />
              <span className="num">{alerts}</span>
              <span className="sr-only">{tl('تنبيه نشط')}</span>
            </span>
          )}
        </p>
      </div>
    </div>
  );
}

function SortHeader({ k, sort, onSort, children, align = 'end' }: { k: SortKey; sort: { key: SortKey; dir: 'asc' | 'desc' }; onSort: (k: SortKey) => void; children: ReactNode; align?: 'start' | 'end' }) {
  const active = sort.key === k;
  const Icon = active ? (sort.dir === 'asc' ? ArrowUp : ArrowDown) : ArrowUpDown;
  return (
    <th scope="col" aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} className={cn('whitespace-nowrap px-3 py-2.5 font-medium', align === 'end' ? 'text-end' : 'text-start')}>
      <button type="button" onClick={() => onSort(k)} className={cn('inline-flex items-center gap-1 rounded transition hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-brand-500 dark:hover:text-white', active && 'text-slate-900 dark:text-white')}>
        {children}
        <Icon className={cn('size-3', !active && 'opacity-40')} aria-hidden />
      </button>
    </th>
  );
}

export function HoldingsTable({ detail, onAction, alertCounts }: { detail: InvestmentPortfolioDetail; onAction: (a: HoldingAction) => void; /** Active price alerts per stock. */ alertCounts?: ReadonlyMap<number, number> }) {
  const active = detail.portfolio.status === 'active';
  const byHoldings = detail.portfolio.valuationMode === 'holdings';
  const rows = useMemo(() => buildRows(detail), [detail]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'value', dir: 'desc' });

  const counts = {
    all: rows.filter((r) => r.status !== 'closed').length,
    gain: rows.filter((r) => r.status === 'open' && r.pl !== null && Money.of(r.pl).isPositive()).length,
    loss: rows.filter((r) => r.status === 'open' && r.pl !== null && Money.of(r.pl).isNegative()).length,
    closed: rows.filter((r) => r.status === 'closed').length,
  };
  const visible = useMemo(() => {
    const q = normalize(query);
    const list = rows.filter((r) => {
      if (filter === 'all' && r.status === 'closed') return false;
      if (filter === 'closed' && r.status !== 'closed') return false;
      if (filter === 'gain' && !(r.status === 'open' && r.pl !== null && Money.of(r.pl).isPositive())) return false;
      if (filter === 'loss' && !(r.status === 'open' && r.pl !== null && Money.of(r.pl).isNegative())) return false;
      return !q || normalize(r.h.asset.name).includes(q) || normalize(r.h.asset.symbol ?? '').includes(q);
    });
    const dir = sort.dir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      const x = sortValue(a, sort.key);
      const y = sortValue(b, sort.key);
      if (x === null && y === null) return collator.compare(a.h.asset.name, b.h.asset.name);
      if (x === null) return 1;
      if (y === null) return -1;
      const c = typeof x === 'string' ? collator.compare(x, String(y)) : x - (y as number);
      return c === 0 ? collator.compare(a.h.asset.name, b.h.asset.name) : c * dir;
    });
  }, [rows, query, filter, sort]);

  const onSort = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'name' ? 'asc' : 'desc' }));
  const openRows = visible.filter((r) => r.status === 'open');
  const totals = {
    cost: Money.sum(openRows.map((r) => r.h.costBasis)),
    value: Money.sum(openRows.map((r) => r.h.marketValue)),
    pl: byHoldings && openRows.some((r) => r.pl !== null) ? Money.sum(openRows.flatMap((r) => (r.pl === null ? [] : [r.pl]))) : null,
    pricedCost: Money.sum(openRows.filter((r) => r.pl !== null).map((r) => r.h.costBasis)),
  };
  const totalPct = totals.pl ? toPercentString(totals.pl.ratioTo(totals.pricedCost)) : null;
  const filters: { key: Filter; label: string }[] = [
    { key: 'all', label: tl('الكل') },
    { key: 'gain', label: tl('رابحة') },
    { key: 'loss', label: tl('خاسرة') },
    ...(counts.closed ? [{ key: 'closed' as const, label: tl('مُغلقة') }] : []),
  ];
  const open = (r: Row) => onAction({ type: 'details', assetId: r.h.asset.id });

  if (rows.length === 0) {
    return (
      <section aria-labelledby="holdings-title" className="rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
        <h2 id="holdings-title" className="px-4 pt-4 text-base font-bold text-slate-900 sm:px-5 dark:text-white">
          {tl('الأسهم')}
        </h2>
        <EmptyState
          icon={<ShoppingCart />}
          title={tl('لا توجد أسهم في هذه المحفظة بعد')}
          description={byHoldings ? tl('أضف السهم باسمه ورمزه كما في تطبيق شركة السمسرة، ثم سجّل الشراء بالكمية والسعر. يظهر كل سهم صفاً في هذا الجدول.') : tl('في التقييم اليدوي تكفي قيمة المحفظة، ويمكنك إضافة الأسهم أيضاً لمتابعتها.')}
          action={
            active ? (
              <Button icon={<Plus className="size-4" />} onClick={() => onAction({ type: 'addStock' })}>
                {tl('إضافة أول سهم')}
              </Button>
            ) : undefined
          }
        />
      </section>
    );
  }

  return (
    <section aria-labelledby="holdings-title" className="overflow-hidden rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
      <div className="flex flex-col gap-3 px-4 pb-3 pt-4 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="holdings-title" className="text-base font-bold text-slate-900 dark:text-white">
            {tl('الأسهم')}{' '}<span className="num text-sm font-medium text-slate-500">({counts.all})</span>
          </h2>
          {active && (
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => onAction({ type: 'addStock' })}>
                {tl('إضافة سهم')}
              </Button>
            </div>
          )}
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1 sm:w-64 sm:flex-none">
              <SearchBox value={query} onChange={setQuery} placeholder={tl('ابحث باسم الشركة أو الرمز')} />
            </div>
            <label className="shrink-0 lg:hidden">
              <span className="sr-only">{tl('ترتيب حسب')}</span>
              <select
                className={cn(filterControl, 'pe-7 text-xs')}
                value={`${sort.key}:${sort.dir}`}
                onChange={(e) => {
                  const [key, dir] = e.target.value.split(':') as [SortKey, 'asc' | 'desc'];
                  setSort({ key, dir });
                }}
              >
                <option value="value:desc">{tl('الأعلى قيمة')}</option>
                <option value="pl:desc">{tl('الأعلى ربحاً')}</option>
                <option value="pl:asc">{tl('الأعلى خسارة')}</option>
                <option value="pct:desc">{tl('أعلى نسبة ربح')}</option>
                <option value="pct:asc">{tl('أعلى نسبة خسارة')}</option>
                <option value="cost:desc">{tl('الأعلى تكلفة')}</option>
                <option value="name:asc">{tl('الاسم (أ–ي)')}</option>
              </select>
            </label>
          </div>
          <div className="min-w-0 overflow-x-auto">
            <div className={cn(segmented, 'w-max')} role="radiogroup" aria-label={tl('تصفية الأسهم')}>
              {filters.map((f) => (
                <button key={f.key} type="button" role="radio" aria-checked={filter === f.key} onClick={() => setFilter(f.key)} className={cn(segment(filter === f.key), 'whitespace-nowrap')}>
                  {f.label}
                  <span className="num text-[10px] opacity-70">{counts[f.key]}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {visible.length === 0 ? (
        <EmptyState
          compact
          icon={<SearchX />}
          title={tl('لا توجد أسهم مطابقة')}
          description={query ? tl('لا يوجد سهم باسم أو رمز «{0}» في هذا التصنيف.', [query]) : filter === 'gain' ? tl('لا يوجد سهم رابح حالياً حسب آخر الأسعار المسجلة.') : filter === 'loss' ? tl('لا يوجد سهم خاسر حالياً حسب آخر الأسعار المسجلة.') : tl('لا توجد أسهم هنا.')}
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setQuery('');
                setFilter('all');
              }}
            >
              {tl('عرض كل الأسهم')}
            </Button>
          }
        />
      ) : (
        <>
          {/* Desktop: one dense table, every holding a row. */}
          {/* relative: the sr-only header labels (absolute) stay inside this scroller instead of widening the page. */}
          <div className="relative hidden overflow-x-auto lg:block">
            <table className="w-full min-w-[920px] border-t border-slate-100 text-sm dark:border-slate-800">
              <caption className="sr-only">{tl('أسهم المحفظة {0} — المبالغ بالجنيه المصري', [detail.portfolio.name])}</caption>
              <thead className="bg-slate-50/80 text-xs text-slate-500 dark:bg-slate-800/40 dark:text-slate-400">
                <tr>
                  <SortHeader k="name" sort={sort} onSort={onSort} align="start">
                    {tl('السهم')}
                  </SortHeader>
                  <SortHeader k="quantity" sort={sort} onSort={onSort}>
                    {tl('الكمية')}
                  </SortHeader>
                  <SortHeader k="avg" sort={sort} onSort={onSort}>
                    {tl('متوسط الشراء')}
                  </SortHeader>
                  <SortHeader k="price" sort={sort} onSort={onSort}>
                    {tl('السعر الحالي')}
                  </SortHeader>
                  <SortHeader k="cost" sort={sort} onSort={onSort}>
                    {tl('التكلفة (ج.م)')}
                  </SortHeader>
                  <SortHeader k="value" sort={sort} onSort={onSort}>
                    {tl('القيمة السوقية (ج.م)')}
                  </SortHeader>
                  <SortHeader k="pl" sort={sort} onSort={onSort}>
                    {tl('الربح / الخسارة (ج.م)')}
                  </SortHeader>
                  <SortHeader k="pct" sort={sort} onSort={onSort}>
                    {tl('النسبة')}
                  </SortHeader>
                  <th scope="col" className="w-12 px-3 py-2.5">
                    <span className="sr-only">{tl('إجراءات')}</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {visible.map((r) => (
                  <tr key={r.h.asset.id} onClick={() => open(r)} className={cn('cursor-pointer transition-colors hover:bg-slate-50/80 dark:hover:bg-slate-800/30', r.status !== 'open' && 'text-slate-500')}>
                    <td className="max-w-64 px-3 py-3 ps-5">
                      <StockName r={r} onOpen={() => open(r)} alerts={alertCounts?.get(r.h.asset.id) ?? 0} />
                    </td>
                    <td className="num [direction:rtl] px-3 py-3 text-end font-medium text-slate-800 dark:text-slate-100">{formatQty(r.h.quantity)}</td>
                    <td className="num [direction:rtl] px-3 py-3 text-end">{r.h.averageCost ? formatPrice(r.h.averageCost) : '—'}</td>
                    <td className="px-3 py-3 text-end">
                      {r.h.price ? <span className="num font-medium text-slate-800 dark:text-slate-100">{formatPrice(r.h.price.price)}</span> : <span className="text-slate-400">—</span>}
                      {(r.status === 'open' || r.h.price) && (
                        <div className="mt-0.5">
                          <PriceMeta price={r.h.price} />
                        </div>
                      )}
                    </td>
                    <td className="num [direction:rtl] px-3 py-3 text-end">{r.status === 'open' ? amount(r.h.costBasis) : '—'}</td>
                    <td className="num [direction:rtl] px-3 py-3 text-end font-semibold text-slate-900 dark:text-white">
                      {r.status === 'open' ? amount(r.h.marketValue) : '—'}
                      {r.status === 'open' && !r.h.priced && <div className="text-[11px] font-normal text-slate-500">{tl('بالتكلفة')}</div>}
                    </td>
                    <td className="px-3 py-3 text-end font-semibold">
                      <ChangeText value={r.pl} bare className="justify-end" />
                      {r.status === 'closed' && <div className="text-[11px] font-normal text-slate-500">{tl('محقق')}</div>}
                      {r.status === 'open' && r.h.costPending && <div className="text-[11px] font-normal text-amber-700 dark:text-amber-300">{tl('التكلفة معلّقة')}</div>}
                    </td>
                    <td className="px-3 py-3 text-end">
                      <PercentPill percent={r.pct} value={r.pl} />
                    </td>
                    <td className="px-3 py-3 pe-4 text-end" onClick={(e) => e.stopPropagation()}>
                      <ActionsMenu label={tl('إجراءات {0}', [r.h.asset.name])} actions={rowActions(r, onAction, active)} />
                    </td>
                  </tr>
                ))}
              </tbody>
              {openRows.length > 0 && (
                <tfoot className="border-t border-slate-200 bg-slate-50/80 text-sm font-bold text-slate-900 dark:border-slate-700 dark:bg-slate-800/40 dark:text-white">
                  <tr>
                    <th scope="row" colSpan={4} className="px-3 py-3 ps-5 text-start">
                      {tl('الإجمالي')}{' '}<span className="num text-xs font-medium text-slate-500">{tl('({0} سهم مملوك)', [openRows.length])}</span>
                    </th>
                    <td className="num [direction:rtl] px-3 py-3 text-end">{amount(totals.cost.toString())}</td>
                    <td className="num [direction:rtl] px-3 py-3 text-end">{amount(totals.value.toString())}</td>
                    <td className="px-3 py-3 text-end">
                      <ChangeText value={totals.pl?.toString() ?? null} bare className="justify-end" />
                    </td>
                    <td className="px-3 py-3 text-end">
                      <PercentPill percent={totalPct} value={totals.pl?.toString() ?? null} />
                    </td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>

          {/* Phones and tablets: compact rows, every holding visible. */}
          <ul className="divide-y divide-slate-100 border-t border-slate-100 lg:hidden dark:divide-slate-800 dark:border-slate-800" aria-label={tl('قائمة الأسهم')}>
            {visible.map((r) => (
              <li key={r.h.asset.id} className="flex items-start gap-3 px-4 py-3">
                <Monogram name={r.h.asset.name} symbol={r.h.asset.symbol} className="mt-0.5" />
                <button type="button" onClick={() => open(r)} className="min-w-0 flex-1 text-start focus-visible:outline-2 focus-visible:outline-brand-500">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-semibold text-slate-900 dark:text-white">{r.h.asset.name}</span>
                    <span className="num shrink-0 font-bold text-slate-900 dark:text-white">{r.status === 'open' ? <MoneyText value={r.h.marketValue} /> : '—'}</span>
                  </span>
                  <span className="mt-0.5 flex items-center justify-between gap-2 text-xs text-slate-500">
                    <span className="min-w-0 truncate">
                      {r.h.asset.symbol && (
                        <span className="num font-semibold tracking-wide" dir="ltr">
                          {r.h.asset.symbol}
                        </span>
                      )}
                      {r.h.asset.symbol && ' · '}
                      {r.status === 'open' ? (
                        <>
                          <span className="num">{formatQty(r.h.quantity)}</span>{' '}{tl('سهم')}
                        </>
                      ) : r.status === 'closed' ? (
                        tl('مركز مُغلق')
                      ) : (
                        tl('لم يُشترَ بعد')
                      )}
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5 text-sm font-semibold">
                      <ChangeText value={r.pl} bare />
                      {r.pct !== null && <PercentPill percent={r.pct} value={r.pl} />}
                    </span>
                  </span>
                  {r.status === 'open' && (
                    <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                      <span>
                        {tl('السعر')}{' '}<span className="num font-semibold text-slate-700 dark:text-slate-200">{r.h.price ? formatPrice(r.h.price.price) : '—'}</span>
                      </span>
                      <span>
                        {tl('التكلفة')}{' '}<span className="num">{amount(r.h.costBasis)}</span>
                      </span>
                      <span>
                        {tl('متوسط')}{' '}<span className="num">{r.h.averageCost ? formatPrice(r.h.averageCost) : '—'}</span>
                      </span>
                      <PriceMeta price={r.h.price} />
                      {r.h.costPending && <span className="text-amber-700 dark:text-amber-300">{tl('التكلفة معلّقة')}</span>}
                    </span>
                  )}
                </button>
                <ActionsMenu label={tl('إجراءات {0}', [r.h.asset.name])} actions={rowActions(r, onAction, active)} className="-me-1" />
              </li>
            ))}
            {openRows.length > 0 && (
              <li className="flex items-center justify-between gap-3 bg-slate-50/80 px-4 py-3 text-sm font-bold dark:bg-slate-800/40">
                <span>
                  {tl('الإجمالي')}{' '}<span className="num text-xs font-medium text-slate-500">({openRows.length})</span>
                </span>
                <span className="flex items-center gap-2">
                  <MoneyText value={totals.value} />
                  <ChangeText value={totals.pl?.toString() ?? null} bare />
                </span>
              </li>
            )}
          </ul>
        </>
      )}
      {!byHoldings && (
        <p className="border-t border-slate-100 px-4 py-2.5 text-xs text-slate-500 sm:px-5 dark:border-slate-800">
          {tl('هذه المحفظة مُقيَّمة يدوياً، لذلك لا يُحسب ربح كل سهم من الأسعار — الربح الكلي من آخر تقييم سجلته.')}
        </p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- history and details

export function TxList({ items, onReverse, onCorrect, showAsset = true }: { items: InvestmentTransaction[]; onReverse?: (t: InvestmentTransaction) => void; onCorrect?: (t: InvestmentTransaction) => void; showAsset?: boolean }) {
  if (!items.length) return <EmptyState compact icon={<Receipt />} title={tl('لا توجد عمليات بعد')} />;
  return (
    <ul className="divide-y divide-slate-100 dark:divide-slate-800">
      {items.map((t) => (
        <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm sm:px-5">
          <div className={`min-w-0 flex-1 ${t.reversedAt ? 'opacity-60' : ''}`}>
            <p className="font-semibold text-slate-800 dark:text-slate-100">
              <span className={t.reversedAt ? 'line-through' : ''}>
                {INVESTMENT_TX_LABELS[t.type]}
                {showAsset && t.assetName ? ` · ${t.assetName}` : ''}
              </span>
              {t.correctsId && (
                <>
                  {' '}
                  <Badge tone="info">{tl('تصحيح')}</Badge>
                </>
              )}
            </p>
            <p className="text-xs text-slate-500">
              <span>{formatShortDate(t.tradeDate)}</span>
              {t.tradeTime ? <span className="num"> {t.tradeTime}</span> : null}
              {t.quantity && t.unitPrice ? (
                <>
                  {' · '}
                  {formatQty(t.quantity)} × <PriceText value={t.unitPrice} />
                </>
              ) : null}
              {Money.of(t.fees).isPositive() ? tl(' · رسوم {0}', [formatMoney(t.fees)]) : ''}
              {Money.of(t.taxes).isPositive() ? tl(' · ضرائب {0}', [formatMoney(t.taxes)]) : ''}
              {t.walletName ? ` · ${t.type === 'deposit' ? tl('خُصم من') : tl('أُضيف إلى')} «${t.walletName}»` : ''}
            </p>
            {t.reversedAt && <p className="text-xs text-rose-600 dark:text-rose-400">{tl('معكوسة: {0}', [t.reversalReason])}</p>}
            {t.notes && <p className="truncate text-xs text-slate-400">{t.notes}</p>}
          </div>
          <MoneyText value={t.netAmount} className={`font-semibold ${t.reversedAt ? 'line-through opacity-60' : ''}`} />
          {!t.reversedAt && (onCorrect || onReverse) && (
            <div className="flex gap-1">
              {onCorrect && (
                <Button size="icon-sm" variant="ghost" onClick={() => onCorrect(t)} aria-label={tl('تصحيح العملية')} title={tl('تصحيح')}>
                  <Pencil className="size-4" />
                </Button>
              )}
              {onReverse && (
                <Button size="icon-sm" variant="ghost" onClick={() => onReverse(t)} aria-label={tl('عكس العملية')} title={tl('عكس')}>
                  <Undo2 className="size-4" />
                </Button>
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/** One holding in a side panel: its figures, price source, actions, own transactions and price history. */
export function HoldingDetails({ detail, assetId, onAction, onClose }: { detail: InvestmentPortfolioDetail; assetId: number; onAction: (a: HoldingAction) => void; onClose: () => void }) {
  const r = buildRows(detail).find((x) => x.h.asset.id === assetId);
  if (!r) return null;
  const h = r.h;
  const active = detail.portfolio.status === 'active';
  const txs = detail.transactions.filter((t) => t.assetId === assetId);
  const cell = (label: string, value: ReactNode) => (
    <div className="min-w-0 rounded-xl bg-slate-50 px-3 py-2.5 dark:bg-slate-800/50">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="mt-0.5 font-bold text-slate-900 dark:text-white">{value}</dd>
    </div>
  );
  const go = (a: HoldingAction) => {
    onClose();
    onAction(a);
  };
  return (
    <Modal open onClose={onClose} variant="drawer" size="lg" title={h.asset.name} description={h.asset.symbol ? tl('الرمز {0}{1}', [h.asset.symbol, h.asset.security ? tl(' — من القائمة الموثقة') : '']) : tl('بدون رمز')}>
      <div className="flex flex-col gap-5">
        <PriceChartPanel assetId={assetId} />
        <div className="flex items-end justify-between gap-3">
          <div>
            <p className="text-xs text-slate-500">{tl('القيمة السوقية')}</p>
            <p className="text-2xl font-extrabold text-slate-900 dark:text-white">{r.status === 'open' ? <MoneyText value={h.marketValue} /> : '—'}</p>
          </div>
          <div className="flex items-center gap-2 font-semibold">
            <ChangeText value={r.pl} />
            <PercentPill percent={r.pct} value={r.pl} />
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-2 text-sm">
          {cell(tl('الكمية'), <span className="num">{formatQty(h.quantity)}</span>)}
          {cell(tl('متوسط الشراء'), h.averageCost ? <PriceText value={h.averageCost} /> : '—')}
          {cell(tl('التكلفة'), <MoneyText value={h.costBasis} />)}
          {cell(tl('السعر الحالي'), h.price ? <PriceText value={h.price.price} /> : '—')}
          {cell(tl('ربح محقق'), <MoneyText value={h.realized} signed colored />)}
          {cell(tl('توزيعات (صافي)'), <MoneyText value={h.dividends} />)}
          {cell(tl('رسوم وضرائب'), <MoneyText value={Money.of(h.fees).plus(h.taxes)} />)}
          {cell(tl('العائد الكلي للسهم'), h.totalReturn === null ? '—' : <MoneyText value={h.totalReturn} signed colored />)}
        </dl>
        <div className="flex flex-col gap-1.5">
          <p className="text-xs font-semibold text-slate-500">{tl('مصدر السعر')}</p>
          <PriceSource price={h.price} />
          {h.asset.autoPrices && <p className="text-xs text-slate-500">{tl('سعر السهم ده بيتحدث تلقائياً كل 15 دقيقة أثناء الجلسة، وسعر الإغلاق بعدها — مش محتاج تكتبه.')}</p>}
        </div>
        {active && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" icon={<ShoppingCart className="size-4" />} onClick={() => go({ type: 'buy', assetId })}>
              {tl('شراء')}
            </Button>
            <Button size="sm" variant="secondary" disabled={r.status !== 'open'} onClick={() => go({ type: 'sell', assetId })}>
              {tl('بيع')}
            </Button>
            {!h.asset.autoPrices && (
              <Button size="sm" variant="secondary" icon={<Tag className="size-4" />} onClick={() => go({ type: 'price', assetId })}>
                {tl('تحديث السعر')}
              </Button>
            )}
            <Button size="sm" variant="ghost" icon={<Coins className="size-4" />} onClick={() => go({ type: 'dividend', assetId })}>
              {tl('توزيعات')}
            </Button>
          </div>
        )}
        <section>
          <h3 className="pb-1 text-sm font-bold text-slate-800 dark:text-slate-100">{tl('تنبيهات السعر')}</h3>
          <AlertsPanel detail={detail} assetId={assetId} compact />
        </section>
        <section className="-mx-4 sm:-mx-5">
          <h3 className="px-4 pb-1 text-sm font-bold text-slate-800 sm:px-5 dark:text-slate-100">{tl('عمليات السهم')}</h3>
          <TxList items={txs} showAsset={false} />
        </section>
        <section className="text-sm">
          <RecordedPrices
            portfolioId={detail.portfolio.id}
            assetId={assetId}
            initialSize={10}
            title={<h3 className="pb-1 text-sm font-bold text-slate-800 dark:text-slate-100">{tl('الأسعار المسجلة')}</h3>}
            render={(p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 py-2">
                <span className="text-slate-500">
                  {priceStamp(p)}
                  {p.entryMethod === 'auto' ? ` · ${tl('تلقائي من {0}', [p.autoSource ?? '—'])}` : ''}
                  {p.note ? ` · ${p.note}` : ''}
                </span>
                <PriceText value={p.price} className="font-semibold" />
              </li>
            )}
          />
        </section>
      </div>
    </Modal>
  );
}
