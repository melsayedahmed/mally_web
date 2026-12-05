/**
 * Pieces of the combined investments page that explain the numbers rather
 * than add more of them:
 * - ProfitBreakdown: what kind of money each result is — realized (from
 *   sales, final), unrealized (on paper, moves with prices), dividends (cash
 *   actually received) — and the savings clouds beside them, whose growth is
 *   an estimate from the rate the user set (kept apart, never added to the
 *   portfolios' value or return).
 * - PerformanceStrip: time-weighted return by period across active portfolios
 *   (deposits and withdrawals removed), straight from the server.
 * - QuickActions: the common actions one tap away; with several portfolios
 *   the user picks one first.
 * Every figure is the server's exact decimal; nothing is recomputed here.
 */
import { type InvestmentPortfolioSummary, type InvestmentsOverview, Money, RETURN_PERIOD_LABELS } from '@pfm/shared';
import { ArrowDownToLine, ChevronLeft, Cloud, Coins, FileBarChart, Goal, Layers3, ShoppingCart, Tag, TrendingDown } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { MoneyText } from '../../components/ui/Card';
import { Modal } from '../../components/ui/Modal';
import { Skeleton } from '../../components/ui/States';
import { cn } from '../../lib/cn';
import { useClouds, useInvestmentDashboard } from './hooks';
import { ChangeText, PercentPill } from './ui';
import { formatPercent, t } from '@pfm/shared';

const panel = 'rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800';

function Tile({ label, tag, tagTone, children, note }: { label: string; tag: string; tagTone: 'solid' | 'paper' | 'cash' | 'estimate'; children: ReactNode; note?: ReactNode }) {
  const tones = {
    solid: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-300',
    paper: 'bg-sky-50 text-sky-800 dark:bg-sky-500/10 dark:text-sky-300',
    cash: 'bg-violet-50 text-violet-800 dark:bg-violet-500/10 dark:text-violet-300',
    estimate: 'bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300',
  } as const;
  return (
    <div className="flex min-w-0 flex-col gap-1 p-4">
      <dt className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
        {label}
        <span className={cn('rounded-full px-1.5 py-px text-[10px] font-semibold', tones[tagTone])}>{tag}</span>
      </dt>
      <dd className="text-lg font-bold text-slate-900 dark:text-white">{children}</dd>
      {note && <dd className="text-[11px] leading-4 text-slate-500">{note}</dd>}
    </div>
  );
}

export function ProfitBreakdown({ totals }: { totals: InvestmentsOverview['totals'] }) {
  const clouds = useClouds();
  const c = clouds.data?.totals;
  return (
    <section aria-labelledby="profit-heading" className={panel}>
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 pt-4 sm:px-5">
        <h2 id="profit-heading" className="text-base font-bold text-slate-900 dark:text-white">
          {t('من أين يأتي العائد؟')}
        </h2>
        <p className="text-xs text-slate-500">{t('كل رقم بنوعه: فعلي، على الورق، نقدي، أو تقديري')}</p>
      </div>
      <dl className="grid grid-cols-2 divide-slate-100 lg:grid-cols-4 lg:divide-x dark:divide-slate-800">
        <Tile label={t('ربح / خسارة محققة')} tag={t('فعلي')} tagTone="solid" note={t('من عمليات البيع: لا تتغير بعد البيع')}>
          <ChangeText value={totals.realized} />
        </Tile>
        <Tile label={t('ربح / خسارة غير محققة')} tag={t('على الورق')} tagTone="paper" note={t('على الأسهم التي ما زلت تملكها، تتغير مع السعر')}>
          <ChangeText value={totals.unrealized} />
        </Tile>
        <Tile label={t('توزيعات نقدية')} tag={t('دخل نقدي')} tagTone="cash" note={t('صافي ما استلمته فعلاً في المحافظ')}>
          <MoneyText value={totals.dividends} />
        </Tile>
        <Tile
          label={t('سحابات الادخار')}
          tag={t('منفصلة')}
          tagTone="estimate"
          note={
            c ? (
              Money.of(c.simulatedAccrued).isZero() && Money.of(c.recordedReturns).isZero() ? (
                c.count ? t('لا عائد بعد') : <Link to="/investments/clouds" className="font-semibold text-brand-700 hover:underline dark:text-brand-400">{t('أنشئ سحابة')}</Link>
              ) : (
                <>
                  {!Money.of(c.simulatedAccrued).isZero() && (
                    <>
                      {t('منها عائد تقديري')}{' '}<MoneyText value={c.simulatedAccrued} />{' '}{t('(من النسبة التي حددتها، غير مستلم)')}
                    </>
                  )}
                  {!Money.of(c.recordedReturns).isZero() && (
                    <>
                      {t('{0}· عائد مستلم فعلياً', [' '])}{' '}<MoneyText value={c.recordedReturns} />
                    </>
                  )}
                </>
              )
            ) : undefined
          }
        >
          {clouds.isPending ? <Skeleton className="h-6 w-24" /> : c ? <MoneyText value={c.balance} /> : <span className="text-sm text-slate-400">—</span>}
        </Tile>
      </dl>
      <p className="border-t border-slate-100 px-4 py-2.5 text-[11px] leading-5 text-slate-500 sm:px-5 dark:border-slate-800">
        {t('العائد الكلي للمحافظ = محقق + غير محقق + توزيعات − رسوم وضرائب مستقلة. السحابات لا تدخل في قيمة المحافظ ولا عائدها.')}
      </p>
    </section>
  );
}

