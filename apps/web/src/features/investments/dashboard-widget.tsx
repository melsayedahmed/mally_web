/**
 * The stock market inside the dashboard's investments section: portfolio
 * summary (the same totals as the stock page — one API calculation), the
 * largest holdings with their latest price, date and source, received
 * dividends and time-weighted performance for a chosen period, indices and
 * headlines when a licensed provider supplies them, and a link to the full
 * page. Loads on its own, so an error here never blocks the dashboard.
 */
import { type InvestmentDashboard, QUOTE_DATA_TYPE_LABELS, RETURN_PERIOD_LABELS } from '@pfm/shared';
import { ChevronLeft, CandlestickChart, Info, Plus, Sparkles } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { buttonClass } from '../../components/ui/Button';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { filterControl } from '../../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { BenchmarkNote } from './analysis';
import { useInvestmentDashboard, useStockRewardsSummary } from './hooks';
import { AchievementIcon } from './rewards';
import { NewsList } from './news';
import { ChangeText, Monogram, PercentPill, formatPrice } from './ui';

const DIV_PERIODS = [
  ['ytd', 'هذه السنة'],
  ['last12m', '12 شهراً'],
  ['all', 'الكل'],
] as const;

function Stat({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="truncate text-xs text-slate-500">{label}</p>
      <div className="mt-0.5 text-base font-bold text-slate-900 sm:text-lg dark:text-white">{children}</div>
      {hint && <div className="mt-0.5 text-[11px] leading-4 text-slate-500">{hint}</div>}
    </div>
  );
}

/** A compact period picker (fits a narrow stat column on any screen). */
function PeriodSelect<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)} className={cn(filterControl, 'mt-1 h-7 w-auto max-w-full py-0 text-[11px]')}>
      {options.map(([k, l]) => (
        <option key={k} value={k}>
          {l}
        </option>
      ))}
    </select>
  );
}

export function StockMarketWidget() {
  const q = useInvestmentDashboard();
  return (
    <Card aria-label="سوق الأسهم">
      <CardHeader
        title="سوق الأسهم"
        subtitle="محافظ الأسهم في البورصة المصرية"
        icon={<CandlestickChart className="size-4" />}
        actions={
          <Link to="/investments" className="inline-flex items-center gap-0.5 text-xs font-semibold text-brand-700 hover:underline dark:text-brand-400">
            صفحة الأسهم <ChevronLeft className="size-3.5" aria-hidden />
          </Link>
        }
      />
      {q.isPending ? (
        <div className="grid gap-3 p-5" aria-busy="true" aria-label="جارٍ تحميل سوق الأسهم">
          <Skeleton className="h-16" />
          <Skeleton className="h-28" />
        </div>
      ) : q.isError ? (
        <ErrorState message={q.error instanceof ApiError ? q.error.message : 'تعذر تحميل بيانات الأسهم'} onRetry={() => q.refetch()} />
      ) : q.data.totals.portfolios === 0 ? (
        <EmptyState
          compact
          icon={<CandlestickChart />}
          title="لا توجد محفظة أسهم بعد"
          description="أنشئ محفظة لمتابعة أسهمك وأرباحها وتوزيعاتها هنا."
          action={
            <Link to="/investments" className={buttonClass('secondary', 'sm')}>
              <Plus className="size-4" /> إنشاء محفظة
            </Link>
          }
        />
      ) : (
        <WidgetBody d={q.data} />
      )}
    </Card>
  );
}

