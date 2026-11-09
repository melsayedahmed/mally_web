import { t } from '@pfm/shared';
import { useSearchParams } from 'react-router';
import { segment, segmented } from '../components/ui/Filters';
import { IntelligenceShell } from '../features/investments/intelligence-shell';
import { StrategiesTab } from '../features/strategy-lab/builder';
import { DataTab } from '../features/strategy-lab/data';
import { ExperimentsTab } from '../features/strategy-lab/experiments';
import { cn } from '../lib/cn';
import { FirstUseHint } from '../features/hints/FirstUseHint';

const TABS = ['data', 'strategies', 'experiments'] as const;
type Tab = (typeof TABS)[number];
const tabLabel = (k: Tab) => ({ data: t('الأسعار التاريخية'), strategies: t('الاستراتيجيات'), experiments: t('التجارب والنتائج') })[k];

/**
 * /investments/intelligence/strategy-lab[?tab=] — Strategy Lab & Backtesting:
 * import real historical prices (CSV), build strategies, run and compare
 * backtests on those prices only. Nothing here touches your portfolios,
 * transactions or XP.
 */
export function IntelligenceStrategyLabPage() {
  const [params, setParams] = useSearchParams();
  const raw = params.get('tab');
  const tab: Tab = (TABS as readonly string[]).includes(raw ?? '') ? (raw as Tab) : 'data';
  return (
    <IntelligenceShell>
      <p className="text-xs leading-5 text-slate-500">
        {t('اختبار تاريخي على أسعار حقيقية تستوردها بنفسك. النتائج تاريخية وليست توقعًا أو نصيحة، ولا تؤثر على محافظك أو عملياتك أو نقاطك.')}
      </p>
      <FirstUseHint id="strategy-lab" />
      <div role="tablist" aria-label={t('أقسام المختبر')} className={cn(segmented, 'w-full overflow-x-auto sm:w-fit')}>
        {TABS.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={cn(segment(tab === k), 'whitespace-nowrap px-3 py-1.5')} onClick={() => setParams(k === 'data' ? {} : { tab: k }, { replace: true })}>
            {tabLabel(k)}
          </button>
        ))}
      </div>
      {tab === 'data' ? <DataTab /> : tab === 'strategies' ? <StrategiesTab /> : <ExperimentsTab />}
    </IntelligenceShell>
  );
}
