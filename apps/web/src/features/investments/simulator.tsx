/**
 * What-if simulator: hypothetical price changes for one, several or all
 * holdings, previewed against the current portfolio (value, profit / loss,
 * allocation) and compared across saved scenarios. Only the scenario's
 * inputs can be saved — no trade, holding, price or wallet ever changes.
 */
import { type InvestmentPortfolioDetail, type InvestmentScenario, type ScenarioInput, type SimulationHolding, investmentScenarioSchema, simulatePortfolio } from '@pfm/shared';
import { FlaskConical, RotateCcw, Save, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, MoneyText } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { filterControl } from '../../components/ui/Filters';
import { EmptyState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { useInvestmentMutations, useScenarios } from './hooks';
import { ChangeText, Kpi, PercentPill, formatPrice, formatQty } from './ui';
import { t } from '@pfm/shared';
import { StackedTable } from '../../components/ui/StackedTable';

type Draft = { globalPercent: string; items: Record<number, { kind: 'none' | 'percent' | 'price'; value: string }> };
const EMPTY: Draft = { globalPercent: '', items: {} };

const toInput = (d: Draft): ScenarioInput => ({
  globalPercent: d.globalPercent.trim() ? d.globalPercent.trim() : null,
  items: Object.entries(d.items)
    .filter(([, v]) => v.kind !== 'none' && v.value.trim())
    .map(([id, v]) => ({ assetId: Number(id), kind: v.kind as 'percent' | 'price', value: v.value.trim() })),
});
const fromScenario = (s: InvestmentScenario): Draft => ({
  globalPercent: s.globalPercent ? String(Number(s.globalPercent)) : '',
  items: Object.fromEntries(s.items.map((it) => [it.assetId, { kind: it.kind, value: String(Number(it.value)) }])),
});

export function simulationHoldings(detail: InvestmentPortfolioDetail): SimulationHolding[] {
  return detail.holdings.filter((h) => h.open).map((h) => ({ assetId: h.asset.id, name: h.asset.name, symbol: h.asset.symbol, quantity: h.quantity, price: h.price?.price ?? null, costBasis: h.costBasis }));
}

export function WhatIfPanel({ detail }: { detail: InvestmentPortfolioDetail }) {
  const scenarios = useScenarios(detail.portfolio.id);
  const { createScenario, updateScenario, removeScenario } = useInvestmentMutations();
  const toast = useToast();
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [loaded, setLoaded] = useState<InvestmentScenario | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState<InvestmentScenario | null>(null);
  const holdings = useMemo(() => simulationHoldings(detail), [detail]);
  const parsed = investmentScenarioSchema.safeParse({ name: name || 'x', ...toInput(draft) });
  const result = parsed.success ? simulatePortfolio(holdings, detail.figures.cash, parsed.data) : null;
  const setItem = (assetId: number, patch: Partial<Draft['items'][number]>) => setDraft((d) => ({ ...d, items: { ...d.items, [assetId]: { kind: 'none', value: '', ...d.items[assetId], ...patch } } }));
  const fail = (err: unknown) => setError(err instanceof ApiError ? err.message : t('تعذر الحفظ'));

  if (!holdings.length) return <EmptyState compact icon={<FlaskConical />} title={t('لا توجد أسهم مملوكة للمحاكاة')} description={t('أضف سهماً واشترِه أولاً؛ المحاكاة تعيد تسعير ما تملكه فقط.')} />;

  const save = () => {
    const body = investmentScenarioSchema.safeParse({ name: name.trim(), ...toInput(draft) });
    if (!body.success) return setError(body.error.issues[0]?.message ?? t('بيانات غير صالحة'));
    setError('');
    const op = loaded ? updateScenario.mutateAsync({ id: loaded.id, body: body.data }) : createScenario.mutateAsync({ portfolioId: detail.portfolio.id, body: body.data });
    op.then(() => toast.success(loaded ? t('تم تحديث السيناريو') : t('تم حفظ السيناريو')), fail);
  };

  return (
    <div className="flex flex-col gap-4 p-4 sm:p-5">
      <p className="flex items-start gap-2 rounded-lg bg-sky-50 px-3 py-2 text-xs leading-5 text-sky-900 dark:bg-sky-500/10 dark:text-sky-100">
        <FlaskConical className="mt-0.5 size-4 shrink-0" aria-hidden />
        {t('محاكاة افتراضية: تغيّر الأسعار هنا فقط لترى أثرها على القيمة والربح والتوزيع. ليست توقعاً ولا عائداً مضموناً، ولا تُنفّذ أي عملية ولا يتغير أي رصيد أو سهم.')}
      </p>

      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs font-semibold text-slate-600 dark:text-slate-300">
          {t('تغير لكل الأسهم (%)')}
          <input inputMode="decimal" dir="ltr" className={cn(filterControl, 'w-28')} value={draft.globalPercent} onChange={(e) => setDraft((d) => ({ ...d, globalPercent: e.target.value }))} placeholder={t('مثلاً -10')} aria-describedby="global-hint" />
        </label>
        {['-20', '-10', '10', '20'].map((p) => (
          <Button key={p} size="sm" variant="secondary" onClick={() => setDraft((d) => ({ ...d, globalPercent: p }))}>
            <span dir="ltr" className="num">
              {Number(p) > 0 ? `+${p}` : `−${p.slice(1)}`}%
            </span>
          </Button>
        ))}
        <Button size="sm" variant="ghost" icon={<RotateCcw className="size-4" />} onClick={() => (setDraft(EMPTY), setLoaded(null), setName(''), setError(''))}>
          {t('إعادة الضبط')}
        </Button>
        <p id="global-hint" className="w-full text-[11px] text-slate-500">
          {t('يُطبَّق على كل سهم ليس له تغيير خاص في الجدول. القيم بين −100% و1000%.')}
        </p>
      </div>
      {!parsed.success && <p className="text-xs text-rose-600">{parsed.error.issues[0]?.message}</p>}

      {result && (
        <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
          <Kpi label={t('القيمة الحالية')} hint={t('أسهم مسعّرة + نقدية')}>
            <MoneyText value={result.current.total} />
          </Kpi>
          <Kpi label={t('القيمة في السيناريو')} emphasis hint={<Badge tone="info" dot={false}>{t('افتراضي')}</Badge>}>
            <MoneyText value={result.simulated.total} />
          </Kpi>
          <Kpi label={t('الفرق')} hint={<PercentPill percent={result.changePercent} value={result.change} />}>
            <ChangeText value={result.change} />
          </Kpi>
          <Kpi label={t('ربح/خسارة غير محققة')} hint={<>{t('الآن')}{' '}<ChangeText value={result.current.unrealized} bare className="text-[11px]" /></>}>
            <ChangeText value={result.simulated.unrealized} />
          </Kpi>
        </div>
      )}

      <StackedTable className="relative -mx-4 overflow-x-auto sm:mx-0">
        <table className="w-full min-w-[820px] text-sm">
          <thead>
            <tr className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
              <th className="px-3 py-2 text-start font-medium">{t('السهم')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('التغيير')}</th>
              <th className="px-3 py-2 text-end font-medium">{t('السعر الآن → في السيناريو')}</th>
              <th className="px-3 py-2 text-end font-medium">{t('القيمة في السيناريو')}</th>
              <th className="px-3 py-2 text-end font-medium">{t('الفرق')}</th>
              <th className="px-3 py-2 text-end font-medium">{t('ربح/خسارة غير محققة')}</th>
              <th className="px-3 py-2 text-end font-medium">{t('الوزن')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {holdings.map((h) => {
              const row = result?.rows.find((r) => r.assetId === h.assetId);
              const it = draft.items[h.assetId] ?? { kind: 'none' as const, value: '' };
              return (
                <tr key={h.assetId}>
                  <td className="px-3 py-2.5">
                    <p className="font-semibold">{h.name}</p>
                    <p className="num text-[11px] text-slate-500">{t('{0} سهم', [formatQty(h.quantity)])}</p>
                  </td>
                  <td className="px-3 py-2.5">
                    {h.price === null ? (
                      <span className="text-[11px] text-amber-700 dark:text-amber-300">{t('بلا سعر — خارج المحاكاة')}</span>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <select aria-label={t('نوع التغيير لـ {0}', [h.name])} className={cn(filterControl, 'w-auto py-1')} value={it.kind} onChange={(e) => setItem(h.assetId, { kind: e.target.value as Draft['items'][number]['kind'] })}>
                          <option value="none">{draft.globalPercent ? t('مثل الكل') : t('بدون تغيير')}</option>
                          <option value="percent">{t('نسبة %')}</option>
                          <option value="price">{t('سعر محدد')}</option>
                        </select>
                        {it.kind !== 'none' && (
                          <input aria-label={t('قيمة التغيير لـ {0}', [h.name])} inputMode="decimal" dir="ltr" className={cn(filterControl, 'w-24 py-1')} value={it.value} onChange={(e) => setItem(h.assetId, { value: e.target.value })} placeholder={it.kind === 'percent' ? '%' : t('ج.م')} />
                        )}
                      </div>
                    )}
                  </td>
                  <td className="num [direction:rtl] px-3 py-2.5 text-end whitespace-nowrap">
                    {row ? (
                      <span dir="ltr">
                        {formatPrice(row.currentPrice)} → <b>{formatPrice(row.simulatedPrice)}</b>
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="num [direction:rtl] px-3 py-2.5 text-end">{row ? <MoneyText value={row.simulatedValue} /> : '—'}</td>
                  <td className="px-3 py-2.5 text-end">{row ? <ChangeText value={row.change} bare /> : '—'}</td>
                  <td className="px-3 py-2.5 text-end">{row ? <ChangeText value={row.simulatedUnrealized} bare /> : '—'}</td>
                  <td className="num [direction:rtl] px-3 py-2.5 text-end whitespace-nowrap text-slate-600 dark:text-slate-300">
                    {row ? (
                      <span dir="ltr">
                        {row.currentWeight ?? '0'}% → {row.simulatedWeight ?? '0'}%
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </StackedTable>
      <p className="-mt-2 text-[11px] text-slate-500">{t('الأوزان من قيمة المحفظة (أسهم مسعّرة + نقدية {0} ج.م، لا تتغير في المحاكاة). الكميات والتكلفة كما هي.', [formatPrice(result?.current.cash ?? '0')])}</p>

      <section aria-labelledby="saved-title" className="rounded-xl ring-1 ring-slate-200/70 dark:ring-slate-800">
        <div className="flex flex-wrap items-end gap-2 border-b border-slate-100 px-3 py-2.5 dark:border-slate-800">
          <h3 id="saved-title" className="me-auto text-sm font-bold text-slate-800 dark:text-slate-100">
            {t('السيناريوهات المحفوظة')}
          </h3>
          <input aria-label={t('اسم السيناريو')} className={cn(filterControl, 'w-44')} maxLength={60} value={name} onChange={(e) => (setName(e.target.value), setError(''))} placeholder={t('اسم السيناريو')} />
          <Button size="sm" icon={<Save className="size-4" />} onClick={save} loading={createScenario.isPending || updateScenario.isPending}>
            {loaded ? t('تحديث') : t('حفظ')}
          </Button>
          {error && <p className="w-full text-xs text-rose-600">{error}</p>}
        </div>
        {scenarios.isPending ? (
          <Skeleton className="m-3 h-16" />
        ) : !scenarios.data?.length ? (
          <p className="px-3 py-3 text-xs text-slate-500">{t('لا توجد سيناريوهات محفوظة. احفظ سيناريو لتقارن عدة احتمالات جنباً إلى جنب.')}</p>
        ) : (
          <StackedTable className="relative overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
                  <th className="px-3 py-2 text-start font-medium">{t('السيناريو')}</th>
                  <th className="px-3 py-2 text-end font-medium">{t('القيمة')}</th>
                  <th className="px-3 py-2 text-end font-medium">{t('الفرق عن الآن')}</th>
                  <th className="px-3 py-2 text-end font-medium">{t('غير محقق')}</th>
                  <th className="w-28 px-3 py-2">
                    <span className="sr-only">{t('إجراءات')}</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {result && (
                  <tr className="bg-slate-50/60 dark:bg-slate-800/30">
                    <td className="px-3 py-2 font-semibold">{t('المحفظة الآن (فعلي)')}</td>
                    <td className="num [direction:rtl] px-3 py-2 text-end">
                      <MoneyText value={result.current.total} />
                    </td>
                    <td className="px-3 py-2 text-end text-slate-400">—</td>
                    <td className="px-3 py-2 text-end">
                      <ChangeText value={result.current.unrealized} bare />
                    </td>
                    <td />
                  </tr>
                )}
                {scenarios.data.map((s) => {
                  const r = simulatePortfolio(holdings, detail.figures.cash, { globalPercent: s.globalPercent, items: s.items.filter((it) => holdings.some((h) => h.assetId === it.assetId)) });
                  return (
                    <tr key={s.id} className={cn(loaded?.id === s.id && 'bg-brand-50/50 dark:bg-brand-500/10')}>
                      <td className="px-3 py-2">
                        <p className="font-semibold">{s.name}</p>
                        <p className="text-[11px] text-slate-500">
                          {s.globalPercent ? t('الكل {0}{1}%', [Number(s.globalPercent) > 0 ? '+' : '', Number(s.globalPercent)]) : t('بدون تغيير عام')}
                          {s.items.length ? t(' · {0} تغيير خاص', [s.items.length]) : ''}
                        </p>
                      </td>
                      <td className="num [direction:rtl] px-3 py-2 text-end">
                        <MoneyText value={r.simulated.total} />
                      </td>
                      <td className="px-3 py-2 text-end">
                        <span className="inline-flex flex-wrap items-center justify-end gap-1">
                          <ChangeText value={r.change} bare />
                          <PercentPill percent={r.changePercent} value={r.change} />
                        </span>
                      </td>
                      <td className="px-3 py-2 text-end">
                        <ChangeText value={r.simulated.unrealized} bare />
                      </td>
                      <td className="px-3 py-2 text-end whitespace-nowrap">
                        <Button size="sm" variant="ghost" onClick={() => (setDraft(fromScenario(s)), setLoaded(s), setName(s.name), setError(''))}>
                          {t('فتح')}
                        </Button>
                        <Button size="icon-sm" variant="ghost" aria-label={t('حذف {0}', [s.name])} onClick={() => setDeleting(s)}>
                          <Trash2 className="size-4" />
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </StackedTable>
        )}
      </section>
      <ConfirmDialog
        open={deleting !== null}
        title={t('حذف السيناريو؟')}
        message={t('يُحذف السيناريو المحفوظ فقط.')}
        confirmLabel={t('حذف')}
        busy={removeScenario.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() =>
          deleting &&
          removeScenario.mutateAsync(deleting.id).then(
            () => {
              if (loaded?.id === deleting.id) setLoaded(null);
              setDeleting(null);
              toast.success(t('تم حذف السيناريو'));
            },
            (err: unknown) => (setDeleting(null), toast.error(err instanceof ApiError ? err.message : t('تعذر الحذف'))),
          )
        }
      />
    </div>
  );
}
