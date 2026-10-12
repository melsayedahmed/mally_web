/**
 * Allocation and concentration of one portfolio, by market value. Every
 * percentage shares one base — priced holdings plus portfolio cash — and
 * holdings without a price are left out and disclosed. A holding above the
 * portfolio's threshold is flagged with an icon and words (not colour alone).
 * These are concentration measures, never a forecast of loss.
 */
import { type InvestmentPortfolioDetail, investmentConcentrationSchema } from '@pfm/shared';
import { AlertTriangle, PieChart } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { filterControl } from '../../components/ui/Filters';
import { EmptyState } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { useInvestmentMutations } from './hooks';

const pct = (v: string) => `${Number(v).toFixed(2)}%`;

function Bar({ weight, limit, warn, cash = false }: { weight: string; limit?: string; warn?: boolean; cash?: boolean }) {
  return (
    <div className="relative h-2.5 w-full rounded-full bg-slate-100 dark:bg-slate-800" aria-hidden>
      <div
        className={cn('absolute inset-y-0 start-0 rounded-full', cash ? 'bg-slate-400 dark:bg-slate-500' : warn ? 'bg-amber-500' : 'bg-[var(--color-chart-income)]')}
        style={{ width: `${Math.min(100, Number(weight))}%` }}
      />
      {limit && <div className="absolute -inset-y-1 w-0 border-s-2 border-dashed border-slate-500 dark:border-slate-300" style={{ insetInlineStart: `${Math.min(100, Number(limit))}%` }} />}
    </div>
  );
}

