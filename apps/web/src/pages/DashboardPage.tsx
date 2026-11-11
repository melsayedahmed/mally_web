/**
 * Dashboard — the monthly command centre. Every figure comes from the API
 * (calculation engine): the overview, the monthly report (investments, net
 * worth, budget totals — same engine), the payday forecast, the month's
 * association obligations, the ledger and the stock-market widget (its own
 * request: the stock page's totals). This page only lays them out; bar
 * widths and ring arcs are presentation geometry, never financial maths.
 *
 * Desktop (lg and up) keeps its layout; phones and tablets get the mobile
 * layout (features/dashboard/MobileDashboard) built from the same sections
 * and the same data.
 */
import { AlertTriangle, CheckCircle2, Plus, Receipt, TrendingUp, Wallet } from 'lucide-react';
import { Link } from 'react-router';
import { buttonClass } from '../components/ui/Button';
import { Card, CardHeader, SectionTitle } from '../components/ui/Card';
import { EmptyState, ErrorState } from '../components/ui/States';
import { GamificationWidget } from '../features/gamification/GamificationWidget';
import { useDashboardOverview, useLedger } from '../features/dashboard/hooks';
import { MobileDashboard, MobileDashboardSkeleton } from '../features/dashboard/MobileDashboard';
import {
  BudgetCard,
  ComparisonCard,
  CurrencyHeadlines,
  DashboardSkeleton,
  ExpenseCalendar,
  InvestmentsBlock,
  KpiGrid,
  RecentActivity,
  SavingsCard,
  TopExpensesCard,
  UpcomingObligations,
  WalletsCard,
} from '../features/dashboard/sections';
import { CurrencyViewBar, useCurrencyView } from '../features/currency/view';
import { GettingStartedCard } from '../features/getting-started/GettingStarted';
import { MoneyCurrency } from '../lib/currency';
import { DESKTOP_QUERY, useMediaQuery } from '../lib/media';
import { useMonthlyReport } from '../features/reports/hooks';
import { BreakdownBars } from '../features/transactions/charts';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { usePeriod } from '../state/period';
import { t as tl } from '@pfm/shared';

// ---------------------------------------------------------------- page

