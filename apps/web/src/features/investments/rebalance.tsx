/**
 * Rebalancing: target percentages per stock and for cash, current versus
 * target allocation, and the estimated trades that would move toward the
 * targets at current prices (whole shares by default, never selling more
 * than held). Estimates only: nothing is executed, and no fees are assumed
 * because no fee rules are recorded.
 */
import { formatNumber, formatPercent } from '@pfm/shared';
import { FinanceDecimal, type InvestmentPortfolioDetail, type RebalanceHolding, type RebalancePlan, investmentRebalancePlanSchema, rebalance } from '@pfm/shared';
import { AlertTriangle, ArrowDownLeft, ArrowUpLeft, CheckCircle2, Scale } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { filterControl } from '../../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { useInvestmentMutations, useRebalance } from './hooks';
import { ChangeText, Kpi, formatPrice, formatQty } from './ui';
import { t as tl } from '@pfm/shared';
import { StackedTable } from '../../components/ui/StackedTable';

type Draft = { targets: Record<number, string>; cash: string; remainderToCash: boolean; wholeShares: boolean };

/** Every stock with its shares and the price that values it (a stock not held yet: its latest manual price). */
function rebalanceHoldings(detail: InvestmentPortfolioDetail): RebalanceHolding[] {
  const held = new Map(detail.holdings.map((h) => [h.asset.id, h]));
  return detail.assets.map((a) => {
    const h = held.get(a.id);
    const latest = detail.prices.filter((p) => p.assetId === a.id).sort((x, y) => y.priceDate.localeCompare(x.priceDate) || (y.priceTime ?? '').localeCompare(x.priceTime ?? '') || y.id - x.id)[0];
    return { assetId: a.id, name: a.name, symbol: a.symbol, quantity: h?.quantity ?? '0', price: h?.open ? (h.price?.price ?? null) : (h?.price?.price ?? latest?.price ?? null) };
  });
}

const fromPlan = (p: RebalancePlan): Draft => ({
  targets: Object.fromEntries(p.targets.map((t) => [t.assetId, String(Number(t.percent))])),
  cash: p.cashPercent === null ? '' : String(Number(p.cashPercent)),
  remainderToCash: p.remainderToCash,
  wholeShares: p.wholeShares,
});

const toPlan = (d: Draft) => ({
  targets: Object.entries(d.targets)
    .filter(([, v]) => v.trim() !== '')
    .map(([id, v]) => ({ assetId: Number(id), percent: v.trim() })),
  cashPercent: d.cash.trim() || null,
  remainderToCash: d.remainderToCash,
  wholeShares: d.wholeShares,
});

