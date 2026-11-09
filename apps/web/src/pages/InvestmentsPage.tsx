import { INVESTMENT_TX_LABELS, type InvestmentPortfolioSummary, type InvestmentTransaction } from '@pfm/shared';
import { formatMoney } from '../lib/money';
import { BarChart3, CandlestickChart, ChevronLeft, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Button, buttonClass } from '../components/ui/Button';
import { MoneyText } from '../components/ui/Card';
import { EmptyState, ErrorState, LoadingRegion, Skeleton, SkeletonCards, SkeletonTable } from '../components/ui/States';
import { AccountBreakdown } from '../features/investments/account';
import { PortfolioFormModal } from '../features/investments/forms';
import { MarketIndexCharts } from '../features/investments/index-charts';
import { useInvestments } from '../features/investments/hooks';
import { PerformanceStrip, ProfitBreakdown, QuickActions } from '../features/investments/overview';
import { InvestmentSectionNav } from '../features/investments/section-nav';
import { ChangeText, Detail, MarketStatusLine, PercentPill, PortfolioSwitcher, SummaryPanel, formatQty } from '../features/investments/ui';
import { ApiError } from '../lib/api';
import { formatShortDate } from '../lib/format';
import { t as tl } from '@pfm/shared';
import { FirstUseHint } from '../features/hints/FirstUseHint';

const amount = (v: string) => formatMoney(v, { withCurrency: false });

export function RecentList({ items, portfolios }: { items: InvestmentTransaction[]; portfolios?: Map<number, string> }) {
  if (!items.length) return <EmptyState compact icon={<BarChart3 />} title={tl('لا توجد عمليات بعد')} />;
  return (
    <ul className="divide-y divide-slate-100 dark:divide-slate-800">
      {items.map((t) => (
        <li key={t.id} className={`flex items-center gap-3 px-4 py-2.5 text-sm sm:px-5 ${t.reversedAt ? 'opacity-50' : ''}`}>
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold text-slate-800 dark:text-slate-100">
              {INVESTMENT_TX_LABELS[t.type]}
              {t.assetName ? ` · ${t.assetName}` : ''}
              {t.quantity ? tl(' · {0} سهم', [formatQty(t.quantity)]) : ''}
            </p>
            <p className="truncate text-xs text-slate-500">
              <span>{formatShortDate(t.tradeDate)}</span>
              {portfolios ? ` · ${portfolios.get(t.portfolioId) ?? ''}` : ''}
              {t.walletName ? ` · ${t.type === 'deposit' ? tl('من') : tl('إلى')} ${t.walletName}` : ''}
              {t.reversedAt ? tl(' · معكوسة') : ''}
            </p>
          </div>
          <MoneyText value={t.netAmount} className="font-semibold" />
        </li>
      ))}
    </ul>
  );
}

