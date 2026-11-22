import { t } from '@pfm/shared';
import { useNavigate, useSearchParams } from 'react-router';
import { SelectField } from '../components/ui/Field';
import { ErrorState, SkeletonPage } from '../components/ui/States';
import { useCommandCenter, useRiskReport } from '../features/investments/hooks';
import { NoPortfolios } from '../features/investments/intelligence';
import { intelligenceRiskPath } from '../features/investments/intelligence-nav';
import { IntelligenceNotFound, IntelligenceShell, routeId } from '../features/investments/intelligence-shell';
import { RelatedNewsPanel } from '../features/investments/market-intel';
import { RiskView } from '../features/investments/risk';
import { RiskMetricsPanel } from '../features/investments/risk-metrics';
import { ApiError } from '../lib/api';

/**
 * /investments/intelligence/risk[?portfolio=id] — Risk & Exit Manager for one
 * investment portfolio (the first active one by default). Read-only: the
 * planners compute in the page and save nothing; no XP.
 */
export function IntelligenceRiskPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const center = useCommandCenter();
  const asked = params.get('portfolio');
  const askedId = asked === null ? null : routeId(asked);
  const portfolios = center.data?.portfolios ?? [];
  const id = asked === null ? (portfolios[0]?.portfolioId ?? null) : askedId;
  const q = useRiskReport(id);

  if (asked !== null && askedId === null) return <IntelligenceShell><IntelligenceNotFound title={t('المحفظة الاستثمارية غير موجودة')} /></IntelligenceShell>;
  if (asked === null && center.isPending) return <IntelligenceShell><SkeletonPage stats={4} panels={2} table={false} /></IntelligenceShell>;
  if (asked === null && center.isError) return <IntelligenceShell><ErrorState message={t('تعذر تحميل المحافظ الاستثمارية')} onRetry={() => void center.refetch()} /></IntelligenceShell>;
  if (id === null) return <IntelligenceShell><NoPortfolios /></IntelligenceShell>;

  return (
    <IntelligenceShell portfolioId={id}>
      {portfolios.length > 1 && (
        <div className="max-w-xs">
          <SelectField label={t('المحفظة الاستثمارية')} value={String(id)} onChange={(e) => navigate(intelligenceRiskPath(Number(e.target.value)))}>
            {portfolios.map((p) => <option key={p.portfolioId} value={p.portfolioId}>{p.name}</option>)}
          </SelectField>
        </div>
      )}
      {q.isPending ? (
        <SkeletonPage stats={4} panels={2} table={false} />
      ) : q.isError ? (
        q.error instanceof ApiError && q.error.status === 404 ? <IntelligenceNotFound title={t('المحفظة الاستثمارية غير موجودة')} /> : <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل تحليل المخاطر')} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <RiskView data={q.data} />
          <RiskMetricsPanel data={q.data} />
          <RelatedNewsPanel portfolioId={id} note={t('للسياق فقط: الأخبار لا تدخل في درجة المخاطر ولا في مستويات الخروج.')} />
        </>
      )}
    </IntelligenceShell>
  );
}
