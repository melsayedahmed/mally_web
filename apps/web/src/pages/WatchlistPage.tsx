import { type Watchlist, type WatchlistRow, t } from '@pfm/shared';
import { useQuery } from '@tanstack/react-query';
import { Bell, Eye, Plus } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../components/ui/Button';
import { Badge, Card, CardHeader } from '../components/ui/Card';
import { SelectField, TextField } from '../components/ui/Field';
import { Pager, usePaged } from '../components/ui/Pager';
import { EmptyState, ErrorState, SkeletonList } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { INVESTMENTS_KEY, useInvestmentMutations, useInvestments } from '../features/investments/hooks';
import { intelligenceStockPath } from '../features/investments/intelligence-nav';
import { InvestmentSectionNav } from '../features/investments/section-nav';
import { PercentPill, formatPrice } from '../features/investments/ui';
import { api, ApiError } from '../lib/api';
import { formatShortDate } from '../lib/format';

const useWatchlist = () => useQuery({ queryKey: [INVESTMENTS_KEY, 'watchlist'], queryFn: () => api.get<Watchlist>('/investments/watchlist') });

/**
 * /investments/watchlist — the stocks you do not hold now: ones you watch, and closed positions you keep pricing to
 * see how they did after you sold. Prices are the ones you record (or the provider's, where set).
 */
