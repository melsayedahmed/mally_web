/**
 * Generic data table with search, sorting and pagination. Works client-side on
 * the rows it receives; list endpoints also support server-side paging for
 * large transaction tables.
 */
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { cn } from '../../lib/cn';
import { orDash } from '../../lib/display';
import { filterControl } from './Filters';
import { DESKTOP_QUERY, useMediaQuery } from '../../lib/media';
import { EmptyState, Skeleton } from './States';
import { t } from '@pfm/shared';

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  /** Enables sorting. Return a comparable value or provide `compare`. */
  sortValue?: (row: T) => string | number;
  compare?: (a: T, b: T) => number;
  align?: 'start' | 'end' | 'center';
  className?: string;
  /** Hide on narrow screens. */
  hideOnMobile?: boolean;
}

/**
 * Phones and tablets (under the desktop breakpoint): the rows as cards instead
 * of a table that scrolls sideways — opt-in, each page decides what a card shows.
 * Search, sorting («ترتيب حسب»), paging, opening a row, loading and empty states stay.
 */
export interface MobileCard<T> {
  title: (row: T) => ReactNode;
  subtitle?: (row: T) => ReactNode;
  /** The figure on the inline-end side (usually the amount). */
  value?: (row: T) => ReactNode;
  valueSub?: (row: T) => ReactNode;
  leading?: (row: T) => ReactNode;
  /** Under the text: badges, notes, progress… */
  extra?: (row: T) => ReactNode;
  /** Full width under the title and the figure: "label: value" pairs (see Pairs). */
  details?: (row: T) => ReactNode;
  /** A row of buttons under the card (clicks don't open the row). */
  actions?: (row: T) => ReactNode;
}

/**
 * A phone card built from the table's own columns (same renderers): one column as the
 * title, optionally one as the figure on the end side and one as the subtitle; every
 * other column with a header becomes a "header: value" pair; the header-less column
 * (row buttons) goes underneath.
 */
export function cardFromColumns<T>(
  columns: Column<T>[],
  opts: { title: string; value?: string; subtitle?: string; skip?: string[] },
): MobileCard<T> {
  const by = (key?: string) => (key ? columns.find((c) => c.key === key) : undefined);
  const title = by(opts.title)!;
  const value = by(opts.value);
  const subtitle = by(opts.subtitle);
  const used = new Set([opts.title, opts.value, opts.subtitle, ...(opts.skip ?? [])]);
  const pairs = columns.filter((c) => !used.has(c.key) && c.header.trim());
  const actions = columns.find((c) => !used.has(c.key) && !c.header.trim());
  return {
    title: (r) => title.render(r),
    subtitle: subtitle && ((r) => subtitle.render(r)),
    value: value && ((r) => value.render(r)),
    details: pairs.length ? (r) => <Pairs items={pairs.map((c) => [c.header, c.render(r)])} /> : undefined,
    actions: actions && ((r) => actions.render(r)),
  };
}

