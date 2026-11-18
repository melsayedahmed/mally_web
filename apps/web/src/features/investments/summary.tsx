/**
 * The performance summary above the holdings table. Every figure is the
 * server's (exact decimals); the panel shows how they fit together:
 *   total return = realized + unrealized + net dividends − stand-alone fees/taxes
 *   return % = total return ÷ capital added (simple, not annualised)
 * Today's change appears only from a licensed provider's session quotes; an
 * unpriced holding is "no price", never zero.
 */
import { type DayChangeReason, type InvestmentPortfolioDetail, Money, type PerformancePoint, toPercentString } from '@pfm/shared';
import { Info } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { MoneyText } from '../../components/ui/Card';
import { PrivacyBlur } from '../../components/ui/PrivateChart';
import { formatDate, formatShortDate } from '../../lib/format';
import { formatMoney } from '../../lib/money';
import { usePrivacy } from '../../lib/privacy';
import { ChangeText, PercentPill, useWidth } from './ui';
import { t } from '@pfm/shared';

const DAY_REASONS: Record<DayChangeReason, string> = {
  manual_prices: t('يتطلب أسعار سوق من مزود مرخص؛ الأسعار الحالية يدوية'),
  stale: t('آخر أسعار المزود قديمة'),
  different_sessions: t('أسعار الأسهم من جلسات مختلفة'),
  missing_previous: t('لا يوجد سعر للجلسة السابقة بعد'),
  no_holdings: t('لا توجد أسهم مملوكة'),
};

function Figure({ label, children, note, info }: { label: string; children: ReactNode; note?: ReactNode; info?: string }) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1 text-xs text-slate-500">
        {label}
        {info && (
          <span title={info} className="text-slate-400">
            <Info className="size-3" aria-label={info} />
          </span>
        )}
      </dt>
      <dd className="mt-0.5 text-base font-bold text-slate-900 dark:text-white">{children}</dd>
      {note && <dd className="text-[11px] leading-4 text-slate-500">{note}</dd>}
    </div>
  );
}

/** Portfolio value over time on recorded dates only: a compact line with a hover / tap readout. */
/** In privacy mode the curve (it shows the value) is drawn blurred and inert. */
function Sparkline({ points }: { points: PerformancePoint[] }) {
  const hidden = usePrivacy();
  return (
    <PrivacyBlur active={hidden}>
      <SparklinePlot points={points} />
    </PrivacyBlur>
  );
}

function SparklinePlot({ points }: { points: PerformancePoint[] }) {
  const pts = points.filter((p) => p.value !== null);
  const [ref, width] = useWidth(160);
  const [active, setActive] = useState<number | null>(null);
  const height = 56;
  const values = pts.map((p) => Number(p.value));
  const min = Math.min(...values);
  const max = Math.max(...values);
  const x = (i: number) => 4 + (width - 8) * (1 - i / Math.max(1, pts.length - 1));
  const y = (v: number) => 6 + (height - 12) * (1 - (v - min) / (max - min || 1));
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  const change = Money.of(last.value!).minus(first.value!);
  const a = active !== null ? pts[active] : null;
  return (
    <div className="w-full min-w-0 lg:w-72">
      <p className="mb-1 flex items-center justify-between gap-2 text-xs text-slate-500">
        <span>{t('القيمة عبر الوقت')}</span>
        <span>
          {formatShortDate(first.date)} – {formatShortDate(last.date)}
        </span>
      </p>
      <div ref={ref} className="relative" onMouseLeave={() => setActive(null)}>
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={t('قيمة المحفظة من {0} إلى {1}: تغيرت {2}', [formatShortDate(first.date), formatShortDate(last.date), formatMoney(change)])}
          className="block overflow-visible"
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            const px = e.clientX - box.left;
            let best = 0;
            pts.forEach((_, i) => {
              if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
            });
            setActive(best);
          }}
        >
          <polyline points={pts.map((p, i) => `${x(i)},${y(Number(p.value))}`).join(' ')} fill="none" stroke="var(--color-chart-income)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          <circle cx={x(pts.length - 1)} cy={y(Number(last.value))} r="3.5" fill="var(--color-chart-income)" />
          {a && (
            <>
              <line x1={x(active!)} x2={x(active!)} y1="0" y2={height} className="stroke-slate-300 dark:stroke-slate-600" />
              <circle cx={x(active!)} cy={y(Number(a.value))} r="4" fill="var(--color-chart-income)" className="stroke-white dark:stroke-slate-900" strokeWidth="2" />
            </>
          )}
        </svg>
        {a && (
          <div role="tooltip" className="pointer-events-none absolute -top-9 z-10 w-max -translate-x-1/2 rounded-md bg-slate-900 px-2 py-1 text-[11px] text-white dark:bg-slate-700" style={{ left: x(active!) }}>
            {formatDate(a.date)} · <MoneyText value={a.value!} />
          </div>
        )}
      </div>
    </div>
  );
}

