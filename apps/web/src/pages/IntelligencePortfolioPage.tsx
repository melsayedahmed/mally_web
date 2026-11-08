import { t } from '@pfm/shared';
import { useNavigate, useParams } from 'react-router';
import { SelectField } from '../components/ui/Field';
import { ErrorState, Skeleton } from '../components/ui/States';
import { useCommandCenter, usePortfolioIntelligence } from '../features/investments/hooks';
import { PortfolioPanel, ProposalPanel } from '../features/investments/intelligence';
import { intelligencePortfolioPath } from '../features/investments/intelligence-nav';
import { IntelligenceNotFound, IntelligenceShell, routeId } from '../features/investments/intelligence-shell';
import { FreshnessStrip, PortfolioAllocationPanel, PortfolioPerformancePanel, PortfolioRiskPanel } from '../features/investments/portfolio-intelligence';
import { RelatedNewsPanel } from '../features/investments/market-intel';
import { ApiError } from '../lib/api';

/**
 * /investments/intelligence/portfolios/:id — Portfolio Intelligence: one
 * portfolio's figures, price freshness, findings, risk score, allocation and
 * concentration, performance (each metric with its availability), holdings,
 * and the effect of a proposed buy. Each holding opens its Stock Deep Analysis
 * page. Read-only: the proposal records nothing.
 */
export function IntelligencePortfolioPage() {
  const id = routeId(useParams().id);
  const navigate = useNavigate();
  const center = useCommandCenter();
  const q = usePortfolioIntelligence(id);

  if (id === null) return <IntelligenceShell><IntelligenceNotFound title={t('المحفظة الاستثمارية غير موجودة')} /></IntelligenceShell>;
  const portfolios = center.data?.portfolios ?? [];

  return (
    <IntelligenceShell portfolioId={id}>
      {portfolios.length > 1 && (
        <div className="max-w-xs">
          <SelectField label={t('المحفظة الاستثمارية')} value={String(id)} onChange={(e) => navigate(intelligencePortfolioPath(Number(e.target.value)))}>
            {portfolios.map((p) => (
              <option key={p.portfolioId} value={p.portfolioId}>{p.name}</option>
            ))}
          </SelectField>
        </div>
      )}
      {q.isPending ? (
        <Skeleton className="h-64 rounded-2xl" />
      ) : q.isError ? (
        q.error instanceof ApiError && q.error.status === 404 ? <IntelligenceNotFound title={t('المحفظة الاستثمارية غير موجودة')} /> : <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل تحليل المحفظة')} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <PortfolioPanel data={q.data} freshness={<FreshnessStrip counts={q.data.freshness} />} />
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <PortfolioRiskPanel data={q.data} />
            <PortfolioAllocationPanel data={q.data} />
          </div>
          <PortfolioPerformancePanel data={q.data} />
          <ProposalPanel key={q.data.portfolioId} portfolio={q.data} />
          <RelatedNewsPanel portfolioId={q.data.portfolioId} />
        </>
      )}
    </IntelligenceShell>
  );
}
