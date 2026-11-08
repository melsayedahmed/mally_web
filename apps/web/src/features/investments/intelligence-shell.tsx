/**
 * What every Investment Intelligence page shows around its content: the stock
 * section's tabs, Intelligence's own nine-page menu, the disclaimer and the
 * market-data status. All pages read the same investment records.
 */
import { t } from '@pfm/shared';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { EmptyState } from '../../components/ui/States';
import { useCommandCenter } from './hooks';
import { IntelligenceDisclaimer } from './intelligence';
import { INTELLIGENCE_BASE, IntelligenceNav } from './intelligence-nav';
import { InvestmentSectionNav } from './section-nav';
import { MarketStatusNote } from './ui';

export function IntelligenceShell({ portfolioId, assetId, children }: { portfolioId?: number | null; assetId?: number | null; children: ReactNode }) {
  const market = useCommandCenter().data?.market;
  return (
    <div className="flex flex-col gap-5">
      <InvestmentSectionNav />
      <IntelligenceNav portfolioId={portfolioId} assetId={assetId} />
      <IntelligenceDisclaimer />
      {market && <MarketStatusNote market={market} />}
      {children}
    </div>
  );
}

/** A route id that is not a positive whole number: nothing to open. */
export const routeId = (value: string | undefined): number | null => {
  const n = Number(value);
  return value !== undefined && /^\d+$/.test(value) && Number.isSafeInteger(n) && n > 0 ? n : null;
};

export function IntelligenceNotFound({ title }: { title: string }) {
  return (
    <div className="rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 sm:p-5 dark:bg-slate-900 dark:ring-slate-800">
      <EmptyState
        title={title}
        description={t('الرابط لا يشير إلى سجل في حسابك.')}
        action={<Link to={INTELLIGENCE_BASE} className="text-sm font-semibold text-brand-700 hover:underline dark:text-brand-300">{t('العودة إلى مركز القيادة')}</Link>}
      />
    </div>
  );
}
