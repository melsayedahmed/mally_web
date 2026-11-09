import { t } from '@pfm/shared';
import { Navigate, useSearchParams } from 'react-router';
import { ErrorState, SkeletonPage } from '../components/ui/States';
import { useCommandCenter } from '../features/investments/hooks';
import { CommandCenterPanel, NoPortfolios } from '../features/investments/intelligence';
import { legacyIntelligencePath } from '../features/investments/intelligence-nav';
import { IntelligenceShell } from '../features/investments/intelligence-shell';
import { ApiError } from '../lib/api';
import { FirstUseHint } from '../features/hints/FirstUseHint';

/**
 * /investments/intelligence — Investment Command Center: every portfolio at a
 * glance, gold and silver apart, and what needs a look. Each portfolio opens
 * its own Portfolio Intelligence page. Read-only, from existing records.
 * Old links with ?portfolio= or ?asset= forward to the page that now holds them.
 */
export function InvestmentIntelligencePage() {
  const [params] = useSearchParams();
  const legacy = legacyIntelligencePath(params);
  const center = useCommandCenter();
  if (legacy) return <Navigate to={legacy} replace />;

  return (
    <IntelligenceShell>
      {center.isPending ? (
        <SkeletonPage stats={4} panels={2} table={false} />
      ) : center.isError ? (
        <ErrorState message={center.error instanceof ApiError ? center.error.message : t('تعذر تحميل ذكاء الاستثمار')} onRetry={() => void center.refetch()} />
      ) : center.data.portfolios.length === 0 ? (
        <NoPortfolios />
      ) : (
        <>
          <FirstUseHint id="intelligence" />
          <CommandCenterPanel data={center.data} />
        </>
      )}
    </IntelligenceShell>
  );
}
