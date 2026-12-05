import { t } from '@pfm/shared';
import { Link, useNavigate, useParams } from 'react-router';
import { SelectField } from '../components/ui/Field';
import { ErrorState, SkeletonPage } from '../components/ui/States';
import { usePortfolioIntelligence, useStockAnalysis } from '../features/investments/hooks';
import { StockAnalysisView } from '../features/investments/intelligence';
import { intelligencePortfolioPath, intelligenceStockPath } from '../features/investments/intelligence-nav';
import { IntelligenceNotFound, IntelligenceShell, routeId } from '../features/investments/intelligence-shell';
import { RelatedNewsPanel } from '../features/investments/market-intel';
import { AdjustedPricesPanel } from '../features/investments/adjusted-prices';
import { StockChartPanel } from '../features/investments/intraday-chart';
import { PendingOrdersPanel } from '../features/investments/pending-orders';
import { FundamentalsPanel } from '../features/investments/fundamentals';
import { ApiError } from '../lib/api';

/**
 * /investments/intelligence/stocks/:id — Stock Deep Analysis: one stock's
 * indicators from its recorded prices, what the data says and its limits.
 * A reading without enough data says why instead of showing a number.
 */
export function IntelligenceStockPage() {
  const id = routeId(useParams().id);
  const navigate = useNavigate();
  const q = useStockAnalysis(id ?? 0, id !== null);
  const portfolioId = q.data?.portfolioId ?? null;
  const portfolio = usePortfolioIntelligence(portfolioId);

  if (id === null) return <IntelligenceShell><IntelligenceNotFound title={t('السهم غير موجود')} /></IntelligenceShell>;
  const holdings = portfolio.data?.holdings ?? [];

  return (
    <IntelligenceShell portfolioId={portfolioId} assetId={id}>
      {q.data && (
        <div className="flex flex-wrap items-end justify-between gap-3">
          {holdings.length > 1 && holdings.some((h) => h.assetId === id) ? (
            <div className="w-full max-w-xs">
              <SelectField label={t('السهم')} value={String(id)} onChange={(e) => navigate(intelligenceStockPath(Number(e.target.value)))}>
                {holdings.map((h) => (
                  <option key={h.assetId} value={h.assetId}>{h.name}</option>
                ))}
              </SelectField>
            </div>
          ) : (
            <span />
          )}
          <Link to={intelligencePortfolioPath(q.data.portfolioId)} className="inline-flex min-h-6 items-center text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300">
            {portfolio.data ? t('ذكاء المحفظة: {0}', [portfolio.data.name]) : t('ذكاء المحفظة')}
          </Link>
        </div>
      )}
      {q.isPending ? (
        <SkeletonPage stats={4} panels={2} chart="line" table={false} />
      ) : q.isError ? (
        q.error instanceof ApiError && q.error.status === 404 ? <IntelligenceNotFound title={t('السهم غير موجود')} /> : <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل تحليل السهم')} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <StockAnalysisView data={q.data} />
          <PendingOrdersPanel portfolioId={q.data.portfolioId} assets={[{ id, name: q.data.name, symbol: q.data.symbol }]} assetId={id} />
          <StockChartPanel assetId={id} />
          <AdjustedPricesPanel assetId={id} />
          <FundamentalsPanel assetId={id} />
          <RelatedNewsPanel assetIds={[id]} />
        </>
      )}
    </IntelligenceShell>
  );
}