export function RebalancePanel({ detail }: { detail: InvestmentPortfolioDetail }) {
  const q = useRebalance(detail.portfolio.id);
  const { savePlan, removePlan } = useInvestmentMutations();
  const toast = useToast();
  const holdings = useMemo(() => rebalanceHoldings(detail), [detail]);
  const [draft, setDraft] = useState<Draft | null>(null);

  // Start from the saved plan, or from the current allocation.
  const fromCurrent = (): Draft => ({
    targets: Object.fromEntries(detail.allocation.items.map((i) => [i.assetId, String(Number(i.weight))])),
    cash: detail.allocation.cashWeight ? String(Number(detail.allocation.cashWeight)) : '0',
    remainderToCash: false,
    wholeShares: true,
  });
  useEffect(() => {
    if (q.data && draft === null) setDraft(q.data.plan ? fromPlan(q.data.plan) : fromCurrent());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initialise once per load
  }, [q.data]);

  if (q.isPending || !draft)
    return q.isError ? (
      <ErrorState message={q.error instanceof ApiError ? q.error.message : tl('تعذر تحميل الأهداف')} onRetry={() => q.refetch()} />
    ) : (
      <div className="p-4 sm:p-5">
        <Skeleton className="h-40" />
      </div>
    );
  if (!detail.assets.length) return <EmptyState compact icon={<Scale />} title={tl('لا توجد أسهم في المحفظة')} description={tl('أضف أسهماً لتحدد نسبها المستهدفة.')} />;

  const parsed = investmentRebalancePlanSchema.safeParse(toPlan(draft));
  const plan = parsed.success ? parsed.data : null;
  const result = plan ? rebalance(holdings, detail.figures.cash, plan) : null;
  const sum = toPlan(draft).targets.reduce((a, t) => (/^\d+(\.\d{1,2})?$/.test(t.percent) ? a.plus(t.percent) : a), new FinanceDecimal(/^\d+(\.\d{1,2})?$/.test(draft.cash) ? draft.cash : 0));
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d!, ...patch }));
  const priceDates = detail.holdings.filter((h) => h.open && h.price).map((h) => h.price!.date).sort();
  const save = () =>
    plan &&
    savePlan.mutateAsync({ portfolioId: detail.portfolio.id, body: plan }).then(
      () => toast.success(tl('تم حفظ النسب المستهدفة')),
      (err: unknown) => toast.error(err instanceof ApiError ? err.message : tl('تعذر الحفظ')),
    );
  const by = new Map(result?.rows.map((r) => [r.assetId, r]) ?? []);
  const cashRow = result?.rows.find((r) => r.kind === 'cash');

  return (
    <div className="flex flex-col gap-4 p-4 sm:p-5">
      <p className="text-xs leading-5 text-slate-500">
        {tl('حدد النسبة المستهدفة لكل سهم وللنقدية. تظهر الفروق والكميات التقديرية للوصول للهدف بالأسعار المسجلة. هذه اقتراحات حسابية فقط: لا تُنفَّذ أي عملية، ولا تُحتسب رسوم (لا توجد قواعد رسوم مسجلة)، والأسهم بلا سعر خارج الحساب.')}
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <span className={cn('inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-semibold', sum.gt(100) ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-300' : sum.eq(100) || draft.remainderToCash ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300' : 'bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200')}>
          {sum.gt(100) || (!sum.eq(100) && !draft.remainderToCash) ? <AlertTriangle className="size-4" aria-hidden /> : <CheckCircle2 className="size-4" aria-hidden />}
          {tl('مجموع النسب')}{' '}<span className="num">{formatPercent(sum.toFixed(2), { keepDecimals: true })}</span>
          {draft.remainderToCash && !draft.cash && sum.lt(100) && <span className="font-normal">{tl('· الباقي {0}% نقدية', [formatNumber(new FinanceDecimal(100).minus(sum).toFixed(2), { keepDecimals: true })])}</span>}
        </span>
        <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
          <input type="checkbox" className="size-4 rounded accent-brand-600" checked={draft.remainderToCash} disabled={draft.cash.trim() !== ''} onChange={(e) => set({ remainderToCash: e.target.checked })} />
          {tl('ما يتبقى من 100% يُعتبر نقدية')}
        </label>
        <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
          <input type="checkbox" className="size-4 rounded accent-brand-600" checked={draft.wholeShares} onChange={(e) => set({ wholeShares: e.target.checked })} />
          {tl('أسهم صحيحة فقط')}
        </label>
        <span className="ms-auto flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" onClick={() => setDraft(fromCurrent())}>
            {tl('البدء من التوزيع الحالي')}
          </Button>
          {q.data?.plan && (
            <Button size="sm" variant="ghost" onClick={() => removePlan.mutateAsync(detail.portfolio.id).then(() => (setDraft(fromCurrent()), toast.success(tl('حُذفت الأهداف'))))}>
              {tl('حذف الأهداف')}
            </Button>
          )}
          <Button size="sm" onClick={save} disabled={!plan} loading={savePlan.isPending}>
            {tl('حفظ الأهداف')}
          </Button>
        </span>
      </div>
      {!parsed.success && <p className="text-xs text-rose-600">{parsed.error.issues[0]?.message}</p>}
      {result && !result.available && result.reason === 'not_100' && <p className="text-xs text-amber-700 dark:text-amber-300">{tl('النسب لا تساوي 100%؛ اكمل النسب أو فعّل «الباقي نقدية» لتظهر الكميات المقترحة.')}</p>}
      {result && result.untargeted > 0 && result.available && <p className="text-xs text-amber-700 dark:text-amber-300">{tl('{0} سهم بدون نسبة مستهدفة يُعامل كـ 0% (يُقترح بيعه بالكامل).', [result.untargeted])}</p>}

      <StackedTable className="relative -mx-4 overflow-x-auto sm:mx-0">
        <table className="w-full min-w-[760px] text-sm">
          <thead>
            <tr className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
              <th className="px-3 py-2 text-start font-medium">{tl('السهم')}</th>
              <th className="px-3 py-2 text-end font-medium">{tl('الحالي')}</th>
              <th className="px-3 py-2 text-end font-medium">{tl('المستهدف %')}</th>
              <th className="px-3 py-2 text-end font-medium">{tl('الفرق')}</th>
              <th className="px-3 py-2 text-start font-medium">{tl('المقترح (تقديري)')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {holdings
              .filter((h) => new FinanceDecimal(h.quantity).gt(0) || draft.targets[h.assetId] !== undefined || by.has(h.assetId))
              .concat(holdings.filter((h) => !(new FinanceDecimal(h.quantity).gt(0) || draft.targets[h.assetId] !== undefined || by.has(h.assetId))))
              .map((h) => {
                const r = by.get(h.assetId);
                return (
                  <tr key={h.assetId}>
                    <td className="px-3 py-2.5">
                      <p className="font-semibold">{h.name}</p>
                      <p className="text-[11px] text-slate-500">{h.price ? tl('{0} سهم · {1} ج.م', [formatQty(h.quantity), formatPrice(h.price)]) : tl('بلا سعر — خارج الحساب')}</p>
                    </td>
                    <td className="num [direction:rtl] px-3 py-2.5 text-end">
                      {r ? (
                        <>
                          {r.currentWeight}%<p className="text-[11px] text-slate-500"><MoneyText value={r.currentValue} /></p>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-end">
                      <input
                        aria-label={tl('النسبة المستهدفة لـ {0}', [h.name])}
                        inputMode="decimal"
                        dir="ltr"
                        className={cn(filterControl, 'w-20 py-1 text-end')}
                        value={draft.targets[h.assetId] ?? ''}
                        placeholder="—"
                        onChange={(e) => set({ targets: { ...draft.targets, [h.assetId]: e.target.value } })}
                      />
                    </td>
                    <td className="px-3 py-2.5 text-end">{r && r.targetWeight !== null ? <Diff points={r.diffWeight} value={r.diffValue} /> : '—'}</td>
                    <td className="px-3 py-2.5">
                      <Suggestion r={r} computed={result?.available ?? false} />
                    </td>
                  </tr>
                );
              })}
            <tr className="bg-slate-50/60 dark:bg-slate-800/30">
              <td className="px-3 py-2.5 font-semibold">{tl('النقدية')}</td>
              <td className="num [direction:rtl] px-3 py-2.5 text-end">
                {cashRow ? (
                  <>
                    {cashRow.currentWeight}%<p className="text-[11px] text-slate-500"><MoneyText value={cashRow.currentValue} /></p>
                  </>
                ) : (
                  '—'
                )}
              </td>
              <td className="px-3 py-2.5 text-end">
                <input aria-label={tl('النسبة المستهدفة للنقدية')} inputMode="decimal" dir="ltr" className={cn(filterControl, 'w-20 py-1 text-end')} value={draft.cash} placeholder={draft.remainderToCash ? tl('الباقي') : '—'} onChange={(e) => set({ cash: e.target.value, remainderToCash: e.target.value ? false : draft.remainderToCash })} />
              </td>
              <td className="px-3 py-2.5 text-end">{cashRow && cashRow.targetWeight !== null ? <Diff points={cashRow.diffWeight} value={cashRow.diffValue} /> : '—'}</td>
              <td className="px-3 py-2.5 text-xs text-slate-500">{result?.available ? <>{tl('بعد العمليات المقترحة:')}{' '}<MoneyText value={result.cashAfter} /></> : '—'}</td>
            </tr>
          </tbody>
        </table>
      </StackedTable>

      {result?.available && (
        <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
          <Kpi label={tl('شراء تقديري')}>
            <MoneyText value={result.buys} />
          </Kpi>
          <Kpi label={tl('بيع تقديري')}>
            <MoneyText value={result.sells} />
          </Kpi>
          <Kpi label={tl('النقدية بعدها')} hint={tl('المستهدف {0}%', [result.cashTarget ?? '0'])}>
            <MoneyText value={result.cashAfter} />
          </Kpi>
          <Kpi label={tl('قيمة المحفظة المستخدمة')} hint={tl('أسهم مسعّرة + نقدية')}>
            <MoneyText value={result.total} />
          </Kpi>
        </div>
      )}
      {result?.shortfall && (
        <p className="flex items-center gap-1.5 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">
          <AlertTriangle className="size-4" aria-hidden />{' '}{tl('المشتريات المقترحة تحتاج')}{' '}<MoneyText value={result.shortfall} />{' '}{tl('أكثر من النقدية المتاحة بعد البيع؛ قلّل كمية الشراء.')}
        </p>
      )}
      <p className="text-[11px] leading-5 text-slate-500">
        {tl('هامش ±{0} نقطة يُعتبر «على الهدف». الكميات مقرّبة لأسفل', [result?.tolerance ?? '1.00'])}{draft.wholeShares ? tl(' لأسهم صحيحة') : ''}{tl('، والبيع لا يتجاوز ما تملكه.')}
        {priceDates.length > 0 && tl(' الأسعار المستخدمة مسجلة بين {0} و{1}.', [formatShortDate(priceDates[0]!), formatShortDate(priceDates[priceDates.length - 1]!)])}
        {result && result.excluded.length > 0 && tl(' {0} سهم بلا سعر مستبعد.', [result.excluded.length])}{' '}{tl('لا تتوفر بيانات قطاعات، لذلك الأهداف لكل سهم وللنقدية فقط.')}
      </p>
    </div>
  );
}

function Diff({ points, value }: { points: string; value: string }) {
  const n = Number(points);
  return (
    <span className="inline-flex flex-col items-end">
      <span className={cn('num text-xs font-semibold', n > 0 ? 'text-sky-700 dark:text-sky-300' : n < 0 ? 'text-amber-700 dark:text-amber-300' : 'text-slate-500')} dir="ltr">
        {tl('{0}{1} نقطة', ['', formatNumber(n, { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' })])}
      </span>
      <ChangeText value={value} bare className="text-[11px]" />
    </span>
  );
}

function Suggestion({ r, computed }: { r: ReturnType<typeof rebalance>['rows'][number] | undefined; /** Quantities exist only when the targets add up to 100%. */ computed: boolean }) {
  if (!r) return <span className="text-xs text-slate-400">—</span>;
  if (r.status === 'no_price') return <span className="text-xs text-amber-700 dark:text-amber-300">{tl('بلا سعر')}</span>;
  if (r.status === 'on_target')
    return (
      <span className="inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400">
        <CheckCircle2 className="size-3.5" aria-hidden />{' '}{tl('على الهدف')}
      </span>
    );
  if (r.action === 'none') return <span className="text-xs text-slate-500">{r.status === 'over' ? tl('أعلى من الهدف') : tl('أقل من الهدف')}{computed ? tl(' (الفرق أقل من سهم)') : ''}</span>;
  const buy = r.action === 'buy';
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs font-semibold', buy ? 'text-sky-700 dark:text-sky-300' : 'text-amber-700 dark:text-amber-300')}>
      {buy ? <ArrowDownLeft className="size-3.5" aria-hidden /> : <ArrowUpLeft className="size-3.5" aria-hidden />}
      {buy ? tl('شراء') : tl('بيع')} <span className="num">{formatQty(r.shares!)}</span>{' '}{tl('سهم ≈')}{' '}<MoneyText value={r.tradeValue!} />
      <span className="font-normal text-slate-500">({r.status === 'over' ? tl('وزن زائد') : tl('وزن ناقص')})</span>
    </span>
  );
}