export function WatchlistPage() {
  const q = useWatchlist();
  const [adding, setAdding] = useState(false);
  const [filter, setFilter] = useState<'all' | WatchlistRow['kind']>('all');
  const rows = (q.data?.rows ?? []).filter((r) => filter === 'all' || r.kind === filter);
  const { visible, pager } = usePaged(rows, { initialSize: 25, resetKey: filter });
  return (
    <div className="flex flex-col gap-5">
      <InvestmentSectionNav />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">{t('قائمة المتابعة')}</h1>
          <p className="mt-1 text-sm text-slate-500">{t('الأسهم اللي مش معاك دلوقتي: اللي بتتابعها، والمراكز المقفولة وأداؤها بعد ما بعتها.')}</p>
        </div>
        <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setAdding((a) => !a)}>
          {t('أضف سهماً للمتابعة')}
        </Button>
      </div>
      {adding && <AddWatched onDone={() => setAdding(false)} />}
      <div className="flex flex-wrap gap-2 text-sm">
        {(['all', 'watched', 'closed'] as const).map((k) => (
          <button key={k} type="button" onClick={() => setFilter(k)} aria-pressed={filter === k} className={filter === k ? 'rounded-full bg-brand-600 px-3 py-1 text-white' : 'rounded-full bg-white px-3 py-1 ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-700'}>
            {k === 'all' ? t('الكل') : k === 'watched' ? t('للمتابعة') : t('مراكز مقفولة')}
          </button>
        ))}
      </div>
      {q.isPending ? (
        <SkeletonList rows={4} />
      ) : q.isError ? (
        <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر التحميل')} onRetry={() => void q.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState icon={<Eye />} title={t('لا توجد أسهم في قائمة المتابعة')} description={t('أضف سهماً تتابعه، أو بع مركزاً بالكامل ليظهر هنا مع أدائه بعد البيع.')} />
      ) : (
        <Card>
          <CardHeader title={t('الأسهم ({0})', [rows.length])} subtitle={t('التغير من أسعارك المسجلة فقط، معدّل للمنح والتجزئة. سجّل أسعارها من «بيانات السوق».')} />
          {/* Phones: one card per stock (the table needs a wide screen). */}
          <ul className="divide-y divide-slate-100 sm:hidden dark:divide-slate-800">
            {visible.map((r) => (
              <li key={r.assetId} className="flex flex-col gap-1.5 px-4 py-3 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <Link to={intelligenceStockPath(r.assetId)} className="font-semibold hover:underline" dir="auto">
                    {r.name}
                    {r.symbol ? ` (${r.symbol})` : ''}
                  </Link>
                  {r.price ? <span className="num font-semibold">{formatPrice(r.price.price)}</span> : <span className="text-xs text-slate-400">{t('لا يوجد سعر')}</span>}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                  <Badge tone={r.kind === 'closed' ? 'neutral' : 'info'}>{r.kind === 'closed' ? t('مركز مقفول') : t('للمتابعة')}</Badge>
                  {r.price && <span>{formatShortDate(r.price.date)}</span>}
                  <span className="flex items-center gap-1">
                    {t('يوم')} <PercentPill percent={r.dayChange} />
                  </span>
                  <span className="flex items-center gap-1">
                    {t('شهر')} <PercentPill percent={r.monthChange} />
                  </span>
                </div>
                {r.lastSale && (
                  <p className="flex flex-wrap items-center gap-1 text-xs text-slate-600 dark:text-slate-300">
                    {t('آخر بيع')} <span className="num">{formatPrice(r.lastSale.price)}</span> · {formatShortDate(r.lastSale.date)} · {t('منذ البيع')} <PercentPill percent={r.sinceSale} />
                  </p>
                )}
                <Link to={`/investments/${r.portfolioId}?tab=alerts`} className="inline-flex w-max items-center gap-1 text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300">
                  <Bell className="size-3.5" aria-hidden />
                  {r.activeAlerts ? t('{0} نشط', [r.activeAlerts]) : t('أضف تنبيهاً')}
                </Link>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full min-w-[52rem] text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900/60">
                <tr>
                  {[t('السهم'), t('آخر سعر'), t('يوم'), t('شهر'), t('آخر بيع'), t('منذ البيع'), t('تنبيهات')].map((h) => (
                    <th key={h} scope="col" className="px-3 py-2 text-start font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {visible.map((r) => (
                  <tr key={r.assetId}>
                    <th scope="row" className="px-3 py-2 text-start font-medium">
                      <Link to={intelligenceStockPath(r.assetId)} className="hover:underline" dir="auto">
                        {r.name}
                        {r.symbol ? ` (${r.symbol})` : ''}
                      </Link>
                      <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs font-normal text-slate-500">
                        <Badge tone={r.kind === 'closed' ? 'neutral' : 'info'}>{r.kind === 'closed' ? t('مركز مقفول') : t('للمتابعة')}</Badge>
                        {r.portfolioName}
                      </span>
                    </th>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {r.price ? (
                        <>
                          <span className="num font-semibold">{formatPrice(r.price.price)}</span>
                          <span className="block text-xs text-slate-500">{formatShortDate(r.price.date)}</span>
                        </>
                      ) : (
                        <span className="text-slate-400">{t('لا يوجد سعر')}</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <PercentPill percent={r.dayChange} />
                    </td>
                    <td className="px-3 py-2">
                      <PercentPill percent={r.monthChange} />
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {r.lastSale ? (
                        <>
                          <span className="num">{formatPrice(r.lastSale.price)}</span>
                          <span className="block text-xs text-slate-500">{formatShortDate(r.lastSale.date)}</span>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {r.lastSale ? <PercentPill percent={r.sinceSale} /> : '—'}
                      {r.sinceSale !== null && Number(r.sinceSale) > 5 && <span className="block text-xs text-amber-700 dark:text-amber-400">{t('ارتفع بعد بيعك')}</span>}
                    </td>
                    <td className="px-3 py-2">
                      <Link to={`/investments/${r.portfolioId}?tab=alerts`} className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300">
                        <Bell className="size-3.5" aria-hidden />
                        {r.activeAlerts ? t('{0} نشط', [r.activeAlerts]) : t('أضف تنبيهاً')}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager {...pager} />
        </Card>
      )}
    </div>
  );
}

/** Add a stock to watch: a stock of a portfolio with no shares (the same as "add stock" on the portfolio). */
function AddWatched({ onDone }: { onDone: () => void }) {
  const overview = useInvestments();
  const { addAsset } = useInvestmentMutations();
  const toast = useToast();
  const active = (overview.data?.portfolios ?? []).filter((p) => p.portfolio.status === 'active');
  const [form, setForm] = useState({ portfolioId: '', name: '', symbol: '' });
  const portfolioId = form.portfolioId || (active[0] ? String(active[0].portfolio.id) : '');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    addAsset.mutate(
      { portfolioId: Number(portfolioId), body: { name: form.name, symbol: form.symbol || null } },
      {
        onSuccess: () => (toast.success(t('أضيف السهم لقائمة المتابعة')), onDone()),
        onError: (err) => toast.error(err instanceof ApiError ? err.message : t('تعذر الحفظ')),
      },
    );
  };
  if (!active.length) return <p className="text-sm text-slate-500">{t('أنشئ محفظة استثمارية أولاً.')}</p>;
  return (
    <Card>
      <form onSubmit={submit} className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-4 sm:items-end sm:p-5">
        <SelectField label={t('المحفظة')} value={portfolioId} onChange={(e) => setForm((f) => ({ ...f, portfolioId: e.target.value }))}>
          {active.map((p) => (
            <option key={p.portfolio.id} value={p.portfolio.id}>
              {p.portfolio.name}
            </option>
          ))}
        </SelectField>
        <TextField label={t('اسم السهم')} required value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
        <TextField label={t('الرمز (اختياري)')} dir="ltr" value={form.symbol} onChange={(e) => setForm((f) => ({ ...f, symbol: e.target.value.toUpperCase() }))} placeholder="COMI" />
        <Button type="submit" loading={addAsset.isPending} disabled={!form.name.trim()}>
          {t('إضافة')}
        </Button>
      </form>
    </Card>
  );
}
