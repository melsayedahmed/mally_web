/**
 * A stock's recorded prices beside their adjusted versions (EGX upgrade, phase 1): as traded, restated for the splits
 * and bonus shares you recorded, and also for the cash dividends (total return). The recorded prices never change;
 * the adjustment is computed from the corporate actions and dividends, so nobody multiplies prices by ×1.5 by hand.
 * Jumps bigger than the exchange's daily limit are flagged as likely unrecorded actions, with the ratio they imply.
 */
import { formatCount, t } from '@pfm/shared';
import { AlertTriangle, Info } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Card, CardHeader } from '../../components/ui/Card';
import { segment, segmented } from '../../components/ui/Filters';
import { ErrorState, SkeletonChart } from '../../components/ui/States';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatDate } from '../../lib/format';
import { CHART_COLORS, type ChartMarker, MultiLineChart } from './charts';
import { useAdjustedPrices } from './market-data-hooks';

type Mode = 'split' | 'total';
const ACTION_LABEL = { split: t('تجزئة'), bonus: t('أسهم مجانية'), spinoff: t('فصل نشاط') } as const;

export function AdjustedPricesPanel({ assetId }: { assetId: number }) {
  const q = useAdjustedPrices(assetId);
  const [mode, setMode] = useState<Mode>('split');
  if (q.isPending) return <SkeletonChart variant="line" />;
  if (q.error) return <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر التحميل')} onRetry={() => void q.refetch()} />;
  const d = q.data;
  if (d.points.length < 2) return null;
  const dates = d.points.map((p) => p.date);
  const markers: ChartMarker[] = [
    ...d.actions.map((a) => ({ date: a.date, label: `${ACTION_LABEL[a.kind]}${a.factor ? ` (×${a.factor})` : ''}`, color: '#9333ea', shape: 'line' as const })),
    ...d.dividends.map((v) => ({ date: v.exDate, label: t('توزيع نقدي {0} للسهم', [v.perShare]), color: '#d97706', shape: 'dot' as const })),
    ...d.suspected.map((s) => ({ date: s.date, label: t('قفزة غير مسجلة كإجراء'), color: '#dc2626', shape: 'dot' as const })),
  ];
  const adjustedChanged = d.points.some((p) => (mode === 'split' ? p.split !== p.raw : p.totalReturn !== p.raw));
  return (
    <Card>
      <CardHeader
        title={t('السعر الحقيقي والمعدّل')}
        subtitle={t('الأسعار المسجلة لا تتغير أبداً؛ النسخة المعدّلة تُحسب من الإجراءات المؤسسية والتوزيعات التي سجلتها، وهي التي تعتمد عليها المؤشرات الفنية والمقارنات.')}
      />
      <div className="flex flex-col gap-4 p-4 sm:p-5">
        <div role="tablist" aria-label={t('نوع التعديل')} className={cn(segmented, 'w-max')}>
          {(
            [
              ['split', t('معدّل للمنح والتجزئة')],
              ['total', t('عائد كلي (مع التوزيعات)')],
            ] as const
          ).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={mode === k} className={cn(segment(mode === k), 'px-3 py-1.5 text-sm')} onClick={() => setMode(k)}>
              {l}
            </button>
          ))}
        </div>
        <MultiLineChart
          dates={dates}
          label={t('السعر الحقيقي والمعدّل')}
          series={[
            { key: 'raw', label: t('كما تداول (مسجل)'), color: CHART_COLORS[5], values: d.points.map((p) => Number(p.raw)), dashed: true, width: 1.5 },
            {
              key: 'adj',
              label: mode === 'split' ? t('معدّل للمنح والتجزئة') : t('عائد كلي'),
              color: CHART_COLORS[0],
              values: d.points.map((p) => Number(mode === 'split' ? p.split : p.totalReturn)),
            },
          ]}
          markers={markers}
        />
        {!adjustedChanged && (
          <p className="flex items-start gap-1.5 text-xs text-slate-500">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            {mode === 'split' ? t('لا توجد منح أو تجزئة مسجلة لهذا السهم: السعر المعدّل هو نفسه المسجل.') : t('لا توجد توزيعات ولا منح مسجلة: سلسلة العائد الكلي هي نفسها المسجلة.')}
          </p>
        )}

        {d.suspected.length > 0 && (
          <div role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-100 dark:ring-amber-900">
            <p className="mb-1 flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="size-4 shrink-0" aria-hidden />
              {t('قفزات أكبر من الحد اليومي للبورصة ({0}) غير مسجلة كإجراء', [formatCount(d.suspected.length)])}
            </p>
            <ul className="list-inside list-disc space-y-1">
              {d.suspected.map((s) => (
                <li key={s.date}>
                  {t('من {0} في {1} إلى {2} في {3}', [s.previousPrice, formatDate(s.previousDate), s.price, formatDate(s.date)])} —{' '}
                  {s.reading.kind === 'bonus'
                    ? t('تبدو أسهم مجانية: {0} سهم لكل {1} (الكمية ×{2})', [s.reading.newShares, s.reading.perShares, s.reading.multiplier])
                    : s.reading.kind === 'reverse_split'
                      ? t('تبدو تجميعاً للأسهم (السعر ×{0})', [s.reading.multiplier])
                      : t('سبب غير معروف — راجع السعر')}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs">
              {t('سجّلها كإجراء مؤسسي بدل تعديل الأسعار يدوياً، أو صحّح السعر إن كان خطأ إدخال.')}{' '}
              <Link to="/investments/actions" className="font-semibold underline underline-offset-2">
                {t('الإجراءات المؤسسية')}
              </Link>
            </p>
          </div>
        )}

        {(d.actions.length > 0 || d.dividends.length > 0) && (
          <ul className="grid gap-1 text-xs text-slate-600 dark:text-slate-300 sm:grid-cols-2">
            {d.actions.map((a) => (
              <li key={`a-${a.date}`}>
                <span className="font-semibold">{formatDate(a.date)}</span> — {ACTION_LABEL[a.kind]}
                {a.factor && (
                  <>
                    {' '}
                    · {t('معامل السعر')} <span dir="ltr">×{a.factor}</span>
                  </>
                )}
              </li>
            ))}
            {d.dividends.map((v) => (
              <li key={`d-${v.exDate}-${v.perShare}`}>
                <span className="font-semibold">{formatDate(v.exDate)}</span> — {t('توزيع نقدي {0} للسهم', [v.perShare])}
                {v.approximate && <span className="text-amber-700 dark:text-amber-400"> · {t('بتاريخ الصرف (تاريخ الاستحقاق غير مسجل)')}</span>}
              </li>
            ))}
          </ul>
        )}
        {d.notes.some((x) => x.kind === 'dividend_without_prior_price') && (
          <p className="text-xs text-slate-500">{t('بعض التوزيعات لم تدخل العائد الكلي لعدم وجود سعر مسجل قبل تاريخ استحقاقها.')}</p>
        )}
      </div>
    </Card>
  );
}
