import { t } from '@pfm/shared';
import { useNavigate, useSearchParams } from 'react-router';
import { SelectField } from '../components/ui/Field';
import { ErrorState, SkeletonPage } from '../components/ui/States';
import { useCommandCenter } from '../features/investments/hooks';
import { NoPortfolios } from '../features/investments/intelligence';
import { intelligenceTradingPath } from '../features/investments/intelligence-nav';
import { IntelligenceNotFound, IntelligenceShell, routeId } from '../features/investments/intelligence-shell';
import { TradingJournalView } from '../features/investments/trading-journal';

/**
 * /investments/intelligence/trading[?portfolio=id] — trading statistics of one investment portfolio (the
 * first by default): win rate, expectancy, holding period, classification and "if I had held".
 * Read-only except the classification of a trade; no XP.
 */
export function IntelligenceTradingPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const center = useCommandCenter();
  const asked = params.get('portfolio');
  const askedId = asked === null ? null : routeId(asked);
  const portfolios = center.data?.portfolios ?? [];
  const id = asked === null ? (portfolios[0]?.portfolioId ?? null) : askedId;

  if (asked !== null && askedId === null) return <IntelligenceShell><IntelligenceNotFound title={t('المحفظة الاستثمارية غير موجودة')} /></IntelligenceShell>;
  if (asked === null && center.isPending) return <IntelligenceShell><SkeletonPage stats={4} panels={2} table={false} /></IntelligenceShell>;
  if (asked === null && center.isError) return <IntelligenceShell><ErrorState message={t('تعذر تحميل المحافظ الاستثمارية')} onRetry={() => void center.refetch()} /></IntelligenceShell>;
  if (id === null) return <IntelligenceShell><NoPortfolios /></IntelligenceShell>;

  return (
    <IntelligenceShell portfolioId={id}>
      {portfolios.length > 1 && (
        <div className="max-w-xs">
          <SelectField label={t('المحفظة الاستثمارية')} value={String(id)} onChange={(e) => navigate(intelligenceTradingPath(Number(e.target.value)))}>
            {portfolios.map((p) => (
              <option key={p.portfolioId} value={p.portfolioId}>
                {p.name}
              </option>
            ))}
          </SelectField>
        </div>
      )}
      <TradingJournalView key={id} portfolioId={id} />
    </IntelligenceShell>
  );
}