export function PerformanceSummary({ detail }: { detail: InvestmentPortfolioDetail }) {
  const f = detail.figures;
  const byHoldings = detail.portfolio.valuationMode === 'holdings';
  const open = detail.holdings.filter((h) => h.open);
  const pricedCost = Money.of(f.costBasis).minus(f.unpricedCost);
  const unrealizedPct = f.unrealized !== null ? toPercentString(Money.of(f.unrealized).ratioTo(pricedCost)) : null;
  const dc = detail.dayChange;
  const curve = detail.performance.filter((p) => p.value !== null);
  const fees = Money.of(f.feesPaid).plus(f.taxesPaid);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <p className="text-xs font-medium text-slate-500">{t('القيمة الإجمالية للمحفظة (الأسهم + النقدية')}{Money.of(f.subscriptionFunds).isPositive() ? t(' + أموال اكتتاب محجوزة') : ''})</p>
          <p className="mt-1 text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
            {f.value === null ? <span className="text-2xl font-bold text-slate-400">{t('لم تُقيَّم بعد')}</span> : <MoneyText value={f.value} />}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm font-semibold">
            <ChangeText value={f.totalReturn} />
            <PercentPill percent={f.returnPercent} value={f.totalReturn} />
            <span className="text-xs font-normal text-slate-500">{f.valueSource === 'manual_valuation' && f.valuationDate ? t('تقييم يدوي {0}', [formatShortDate(f.valuationDate)]) : t('العائد الكلي منذ البداية')}</span>
          </div>
        </div>
        {curve.length >= 2 ? <Sparkline points={detail.performance} /> : <p className="text-xs text-slate-500 lg:max-w-56">{t('يظهر أداء المحفظة عبر الوقت بعد تسجيل عمليات أو أسعار في تاريخين مختلفين.')}</p>}
      </div>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 lg:grid-cols-6">
        <Figure
          label={t('القيمة السوقية للأسهم')}
          note={
            Money.of(f.unpricedCost).isPositive() ? (
              <span className="text-amber-700 dark:text-amber-300">
                {t('{0} سهم بدون سعر (تكلفته', [f.unpricedHoldings])}{' '}<MoneyText value={f.unpricedCost} />{t(') غير محسوب هنا')}
              </span>
            ) : (
              t('{0} سهم مملوك', [open.length])
            )
          }
        >
          <MoneyText value={f.pricedHoldingsValue} />
        </Figure>
        <Figure label={t('تكلفة الأسهم المتبقية')} info={t('متوسط التكلفة المرجّح × الأسهم المتبقية، شاملاً عمولات ورسوم الشراء')} note={t('شاملة رسوم الشراء')}>
          <MoneyText value={f.costBasis} />
        </Figure>
        <Figure label={t('ربح / خسارة غير محققة')} info={t('القيمة السوقية − تكلفة الأسهم المتبقية المسعّرة')} note={byHoldings ? (unrealizedPct !== null ? <PercentPill percent={unrealizedPct} value={f.unrealized} /> : null) : t('غير متاح في التقييم اليدوي')}>
          <ChangeText value={f.unrealized} />
        </Figure>
        <Figure label={t('ربح / خسارة محققة')} info={t('من عمليات البيع: صافي حصيلة البيع − تكلفة الأسهم المباعة')} note={t('من {0} عملية بيع', [detail.sales.length])}>
          <ChangeText value={f.realized} />
        </Figure>
        <Figure label={t('العائد الكلي')} info={t('(القيمة − صافي المستثمر) ÷ رأس المال المضاف — عائد بسيط غير سنوي')} note={t('على رأس المال المضاف')}>
          <PercentPill percent={f.returnPercent} value={f.totalReturn} className="text-sm" />
        </Figure>
        <Figure label={t('ربح / خسارة اليوم')} note={dc.available ? t('جلسة {0} مقابل {1}', [formatShortDate(dc.date!), formatShortDate(dc.previousDate!)]) : DAY_REASONS[dc.reason ?? 'manual_prices']}>
          {dc.available ? (
            <span className="flex flex-wrap items-center gap-1.5">
              <ChangeText value={dc.value} />
              <PercentPill percent={dc.percent} value={dc.value} />
            </span>
          ) : (
            <span className="text-sm font-semibold text-slate-400">{t('غير متاح')}</span>
          )}
        </Figure>
      </dl>

      <div className="flex flex-col gap-2 border-t border-slate-100 pt-3 text-xs text-slate-500 dark:border-slate-800">
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <span>
            {t('النقدية')}{' '}<b className="text-slate-700 dark:text-slate-200"><MoneyText value={f.cash} /></b>
          </span>
          {Money.of(f.subscriptionFunds).isPositive() && (
            <span>
              {t('محجوز لاكتتابات')}{' '}<b className="text-slate-700 dark:text-slate-200"><MoneyText value={f.subscriptionFunds} /></b>{' '}
              <Link to="/investments/subscriptions?tab=applications" className="text-brand-700 hover:underline dark:text-brand-300">
                {t('(ليس نقداً متاحاً)')}
              </Link>
            </span>
          )}
          <span>
            {t('صافي المستثمر')}{' '}<b className="text-slate-700 dark:text-slate-200"><MoneyText value={f.netInvested} /></b>
          </span>
          <span>
            {t('توزيعات (صافي)')}{' '}<b className="text-slate-700 dark:text-slate-200"><MoneyText value={f.dividends} /></b>
          </span>
          {fees.isPositive() && (
            <span>
              {t('رسوم وضرائب مدفوعة')}{' '}<b className="text-slate-700 dark:text-slate-200"><MoneyText value={fees} /></b>
            </span>
          )}
        </div>
        <details className="group">
          <summary className="w-fit cursor-pointer select-none font-medium text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white">{t('كيف تُحسب هذه الأرقام؟')}</summary>
          <div className="mt-2 flex flex-col gap-1.5 rounded-xl bg-slate-50 p-3 leading-5 dark:bg-slate-800/50">
            {byHoldings && f.unrealized !== null && f.totalReturn !== null && (
              <p className="flex flex-wrap items-center gap-x-1.5">
                {t('الربح الكلي')}{' '}<ChangeText value={f.totalReturn} />{' '}{t('= محقق')}{' '}<ChangeText value={f.realized} />{' '}{t('+ غير محقق')}{' '}<ChangeText value={f.unrealized} />{' '}{t('+ توزيعات')}{' '}<MoneyText value={f.dividends} />{' '}{t('− رسوم وضرائب مستقلة{0}', [' '])}
                <MoneyText value={f.standaloneCosts} />
              </p>
            )}
            <p>{t('العائد الكلي % = الربح الكلي ÷ رأس المال المضاف ({0}', [' '])}<MoneyText value={f.contributions} />{t('). عائد بسيط، ليس سنوياً ولا مرجّحاً زمنياً.')}</p>
            <p>{t('المبالغ التي تضيفها للمحفظة رأس مال وليست ربحاً، ورسوم الشراء جزء من التكلفة، ورسوم البيع تُخصم من حصيلته — فلا يُحتسب شيء مرتين.')}</p>
            {Money.of(f.unpricedCost).isPositive() && <p>{t('السهم بدون سعر يُحسب في القيمة الإجمالية بتكلفته ولا يدخل في الربح غير المحقق حتى تسجل سعره.')}</p>}
          </div>
        </details>
      </div>
    </div>
  );
}