export function PerformanceStrip() {
  const q = useInvestmentDashboard();
  if (q.isPending) return <Skeleton className="h-20 rounded-2xl" />;
  if (q.isError || !q.data.performance.some((p) => p.available)) return null;
  const d = q.data;
  return (
    <section aria-labelledby="perf-heading" className={cn(panel, 'px-4 py-3 sm:px-5')}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="perf-heading" className="text-sm font-bold text-slate-900 dark:text-white">
          {t('الأداء عبر الوقت')}
        </h2>
        <p className="text-[11px] text-slate-500">
          {t('العائد على رأس المال المستثمر لكل المحافظ النشطة (الربح ÷ أقصى مبلغ كان فيها)، وتحته العائد المرجّح زمنياً')}
          {d.performanceExcluded > 0 ? t(' · {0} محفظة بتقييم يدوي غير محسوبة', [d.performanceExcluded]) : ''}
        </p>
      </div>
      <dl className="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-2">
        {d.performance.map((p) => (
          <div key={p.period} className="rounded-xl bg-slate-50 px-2.5 py-2 text-center dark:bg-slate-800/50">
            <dt className="truncate text-[11px] text-slate-500">{RETURN_PERIOD_LABELS[p.period]}</dt>
            <dd className="mt-0.5 text-sm font-bold">{p.available ? <PercentPill percent={p.capitalReturn ?? p.twr} /> : <span className="text-xs font-medium text-slate-400">{t('غير متاح')}</span>}</dd>
            {p.available && p.capitalReturn && (
              <dd className="mt-0.5 text-[10px] text-slate-500" title={p.smallStart ? t('البداية كانت صغيرة: العائد المرجّح زمنياً لا يعبّر عن فلوسك') : undefined}>
                {t('زمني {0}', [formatPercent(p.twr ?? '0')])}
                {p.smallStart ? ' ⚠' : ''}
              </dd>
            )}
          </div>
        ))}
      </dl>
    </section>
  );
}

type QuickAction = 'buy' | 'sell' | 'dividend' | 'price' | 'deposit';
const ACTIONS: { key: QuickAction; label: string; icon: typeof ShoppingCart }[] = [
  { key: 'buy', label: t('شراء أسهم'), icon: ShoppingCart },
  { key: 'sell', label: t('بيع'), icon: TrendingDown },
  { key: 'dividend', label: t('تسجيل توزيعات'), icon: Coins },
  { key: 'price', label: t('تحديث سعر'), icon: Tag },
  { key: 'deposit', label: t('إضافة رأس مال'), icon: ArrowDownToLine },
];
const LINKS = [
  { to: '/investments/clouds', label: t('سحابات الادخار'), icon: Cloud },
  { to: '/investments/actions', label: t('إجراء مؤسسي'), icon: Layers3 },
  { to: '/investments/goals', label: t('الأهداف'), icon: Goal },
  { to: '/investments/realized', label: t('تقرير الأرباح'), icon: FileBarChart },
];
const chip =
  'inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl bg-slate-50 px-3 text-sm font-medium text-slate-700 ring-1 ring-slate-200/80 transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-brand-500 dark:bg-slate-800/60 dark:text-slate-200 dark:ring-slate-700 dark:hover:bg-slate-800';

/** The common actions; each opens the right form on the chosen portfolio's page (?action=…). */
export function QuickActions({ portfolios }: { portfolios: InvestmentPortfolioSummary[] }) {
  const navigate = useNavigate();
  const [picking, setPicking] = useState<QuickAction | null>(null);
  const active = portfolios.filter((p) => p.portfolio.status === 'active');
  const eligible = (a: QuickAction) => (a === 'sell' ? active.filter((p) => p.openHoldings > 0) : active);
  const go = (a: QuickAction, id: number) => navigate(`/investments/${id}?action=${a}`);
  const start = (a: QuickAction) => {
    const list = eligible(a);
    if (list.length === 1) go(a, list[0]!.portfolio.id);
    else setPicking(a);
  };
  if (!active.length) return null;
  return (
    <section aria-label={t('إجراءات سريعة')} className="flex flex-col gap-2">
      <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 lg:flex-wrap lg:overflow-visible">
        {ACTIONS.map(({ key, label, icon: Icon }) => (
          <button key={key} type="button" className={chip} disabled={!eligible(key).length} onClick={() => start(key)}>
            <Icon className="size-4 text-brand-600 dark:text-brand-400" aria-hidden />
            {label}
          </button>
        ))}
        <span className="mx-1 w-px shrink-0 self-stretch bg-slate-200 dark:bg-slate-700" aria-hidden />
        {LINKS.map(({ to, label, icon: Icon }) => (
          <Link key={to} to={to} className={chip}>
            <Icon className="size-4 text-slate-400" aria-hidden />
            {label}
          </Link>
        ))}
      </div>
      {picking && (
        <Modal open onClose={() => setPicking(null)} title={t('{0} — اختر المحفظة', [ACTIONS.find((a) => a.key === picking)!.label])} size="sm">
          <ul className="flex flex-col gap-1.5">
            {eligible(picking).map((p) => (
              <li key={p.portfolio.id}>
                <button
                  type="button"
                  onClick={() => go(picking, p.portfolio.id)}
                  className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-start ring-1 ring-slate-200 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-brand-500 dark:ring-slate-700 dark:hover:bg-slate-800/60"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-slate-900 dark:text-white">{p.portfolio.name}</span>
                    <span className="block text-xs text-slate-500">
                      <span className="num">{p.openHoldings}</span>{' '}{t('سهم · نقدية')}{' '}<MoneyText value={p.figures.cash} />
                    </span>
                  </span>
                  <ChevronLeft className="size-4 shrink-0 text-slate-400" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </section>
  );
}
