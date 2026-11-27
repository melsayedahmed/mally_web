/**
 * Page navigation for any list or table: "1–25 of 230", the page size (10 / 25 / 50 / 100),
 * "page x of y", first / previous / next / last. Server-paged and client-paged lists use the
 * same control; a list that fits the smallest page size shows nothing.
 */
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { t } from '@pfm/shared';
import { cn } from '../../lib/cn';
import { filterControl } from './Filters';

export const PAGE_SIZES = [10, 25, 50, 100] as const;

const navButton =
  'grid size-9 place-items-center rounded-lg text-slate-600 ring-1 ring-inset ring-slate-200 transition hover:bg-slate-50 hover:text-slate-900 disabled:pointer-events-none disabled:opacity-40 dark:text-slate-300 dark:ring-slate-700/80 dark:hover:bg-slate-800 dark:hover:text-white';

export interface PagerProps {
  total: number;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  /** Omit to hide the page-size choice. */
  onPageSizeChange?: (size: number) => void;
  className?: string;
}

export function Pager({ total, page, pageSize, onPageChange, onPageSizeChange, className }: PagerProps) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), pages);
  if (total <= PAGE_SIZES[0]) return null;
  const from = (current - 1) * pageSize + 1;
  const to = Math.min(current * pageSize, total);
  return (
    <nav
      className={cn('flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-slate-100 px-4 py-3 text-[13px] text-slate-500 sm:px-5 dark:border-slate-800/80', className)}
      aria-label={t('ترقيم الصفحات')}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="num" aria-live="polite">
          {t('{0}–{1} من {2}', [from, to, total])}
        </span>
        {onPageSizeChange && (
          <label className="flex items-center gap-1.5">
            <span>{t('لكل صفحة')}</span>
            <select
              value={pageSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              className={cn(filterControl, 'h-9 w-[4.5rem] py-0')}
              aria-label={t('عدد العناصر في الصفحة')}
            >
              {PAGE_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {pages > 1 && (
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => onPageChange(1)} disabled={current === 1} className={cn(navButton, 'hidden sm:grid')} aria-label={t('الصفحة الأولى')}>
            <ChevronsRight className="size-4 ltr:rotate-180" />
          </button>
          <button type="button" onClick={() => onPageChange(current - 1)} disabled={current === 1} className={navButton} aria-label={t('الصفحة السابقة')}>
            <ChevronRight className="size-4 ltr:rotate-180" />
          </button>
          <span className="num min-w-20 px-1 text-center font-medium text-slate-700 dark:text-slate-300">{t('صفحة {0} من {1}', [current, pages])}</span>
          <button type="button" onClick={() => onPageChange(current + 1)} disabled={current === pages} className={navButton} aria-label={t('الصفحة التالية')}>
            <ChevronLeft className="size-4 ltr:rotate-180" />
          </button>
          <button type="button" onClick={() => onPageChange(pages)} disabled={current === pages} className={cn(navButton, 'hidden sm:grid')} aria-label={t('الصفحة الأخيرة')}>
            <ChevronsLeft className="size-4 ltr:rotate-180" />
          </button>
        </div>
      )}
    </nav>
  );
}

/**
 * Client-side paging of a list already in the browser (a short list stays whole). The page returns to
 * the first one whenever `resetKey` changes — pass the search text and filters.
 */
export function usePaged<T>(rows: readonly T[], { initialSize = 10, resetKey = '' }: { initialSize?: number; resetKey?: string } = {}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(initialSize);
  useEffect(() => setPage(1), [resetKey]);
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pages);
  const visible = useMemo(() => rows.slice((current - 1) * pageSize, current * pageSize), [rows, current, pageSize]);
  return {
    visible,
    pager: {
      total: rows.length,
      page: current,
      pageSize,
      onPageChange: setPage,
      onPageSizeChange: (n: number) => {
        setPageSize(n);
        setPage(1);
      },
    } satisfies PagerProps,
  };
}
