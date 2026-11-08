import { ITEM_KEY, t } from '@pfm/shared';
import { Link, useParams } from 'react-router';
import { ErrorState, Skeleton } from '../components/ui/States';
import { useMarketIntelDetail } from '../features/investments/hooks';
import { INTELLIGENCE_NEWS_PATH } from '../features/investments/intelligence-nav';
import { IntelligenceNotFound, IntelligenceShell } from '../features/investments/intelligence-shell';
import { NewsDetailView } from '../features/investments/market-intel';
import { ApiError } from '../lib/api';

/** /investments/intelligence/news/:key — one news item or recorded event, its facts, reading and your exposure. */
export function IntelligenceNewsItemPage() {
  const raw = useParams().key ?? '';
  const key = ITEM_KEY.test(raw) ? raw : null;
  const q = useMarketIntelDetail(key);
  const title = t('الخبر غير موجود');
  const assetId = q.data?.item.stocks[0]?.assetId ?? null;
  return (
    <IntelligenceShell assetId={assetId}>
      <Link to={INTELLIGENCE_NEWS_PATH} className="inline-flex min-h-6 items-center text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300">
        {t('كل الأخبار والأحداث')}
      </Link>
      {key === null ? (
        <IntelligenceNotFound title={title} />
      ) : q.isPending ? (
        <Skeleton className="h-64 rounded-2xl" />
      ) : q.isError ? (
        q.error instanceof ApiError && q.error.status === 404 ? <IntelligenceNotFound title={title} /> : <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل الخبر')} onRetry={() => void q.refetch()} />
      ) : (
        <NewsDetailView data={q.data} />
      )}
    </IntelligenceShell>
  );
}
