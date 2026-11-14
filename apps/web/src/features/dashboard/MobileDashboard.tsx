/**
 * The dashboard on phones and tablets (under lg). The same data and the same
 * sections as the desktop layout, ordered for a small screen:
 *
 *   month summary (wallet total, the month's net, income, expenses, savings rate)
 *   → financial journey → coming up → budget alerts → recent transactions
 *   → «مزيد من التفاصيل»: every other desktop section, folded (KPIs, income vs
 *     expenses and savings, spending breakdown, daily spending, wallets,
 *     associations and investments, the journey card, currencies).
 *
 * Nothing is calculated here: figures come from the overview / monthly report;
 * bar widths are presentation geometry (exact ratios), never financial maths.
 */
import { type DashboardOverview, Money, formatPercent, t } from '@pfm/shared';
import {
  ArrowDownLeft,
  ArrowUpRight,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  Coins,
  LayoutGrid,
  type LucideIcon,
  Receipt,
  Scale,
  Trophy,
  Wallet,
  Banknote,
} from 'lucide-react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { Link } from 'react-router';
import { MoneyText } from '../../components/ui/Card';
import { PrivacyBlur } from '../../components/ui/PrivateChart';
import { Skeleton } from '../../components/ui/States';
import { MoneyCurrency } from '../../lib/currency';
import { cn } from '../../lib/cn';
import { usePrivacy } from '../../lib/privacy';
import { readSession, writeSession } from '../../lib/storage';
import { type CurrencyViewState, CurrencyViewBar } from '../currency/view';
import { GamificationWidget } from '../gamification/GamificationWidget';
import { useGamification } from '../gamification/hooks';
import { Progress, StreakPill, n } from '../gamification/ui';
import { GettingStartedCard } from '../getting-started/GettingStarted';
import { BreakdownBars, pct } from '../transactions/charts';
import type { LedgerEntry } from './hooks';
import {
  BudgetCard,
  ComparisonCard,
  CurrencyHeadlines,
  ExpenseCalendar,
  InvestmentsBlock,
  KpiGrid,
  RecentActivity,
  SavingsCard,
  TopExpensesCard,
  Trend,
  UpcomingObligations,
  WalletsCard,
} from './sections';
import type { MonthlyReport } from '@pfm/shared';

type Props = {
  data: DashboardOverview;
  money: MonthlyReport['money'] | undefined;
  budget: MonthlyReport['budget'] | undefined;
  ledger: { data: LedgerEntry[] | undefined; isPending: boolean };
  view: CurrencyViewState;
  viewCurrency: string;
  dimmed: boolean;
};

export function MobileDashboard({ data, money, budget, ledger, view, viewCurrency, dimmed }: Props) {
  return (
    <MoneyCurrency currency={viewCurrency}>
      <div className={cn('flex flex-col gap-6 transition-opacity', dimmed && 'opacity-60')}>
        <GettingStartedCard />
        <div className="flex flex-col gap-6 md:grid md:grid-cols-2 md:items-start md:gap-5">
          <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-2.5">
              <MonthSummary data={data} view={view} viewCurrency={viewCurrency} />
              <JourneyRow />
            </div>
            <MobileSection title={t('أحدث العمليات')} actions={<SectionLink to="/current-month">{t('الكل')}</SectionLink>}>
              <RecentActivity entries={ledger.data} loading={ledger.isPending} headless />
            </MobileSection>
          </div>
          <div className="flex flex-col gap-6">
            <MobileSection
              title={t('القادم')}
              actions={
                <>
                  <SectionLink to="/payday">{t('يوم القبض')}</SectionLink>
                  <SectionLink to="/calendar">{t('التقويم المالي')}</SectionLink>
                </>
              }
            >
              <UpcomingObligations data={data} headless />
            </MobileSection>
            <MobileSection title={t('تنبيهات الميزانية')} actions={<SectionLink to="/budget">{t('الميزانية')}</SectionLink>}>
              <BudgetCard data={data} budget={budget} headless />
            </MobileSection>
          </div>
        </div>
        <MobileSection title={t('مزيد من التفاصيل')}>
          <Details data={data} money={money} view={view} viewCurrency={viewCurrency} />
        </MobileSection>
      </div>
    </MoneyCurrency>
  );
}

