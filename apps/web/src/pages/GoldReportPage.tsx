import { type GoldReportGranularity, type GoldReportPeriod, type GoldReportRow, METAL_PURITIES, type Metal, Money, purityLabel, today } from '@pfm/shared';
import { formatMoney } from '../lib/money';
import { ArrowRight, ChartColumn } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Badge, Card, CardHeader, MoneyText, SectionTitle } from '../components/ui/Card';
import { type Column, DataTable, cardFromColumns } from '../components/ui/DataTable';
import { TextField } from '../components/ui/Field';
import { filterControl, segment, segmented } from '../components/ui/Filters';
import { EmptyState, ErrorState, SkeletonTable } from '../components/ui/States';
import { useGoldReport } from '../features/gold/hooks';
import { useMasterList } from '../features/settings/hooks';
import { StatTile } from '../features/transactions/charts';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatDate, formatDecimal, formatShortDate } from '../lib/format';
import { t as tl } from '@pfm/shared';
import { appLocale } from '@pfm/shared';

type Preset = 'all' | 'month' | 'year' | 'custom';
const PRESETS: { key: Preset; label: string }[] = [
  { key: 'all', label: tl('كل الفترات') },
  { key: 'month', label: tl('هذا الشهر') },
  { key: 'year', label: tl('هذا العام') },
  { key: 'custom', label: tl('فترة محددة') },
];
const GRANULARITY: { key: GoldReportGranularity; label: string }[] = [
  { key: 'day', label: tl('يومي') },
  { key: 'month', label: tl('شهري') },
  { key: 'year', label: tl('سنوي') },
];

const none = <span className="text-xs text-slate-400">—</span>;
const grams = (g: string) => <span className="num">{tl('{0} جم', [formatDecimal(g)])}</span>;
const monthName = new Intl.DateTimeFormat(appLocale('ar-EG'), { month: 'long', year: 'numeric', timeZone: 'UTC' });
const periodLabel = (key: string) => (key.length === 4 ? key : key.length === 7 ? monthName.format(new Date(`${key}-01T00:00:00Z`)) : formatShortDate(key));

/**
 * /gold/report — gold (or silver: ?metal=silver) profit and loss: purchases and
 * sales filtered by period, type, karat and wallet, with totals per day / month
 * / year; what is held now and realized profit are shown apart (realized = net
 * proceeds − cost of what was sold; unrealized = today's value − cost of what
 * is held). One metal at a time — gold and silver are never added together here.
 */
