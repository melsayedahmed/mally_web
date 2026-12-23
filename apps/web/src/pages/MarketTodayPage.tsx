import { type MarketTodayStock, industryLabel, normalizeName, sectorLabel, t, today } from '@pfm/shared';
import { ArrowDown, ArrowUp, ArrowUpDown, Minus, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge, Card, CardHeader } from '../components/ui/Card';
import { SelectField } from '../components/ui/Field';
import { Pager, usePaged } from '../components/ui/Pager';
import { EmptyState, ErrorState, SkeletonTable } from '../components/ui/States';
import { useMarketToday } from '../features/investments/market-data-hooks';
import { InvestmentSectionNav } from '../features/investments/section-nav';
import { PercentPill, formatPrice } from '../features/investments/ui';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatShortDate, formatTimestamp } from '../lib/format';

type Filter = 'all' | 'up' | 'down' | 'flat' | 'held';
type SortKey = 'name' | 'price' | 'change' | 'volume';

const direction = (s: MarketTodayStock) => (s.changePercent === null ? 0 : Math.sign(Number(s.changePercent)));
const nameOf = (s: MarketTodayStock) => s.nameAr ?? s.nameEn ?? s.symbol;
/** "11:45", "إغلاق", or the day for an earlier session. */
const when = (s: { date: string; time: string | null }) => (s.date !== today() ? (s.time ? `${formatShortDate(s.date)} ${s.time}` : t('إغلاق {0}', [formatShortDate(s.date)])) : (s.time ?? t('إغلاق')));

/**
 * /investments/market — the market today: every listed EGX stock with what it did since the last close (was, is now,
 * the change and its percent), and the main indices. Read automatically about every 15 minutes during the session and
 * after the close; the source is named on the page.
 */
