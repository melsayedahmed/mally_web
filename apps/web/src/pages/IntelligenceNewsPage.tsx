import { t } from '@pfm/shared';
import { useState } from 'react';
import { useDebounced } from '../components/ui/Filters';
import { ErrorState, Skeleton } from '../components/ui/States';
import { useMarketIntel } from '../features/investments/hooks';
import { IntelligenceShell } from '../features/investments/intelligence-shell';
import { NewsCenterView } from '../features/investments/market-intel';
import { ApiError } from '../lib/api';

/**
 * /investments/intelligence/news — Market Intelligence & News: licensed
 * headlines (when a licensed source is active) and your recorded company
 * events, tied to your holdings and watchlist. Read-only; no notification or XP.
 * A search is sent to the API (debounced) so it reaches every stored story,
 * and the list is filtered by the same rule on the page.
 */
export function IntelligenceNewsPage() {
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search.trim(), 350);
  const q = useMarketIntel(debounced);
  return (
    <IntelligenceShell>
      {q.isPending ? (
        <Skeleton className="h-64 rounded-2xl" />
      ) : q.isError ? (
        <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل الأخبار')} onRetry={() => void q.refetch()} />
      ) : (
        <NewsCenterView data={q.data} onSearch={setSearch} searching={search.trim() !== debounced || (q.isFetching && q.isPlaceholderData)} />
      )}
    </IntelligenceShell>
  );
}