export function GoldReportPage() {
  const [params] = useSearchParams();
  const metal: Metal = params.get('metal') === 'silver' ? 'silver' : 'gold';
  const silver = metal === 'silver';
  const wallets = useMasterList('wallets');
  const [preset, setPreset] = useState<Preset>('all');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [type, setType] = useState<'all' | 'buy' | 'sell'>('all');
  const [karat, setKarat] = useState('');
  const [wallet, setWallet] = useState('all');
  const [granularity, setGranularity] = useState<GoldReportGranularity>('month');

  const d = today();
  const range =
    preset === 'month' ? { from: `${d.slice(0, 7)}-01`, to: d } : preset === 'year' ? { from: `${d.slice(0, 4)}-01-01`, to: d } : preset === 'custom' ? custom : { from: '', to: '' };
  const q = useGoldReport({ metal, from: range.from || undefined, to: range.to || undefined, type, karat: karat || undefined, wallet, granularity });

  const back = (
    <Link to={silver ? '/gold?metal=silver' : '/gold'} className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700 hover:underline dark:text-brand-400">
      <ArrowRight className="size-4" aria-hidden />
      {silver ? tl('الفضة') : tl('الذهب')}
    </Link>
  );

  const filters = (
    <Card className="flex flex-col gap-3 p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <div className={cn(segmented, 'flex-wrap')} role="tablist" aria-label={tl('الفترة')}>
          {PRESETS.map((p) => (
            <button key={p.key} type="button" role="tab" aria-selected={preset === p.key} className={segment(preset === p.key)} onClick={() => setPreset(p.key)}>
              {p.label}
            </button>
          ))}
        </div>
        <div className={segmented} role="tablist" aria-label={tl('التجميع')}>
          {GRANULARITY.map((g) => (
            <button key={g.key} type="button" role="tab" aria-selected={granularity === g.key} className={segment(granularity === g.key)} onClick={() => setGranularity(g.key)}>
              {g.label}
            </button>
          ))}
        </div>
      </div>
      {preset === 'custom' && (
        <div className="grid gap-3 sm:max-w-md sm:grid-cols-2">
          <TextField label={tl('من')} type="date" value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} />
          <TextField label={tl('إلى')} type="date" value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <select aria-label={tl('نوع العملية')} className={filterControl} value={type} onChange={(e) => setType(e.target.value as typeof type)}>
          <option value="all">{tl('الشراء والبيع')}</option>
          <option value="buy">{tl('الشراء فقط')}</option>
          <option value="sell">{tl('البيع فقط')}</option>
        </select>
        <select aria-label={tl('العيار')} className={filterControl} value={karat} onChange={(e) => setKarat(e.target.value)}>
          <option value="">{tl('كل الأعيرة')}</option>
          {METAL_PURITIES[metal].map((k) => (
            <option key={k} value={k}>
              {purityLabel(metal, k)}
            </option>
          ))}
        </select>
        <select aria-label={tl('المحفظة')} className={filterControl} value={wallet} onChange={(e) => setWallet(e.target.value)}>
          <option value="all">{tl('كل المحافظ')}</option>
          <option value="none">{tl('بدون محفظة')}</option>
          {(wallets.data ?? []).map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      </div>
    </Card>
  );

  if (q.isError) {
    return (
      <div className="flex flex-col gap-4">
        {back}
        {filters}
        <Card>
          <ErrorState message={q.error instanceof ApiError ? q.error.message : tl('تعذر تحميل التقرير')} onRetry={() => q.refetch()} />
        </Card>
      </div>
    );
  }
  if (q.isPending) {
    return (
      <div className="flex flex-col gap-4">
        {back}
        {filters}
        <SkeletonTable rows={5} columns={5} />
      </div>
    );
  }
  const r = q.data;
  const t = r.totals;
  const h = r.holdings;

  const rowColumns: Column<GoldReportRow>[] = [
    {
      key: 'date',
      header: tl('التاريخ'),
      sortValue: (x) => x.date,
      render: (x) => (
        <span className="num whitespace-nowrap text-slate-600 dark:text-slate-300" title={formatDate(x.date)}>
          {formatShortDate(x.date)}
        </span>
      ),
    },
    { key: 'kind', header: tl('النوع'), render: (x) => (x.kind === 'buy' ? <Badge tone="info">{tl('شراء')}</Badge> : <Badge tone="success">{tl('بيع')}</Badge>) },
    {
      key: 'weight',
      header: tl('الوزن والعيار'),
      render: (x) => (
        <span className="flex flex-col">
          <span className="font-medium text-slate-800 dark:text-slate-100">{grams(x.weightGrams)}</span>
          <span className="text-[11px] text-slate-400">
            {purityLabel(metal, x.karat)}
            {x.description ? ` · ${x.description}` : ''}
          </span>
        </span>
      ),
    },
    { key: 'unit', header: tl('سعر الجرام'), align: 'end', hideOnMobile: true, render: (x) => <MoneyText value={x.unitPrice} /> },
    {
      key: 'fees',
      header: tl('العمولة / الخصومات'),
      align: 'end',
      hideOnMobile: true,
      render: (x) => (x.fees === null || Money.of(x.fees).isZero() ? none : <MoneyText value={x.fees} className="text-slate-500" />),
    },
    { key: 'gross', header: tl('إجمالي البيع'), align: 'end', hideOnMobile: true, render: (x) => (x.grossAmount === null ? none : <MoneyText value={x.grossAmount} />) },
    {
      key: 'total',
      header: tl('القيمة'),
      align: 'end',
      compare: (a, b) => Money.of(a.total).compare(b.total),
      render: (x) => (
        <span className="flex flex-col items-end">
          <MoneyText value={x.total} className="font-semibold" />
          <span className="text-[11px] text-slate-400">{x.kind === 'buy' ? tl('المدفوع') : tl('صافي المتحصل')}</span>
        </span>
      ),
    },
    {
      key: 'wallet',
      header: tl('المحفظة'),
      hideOnMobile: true,
      render: (x) => (x.walletName ? <span className="text-sm">{x.walletName}</span> : <span className="text-xs text-slate-400">{tl('بدون محفظة — لم يتغير رصيد')}</span>),
    },
    { key: 'cost', header: tl('تكلفة المباع'), align: 'end', hideOnMobile: true, render: (x) => (x.costOfSold === null ? none : <MoneyText value={x.costOfSold} />) },
    {
      key: 'profit',
      header: tl('الربح المحقق'),
      align: 'end',
      render: (x) =>
        x.kind === 'buy' ? (
          none
        ) : x.realizedProfit === null ? (
          <span className="text-xs text-amber-600">{tl('غير متاح')}</span>
        ) : (
          <MoneyText value={x.realizedProfit} signed colored className="font-semibold" />
        ),
    },
  ];
  const periodColumns: Column<GoldReportPeriod>[] = [
    { key: 'key', header: tl('الفترة'), sortValue: (p) => p.key, render: (p) => <span className="font-medium">{periodLabel(p.key)}</span> },
    {
      key: 'buy',
      header: tl('المشتريات'),
      align: 'end',
      render: (p) => (p.purchaseCount === 0 ? none : <span className="flex flex-col items-end"><MoneyText value={p.purchaseCost} /><span className="text-[11px] text-slate-400">{tl('{0} جم', [formatDecimal(p.purchaseGrams)])}</span></span>),
    },
    {
      key: 'sell',
      header: tl('صافي المبيعات'),
      align: 'end',
      render: (p) => (p.saleCount === 0 ? none : <span className="flex flex-col items-end"><MoneyText value={p.netProceeds} /><span className="text-[11px] text-slate-400">{tl('{0} جم', [formatDecimal(p.saleGrams)])}</span></span>),
    },
    { key: 'cost', header: tl('تكلفة المباع'), align: 'end', hideOnMobile: true, render: (p) => (p.saleCount === 0 ? none : <MoneyText value={p.costOfSold} />) },
    { key: 'profit', header: tl('الربح المحقق'), align: 'end', render: (p) => (p.saleCount === 0 ? none : <MoneyText value={p.realizedProfit} signed colored className="font-semibold" />) },
  ];

  return (
    <div className={cn('flex flex-col gap-6', q.isFetching && 'opacity-80 transition-opacity')}>
      {back}
      {filters}

      <section className="flex flex-col gap-3">
        <SectionTitle title={tl('في الفترة المحددة')} subtitle={tl('حسب عوامل التصفية أعلاه')} />
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
          <StatTile label={tl('المشتريات')} hint={tl('{0} عملية · {1} جم', [t.purchaseCount, formatDecimal(t.purchaseGrams)])}>
            <MoneyText value={t.purchaseCost} />
          </StatTile>
          <StatTile label={tl('صافي المبيعات')} hint={tl('{0} عملية · إجمالي {1} − خصومات {2}', [t.saleCount, formatMoney(t.grossProceeds), formatMoney(t.saleFees)])}>
            <MoneyText value={t.netProceeds} />
          </StatTile>
          <StatTile label={silver ? tl('تكلفة الفضة المباعة') : tl('تكلفة الذهب المباع')} hint={tl('{0} جم مباع', [formatDecimal(t.saleGrams)])}>
            <MoneyText value={t.costOfSold} />
          </StatTile>
          <StatTile label={tl('الربح المحقق')} hint={t.unavailableCount ? tl('{0} بيع بلا قطعة معروفة غير محسوب', [t.unavailableCount]) : tl('صافي المتحصل − تكلفة المباع')}>
            <MoneyText value={t.realizedProfit} signed colored />
          </StatTile>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <SectionTitle
          title={tl('الآن')}
          subtitle={silver ? tl('الفضة المملوكة بأسعار اليوم، وكل الربح المحقق حتى الآن — لا يتأثران بعوامل التصفية') : tl('الذهب المملوك بأسعار اليوم، وكل الربح المحقق حتى الآن — لا يتأثران بعوامل التصفية')}
        />
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-5">
          <StatTile label={silver ? tl('الفضة المملوكة') : tl('الذهب المملوك')} hint={<>{tl('التكلفة')}{' '}<MoneyText value={h.totalInvested} /></>}>
            {grams(h.totalGrams)}
          </StatTile>
          <StatTile label={tl('القيمة الحالية التقديرية')} hint={h.unvaluedCount ? tl('منها {0} بسعر الشراء لقطع بلا سعر', [formatMoney(h.unpricedCost)]) : undefined}>
            <MoneyText value={h.estimatedCurrentValue} />
          </StatTile>
          <StatTile label={tl('الربح غير المحقق')} hint={tl('القيمة الحالية − تكلفة المملوك (القطع المُقيّمة)')}>
            <MoneyText value={h.totalProfit} signed colored />
          </StatTile>
          <StatTile label={tl('الربح المحقق (كل الفترات)')} hint={tl('{0} عملية بيع', [r.realizedAllTime.saleCount])}>
            <MoneyText value={r.realizedAllTime.realizedProfit} signed colored />
          </StatTile>
          <StatTile label={tl('الأداء الإجمالي')} hint={tl('المحقق + غير المحقق')}>
            <MoneyText value={r.combinedProfit} signed colored />
          </StatTile>
        </div>
      </section>

      <Card>
        <CardHeader title={granularity === 'day' ? tl('الملخص اليومي') : granularity === 'month' ? tl('الملخص الشهري') : tl('الملخص السنوي')} subtitle={tl('المشتريات والمبيعات والربح المحقق لكل فترة')} icon={<ChartColumn className="size-4" />} />
        <DataTable rows={r.periods} columns={periodColumns} mobile={cardFromColumns(periodColumns, { title: 'key', value: 'profit' })} rowKey={(p) => p.key} pageSize={12} initialSort={{ key: 'key', dir: 'desc' }} empty={<EmptyState compact title={tl('لا توجد عمليات في هذه الفترة')} />} />
      </Card>

      <Card>
        <CardHeader title={tl('العمليات')} subtitle={tl('كل عملية شراء وبيع مطابقة، مع المحفظة وتكلفة المباع والربح المحقق لكل بيع')} />
        <DataTable
          rows={r.rows}
          columns={rowColumns}
          mobile={cardFromColumns(rowColumns, { title: 'weight', subtitle: 'date', value: 'total' })}
          rowKey={(x) => `${x.kind}-${x.id}`}
          pageSize={20}
          initialSort={{ key: 'date', dir: 'desc' }}
          empty={<EmptyState icon={<ChartColumn className="size-7" />} title={tl('لا توجد عمليات مطابقة')} description={tl('غيّر الفترة أو عوامل التصفية.')} />}
        />
      </Card>
    </div>
  );
}
