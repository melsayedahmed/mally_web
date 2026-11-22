/**
 * Trading statistics (EGX upgrade, phase 6): win rate, average win and loss, expectancy, profit factor and holding
 * period from your recorded sales; the same by setup and by exit reason once you classify your trades; and "if I had
 * held" — each sale against the stock's latest recorded price on the same share basis.
 */
import { TRADE_EXIT_REASONS, TRADE_EXIT_REASON_LABELS, TRADE_SETUPS, TRADE_SETUP_LABELS, type TradeStats, type TradingJournal, formatPercent, t } from '@pfm/shared';
import { Link } from 'react-router';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { ErrorState, SkeletonPage } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatDate } from '../../lib/format';
import { useTradeReview, useTradingJournal } from './market-data-hooks';
import { Kpi, PercentPill } from './ui';

const select = 'w-full min-w-0 rounded-lg bg-white px-2 py-1 text-xs ring-1 ring-slate-300 dark:bg-slate-950 dark:ring-slate-700';

function StatsGrid({ s }: { s: TradeStats }) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
      <Kpi label={t('الصفقات المقفولة')} emphasis>
        {s.trades}
      </Kpi>
      <Kpi label={t('نسبة الكسبانة')} hint={t('{0} كسبانة · {1} خسرانة', [String(s.wins), String(s.losses)])}>
        {s.winRate ? <span className="num">{formatPercent(s.winRate)}</span> : '—'}
      </Kpi>
      <Kpi label={t('متوسط المكسب')} hint={s.averageWinPercent ? formatPercent(s.averageWinPercent) : undefined}>
        {s.averageWin ? <MoneyText value={s.averageWin} colored /> : '—'}
      </Kpi>
      <Kpi label={t('متوسط الخسارة')} hint={s.averageLossPercent ? formatPercent(s.averageLossPercent) : undefined}>
        {s.averageLoss ? <MoneyText value={s.averageLoss} colored /> : '—'}
      </Kpi>
      <Kpi label={t('العائد المتوقع للصفقة')} hint={s.profitFactor ? t('معامل الربح {0}', [s.profitFactor]) : undefined}>
        {s.expectancy ? <MoneyText value={s.expectancy} signed colored /> : '—'}
      </Kpi>
      <Kpi label={t('متوسط مدة الاحتفاظ')}>{s.averageHoldingDays !== null ? t('{0} يوم', [String(s.averageHoldingDays)]) : '—'}</Kpi>
    </div>
  );
}

