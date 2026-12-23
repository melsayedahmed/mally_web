import { t } from '@pfm/shared';
import { CalendarDays, History, Landmark, LineChart } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { segment, segmented } from '../components/ui/Filters';
import { DailyPricesPanel, IndexReadingsPanel, IndexValuesPanel, PriceHistoryPanel, ReferenceRatesPanel } from '../features/investments/market-data';
import { InvestmentSectionNav } from '../features/investments/section-nav';
import { cn } from '../lib/cn';

const TABS = [
  { key: 'daily', label: t('أسعار يوم'), icon: CalendarDays },
  { key: 'history', label: t('سجل تاريخي'), icon: History },
  { key: 'indices', label: t('المؤشرات'), icon: LineChart },
  { key: 'benchmarks', label: t('الأذون والتضخم'), icon: Landmark },
] as const;
type Tab = (typeof TABS)[number]['key'];

/**
 * /investments/prices — market data entered by hand, in bulk: every stock's price for a day (typed or pasted from
 * Excel), a history import (many days, pasted or CSV) and index values. Prices only: no transaction, quantity or
 * wallet changes. Every save is checked first and is all or nothing.
 */
export function MarketDataPage() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = (TABS.find((x) => x.key === params.get('tab'))?.key ?? 'daily') as Tab;
  return (
    <div className="flex flex-col gap-5">
      <InvestmentSectionNav />
      <div>
        <h1 className="text-xl font-bold text-slate-900 dark:text-white">{t('بيانات السوق')}</h1>
        <p className="mt-1 text-sm text-slate-500">{t('أسعار الأسهم المقيدة في البورصة والمؤشرات الرئيسية بتتسجل تلقائياً كل 15 دقيقة أثناء الجلسة. هنا بتدخل أسعار الصناديق وأي سهم مش بييجي تلقائياً، وسجل الأيام القديمة — كتابة أو لصقاً من Excel أو من ملف CSV.')}</p>
      </div>
      <div role="tablist" aria-label={t('نوع الإدخال')} className={cn(segmented, 'w-max max-w-full overflow-x-auto')}>
        {TABS.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            className={cn(segment(tab === key), 'flex items-center gap-1.5 whitespace-nowrap px-3 py-1.5 text-sm')}
            onClick={() => setParams(key === 'daily' ? {} : { tab: key }, { replace: true })}
          >
            <Icon className="size-4 shrink-0" aria-hidden />
            {label}
          </button>
        ))}
      </div>
      {tab === 'daily' && <DailyPricesPanel />}
      {tab === 'history' && <PriceHistoryPanel />}
      {tab === 'indices' && <IndexValuesPanel />}
      {tab === 'indices' && <IndexReadingsPanel />}
      {tab === 'benchmarks' && <ReferenceRatesPanel />}
    </div>
  );
}