/** Every active portfolio as one row of a table (compact rows on phones) — each with its own figures. */
function PortfoliosTable({ items, onAdd }: { items: InvestmentPortfolioSummary[]; onAdd: () => void }) {
  return (
    <section aria-labelledby="portfolios-heading" className="overflow-hidden rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-4 sm:px-5">
        <div>
          <h2 id="portfolios-heading" className="text-base font-bold text-slate-900 dark:text-white">
            {tl('المحافظ')}{' '}<span className="num text-sm font-medium text-slate-500">({items.length})</span>
          </h2>
          <p className="text-xs text-slate-500">{tl('أرقام كل محفظة على حدة — افتحها لترى كل أسهمها.')}</p>
        </div>
        <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={onAdd}>
          {tl('محفظة جديدة')}
        </Button>
      </div>
      {items.length === 0 ? (
        <EmptyState compact icon={<CandlestickChart />} title={tl('لا توجد محافظ نشطة')} description={tl('كل محافظك مؤرشفة. أعد تفعيل واحدة أو أنشئ محفظة جديدة.')} />
      ) : (
        <>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full border-t border-slate-100 text-sm dark:border-slate-800">
              <caption className="sr-only">{tl('المحافظ النشطة — المبالغ بالجنيه المصري')}</caption>
              <thead className="bg-slate-50/80 text-xs text-slate-500 dark:bg-slate-800/40 dark:text-slate-400">
                <tr>
                  <th scope="col" className="px-3 py-2.5 ps-5 text-start font-medium">
                    {tl('المحفظة')}
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-end font-medium">
                    {tl('الأسهم')}
                  </th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-end font-medium">
                    {tl('التكلفة (ج.م)')}
                  </th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-end font-medium">
                    {tl('القيمة (ج.م)')}
                  </th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-end font-medium">
                    {tl('الربح / الخسارة (ج.م)')}
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-end font-medium">
                    {tl('العائد')}
                  </th>
                  <th scope="col" className="w-10 px-3 py-2.5">
                    <span className="sr-only">{tl('فتح')}</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {items.map((s) => (
                  <tr key={s.portfolio.id} className="group relative transition-colors hover:bg-slate-50/80 dark:hover:bg-slate-800/30">
                    <td className="px-3 py-3 ps-5">
                      <Link to={`/investments/${s.portfolio.id}`} className="font-semibold text-slate-900 after:absolute after:inset-0 hover:underline focus-visible:underline focus-visible:outline-none dark:text-white">
                        {s.portfolio.name}
                      </Link>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                        {s.portfolio.valuationMode === 'manual' && <span>{tl('تقييم يدوي{0}', [s.figures.valuationDate ? ` ${formatShortDate(s.figures.valuationDate)}` : ''])}</span>}
                        {s.figures.unpricedHoldings > 0 && <span className="text-amber-700 dark:text-amber-300">{tl('{0} بدون سعر', [s.figures.unpricedHoldings])}</span>}
                        {s.figures.staleHoldings > 0 && <span className="text-amber-700 dark:text-amber-300">{tl('{0} سعر قديم', [s.figures.staleHoldings])}</span>}
                      </div>
                    </td>
                    <td className="num [direction:rtl] px-3 py-3 text-end">{s.openHoldings}</td>
                    <td className="num [direction:rtl] px-3 py-3 text-end">{amount(s.figures.costBasis)}</td>
                    <td className="num [direction:rtl] px-3 py-3 text-end font-semibold text-slate-900 dark:text-white">{s.figures.value === null ? <span className="text-xs font-normal text-slate-400">{tl('لم تُقيَّم')}</span> : amount(s.figures.value)}</td>
                    <td className="px-3 py-3 text-end font-semibold">
                      <ChangeText value={s.figures.totalReturn} bare className="justify-end" />
                    </td>
                    <td className="px-3 py-3 text-end">
                      <PercentPill percent={s.figures.returnPercent} value={s.figures.totalReturn} />
                    </td>
                    <td className="px-3 py-3 pe-4 text-end">
                      <ChevronLeft className="ms-auto size-4 text-slate-400 transition group-hover:-translate-x-0.5 group-hover:text-slate-700 dark:group-hover:text-slate-200" aria-hidden />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="divide-y divide-slate-100 border-t border-slate-100 md:hidden dark:divide-slate-800 dark:border-slate-800">
            {items.map((s) => (
              <li key={s.portfolio.id}>
                <Link to={`/investments/${s.portfolio.id}`} className="flex items-center gap-3 px-4 py-3 focus-visible:outline-2 focus-visible:outline-brand-500">
                  <div className="min-w-0 flex-1">
                    <p className="flex items-baseline justify-between gap-2">
                      <span className="truncate font-semibold text-slate-900 dark:text-white">{s.portfolio.name}</span>
                      <span className="shrink-0 font-bold text-slate-900 dark:text-white">{s.figures.value === null ? <span className="text-xs font-normal text-slate-400">{tl('لم تُقيَّم')}</span> : <MoneyText value={s.figures.value} />}</span>
                    </p>
                    <p className="mt-0.5 flex items-center justify-between gap-2 text-xs text-slate-500">
                      <span className="truncate">
                        <span className="num">{s.openHoldings}</span>{' '}{tl('سهم · التكلفة')}{' '}<span className="num">{amount(s.figures.costBasis)}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5 text-sm font-semibold">
                        <ChangeText value={s.figures.totalReturn} bare />
                        <PercentPill percent={s.figures.returnPercent} value={s.figures.totalReturn} />
                      </span>
                    </p>
                  </div>
                  <ChevronLeft className="size-4 shrink-0 text-slate-400" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/**
 * /investments — the combined view: one summary across active portfolios
 * (each holding belongs to one portfolio, so nothing is counted twice), the
 * common actions, where the return comes from (realized / unrealized /
 * dividends, with the savings clouds kept apart), performance by period, the
 * portfolios table, and recent activity.
 */
export function InvestmentsPage() {
  const q = useInvestments();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  if (q.isPending) {
    return (
      <LoadingRegion className="flex flex-col gap-5">
        <Skeleton className="h-11" />
        <SkeletonCards count={4} detail />
        <SkeletonTable rows={5} columns={5} />
      </LoadingRegion>
    );
  }
  if (q.isError)
    return (
      <div className="rounded-2xl bg-white ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
        <ErrorState message={q.error instanceof ApiError ? q.error.message : tl('تعذر تحميل الاستثمارات')} onRetry={() => q.refetch()} />
      </div>
    );
  const { portfolios, totals, recent, market } = q.data;
  const live = portfolios.filter((p) => p.portfolio.status === 'active');
  const archived = portfolios.filter((p) => p.portfolio.status === 'archived');
  const names = new Map(portfolios.map((p) => [p.portfolio.id, p.portfolio.name]));

  return (
    <div className="flex flex-col gap-5">
      <InvestmentSectionNav />
      <FirstUseHint id="investments" />
      {portfolios.length > 0 && <PortfolioSwitcher portfolios={portfolios} currentId={null} onAdd={() => setAdding(true)} />}

      {portfolios.length === 0 ? (
        <>
          <div className="rounded-2xl bg-white ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
            <EmptyState
              icon={<CandlestickChart />}
              title={tl('ابدأ بمتابعة استثماراتك في البورصة')}
              description={tl('أنشئ محفظة أو أكثر بالأسماء التي تناسبك (مثلاً: استثمار طويل الأجل، تداول قصير الأجل، أسهم توزيعات). لكل محفظة أسهمها وعملياتها وأرباحها الخاصة، وتبقى افتراضياً مستقلة عن محافظك النقدية.')}
              action={
                <Button icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
                  {tl('إنشاء أول محفظة')}
                </Button>
              }
            />
          </div>
          <MarketIndexCharts />
        </>
      ) : (
        <>
          {live.length > 0 && (
            <SummaryPanel
              eyebrow={tl('الإجمالي المجمّع — {0}', [totals.portfolios === 1 ? tl('محفظة واحدة نشطة') : tl('{0} محافظ نشطة', [totals.portfolios])])}
              value={totals.value}
              valueNote={totals.unvalued > 0 ? tl('{0} بدون تقييم بعد ولم تدخل في القيمة', [totals.unvalued]) : undefined}
              totalReturn={totals.totalReturn}
              returnPercent={totals.returnPercent}
              cost={totals.costBasis}
              costNote={tl('{0} سهم في كل المحافظ', [totals.openHoldings])}
              stats={[{ label: tl('نقدية داخل المحافظ'), value: <MoneyText value={totals.cash} /> }]}
              details={
                <>
                  <Detail label={tl('صافي المستثمر')}>
                    <MoneyText value={totals.netInvested} />
                  </Detail>
                  <Detail label={tl('قيمة الأسهم')}>
                    <MoneyText value={totals.holdingsValue} />
                  </Detail>
                  <span className="ms-auto hidden sm:inline">{tl('مجموع المحافظ أدناه، كل سهم محسوب مرة واحدة')}</span>
                </>
              }
            />
          )}
          {live.length > 0 && <AccountBreakdown account={totals.account} />}
          <QuickActions portfolios={portfolios} />
          {live.length > 0 && <ProfitBreakdown totals={totals} />}
          {live.length > 0 && <PerformanceStrip />}
          <PortfoliosTable items={live} onAdd={() => setAdding(true)} />
          <MarketStatusLine market={market} />
          <MarketIndexCharts />
          <section aria-labelledby="recent-heading" className="rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
            <h2 id="recent-heading" className="px-4 pb-2 pt-4 text-base font-bold text-slate-900 sm:px-5 dark:text-white">
              {tl('أحدث العمليات')}{' '}<span className="text-xs font-normal text-slate-500">{tl('في كل المحافظ')}</span>
            </h2>
            <RecentList items={recent} portfolios={names} />
          </section>
          {archived.length > 0 && (
            <section aria-label={tl('المحافظ المؤرشفة')}>
              <h3 className="mb-2 text-sm font-bold text-slate-600 dark:text-slate-300">
                {tl('المؤرشفة')}{' '}<span className="font-normal text-slate-500">{tl('(خارج الإجمالي)')}</span>
              </h3>
              <ul className="flex flex-wrap gap-2">
                {archived.map((s) => (
                  <li key={s.portfolio.id}>
                    <Link to={`/investments/${s.portfolio.id}`} className={buttonClass('secondary', 'sm')}>
                      {s.portfolio.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      {adding && <PortfolioFormModal onClose={() => setAdding(false)} onSaved={(d) => navigate(`/investments/${d.portfolio.id}`)} />}
    </div>
  );
}