export function MobileDashboardSkeleton() {
  return (
    <div className="flex flex-col gap-3.5" aria-busy aria-label={t('جارٍ تحميل لوحة التحكم')}>
      <Skeleton className="h-[248px] w-full rounded-[20px]" />
      <Skeleton className="mt-2.5 h-[18px] w-2/5" />
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="flex items-center gap-3 rounded-[14px] border border-slate-200/80 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
          <Skeleton className="size-10 shrink-0 rounded-xl" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-3 w-3/5" />
            <Skeleton className="h-2.5 w-1/3" />
          </div>
          <Skeleton className="h-3.5 w-16" />
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- pieces

function MobileSection({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5" aria-label={title}>
      <div className="flex min-h-9 items-center justify-between gap-2">
        <h2 className="text-base font-extrabold text-slate-900 dark:text-white">{title}</h2>
        {actions && <div className="flex items-center gap-1">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

function SectionLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="inline-flex h-9 items-center gap-0.5 rounded-lg px-1 text-[13px] font-bold text-brand-700 hover:text-brand-800 dark:text-brand-400 dark:hover:text-brand-300">
      {children}
      <ChevronLeft className="size-4" aria-hidden />
    </Link>
  );
}

/** The month at a glance: the wallets' total, the month's net and status, income and expenses, the savings rate. */
function MonthSummary({ data, view, viewCurrency }: { data: DashboardOverview; view: CurrencyViewState; viewCurrency: string }) {
  const hidden = usePrivacy();
  const { kpis, savings } = data;
  const cmp = Object.fromEntries(data.comparison.map((c) => [c.key, c]));
  const deficit = savings.state === 'deficit';
  const income = Money.of(kpis.monthlyIncome);
  const expenses = Money.of(kpis.monthlyExpenses);
  // Expenses as a share of income (bar width only); over 100% fills the bar in the deficit colour.
  const share = Number(pct(kpis.monthlyExpenses, income));
  const status = deficit
    ? { label: t('عجز في {0}', [data.label]), tone: 'bg-rose-500/10 text-rose-700 dark:bg-rose-400/[0.13] dark:text-rose-400' }
    : savings.state === 'break_even'
      ? { label: t('{0}: الدخل يساوي المصروفات', [data.label]), tone: 'bg-slate-100 text-slate-600 dark:bg-slate-850 dark:text-slate-300' }
      : { label: t('ادخار في {0}', [data.label]), tone: 'bg-emerald-600/10 text-emerald-700 dark:bg-emerald-400/[0.13] dark:text-emerald-400' };
  const tile =
    'flex min-w-0 flex-col items-start gap-1.5 rounded-[14px] border border-slate-200/80 bg-slate-50 p-3 text-start transition-colors hover:border-slate-300 dark:border-slate-800 dark:bg-white/[0.035] dark:hover:border-slate-700';
  return (
    <section
      role="status"
      aria-label={t('ملخص الشهر')}
      className="flex flex-col gap-3.5 rounded-[20px] border border-brand-100 bg-white p-[18px] shadow-card dark:border-[#1d3a32] dark:bg-[#0f1916]"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-semibold text-slate-500 dark:text-slate-400">{t('إجمالي أرصدة المحافظ')}</span>
        <span className="rounded-full bg-brand-500/12 px-2.5 py-0.5 text-xs font-bold text-brand-700 dark:bg-brand-400/14 dark:text-brand-400">
          {view.consolidated ? `${t('موحّد')} · ${viewCurrency}` : viewCurrency}
        </span>
      </div>
      <MoneyText value={kpis.totalWalletBalance} className="-mt-1.5 flex-wrap text-[28px] font-extrabold leading-tight tracking-tight text-slate-900 min-[360px]:text-[32px] min-[430px]:text-[36px] dark:text-white" />
      {Money.of(kpis.creditCardDebt).isPositive() && (
        <Link to="/credit-cards" className="-mt-2 inline-flex items-center gap-1.5 self-start text-[13px] font-semibold text-orange-700 dark:text-orange-400">
          {t('مديونية البطاقات')}{' '}<MoneyText value={kpis.creditCardDebt} className="font-extrabold" />
          <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400">· {t('غير محسوبة في الأرصدة')}</span>
        </Link>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className={cn('inline-flex h-[30px] items-center gap-1.5 rounded-full px-3 text-[13px] font-bold', status.tone)}>
          <span aria-hidden className="size-[7px] rounded-full bg-current" />
          {status.label}
        </span>
        <MoneyText value={kpis.net} signed colored className="text-[15px] font-extrabold" />
      </div>
      <p className="-mt-1.5 text-[11px] leading-5 text-slate-500 dark:text-slate-400">{t('صافي الشهر = الدخل − المصروفات · لا يشمل التحويلات والسلف والديون')}</p>
      <div className="grid grid-cols-2 gap-2.5">
        <Link to="/income" className={tile}>
          <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
            <span className="grid size-6 shrink-0 place-items-center rounded-lg bg-emerald-600/10 text-emerald-700 dark:bg-emerald-400/[0.13] dark:text-emerald-400" aria-hidden>
              <ArrowDownLeft className="size-3.5" />
            </span>
            {t('دخل الشهر')}
          </span>
          <MoneyText value={kpis.monthlyIncome} className="max-w-full text-[15px] font-extrabold text-emerald-700 min-[360px]:text-[17px] dark:text-emerald-400" />
          <Trend item={cmp.income} compact />
        </Link>
        <Link to="/expenses" className={tile}>
          <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
            <span className="grid size-6 shrink-0 place-items-center rounded-lg bg-rose-500/10 text-rose-700 dark:bg-rose-400/[0.13] dark:text-rose-400" aria-hidden>
              <ArrowUpRight className="size-3.5" />
            </span>
            {t('مصروفات الشهر')}
          </span>
          <MoneyText value={kpis.monthlyExpenses} className="max-w-full text-[15px] font-extrabold text-rose-700 min-[360px]:text-[17px] dark:text-rose-400" />
          <Trend item={cmp.expenses} compact />
        </Link>
      </div>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
          <span>{income.isZero() ? t('لا يوجد دخل مسجل هذا الشهر.') : t('المصروفات من الدخل')}</span>
          <span>
            {t('نسبة الادخار')} <span className="num font-extrabold text-slate-900 dark:text-white">{formatPercent(savings.ratePercent, { keepDecimals: true })}</span>
          </span>
        </div>
        <PrivacyBlur active={hidden}>
          <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-850" aria-hidden>
            <div
              className={cn('h-full rounded-full', expenses.gt(income) ? 'bg-rose-500' : share >= 80 ? 'bg-amber-500' : 'bg-brand-600 dark:bg-brand-400')}
              style={{ width: `${income.isZero() ? 0 : Math.min(100, share)}%` }}
            />
          </div>
        </PrivacyBlur>
      </div>
    </section>
  );
}

/** «رحلتي المالية» in one row: level, progress to the next one and the streak (the full card is in the details). */
function JourneyRow() {
  const q = useGamification();
  if (q.isPending) return <Skeleton className="h-14 w-full rounded-[14px]" />;
  if (q.isError) return null;
  const { level, streak } = q.data;
  return (
    <Link
      to="/progress"
      className="flex min-h-14 items-center gap-3 rounded-[14px] border border-slate-200/80 bg-white px-3 py-2.5 shadow-card transition-colors hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700"
    >
      <span className="grid size-[34px] shrink-0 place-items-center rounded-[10px] bg-brand-500/12 text-brand-700 dark:bg-brand-400/14 dark:text-brand-400" aria-hidden>
        <Trophy className="size-[18px]" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        {/* The level's name gets the whole first line; the points sit beside the bar. */}
        <span className="truncate text-[13px] font-extrabold text-slate-900 dark:text-white">
          {t('المستوى {0}', [level.level])} · {level.title}
        </span>
        <span className="flex items-center gap-2 text-xs">
          <Progress value={level.progressPercent} className="h-1.5 min-w-0 flex-1" label={t('التقدم نحو المستوى التالي')} />
          <span className="shrink-0 font-semibold tabular-nums text-slate-500 dark:text-slate-400">
            {level.nextLevelXp === null ? t('{0} نقطة — أعلى مستوى', [n(level.totalXp)]) : t('{0} نقطة', [`${n(level.totalXp)} / ${n(level.nextLevelXp)}`])}
          </span>
        </span>
      </span>
      <span className="hidden shrink-0 min-[360px]:inline-flex">
        <StreakPill days={streak.current} active={streak.activeToday} />
      </span>
      <ChevronLeft className="size-[18px] shrink-0 text-slate-400" aria-hidden />
    </Link>
  );
}

// ---------------------------------------------------------------- «مزيد من التفاصيل»

const OPEN_KEY = 'pfm.dashboard.details';

function Details({ data, money, view, viewCurrency }: Omit<Props, 'ledger' | 'dimmed' | 'budget'>) {
  // Which sections are open survives moving between pages in this tab (not across visits).
  const [open, setOpen] = useState<Record<string, boolean>>(() => readSession<Record<string, boolean>>(OPEN_KEY, {}));
  useEffect(() => writeSession(OPEN_KEY, open), [open]);
  // A non-default currency view opens the currencies section (until closed), so its choice is never out of sight.
  const customView = view.choice.consolidated || view.currency !== view.account;
  const isOpen = (id: string) => open[id] ?? (id === 'currencies' && customView);
  const toggle = (id: string) => () => setOpen((o) => ({ ...o, [id]: !isOpen(id) }));

  const top = data.expensesByCategory.reduce<(typeof data.expensesByCategory)[number] | null>((m, c) => (!m || Money.of(c.amount).gt(m.amount) ? c : m), null);
  const sections: { id: string; icon: LucideIcon; title: string; subtitle: string; body: ReactNode; flat?: boolean }[] = [
    { id: 'kpi', icon: LayoutGrid, title: t('الملخص المالي'), subtitle: t('9 مؤشرات · مقارنة بـ {0}', [data.previousLabel]), body: <KpiGrid data={data} money={money} /> },
    {
      id: 'compare',
      icon: Scale,
      title: t('الدخل مقابل المصروفات'),
      subtitle: t('{0} مقارنة بـ {1}', [data.label, data.previousLabel]),
      flat: true,
      body: (
        <>
          <ComparisonCard data={data} />
          <SavingsCard data={data} />
        </>
      ),
    },
    {
      id: 'dist',
      icon: Receipt,
      title: t('توزيع المصروفات'),
      subtitle: top && Money.of(top.amount).isPositive() ? t('الأعلى: {0}', [top.name]) : t('لا توجد مصروفات في هذا الشهر'),
      flat: true,
      body: (
        <>
          <p className="px-1 text-xs text-slate-500 dark:text-slate-400">{t('الاستثمارات والتحويلات والسلف لا تُحتسب مصروفات')}</p>
          <BreakdownBars items={data.expensesByCategory.map((c) => ({ ...c, count: 0 }))} barClass="bg-chart-expense" empty={t('لا توجد مصروفات في هذا الشهر')} />
          <TopExpensesCard data={data} viewCurrency={viewCurrency} />
        </>
      ),
    },
    { id: 'heat', icon: CalendarDays, title: t('المصروف اليومي'), subtitle: t('المصروفات فقط · الأسبوع يبدأ السبت'), flat: true, body: <ExpenseCalendar data={data} /> },
    {
      id: 'wallets',
      icon: Wallet,
      title: t('المحافظ'),
      subtitle: data.topWallet ? `${t('{0} محفظة', [data.wallets.filter((w) => !w.isCard).length])} · ${t('أعلى رصيد')}: ${data.topWallet.name}` : t('{0} محفظة', [data.wallets.filter((w) => !w.isCard).length]),
      flat: true,
      body: <WalletsCard data={data} viewCurrency={viewCurrency} />,
    },
    { id: 'invest', icon: Coins, title: t('الجمعيات والاستثمارات'), subtitle: t('أرصدة قائمة حالياً، منفصلة عن مصروفات الشهر'), body: <InvestmentsBlock data={data} money={money} /> },
    { id: 'journey', icon: Trophy, title: t('رحلتي المالية'), subtitle: t('المستوى والتحديات والإنجازات ولوحة المتصدرين.'), flat: true, body: <GamificationWidget /> },
  ];
  if (view.currencies.length > 1) {
    sections.push({
      id: 'currencies',
      icon: Banknote,
      title: t('العملات'),
      subtitle: view.currencies.join(' · '),
      body: (
        <>
          <CurrencyViewBar view={view} />
          {data.byCurrency && data.byCurrency.length > 1 && <CurrencyHeadlines rows={data.byCurrency} />}
        </>
      ),
    });
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-card md:grid md:grid-cols-2 md:items-start md:gap-3 md:overflow-visible md:rounded-none md:border-0 md:bg-transparent md:shadow-none dark:border-slate-800 dark:bg-slate-900 md:dark:bg-transparent">
      {sections.map((s, i) => (
        <Disclosure key={s.id} {...s} first={i === 0} open={isOpen(s.id)} onToggle={toggle(s.id)} />
      ))}
    </div>
  );
}

function Disclosure({
  icon: Icon,
  title,
  subtitle,
  body,
  flat,
  first,
  open,
  onToggle,
}: {
  icon: LucideIcon;
  title: string;
  subtitle: string;
  body: ReactNode;
  flat?: boolean;
  first: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const id = useId();
  return (
    <div className={cn(!first && 'border-t border-slate-100 dark:border-slate-800', 'md:rounded-2xl md:border md:border-slate-200/80 md:bg-white md:shadow-card dark:md:border-slate-800 dark:md:bg-slate-900')}>
      <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={id} className="flex min-h-16 w-full items-center gap-3 px-3.5 py-3 text-start">
        <span className="grid size-9 shrink-0 place-items-center rounded-[11px] bg-slate-100 text-slate-500 dark:bg-slate-850 dark:text-slate-400" aria-hidden>
          <Icon className="size-[18px]" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-px">
          <span className="text-sm font-bold text-slate-900 dark:text-white">{title}</span>
          <span className="truncate text-xs text-slate-500 dark:text-slate-400">{subtitle}</span>
        </span>
        <ChevronDown className={cn('size-[18px] shrink-0 text-slate-400 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div
          id={id}
          className={cn(
            'flex flex-col gap-3 px-3.5 pb-4',
            // Cards inside a folded section lose their own frame (the section is the frame).
            flat && '[&>.rounded-2xl]:rounded-none [&>.rounded-2xl]:border-0 [&>.rounded-2xl]:bg-transparent [&>.rounded-2xl]:shadow-none ',
          )}
        >
          {body}
        </div>
      )}
    </div>
  );
}