export function AllocationSection({ detail }: { detail: InvestmentPortfolioDetail }) {
  const al = detail.allocation;
  const active = detail.portfolio.status === 'active';
  const { setConcentrationLimit } = useInvestmentMutations();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [limit, setLimit] = useState(Number(al.limit).toString());
  const [error, setError] = useState('');
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const parsed = investmentConcentrationSchema.safeParse({ limit });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'قيمة غير صالحة');
    try {
      await setConcentrationLimit.mutateAsync({ id: detail.portfolio.id, limit: parsed.data.limit });
      toast.success('تم حفظ حد التركّز');
      setEditing(false);
      setError('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر الحفظ');
    }
  };
  const largest = al.items[0];

  return (
    <section aria-labelledby="allocation-title" className="rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
      <div className="flex flex-wrap items-start justify-between gap-2 px-4 pt-4 sm:px-5">
        <div>
          <h2 id="allocation-title" className="text-base font-bold text-slate-900 dark:text-white">
            التوزيع والتركّز
          </h2>
          <p className="text-xs text-slate-500">نسبة كل سهم من القيمة السوقية للمحفظة (الأسهم المسعّرة + النقدية).</p>
        </div>
        {editing ? (
          <form onSubmit={save} className="flex items-start gap-2" noValidate>
            <label className="flex flex-col gap-1 text-xs text-slate-500">
              <span className="flex items-center gap-1">
                حد التركّز
                <input
                  className={cn(filterControl, 'h-8 w-20 text-center')}
                  inputMode="decimal"
                  value={limit}
                  onChange={(e) => setLimit(e.target.value)}
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? 'limit-error' : undefined}
                  autoFocus
                />
                %
              </span>
              {error && (
                <span id="limit-error" className="text-rose-600 dark:text-rose-400">
                  {error}
                </span>
              )}
            </label>
            <Button size="sm" type="submit" loading={setConcentrationLimit.isPending}>
              حفظ
            </Button>
            <Button size="sm" variant="ghost" onClick={() => (setEditing(false), setError(''), setLimit(Number(al.limit).toString()))}>
              إلغاء
            </Button>
          </form>
        ) : (
          <p className="flex items-center gap-2 text-xs text-slate-500">
            حد التركّز <span className="num font-bold text-slate-800 dark:text-slate-100">{pct(al.limit)}</span>
            {active && (
              <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
                تعديل
              </Button>
            )}
          </p>
        )}
      </div>

      {!al.available ? (
        <EmptyState
          compact
          icon={<PieChart />}
          title="لا توجد أسهم مسعّرة لحساب التوزيع"
          description={al.excluded.length ? `${al.excluded.length} سهم بدون سعر (تكلفتها ${Number(al.excludedCost).toLocaleString('ar-EG-u-nu-latn', { minimumFractionDigits: 2 })} ج.م) — سجّل أسعارها ليظهر التوزيع.` : 'سجّل شراء أسهم وأسعارها ليظهر توزيع المحفظة.'}
        />
      ) : (
        <div className="grid gap-5 p-4 sm:p-5 lg:grid-cols-[minmax(0,1fr)_16rem]">
          <div className="flex min-w-0 flex-col gap-4">
            {/* Stocks vs cash in one bar. */}
            <div>
              <div className="flex h-3 w-full overflow-hidden rounded-full" role="img" aria-label={`أسهم ${pct(al.stocksWeight ?? '0')}، نقدية ${pct(al.cashWeight ?? '0')}`}>
                <div className="bg-[var(--color-chart-income)]" style={{ width: `${Number(al.stocksWeight ?? 0)}%` }} />
                <div className="border-s-2 border-white bg-slate-300 dark:border-slate-900 dark:bg-slate-600" style={{ width: `${Number(al.cashWeight ?? 0)}%` }} />
              </div>
              <div className="mt-1.5 flex flex-wrap justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
                <span className="flex items-center gap-1.5">
                  <span className="size-2.5 rounded-sm bg-[var(--color-chart-income)]" aria-hidden /> أسهم <b className="num">{pct(al.stocksWeight ?? '0')}</b> · <MoneyText value={al.stocksValue} />
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="size-2.5 rounded-sm bg-slate-300 dark:bg-slate-600" aria-hidden /> نقدية <b className="num">{pct(al.cashWeight ?? '0')}</b> · <MoneyText value={al.cash} />
                </span>
              </div>
            </div>

            <ul className="flex flex-col gap-3" aria-label="نسبة كل سهم">
              {al.items.map((i) => (
                <li key={i.assetId} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
                  <span className="flex min-w-0 items-baseline gap-1.5 text-sm">
                    <span className="truncate font-semibold text-slate-800 dark:text-slate-100">{i.name}</span>
                    {i.symbol && (
                      <span className="num text-xs text-slate-500" dir="ltr">
                        {i.symbol}
                      </span>
                    )}
                  </span>
                  <span className="flex items-baseline gap-2 text-sm">
                    <span className="num font-bold text-slate-900 dark:text-white">{pct(i.weight)}</span>
                    <span className="hidden text-xs text-slate-500 sm:inline">
                      <MoneyText value={i.value} />
                    </span>
                  </span>
                  <div className="col-span-2">
                    <Bar weight={i.weight} limit={al.limit} warn={i.overLimit} />
                  </div>
                  <p className="col-span-2 flex flex-wrap gap-x-3 text-[11px] text-slate-500">
                    <span className="sm:hidden">
                      <MoneyText value={i.value} />
                    </span>
                    <span>
                      من الأسهم <span className="num">{pct(i.weightOfStocks)}</span>
                    </span>
                    {i.overLimit && (
                      <span className="flex items-center gap-1 font-semibold text-amber-700 dark:text-amber-300">
                        <AlertTriangle className="size-3" aria-hidden /> يتجاوز حد التركّز {pct(al.limit)}
                      </span>
                    )}
                  </p>
                </li>
              ))}
            </ul>
            <p className="flex items-center gap-2 text-[11px] text-slate-500">
              <span className="inline-block h-3 w-0 border-s-2 border-dashed border-slate-500 dark:border-slate-300" aria-hidden /> الخط المتقطع = حد التركّز.
            </p>
          </div>

          <dl className="grid h-fit grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 text-sm lg:grid-cols-1 dark:bg-slate-800/50">
            {largest && (
              <div>
                <dt className="text-xs text-slate-500">أكبر مركز</dt>
                <dd className="font-bold text-slate-900 dark:text-white">
                  <span className="num">{pct(largest.weight)}</span> <span className="text-xs font-medium text-slate-500">{largest.name}</span>
                </dd>
              </div>
            )}
            <div>
              <dt className="text-xs text-slate-500">أكبر 3 مراكز معاً</dt>
              <dd className="num font-bold text-slate-900 dark:text-white">{al.top3Weight ? pct(al.top3Weight) : '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500" title="1 ÷ مجموع مربعات أوزان الأسهم: كم سهماً متساوي الحجم يكافئ هذا التوزيع">
                عدد المراكز الفعلي
              </dt>
              <dd className="font-bold text-slate-900 dark:text-white">
                <span className="num">{al.effectiveHoldings ?? '—'}</span> <span className="text-xs font-medium text-slate-500">من {al.items.length}</span>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">فوق حد التركّز</dt>
              <dd className={cn('font-bold', al.overLimit ? 'text-amber-700 dark:text-amber-300' : 'text-slate-900 dark:text-white')}>
                {al.overLimit ? (
                  <span className="flex items-center gap-1">
                    <AlertTriangle className="size-3.5" aria-hidden /> <span className="num">{al.overLimit}</span> سهم
                  </span>
                ) : (
                  'لا يوجد'
                )}
              </dd>
            </div>
          </dl>
        </div>
      )}

      <div className="flex flex-col gap-1 border-t border-slate-100 px-4 py-3 text-xs leading-5 text-slate-500 sm:px-5 dark:border-slate-800">
        {al.excluded.length > 0 && al.available && (
          <p className="text-amber-700 dark:text-amber-300">
            مستبعد من النسب: {al.excluded.map((e) => e.name).join('، ')} — بدون سعر مسجل (تكلفتها <MoneyText value={al.excludedCost} />).
          </p>
        )}
        {detail.portfolio.valuationMode === 'manual' && <p>المحفظة مُقيَّمة يدوياً؛ التوزيع هنا من أسعار الأسهم المسجلة لا من التقييم اليدوي.</p>}
        <p>مؤشرات التركّز تصف توزيع المحفظة الحالي فقط، ولا تتنبأ بأرباح أو خسائر مستقبلية.</p>
      </div>
    </section>
  );
}
