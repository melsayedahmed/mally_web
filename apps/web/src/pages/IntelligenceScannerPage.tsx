import { t } from '@pfm/shared';
import { ErrorState, SkeletonTable } from '../components/ui/States';
import { useCommandCenter, useScanner } from '../features/investments/hooks';
import { NoPortfolios } from '../features/investments/intelligence';
import { IntelligenceShell } from '../features/investments/intelligence-shell';
import { NoScannedStocks, ScannerView, WatchForm } from '../features/investments/scanner';
import { TechnicalScreener } from '../features/investments/screener';
import { ApiError } from '../lib/api';

/**
 * /investments/intelligence/scanner — Quant Signals & Market Scanner: the
 * signals the recorded prices of your held and watched stocks give today,
 * ranked by evidence then strength. Computed on request; reading records nothing.
 */
export function IntelligenceScannerPage() {
  const scan = useScanner();
  const center = useCommandCenter();

  return (
    <IntelligenceShell>
      {scan.isPending || center.isPending ? (
        <SkeletonTable rows={6} columns={5} />
      ) : scan.isError ? (
        <ErrorState message={scan.error instanceof ApiError ? scan.error.message : t('تعذر تشغيل الفحص')} onRetry={() => void scan.refetch()} />
      ) : center.data && center.data.portfolios.length === 0 ? (
        <NoPortfolios />
      ) : (
        <>
          {scan.data.stocks.length === 0 ? <NoScannedStocks /> : <><ScannerView data={scan.data} onRescan={() => void scan.refetch()} rescanning={scan.isFetching} /><TechnicalScreener stocks={scan.data.stocks} /></>}
          {center.data && <WatchForm center={center.data} />}
        </>
      )}
    </IntelligenceShell>
  );
}
