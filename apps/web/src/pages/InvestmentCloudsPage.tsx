import { CloudsPanel } from '../features/investments/clouds';
import { InvestmentSectionNav } from '../features/investments/section-nav';

/**
 * /investments/clouds — savings clouds across portfolios: named balances
 * growing at the annual return each user sets, with estimated daily and
 * monthly returns, deposits and withdrawals, and each cloud's history.
 */
export function InvestmentCloudsPage() {
  return (
    <div className="flex flex-col gap-5">
      <InvestmentSectionNav />
      <CloudsPanel />
    </div>
  );
}