export function DashboardPage() {
  const { period } = usePeriod();
  // The currency the figures are in: by default the account's own (exactly as before); another, or consolidated.
  const view = useCurrencyView();
  const { data, isPending, isError, error, refetch, isPlaceholderData } = useDashboardOverview(period, view.params);
  const report = useMonthlyReport(period, view.params);
  const ledger = useLedger(period);
  const desktop = useMediaQuery(DESKTOP_QUERY);

  if (isPending) return desktop ? <DashboardSkeleton /> : <MobileDashboardSkeleton />;
  if (isError) {
    return (
      <Card>
        <ErrorState message={error instanceof ApiError ? error.message : tl('حدث خطأ غير متوقع')} onRetry={() => refetch()} />
      </Card>
    );
  }

  if (data.wallets.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={<Wallet />}
          title={tl('مرحباً بك في مالي')}
          description={tl('ابدأ بإضافة محفظتك الأولى. كل الأرصدة والتقارير تُحسب تلقائياً من العمليات التي تسجلها.')}
          action={
            <Link to="/settings/wallets" className={buttonClass('primary')}>
              <Plus className="size-4" />
              {tl('إضافة محفظة')}
            </Link>
          }
        />
      </Card>
    );
  }

  const { savings } = data;
  const deficit = savings.state === 'deficit';
  const money = report.data?.money;
  const budget = report.data?.budget;
  const viewCurrency = data.view?.currency ?? view.currency;

  if (!desktop) {
    return <MobileDashboard data={data} money={money} budget={budget} ledger={ledger} view={view} viewCurrency={viewCurrency} dimmed={isPlaceholderData} />;
  }

  return (
    <MoneyCurrency currency={viewCurrency}>
      <div className={cn('flex flex-col gap-7 transition-opacity', isPlaceholderData && 'opacity-60')}>
        <GettingStartedCard />
        <CurrencyViewBar view={view} />
        {data.byCurrency && data.byCurrency.length > 1 && <CurrencyHeadlines rows={data.byCurrency} />}
        {/* Month status */}
        <div
          role="status"
          className={cn(
            'relative flex flex-wrap items-center justify-between gap-3 overflow-hidden rounded-2xl border px-5 py-4',
            deficit
              ? 'border-rose-200 bg-rose-50/80 dark:border-rose-500/20 dark:bg-rose-500/[0.06]'
              : 'border-brand-200/80 bg-brand-50/70 dark:border-brand-500/20 dark:bg-brand-500/[0.06]',
          )}
        >
          <div className="flex items-center gap-3">
            <span
              className={cn(
                'grid size-10 shrink-0 place-items-center rounded-xl',
                deficit ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400' : 'bg-brand-500/15 text-brand-700 dark:text-brand-400',
              )}
            >
              {deficit ? <AlertTriangle className="size-5" /> : <CheckCircle2 className="size-5" />}
            </span>
            <div>
              <p className="font-bold text-slate-900 dark:text-white">
                {deficit ? tl('عجز في {0}', [data.label]) : savings.state === 'break_even' ? tl('{0}: الدخل يساوي المصروفات', [data.label]) : tl('ادخار في {0}', [data.label])}
              </p>
              <p className="text-[13px] text-slate-600 dark:text-slate-400">{deficit ? tl('المصروفات أكبر من الدخل هذا الشهر.') : tl('الدخل يغطي مصروفات الشهر.')}</p>
            </div>
          </div>
          <div className="flex gap-2">
            <Link to="/income" className={buttonClass('secondary', 'sm')}>
              <TrendingUp className="size-4" />{' '}{tl('الدخل')}
            </Link>
            <Link to="/expenses" className={buttonClass('secondary', 'sm')}>
              <Receipt className="size-4" />{' '}{tl('المصروفات')}
            </Link>
          </div>
        </div>

        <GamificationWidget />

        {/* 1. Financial overview */}
        <section className="flex flex-col gap-3" aria-label={tl('الملخص المالي')}>
          <SectionTitle title={tl('الملخص المالي')} subtitle={tl('{0} · الأرصدة والالتزامات بالقيمة الحالية', [data.label])} />
          <KpiGrid data={data} money={money} />
        </section>

        {/* 2–3. Income vs expenses + savings */}
        <section className="grid gap-4 lg:grid-cols-3" aria-label={tl('الدخل والادخار')}>
          <ComparisonCard data={data} />
          <SavingsCard data={data} />
        </section>

        {/* 4. Spending breakdown */}
        <section className="flex flex-col gap-3" aria-label={tl('توزيع المصروفات')}>
          <SectionTitle title={tl('توزيع المصروفات')} subtitle={tl('الاستثمارات والتحويلات والسلف لا تُحتسب مصروفات')} />
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader title={tl('المصروفات حسب التصنيف')} subtitle={data.label} icon={<Receipt className="size-4" />} />
              <BreakdownBars items={data.expensesByCategory.map((c) => ({ ...c, count: 0 }))} barClass="bg-chart-expense" empty={tl('لا توجد مصروفات في هذا الشهر')} />
            </Card>
            <TopExpensesCard data={data} viewCurrency={viewCurrency} />
          </div>
          <ExpenseCalendar data={data} />
        </section>

        {/* 5–6. Wallets + budget */}
        <section className="grid gap-4 lg:grid-cols-2" aria-label={tl('المحافظ والميزانية')}>
          <WalletsCard data={data} viewCurrency={viewCurrency} />
          <BudgetCard data={data} budget={budget} />
        </section>

        {/* 7. Loans, debts, associations and investments */}
        <section className="flex flex-col gap-3" aria-label={tl('الجمعيات والاستثمارات')}>
          <SectionTitle title={tl('الجمعيات والاستثمارات')} subtitle={tl('أرصدة قائمة حالياً، منفصلة عن مصروفات الشهر')} />
          <InvestmentsBlock data={data} money={money} />
        </section>

        {/* 8–9. Upcoming obligations + recent transactions */}
        <section className="grid gap-4 lg:grid-cols-2" aria-label={tl('الالتزامات والعمليات')}>
          <UpcomingObligations data={data} />
          <RecentActivity entries={ledger.data} loading={ledger.isPending} />
        </section>
      </div>
    </MoneyCurrency>
  );
}