export function MarketTodayPage() {
  const q = useMarketToday();
  const [text, setText] = useState('');
  const [sector, setSector] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'change', dir: -1 });
  const stocks = useMemo(() => q.data?.stocks ?? [], [q.data]);
  const sectors = useMemo(() => [...new Set(stocks.map((s) => s.sector).filter((x): x is string => !!x))].sort((a, b) => (sectorLabel(a) ?? a).localeCompare(sectorLabel(b) ?? b)), [stocks]);
  const rows = useMemo(() => {
    const needle = normalizeName(text);
    const list = stocks.filter(
      (s) =>
        (!needle || normalizeName(`${s.symbol} ${s.nameAr ?? ''} ${s.nameEn ?? ''}`).includes(needle)) &&
        (!sector || s.sector === sector) &&
        (filter === 'all' || (filter === 'held' ? s.held : filter === 'up' ? direction(s) > 0 : filter === 'down' ? direction(s) < 0 : direction(s) === 0)),
    );
    const value = (s: MarketTodayStock) => (sort.key === 'price' ? Number(s.price) : sort.key === 'volume' ? Number(s.volume ?? -1) : sort.key === 'change' ? Number(s.changePercent ?? -1e9) : 0);
    return [...list].sort((a, b) => (sort.key === 'name' ? nameOf(a).localeCompare(nameOf(b)) * sort.dir : (value(a) - value(b)) * sort.dir || a.symbol.localeCompare(b.symbol)));
  }, [stocks, text, sector, filter, sort]);
  const { visible, pager } = usePaged(rows, { initialSize: 50, resetKey: `${text}|${sector}|${filter}|${sort.key}|${sort.dir}` });
  const counts = { up: stocks.filter((s) => direction(s) > 0).length, down: stocks.filter((s) => direction(s) < 0).length, flat: stocks.filter((s) => direction(s) === 0).length };
  const sortBy = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: key === 'name' ? 1 : -1 }));
  const SortHead = ({ k, label, className }: { k: SortKey; label: string; className?: string }) => (
    <th scope="col" className={cn('px-3 py-2 font-semibold', className)} aria-sort={sort.key === k ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="inline-flex items-center gap-1 hover:text-slate-800 dark:hover:text-slate-200" onClick={() => sortBy(k)}>
        {label}
        {sort.key === k ? sort.dir === 1 ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden /> : <ArrowUpDown className="size-3 opacity-40" aria-hidden />}
      </button>
    </th>
  );

  return (
    <div className="flex flex-col gap-5">
      <InvestmentSectionNav />
      <div>
        <h1 className="text-xl font-bold text-slate-900 dark:text-white">{t('السوق اليوم')}</h1>
        <p className="mt-1 text-sm text-slate-500">{t('كل الأسهم المقيدة في البورصة المصرية: كان بكام، بقى بكام، وطلع أو نزل كام في المية.')}</p>
        {q.data?.source && q.data.fetchedAt && (
          <p className="mt-1 text-xs text-slate-500">
            {t('المصدر: {0} · متأخر حوالي {1} دقيقة · آخر تحديث {2}', [q.data.source, String(q.data.delayMinutes), formatTimestamp(q.data.fetchedAt)])}
          </p>
        )}
      </div>

      {q.isPending ? (
        <SkeletonTable rows={8} columns={6} />
      ) : q.isError ? (
        <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر التحميل')} onRetry={() => void q.refetch()} />
      ) : !stocks.length ? (
        <EmptyState icon={<Search />} title={t('لسه مفيش أسعار للسوق')} description={t('الأسعار بتتجاب تلقائياً كل 15 دقيقة أثناء الجلسة (الأحد للخميس) وبعد الإغلاق — هتظهر هنا بعد أول تحديث.')} />
      ) : (
        <>
          {q.data.indices.length > 0 && (
            <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {q.data.indices.map((i) => (
                <li key={i.id} className="rounded-2xl bg-white p-3 ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
                  <p className="text-xs font-semibold text-slate-500" dir="ltr">
                    {i.name}
                  </p>
                  <p className="num mt-1 text-lg font-bold text-slate-900 dark:text-white">{formatPrice(i.price)}</p>
                  <p className="mt-1 flex items-center justify-between gap-2 text-xs text-slate-500">
                    <PercentPill percent={i.changePercent} />
                    <span>{when(i)}</span>
                  </p>
                </li>
              ))}
            </ul>
          )}

          <Card>
            <CardHeader title={t('الأسهم ({0})', [stocks.length])} subtitle={t('{0} طالع · {1} نازل · {2} ثابت', [String(counts.up), String(counts.down), String(counts.flat)])} />
            <div className="flex flex-wrap items-end gap-3 px-4 pb-3 sm:px-5">
              <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm font-medium text-slate-700 dark:text-slate-300">
                {t('بحث')}
                <input
                  type="search"
                  className="w-full rounded-lg border-0 bg-white px-3 py-2 text-sm ring-1 ring-inset ring-slate-300 placeholder:text-slate-400 focus:ring-2 focus:ring-inset focus:ring-emerald-600 dark:bg-slate-950 dark:text-white dark:ring-slate-700"
                  placeholder={t('اسم السهم أو رمزه')}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              </label>
              <div className="w-56">
                <SelectField label={t('القطاع')} value={sector} onChange={(e) => setSector(e.target.value)}>
                  <option value="">{t('كل القطاعات')}</option>
                  {sectors.map((s) => (
                    <option key={s} value={s}>
                      {sectorLabel(s)}
                    </option>
                  ))}
                </SelectField>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 px-4 pb-3 text-sm sm:px-5">
              {(
                [
                  ['all', t('الكل')],
                  ['up', t('طالعة')],
                  ['down', t('نازلة')],
                  ['flat', t('ثابتة')],
                  ['held', t('في محافظي')],
                ] as const
              ).map(([k, label]) => (
                <button key={k} type="button" onClick={() => setFilter(k)} aria-pressed={filter === k} className={filter === k ? 'rounded-full bg-brand-600 px-3 py-1 text-white' : 'rounded-full bg-white px-3 py-1 ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-700'}>
                  {label}
                </button>
              ))}
            </div>

            {rows.length === 0 ? (
              <EmptyState compact icon={<Minus />} title={t('مفيش أسهم مطابقة')} />
            ) : (
              <>
                {/* Phones: one line per stock. */}
                <ul className="divide-y divide-slate-100 sm:hidden dark:divide-slate-800">
                  {visible.map((s) => (
                    <li key={s.symbol} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                      <div className="min-w-0">
                        <p className="truncate font-semibold" dir="auto">
                          {nameOf(s)}
                        </p>
                        <p className="flex items-center gap-1.5 text-xs text-slate-500">
                          <span dir="ltr">{s.symbol}</span>
                          {s.held && <Badge tone="brand">{t('في محافظك')}</Badge>}
                          <span>{when(s)}</span>
                        </p>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <span className="num font-semibold">{formatPrice(s.price)}</span>
                        <PercentPill percent={s.changePercent} />
                      </div>
                    </li>
                  ))}
                </ul>
                <div className="hidden overflow-x-auto sm:block">
                  <table className="w-full min-w-[56rem] text-sm">
                    <thead className="bg-slate-50 text-start text-xs text-slate-500 dark:bg-slate-900/60">
                      <tr>
                        <SortHead k="name" label={t('السهم')} className="text-start" />
                        <th scope="col" className="px-3 py-2 text-start font-semibold">
                          {t('القطاع')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-start font-semibold">
                          {t('كان')}
                        </th>
                        <SortHead k="price" label={t('بقى')} className="text-start" />
                        <th scope="col" className="px-3 py-2 text-start font-semibold">
                          {t('التغير')}
                        </th>
                        <SortHead k="change" label={t('النسبة')} className="text-start" />
                        <SortHead k="volume" label={t('الحجم')} className="text-start" />
                        <th scope="col" className="px-3 py-2 text-start font-semibold">
                          {t('الوقت')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {visible.map((s) => (
                        <tr key={s.symbol}>
                          <th scope="row" className="px-3 py-2 text-start font-medium">
                            <span className="block" dir="auto">
                              {nameOf(s)}
                            </span>
                            <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs font-normal text-slate-500">
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300" dir="ltr">
                                {s.symbol}
                              </span>
                              {s.held && <Badge tone="brand">{t('في محافظك')}</Badge>}
                            </span>
                          </th>
                          <td className="px-3 py-2 text-xs text-slate-600 dark:text-slate-300">
                            {sectorLabel(s.sector) ?? '—'}
                            {s.industry && industryLabel(s.industry) !== sectorLabel(s.sector) && <span className="block text-slate-400">{industryLabel(s.industry)}</span>}
                          </td>
                          <td className="num px-3 py-2 whitespace-nowrap text-slate-500">{s.previousClose ? formatPrice(s.previousClose) : '—'}</td>
                          <td className="num px-3 py-2 font-semibold whitespace-nowrap">{formatPrice(s.price)}</td>
                          <td className={cn('num px-3 py-2 whitespace-nowrap', direction(s) > 0 ? 'text-emerald-700 dark:text-emerald-400' : direction(s) < 0 ? 'text-rose-700 dark:text-rose-400' : 'text-slate-500')} dir="ltr">
                            {s.change === null ? '—' : `${Number(s.change) > 0 ? '+' : ''}${formatPrice(s.change)}`}
                          </td>
                          <td className="px-3 py-2">
                            <PercentPill percent={s.changePercent} />
                          </td>
                          <td className="num px-3 py-2 whitespace-nowrap text-slate-500">{s.volume ? Number(s.volume).toLocaleString('en-US') : '—'}</td>
                          <td className="px-3 py-2 text-xs whitespace-nowrap text-slate-500">{when(s)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="px-4 pb-3 sm:px-5">
                  <Pager {...pager} />
                </div>
              </>
            )}
          </Card>
          <p className="text-xs text-slate-500">
            {t('الأسعار للمتابعة بس ومتأخرة حوالي 15 دقيقة عن السوق — مش للتداول اللحظي. «كان» هو إغلاق الجلسة اللي قبلها، والحجم بيظهر بعد الإغلاق. الأسماء والقطاعات من المصدر، وسجل آخر 6 شهور من stockanalysis.com.')}
          </p>
        </>
      )}
    </div>
  );
}
