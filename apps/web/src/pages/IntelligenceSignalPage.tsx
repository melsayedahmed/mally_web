import { t } from '@pfm/shared';
import { useParams } from 'react-router';
import { ErrorState, SkeletonPage } from '../components/ui/States';
import { useSignalDetail } from '../features/investments/hooks';
import { IntelligenceNotFound, IntelligenceShell, routeId } from '../features/investments/intelligence-shell';
import { RelatedNewsPanel } from '../features/investments/market-intel';
import { SignalDetailView } from '../features/investments/scanner';
import { ApiError } from '../lib/api';

/**
 * /investments/intelligence/scanner/stocks/:id — one stock's signals in detail:
 * indicator values, why each fired, price source and age, evidence quality,
 * missing data, and the earlier signals with what followed.
 */
export function IntelligenceSignalPage() {
  const id = routeId(useParams().id);
  const q = useSignalDetail(id ?? 0, id !== null);
  if (id === null) return <IntelligenceShell><IntelligenceNotFound title={t('السهم غير موجود')} /></IntelligenceShell>;
  return (
    <IntelligenceShell portfolioId={q.data?.stock.portfolioId ?? null} assetId={id}>
      {q.isPending ? (
        <SkeletonPage stats={3} panels={1} table={false} />
      ) : q.isError ? (
        q.error instanceof ApiError && q.error.status === 404 ? <IntelligenceNotFound title={t('السهم غير موجود')} /> : <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل إشارات السهم')} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <SignalDetailView data={q.data} />
          <RelatedNewsPanel assetIds={[id]} note={t('للسياق فقط: إشارات الماسح تُحسب من الأسعار وحدها، والأخبار لا تدخل فيها.')} />
        </>
      )}
    </IntelligenceShell>
  );
}
