/**
 * The bar above a filtered transaction list: how many records match the
 * filters and search (all pages), which of them this page shows, and the
 * total of the matching records — summed by the server over every page, one
 * figure per currency (never added across currencies). It is the total of
 * the results, labelled as such, not a wallet balance.
 */
import { type CurrencyAmount, formatCount, t } from '@pfm/shared';
import type { ReactNode } from 'react';
import { CurrencyAmounts } from '../currency/ui';

/** The rows this page shows ("16–30"), or null when everything fits on one page. */
export function pageRange(total: number, page: number, pageSize: number, shown: number): { from: number; to: number } | null {
  if (total <= pageSize || shown === 0) return null;
  const from = (page - 1) * pageSize + 1;
  return { from, to: from + shown - 1 };
}

export interface ResultsSummaryProps {
  /** The period or range in view. */
  scope?: string;
  /** The matching records as a phrase, e.g. "42 عملية" (built with formatCount). */
  count: string;
  /** Matching records on all pages. */
  total: number;
  page: number;
  pageSize: number;
  /** Records on this page. */
  shown: number;
  /** Server totals over every matching record, per currency. */
  totals: readonly CurrencyAmount[];
  note?: ReactNode;
}

export function ResultsSummary({ scope, count, total, page, pageSize, shown, totals, note }: ResultsSummaryProps) {
  const range = pageRange(total, page, pageSize, shown);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/60 px-4 py-2 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-800/30" aria-live="polite">
      <span>
        {scope && <>{scope} · </>}
        <span className="font-semibold text-slate-700 dark:text-slate-200">{count}</span>
        {range && <> · {t('المعروض {0}–{1} في هذه الصفحة', [formatCount(range.from), formatCount(range.to)])}</>}
      </span>
      <span>
        {note && <span className="me-2 text-slate-400">{note}</span>}
        {range ? t('إجمالي النتائج (كل الصفحات):') : t('إجمالي النتائج:')}{' '}
        <CurrencyAmounts amounts={totals.map((x) => ({ currency: x.currency, amount: x.amount }))} className="font-semibold text-slate-800 dark:text-slate-100" />
      </span>
    </div>
  );
}
