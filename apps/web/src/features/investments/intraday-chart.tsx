/**
 * A stock's chart: «السعر» the way investment apps draw it (يوم with every reading at its time, 5 أيام, شهر … الكل),
 * «يوم بالثانية» to play a day back, and «تحليل فني» (candles, averages and indicators). The readings are the ones
 * you recorded during the sessions (Cairo time; a day's untimed price is its 14:30 close).
 */
import { type IntradaySession, t } from '@pfm/shared';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Card, CardHeader } from '../../components/ui/Card';
import { segment, segmented } from '../../components/ui/Filters';
import { ErrorState, SkeletonChart } from '../../components/ui/States';
import { ApiError, api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { usePrivacy } from '../../lib/privacy';
import { INVESTMENTS_KEY } from './hooks';
import { DayReplay } from './day-replay';
import { TechnicalChartPanel } from './technical-chart';
import { MarketChart } from './market-chart';
import { useTechnicalChart } from './market-data-hooks';

interface AssetIntraday {
  assetId: number;
  name: string;
  symbol: string | null;
  from: string;
  to: string;
  timezone: 'Africa/Cairo';
  closeTime: string;
  sessions: IntradaySession[];
  intradayDays: number;
  closeOnlyDays: number;
  actions: { date: string; kind: 'split' | 'bonus' | 'spinoff' }[];
}

export const useIntraday = (assetId: number) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'intraday', assetId], queryFn: () => api.get<AssetIntraday>(`/investments/assets/${assetId}/intraday`), staleTime: 60_000 });

const INTERVALS = [
  { key: 'price', label: t('السعر') },
  { key: 'replay', label: t('يوم بالثانية') },
  { key: 'technical', label: t('تحليل فني') },
] as const;
export const fmt = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: v < 10 ? 3 : 2 });

/** The stock page's chart: the price (app style), a day played back, or the technical chart. */
export function StockChartPanel({ assetId }: { assetId: number }) {
  const [interval, setChartInterval] = useState<(typeof INTERVALS)[number]['key']>('price');
  return (
    <div className="flex flex-col gap-2">
      <div role="tablist" aria-label={t('فاصل الرسم')} className={cn(segmented, 'self-start')}>
        {INTERVALS.map((i) => (
          <button key={i.key} type="button" role="tab" aria-selected={interval === i.key} className={cn(segment(interval === i.key), 'px-3 py-1 text-sm')} onClick={() => setChartInterval(i.key)}>
            {i.label}
          </button>
        ))}
      </div>
      {interval === 'price' ? <StockPriceChart assetId={assetId} /> : interval === 'replay' ? <StockDayReplay assetId={assetId} /> : <TechnicalChartPanel assetId={assetId} />}
    </div>
  );
}

/** The price the way investment apps draw it: every reading of a day at its time, and the daily closes. */
function StockPriceChart({ assetId }: { assetId: number }) {
  const q = useIntraday(assetId);
  const tech = useTechnicalChart(assetId);
  const hidden = usePrivacy();
  const daily = useMemo(() => (tech.data?.bars ?? []).map((b) => ({ date: b.date, value: b.close })), [tech.data]);
  if (q.isPending || tech.isPending) return <SkeletonChart variant="line" />;
  const error = q.error ?? tech.error;
  if (error) return <ErrorState message={error instanceof ApiError ? error.message : t('تعذر تحميل رسم السعر')} onRetry={() => void (q.refetch(), tech.refetch())} />;
  const d = q.data!;
  return (
    <Card>
      <CardHeader title={d.symbol ?? d.name} subtitle={t('من الأسعار المسجلة (التلقائية كل 15 دقيقة أثناء الجلسة واللي كتبتها)، بتوقيت القاهرة. «يوم»: كل سعر في وقته. اسحب على الرسم لتشوف السعر في أي لحظة.')} />
      <div className="p-4 sm:p-5">
        <MarketChart
          sessions={d.sessions}
          daily={daily}
          openTime="10:00"
          closeTime={d.closeTime}
          subject={t('سعر {0}', [d.symbol ?? d.name])}
          format={fmt}
          sensitive={hidden}
          emptyHint={t('لا توجد أسعار مسجلة لهذا السهم بعد. أسعار الأسهم المقيدة بتيجي تلقائياً أثناء الجلسة؛ لغيرها سجّل سعرًا من «تحديث السعر يدويًا» أو استورد سجل الأسعار من «بيانات السوق».')}
        />
      </div>
    </Card>
  );
}

/** One day of a stock played back reading by reading (the readings you recorded, to the second). */
function StockDayReplay({ assetId }: { assetId: number }) {
  const q = useIntraday(assetId);
  const hidden = usePrivacy();
  if (q.isPending) return <SkeletonChart variant="line" />;
  if (q.error) return <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل قراءات اليوم')} onRetry={() => void q.refetch()} />;
  const d = q.data;
  return (
    <Card>
      <CardHeader title={t('يوم بالثانية')} subtitle={t('اختر يومًا وشغّله: السعر في كل لحظة من القراءات المسجلة (التلقائية كل 15 دقيقة واللي كتبتها)، بتوقيت القاهرة.')} />
      <div className="p-4 sm:p-5">
        <DayReplay
          sessions={d.sessions}
          openTime="10:00"
          closeTime={d.closeTime}
          subject={t('سعر {0}', [d.symbol ?? d.name])}
          format={fmt}
          sensitive={hidden}
          emptyHint={t('لا توجد قراءات خلال الجلسات لهذا السهم في آخر 3 أشهر. أسعار الأسهم المقيدة بتتسجل تلقائياً كل 15 دقيقة أثناء الجلسة؛ لغيرها استورد أسعارًا بعمود «الوقت» (مثل 11:02:37) من «بيانات السوق ← استيراد سجل الأسعار»، أو سجّل سعرًا بوقته.')}
        />
      </div>
    </Card>
  );
}


/** One day of a stock in the asset's price chart («يوم»): every price you recorded that day at its time. */
export function StockDayChart({ assetId }: { assetId: number }) {
  const q = useIntraday(assetId);
  const hidden = usePrivacy();
  if (q.isPending) return <SkeletonChart variant="line" title={false} card={false} height="h-64" />;
  if (q.error) return <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل أسعار اليوم')} onRetry={() => void q.refetch()} />;
  const d = q.data;
  return (
    <MarketChart
      only="1d"
      sessions={d.sessions}
      daily={[]}
      openTime="10:00"
      closeTime={d.closeTime}
      subject={t('سعر {0}', [d.symbol ?? d.name])}
      format={fmt}
      sensitive={hidden}
      emptyHint={t('لا توجد أسعار مسجلة لهذا السهم في آخر 3 أشهر. أسعار الأسهم المقيدة بتيجي تلقائياً أثناء الجلسة؛ لغيرها سجّل سعرًا بوقته من «تحديث السعر يدويًا».')}
    />
  );
}