/** "label: value" pairs in two columns, under a phone card's title. */
export function Pairs({ items }: { items: [ReactNode, ReactNode][] }) {
  return (
    <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
      {items.map(([label, value], i) => (
        <div key={i} className="min-w-0">
          <dt className="text-[11px] text-slate-500">{label}</dt>
          <dd className="min-w-0 break-words font-medium text-slate-800 dark:text-slate-200">{orDash(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

export interface DataTableProps<T> {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string | number;
  /** Text searched by the search box. Omit to hide search. */
  searchText?: (row: T) => string;
  searchPlaceholder?: string;
  pageSize?: number;
  initialSort?: { key: string; dir: 'asc' | 'desc' };
  loading?: boolean;
  empty?: ReactNode;
  toolbar?: ReactNode;
  rowClassName?: (row: T) => string | undefined;
  /** Opens a row (e.g. a details view). Rows become keyboard-focusable buttons. */
  onRowClick?: (row: T) => void;
  /** Phones and tablets: show the rows as cards (see MobileCard). Without it the table is shown everywhere. */
  mobile?: MobileCard<T>;
  /**
   * Server-driven mode: `rows` is already the current page, sorted and filtered
   * by the API. Sorting and paging are reported through the callbacks.
   */
  server?: {
    total: number;
    page: number;
    pageSize: number;
    sort: { key: string; dir: 'asc' | 'desc' };
    onSortChange: (sort: { key: string; dir: 'asc' | 'desc' }) => void;
    onPageChange: (page: number) => void;
  };
}

const alignClass = { start: 'text-start', end: 'text-end', center: 'text-center' };
const collator = new Intl.Collator('ar');

export function DataTable<T>({
  rows,
  columns,
  rowKey,
  searchText,
  searchPlaceholder = t('بحث…'),
  pageSize = 10,
  initialSort,
  loading,
  empty,
  toolbar,
  rowClassName,
  onRowClick,
  mobile,
  server,
}: DataTableProps<T>) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const cards = !!mobile && !desktop;
  const [query, setQuery] = useState('');
  const [localSort, setLocalSort] = useState(initialSort);
  const [localPage, setLocalPage] = useState(1);
  const sort = server ? server.sort : localSort;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (server || !q || !searchText) return rows;
    return rows.filter((r) => searchText(r).toLowerCase().includes(q));
  }, [rows, query, searchText, server]);

  const sorted = useMemo(() => {
    const col = sort && columns.find((c) => c.key === sort.key);
    if (server || !col || !sort) return filtered;
    const cmp =
      col.compare ??
      ((a: T, b: T) => {
        const va = col.sortValue!(a);
        const vb = col.sortValue!(b);
        return typeof va === 'number' && typeof vb === 'number' ? va - vb : collator.compare(String(va), String(vb));
      });
    const out = [...filtered].sort(cmp);
    return sort.dir === 'desc' ? out.reverse() : out;
  }, [filtered, sort, columns, server]);

  const size = server ? server.pageSize : pageSize;
  const totalRows = server ? server.total : sorted.length;
  const pageCount = Math.max(1, Math.ceil(totalRows / size));
  const current = Math.min(server ? server.page : localPage, pageCount);
  const visible = server ? rows : sorted.slice((current - 1) * size, current * size);
  const setPage = (p: number) => (server ? server.onPageChange(p) : setLocalPage(p));

  const toggleSort = (key: string) => {
    const next: { key: string; dir: 'asc' | 'desc' } =
      sort?.key === key ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'date' || key === 'amount' ? 'desc' : 'asc' };
    if (server) server.onSortChange(next);
    else {
      setLocalSort(next);
      setLocalPage(1);
    }
  };

  return (
    <div>
      {(searchText || toolbar) && (
        <div className="flex flex-col gap-3 border-b border-slate-100 px-4 py-3 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800/80">
          {searchText ? (
            <label className="relative block w-full sm:max-w-xs">
              <span className="sr-only">{searchPlaceholder}</span>
              <Search className="pointer-events-none absolute inset-y-0 start-3 my-auto size-4 text-slate-400" />
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
                placeholder={searchPlaceholder}
                className={cn(filterControl, 'w-full ps-9')}
              />
            </label>
          ) : (
            <span />
          )}
          {toolbar}
        </div>
      )}

      {cards ? (
        <MobileCards
          mobile={mobile}
          rows={visible}
          rowKey={rowKey}
          loading={loading}
          count={Math.min(size, 6)}
          onRowClick={onRowClick}
          rowClassName={rowClassName}
          sortable={columns.filter((c) => (c.sortValue || c.compare) && c.header.trim())}
          sort={sort}
          onSort={(key, dir) => {
            const next = { key, dir };
            if (server) server.onSortChange(next);
            else {
              setLocalSort(next);
              setLocalPage(1);
            }
          }}
        />
      ) : (
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] border-separate border-spacing-0 text-sm" aria-busy={loading || undefined}>
          <thead>
            <tr className="text-xs text-slate-500 dark:text-slate-400">
              {columns.map((c) => {
                const sortable = !!(c.sortValue || c.compare);
                const active = sort?.key === c.key;
                return (
                  <th
                    key={c.key}
                    scope="col"
                    aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                    className={cn('whitespace-nowrap border-b border-slate-100 bg-slate-50/80 px-4 py-2.5 font-semibold first:ps-5 last:pe-5 dark:border-slate-800 dark:bg-slate-950/40', alignClass[c.align ?? 'start'], c.hideOnMobile && 'hidden md:table-cell')}
                  >
                    {sortable ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(c.key)}
                        className={cn('-m-1 inline-flex items-center gap-1 rounded p-1 transition-colors hover:text-slate-900 dark:hover:text-white', active && 'text-slate-900 dark:text-white')}
                      >
                        {c.header}
                        {active ? (
                          sort.dir === 'asc' ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />
                        ) : (
                          <ArrowUpDown className="size-3.5 opacity-35" />
                        )}
                      </button>
                    ) : (
                      c.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {loading
              ? Array.from({ length: Math.min(size, 6) }, (_, i) => (
                  <tr key={i} data-state="loading" aria-hidden>
                    {columns.map((c, ci) => (
                      <td key={c.key} className={cn('border-b border-slate-100 px-4 py-4 first:ps-5 last:pe-5 dark:border-slate-800/70', c.hideOnMobile && 'hidden md:table-cell')}>
                        {/* Widths vary by column and row, and follow the column's alignment, like the real cells. */}
                        <Skeleton className={cn('h-4', c.align === 'end' ? 'ms-auto' : c.align === 'center' && 'mx-auto', ci === 0 ? (i % 2 ? 'w-3/5' : 'w-4/5') + ' max-w-[180px]' : (i + ci) % 2 ? 'w-14' : 'w-20')} />
                      </td>
                    ))}
                  </tr>
                ))
              : visible.map((row) => (
                  <tr
                    key={rowKey(row)}
                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                    onKeyDown={
                      onRowClick
                        ? (e) => {
                            if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                              e.preventDefault();
                              onRowClick(row);
                            }
                          }
                        : undefined
                    }
                    tabIndex={onRowClick ? 0 : undefined}
                    className={cn(
                      'group/row transition-colors hover:bg-slate-50/80 dark:hover:bg-slate-800/40 [&:last-child>td]:border-b-0',
                      onRowClick && 'cursor-pointer focus-visible:bg-slate-50 focus-visible:outline-none dark:focus-visible:bg-slate-800/50',
                      rowClassName?.(row),
                    )}
                  >
                    {columns.map((c) => (
                      <td
                        key={c.key}
                        className={cn('border-b border-slate-100 px-4 py-3 first:ps-5 last:pe-5 dark:border-slate-800/70', alignClass[c.align ?? 'start'], c.hideOnMobile && 'hidden md:table-cell', c.className)}
                      >
                        {/* A missing value shows "—"; action columns (no header) stay empty when a row has no actions. */}
                        {c.header.trim() ? orDash(c.render(row)) : c.render(row)}
                      </td>
                    ))}
                  </tr>
                ))}
          </tbody>
        </table>
      </div>
      )}

      {loading && <span role="status" className="sr-only">{t('جارٍ التحميل…')}</span>}
      {!loading && totalRows === 0 &&
        (query ? <EmptyState title={t('لا توجد نتائج')} description={t('لا شيء يطابق «{0}». جرّب كلمة أخرى أو امسح البحث.', [query])} /> : empty ?? <EmptyState title={t('لا توجد بيانات')} />)}

      {!loading && totalRows > size && (
        <nav className="flex items-center justify-between gap-3 border-t border-slate-100 px-5 py-3 text-[13px] text-slate-500 dark:border-slate-800/80" aria-label={t('ترقيم الصفحات')}>
          <span className="num">
            {(current - 1) * size + 1}–{Math.min(current * size, totalRows)} / {totalRows}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setPage(current - 1)}
              disabled={current === 1}
              className="grid size-9 place-items-center rounded-lg text-slate-600 ring-1 ring-inset ring-slate-200 transition hover:bg-slate-50 hover:text-slate-900 disabled:pointer-events-none disabled:opacity-40 dark:text-slate-300 dark:ring-slate-700/80 dark:hover:bg-slate-800 dark:hover:text-white"
              aria-label={t('الصفحة السابقة')}
            >
              <ChevronRight className="size-4" />
            </button>
            <span className="num min-w-14 px-1 text-center font-medium text-slate-700 dark:text-slate-300">
              {current} / {pageCount}
            </span>
            <button
              type="button"
              onClick={() => setPage(current + 1)}
              disabled={current === pageCount}
              className="grid size-9 place-items-center rounded-lg text-slate-600 ring-1 ring-inset ring-slate-200 transition hover:bg-slate-50 hover:text-slate-900 disabled:pointer-events-none disabled:opacity-40 dark:text-slate-300 dark:ring-slate-700/80 dark:hover:bg-slate-800 dark:hover:text-white"
              aria-label={t('الصفحة التالية')}
            >
              <ChevronLeft className="size-4" />
            </button>
          </div>
        </nav>
      )}
    </div>
  );
}

function MobileCards<T>({
  mobile,
  rows,
  rowKey,
  loading,
  count,
  onRowClick,
  rowClassName,
  sortable,
  sort,
  onSort,
}: {
  mobile: MobileCard<T>;
  rows: T[];
  rowKey: (row: T) => string | number;
  loading?: boolean;
  count: number;
  onRowClick?: (row: T) => void;
  rowClassName?: (row: T) => string | undefined;
  sortable: Column<T>[];
  sort: { key: string; dir: 'asc' | 'desc' } | undefined;
  onSort: (key: string, dir: 'asc' | 'desc') => void;
}) {
  return (
    <div>
      {sortable.length > 0 && (
        <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-2.5 dark:border-slate-800/80">
          <label className="flex min-w-0 flex-1 items-center gap-2 text-xs text-slate-500">
            <span className="shrink-0">{t('ترتيب حسب')}</span>
            <select
              value={sort?.key ?? ''}
              onChange={(e) => onSort(e.target.value, sort?.dir ?? 'asc')}
              className={cn(filterControl, 'h-9 min-w-0 flex-1')}
            >
              {!sort && <option value="">—</option>}
              {sortable.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.header}
                </option>
              ))}
            </select>
          </label>
          {sort && (
            <button
              type="button"
              onClick={() => onSort(sort.key, sort.dir === 'asc' ? 'desc' : 'asc')}
              className="grid size-9 shrink-0 place-items-center rounded-lg text-slate-600 ring-1 ring-inset ring-slate-200 dark:text-slate-300 dark:ring-slate-700/80"
              aria-label={sort.dir === 'asc' ? t('تصاعدي — اضغط للتنازلي') : t('تنازلي — اضغط للتصاعدي')}
            >
              {sort.dir === 'asc' ? <ArrowUp className="size-4" /> : <ArrowDown className="size-4" />}
            </button>
          )}
        </div>
      )}
      <CardList card={mobile} rows={rows} rowKey={rowKey} loading={loading} count={count} onRowClick={onRowClick} rowClassName={rowClassName} />
    </div>
  );
}

/**
 * Phones and tablets: rows as cards (see MobileCard) — for hand-written tables too.
 * A card with onRowClick is one button; its actions sit underneath, outside it.
 */
export function CardList<T>({
  card: mobile,
  rows,
  rowKey,
  loading,
  count = 4,
  onRowClick,
  rowClassName,
  label,
  className,
}: {
  card: MobileCard<T>;
  rows: T[];
  rowKey: (row: T) => string | number;
  loading?: boolean;
  count?: number;
  onRowClick?: (row: T) => void;
  rowClassName?: (row: T) => string | undefined;
  /** Accessible name of the list (the table's caption or heading). */
  label?: string;
  className?: string;
}) {
  const body = (row: T) =>
    mobile.details ? (
      <span className="flex w-full min-w-0 flex-col gap-1">
        <span className="flex w-full items-center gap-3">{line(row)}</span>
        {mobile.details(row)}
      </span>
    ) : (
      line(row)
    );
  const line = (row: T) => (
    <>
      {mobile.leading && <span className="shrink-0">{mobile.leading(row)}</span>}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="min-w-0 text-[15px] font-bold text-slate-900 dark:text-white">{mobile.title(row)}</span>
        {mobile.subtitle && <span className="min-w-0 text-xs text-slate-500">{mobile.subtitle(row)}</span>}
        {mobile.extra?.(row)}
      </span>
      {mobile.value && (
        // At most half the card: a long text value (a note instead of an amount) wraps instead of crushing the title side.
        <span className="flex max-w-[50%] shrink-0 flex-col items-end gap-0.5 text-end">
          <span className="text-[15px] font-extrabold text-slate-900 dark:text-white">{mobile.value(row)}</span>
          {mobile.valueSub && <span className="text-[11px] text-slate-500">{mobile.valueSub(row)}</span>}
        </span>
      )}
    </>
  );
  return (
    <div className={className}>
      <ul className="divide-y divide-slate-100 dark:divide-slate-800/70" aria-busy={loading || undefined} aria-label={label}>
        {loading
          ? Array.from({ length: count }, (_, i) => (
              <li key={i} aria-hidden className="flex items-center gap-3 px-4 py-3.5">
                <span className="flex flex-1 flex-col gap-2">
                  <Skeleton className={cn('h-4', i % 2 ? 'w-3/5' : 'w-4/5')} />
                  <Skeleton className="h-3 w-24" />
                </span>
                <Skeleton className="h-4 w-20" />
              </li>
            ))
          : rows.map((row) => (
              <li key={rowKey(row)} className={cn('flex flex-col', rowClassName?.(row))}>
                {onRowClick ? (
                  <button type="button" onClick={() => onRowClick(row)} className="flex min-h-[60px] w-full items-center gap-3 px-4 py-3 text-start transition-colors hover:bg-slate-50 active:bg-slate-100 dark:hover:bg-slate-800/50 dark:active:bg-slate-800">
                    {body(row)}
                  </button>
                ) : (
                  <div className="flex min-h-[60px] items-center gap-3 px-4 py-3">{body(row)}</div>
                )}
                {mobile.actions && <div className="flex flex-wrap justify-end gap-1 px-3 pb-2.5 empty:hidden">{mobile.actions(row)}</div>}
              </li>
            ))}
      </ul>
    </div>
  );
}
