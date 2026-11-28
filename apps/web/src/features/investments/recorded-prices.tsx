import { type InvestmentPriceRecord, t as tl } from '@pfm/shared';
import { type ReactNode, useEffect, useState } from 'react';
import { Pager } from '../../components/ui/Pager';
import { ErrorState, Skeleton } from '../../components/ui/States';
import { usePortfolioPrices } from './hooks';

/**
 * A portfolio's recorded prices (or one stock's), newest first, page by page from the server — the whole
 * history stays reachable without the portfolio's figures carrying every price.
 */
export function RecordedPrices({
  portfolioId,
  assetId,
  initialSize = 25,
  title,
  empty,
  render,
}: {
  portfolioId: number;
  assetId?: number;
  initialSize?: number;
  /** Shown above the list when there is at least one price. */
  title?: ReactNode;
  /** Shown when there is none (nothing at all when omitted). */
  empty?: ReactNode;
  render: (p: InvestmentPriceRecord) => ReactNode;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(initialSize);
  const q = usePortfolioPrices(portfolioId, { assetId, page, pageSize });
  const total = q.data?.total ?? 0;
  // A page past the end (prices deleted meanwhile): back to the last one.
  useEffect(() => {
    const pages = Math.max(1, Math.ceil(total / pageSize));
    if (q.data && page > pages) setPage(pages);
  }, [q.data, total, page, pageSize]);
  if (q.isError) return <ErrorState message={tl('تعذر تحميل الأسعار')} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-24" />;
  if (q.data.total === 0) return <>{empty ?? null}</>;
  return (
    <>
      {title}
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">{q.data.items.map(render)}</ul>
      <Pager
        total={q.data.total}
        page={page}
        pageSize={pageSize}
        onPageChange={setPage}
        onPageSizeChange={(n) => {
          setPageSize(n);
          setPage(1);
        }}
        className="px-0"
      />
    </>
  );
}