export function TradingJournalView({ portfolioId }: { portfolioId: number }) {
  const q = useTradingJournal(portfolioId);
  const review = useTradeReview();
  const toast = useToast();
  if (q.isPending) return <SkeletonPage stats={6} panels={1} table />;
  if (q.error) return <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر التحميل')} onRetry={() => void q.refetch()} />;
  const j: TradingJournal = q.data;
  if (!j.trades.length) return <Card className="p-5 text-sm text-slate-600 dark:text-slate-300">{t('لا توجد عمليات بيع مسجلة بعد: الإحصائيات تبدأ من أول صفقة مقفولة.')}</Card>;
  const save = (id: number, body: Record<string, unknown>) => review.mutate({ id, body }, { onError: (e) => toast.error(e instanceof ApiError ? e.message : t('تعذر الحفظ')) });
  return (
    <div className="flex flex-col gap-5">
      <StatsGrid s={j.overall} />
      {j.ifHeldTotal.trades > 0 && (
        <p className={cn('rounded-xl px-4 py-3 text-sm ring-1', Number(j.ifHeldTotal.difference) > 0 ? 'bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-100 dark:ring-amber-900' : 'bg-emerald-50 text-emerald-900 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-100 dark:ring-emerald-900')}>
          {Number(j.ifHeldTotal.difference) > 0
            ? t('لو كنت فضلت شايل الأسهم اللي بعتها، كانت قيمتها النهارده أعلى بـ {0} — {1} صفقة بعت فيها بدري و{2} في وقتها.', [j.ifHeldTotal.difference, String(j.ifHeldTotal.soldEarly), String(j.ifHeldTotal.goodExits)])
            : t('توقيت بيعك كان في صالحك: الأسهم اللي بعتها قيمتها النهارده أقل بـ {0} — {1} صفقة في وقتها و{2} بعت فيها بدري.', [String(Math.abs(Number(j.ifHeldTotal.difference))), String(j.ifHeldTotal.goodExits), String(j.ifHeldTotal.soldEarly)])}{' '}
          <Link to="/investments/prices" className="font-semibold underline-offset-2 hover:underline">
            {t('حدّث أسعار المراكز المقفولة')}
          </Link>
        </p>
      )}

      <Card>
        <CardHeader title={t('الصفقات')} subtitle={t('صنّف كل صفقة بنوعها وسبب الخروج لتظهر الإحصائيات حسب كل نوع. تصنيف الشراء ينتقل لبيعه.')} />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[56rem] text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900/60">
              <tr>
                {[t('التاريخ'), t('السهم'), t('النتيجة'), t('المدة'), t('النوع'), t('سبب الخروج'), t('لو كنت فضلت شايله')].map((h) => (
                  <th key={h} scope="col" className="px-3 py-2 text-start font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {j.trades.map((x) => (
                <tr key={x.transactionId}>
                  <td className="whitespace-nowrap px-3 py-2">{formatDate(x.date)}</td>
                  <th scope="row" className="px-3 py-2 text-start font-medium" dir="auto">
                    {x.name}
                    <span className="block text-xs font-normal text-slate-500">
                      {t('{0} سهم بـ {1}', [x.quantity.replace(/\.?0+$/, ''), x.sellPrice.replace(/\.?0+$/, '')])}
                    </span>
                  </th>
                  <td className="px-3 py-2">
                    <MoneyText value={x.realized} signed colored />
                    {x.returnPercent && <PercentPill percent={x.returnPercent} className="ms-1" />}
                  </td>
                  <td className="num px-3 py-2">{x.holdingDays !== null ? t('{0} يوم', [String(x.holdingDays)]) : '—'}</td>
                  <td className="px-3 py-2">
                    <select className={select} aria-label={t('نوع الصفقة')} value={x.setup ?? ''} onChange={(e) => save(x.transactionId, { setup: e.target.value || null, exitReason: x.exitReason, notes: x.notes })}>
                      <option value="">—</option>
                      {TRADE_SETUPS.map((k) => (
                        <option key={k} value={k}>
                          {t(TRADE_SETUP_LABELS[k])}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-2">
                    <select className={select} aria-label={t('سبب الخروج')} value={x.exitReason ?? ''} onChange={(e) => save(x.transactionId, { setup: x.setup, exitReason: e.target.value || null, notes: x.notes })}>
                      <option value="">—</option>
                      {TRADE_EXIT_REASONS.map((k) => (
                        <option key={k} value={k}>
                          {t(TRADE_EXIT_REASON_LABELS[k])}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {x.ifHeld.available ? (
                      <span className={x.ifHeld.verdict === 'sold_early' ? 'text-amber-700 dark:text-amber-400' : x.ifHeld.verdict === 'good_exit' ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-600 dark:text-slate-300'}>
                        {x.ifHeld.verdict === 'sold_early' ? t('بعت بدري') : x.ifHeld.verdict === 'good_exit' ? t('في وقتها') : t('قريب من سعر البيع')} ({formatPercent(x.ifHeld.changePercent, { signDisplay: 'always' })})
                        <span className="block text-slate-500">{t('السعر {0} في {1}', [x.ifHeld.priceNow.replace(/\.?0+$/, ''), formatDate(x.ifHeld.priceDate)])}</span>
                      </span>
                    ) : (
                      <span className="text-slate-400">{t('لا يوجد سعر بعد البيع')}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Breakdown title={t('حسب نوع الصفقة')} rows={j.bySetup.map((g) => ({ label: g.setup ? t(TRADE_SETUP_LABELS[g.setup]) : t('غير مصنف'), s: g.stats }))} />
        <Breakdown title={t('حسب سبب الخروج')} rows={j.byExit.map((g) => ({ label: g.exitReason ? t(TRADE_EXIT_REASON_LABELS[g.exitReason]) : t('غير مصنف'), s: g.stats }))} />
      </div>
    </div>
  );
}

function Breakdown({ title, rows }: { title: string; rows: { label: string; s: TradeStats }[] }) {
  return (
    <Card>
      <CardHeader title={title} />
      <table className="w-full text-sm">
        <thead className="text-xs text-slate-500">
          <tr>
            {[t('النوع'), t('صفقات'), t('نسبة الكسبانة'), t('العائد المتوقع')].map((h) => (
              <th key={h} scope="col" className="px-4 py-2 text-start font-semibold">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {rows.map((r) => (
            <tr key={r.label}>
              <th scope="row" className="px-4 py-2 text-start font-medium">
                {r.label}
              </th>
              <td className="num px-4 py-2">{r.s.trades}</td>
              <td className="num px-4 py-2">{r.s.winRate ? formatPercent(r.s.winRate) : '—'}</td>
              <td className="px-4 py-2">{r.s.expectancy ? <MoneyText value={r.s.expectancy} signed colored /> : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