function WidgetBody({ d }: { d: InvestmentDashboard }) {
  const [divPeriod, setDivPeriod] = useState<(typeof DIV_PERIODS)[number][0]>('ytd');
  const [perf, setPerf] = useState<InvestmentDashboard['performance'][number]['period']>('ytd');
  const t = d.totals;
  const p = d.performance.find((x) => x.period === perf);
  const stocksValue = t.holdingsValue;
  return (
    <div className="flex flex-col gap-4 p-4 sm:p-5">
      <div className="grid grid-cols-2 gap-x-4 gap-y-3 md:grid-cols-3 2xl:grid-cols-6">
        <Stat label="القيمة الحالية" hint={<>أسهم <MoneyText value={stocksValue} /> + نقدية <MoneyText value={t.cash} /></>}>
          <MoneyText value={t.value} />
        </Stat>
        <Stat label="رأس المال المستثمر" hint={<>تكلفة الأسهم الحالية <MoneyText value={t.costBasis} /></>}>
          <MoneyText value={t.netInvested} />
        </Stat>
        <Stat label="ربح/خسارة غير محققة" hint="تقديري بآخر سعر مسجل">
          <ChangeText value={t.unrealized} />
        </Stat>
        <Stat label="ربح/خسارة محققة" hint="من عمليات البيع">
          <ChangeText value={t.realized} />
        </Stat>
        <Stat label="توزيعات مستلمة" hint={<PeriodSelect label="فترة التوزيعات" value={divPeriod} options={DIV_PERIODS} onChange={setDivPeriod} />}>
          <MoneyText value={d.dividends[divPeriod]} />
        </Stat>
        <Stat
          label="الأداء (موزون زمنياً)"
          hint={<PeriodSelect label="فترة الأداء" value={perf} options={d.performance.map((x) => [x.period, RETURN_PERIOD_LABELS[x.period]] as const)} onChange={setPerf} />}
        >
          {p?.available ? <PercentPill percent={p.twr} className="text-sm" /> : <span className="text-sm font-medium text-slate-400">غير متاح</span>}
        </Stat>
      </div>
      <p className="-mt-1 text-[11px] leading-4 text-slate-500">
        نفس أرقام صفحة الأسهم ({t.portfolios} محفظة نشطة{t.unvalued ? `، ${t.unvalued} بلا تقييم مستبعدة من القيمة` : ''}). العائد الكلي <ChangeText value={t.totalReturn} bare className="text-[11px]" />
        {t.returnPercent && <> ({t.returnPercent}% من رأس المال المضاف)</>}. هذه القيمة محسوبة مرة واحدة ضمن «الاستثمارات» و«صافي الثروة» أعلاه.
        {d.performanceExcluded > 0 && ` ${d.performanceExcluded} محفظة بتقييم يدوي غير مكتمل خارج حساب الأداء.`}
      </p>

      <div className="grid gap-4 lg:grid-cols-5">
        <section aria-labelledby="dash-holdings" className="lg:col-span-3">
          <h3 id="dash-holdings" className="mb-1 text-sm font-bold text-slate-800 dark:text-slate-100">
            أكبر أسهمي
          </h3>
          {d.holdings.length === 0 ? (
            <p className="py-3 text-xs text-slate-500">لا توجد أسهم مملوكة حالياً.</p>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {d.holdings.map((h) => (
                <li key={`${h.portfolioId}-${h.assetId}`}>
                  <Link to={`/investments/${h.portfolioId}`} className="flex items-center gap-2.5 py-2 hover:bg-slate-50/70 sm:-mx-2 sm:rounded-lg sm:px-2 dark:hover:bg-slate-800/40">
                    <Monogram name={h.name} symbol={h.symbol} className="size-8" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{h.name}</span>
                        {h.symbol && (
                          <span className="num text-[11px] text-slate-500" dir="ltr">
                            {h.symbol}
                          </span>
                        )}
                      </span>
                      <span className="block truncate text-[11px] text-slate-500">
                        {h.price ? (
                          <>
                            <span className="num">{formatPrice(h.price.price)}</span> ج.م · {h.price.source === 'manual' ? 'سعر يدوي' : QUOTE_DATA_TYPE_LABELS[h.price.dataType]} {formatShortDate(h.price.date)}
                            {h.price.stale && <span className="text-amber-700 dark:text-amber-300"> · قديم</span>}
                          </>
                        ) : (
                          <span className="text-amber-700 dark:text-amber-300">لا يوجد سعر — محسوب بالتكلفة</span>
                        )}
                        {h.dayChange && (
                          <>
                            {' · اليوم '}
                            <ChangeText value={h.dayChange.value} bare className="text-[11px]" />
                          </>
                        )}
                      </span>
                    </span>
                    <span className="flex flex-col items-end">
                      <MoneyText value={h.marketValue} className="text-sm font-semibold" />
                      {h.unrealized !== null ? <PercentPill percent={h.unrealizedPercent} value={h.unrealized} className="mt-0.5" /> : <span className="text-[11px] text-slate-400">—</span>}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-1 text-[11px] text-slate-500">
            {d.prices.provider === 0 ? 'الأسعار مسجلة يدوياً وليست أسعار سوق لحظية' : `${d.prices.provider} سهم بأسعار ${d.market.providerName ?? 'المزود'} (إغلاق متأخر، ليس لحظياً)`}
            {d.prices.latestDate && ` · آخر سعر ${formatShortDate(d.prices.latestDate)}`}
            {d.prices.unpriced > 0 && ` · ${d.prices.unpriced} بلا سعر`}
            {d.prices.stale > 0 && ` · ${d.prices.stale} سعر قديم`}. التغير اليومي يظهر فقط مع أسعار جلستين من المزود.
          </p>
        </section>

        <div className="flex flex-col gap-4 lg:col-span-2">
          <section aria-labelledby="dash-market">
            <h3 id="dash-market" className="mb-1 text-sm font-bold text-slate-800 dark:text-slate-100">
              نظرة على السوق
            </h3>
            {d.indices.map((b) =>
              b.state === 'active' && b.last ? (
                <div key={b.id} className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 ring-1 ring-slate-200/70 dark:ring-slate-800">
                  <div>
                    <p className="text-sm font-semibold" dir="ltr">
                      {b.name}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      إغلاق {formatShortDate(b.last.date)} · متأخر{b.retrievedAt ? ` · جُلب ${formatTimestamp(b.retrievedAt)}` : ''}
                    </p>
                  </div>
                  <div className="text-end">
                    <p className="num font-bold">{formatPrice(b.last.close)}</p>
                    {b.change !== null && <PercentPill percent={b.changePercent} value={b.change} />}
                  </div>
                </div>
              ) : (
                <BenchmarkNote key={b.id} b={b} />
              ),
            )}
            {d.market.state === 'active' && d.market.lastRun && (
              <p className="mt-1 text-[11px] text-slate-500">
                آخر تحديث للأسعار {formatTimestamp(d.market.lastRun.finishedAt)} ({d.market.lastRun.status === 'ok' ? 'ناجح' : d.market.lastRun.status === 'partial' ? 'جزئي' : 'فشل — المعروض آخر سعر صالح'}). حالة جلسة التداول غير متاحة من المزود.
              </p>
            )}
          </section>
          <section aria-labelledby="dash-news">
            <h3 id="dash-news" className="mb-1 text-sm font-bold text-slate-800 dark:text-slate-100">
              آخر الأخبار
            </h3>
            <NewsList view={d.news} compact />
          </section>
        </div>
      </div>
      <RewardsStrip />
      <p className="flex items-center gap-1 text-[11px] text-slate-500">
        <Info className="size-3" aria-hidden /> للتحليلات الكاملة (التوزيعات، المخاطر، المحاكاة، إعادة التوازن، سجل القرارات):{' '}
        <Link to="/investments" className="font-semibold text-brand-700 hover:underline dark:text-brand-400">
          صفحة الأسهم
        </Link>
      </p>
    </div>
  );
}

/** Stock-market points in one line: total, challenges under way, the latest achievement, and a link to the tasks. Hidden until it loads (never blocks the widget). */
function RewardsStrip() {
  const q = useStockRewardsSummary();
  if (!q.data) return null;
  const { summary: s, recentAchievements } = q.data;
  const last = recentAchievements[0];
  return (
    <section aria-label="نقاط من البورصة" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-amber-50/60 px-3 py-2.5 text-xs ring-1 ring-amber-200/60 dark:bg-amber-500/5 dark:ring-amber-500/20">
      <span className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
        <Sparkles className="size-4 text-amber-500" aria-hidden />
        <span className="num">{s.totalPoints}</span> نقطة من البورصة
        <span className="font-normal text-slate-500">
          (من <span className="num">{s.globalPoints}</span>)
        </span>
      </span>
      <span className="text-slate-600 dark:text-slate-300">
        المهام <span className="num font-semibold">{s.tasksCompleted}/{s.tasksAvailable}</span> · تحديات جارية <span className="num font-semibold">{s.activeChallenges}</span>
      </span>
      {last && (
        <span className="flex min-w-0 items-center gap-1 text-slate-600 dark:text-slate-300">
          <AchievementIcon icon={last.icon} className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span className="truncate">آخر إنجاز: {last.title}</span>
        </span>
      )}
      <Link to="/investments/rewards" className="ms-auto inline-flex items-center gap-0.5 font-semibold text-brand-700 hover:underline dark:text-brand-400">
        المهام والنقاط <ChevronLeft className="size-3.5" aria-hidden />
      </Link>
    </section>
  );
}
