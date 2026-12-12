import { DEFAULT_PURITY, FinanceDecimal, type GoldKarat, type GoldSaleItem, type GoldTransactionItem, type GoldWeightPriceItem, METAL_LABELS, METALS, type Metal, Money, purityLabel } from '@pfm/shared';
import { formatMoney } from '../lib/money';
import { Calculator, ChartColumn, Coins, HandCoins, Info, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Button } from '../components/ui/Button';
import { Badge, Card, CardHeader, MoneyText } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { type Column, DataTable, cardFromColumns } from '../components/ui/DataTable';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { GoldCalculatorPanel, GoldCalculatorTable, type PurchaseInitial } from '../features/gold/calculator';
import { GoldPurchaseModal, MarketPriceModal, WeightPriceModal, priceSourceNote } from '../features/gold/forms';
import { GoldPriceHistoryPanel } from '../features/gold/price-history';
import { useGold, useGoldCalculator, useGoldMutations, useWeightPrices } from '../features/gold/hooks';
import { GoldSaleModal, pieceLabel } from '../features/gold/sale-form';
import { StatTile } from '../features/transactions/charts';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatDate, formatDecimal, formatShortDate } from '../lib/format';
import { t as tl } from '@pfm/shared';
import { FirstUseHint } from '../features/hints/FirstUseHint';

const grams = (g: string) => <span className="num">{tl('{0} جم', [formatDecimal(g)])}</span>;
const none = <span className="text-xs text-slate-400">—</span>;

/**
 * Gold & silver (الذهب والفضة): one page, a tab per metal (?metal=silver).
 * Each metal has its own pieces, sales, prices and totals — never mixed.
 * Gold keeps its calculator and weight list; silver is valued by weight at
 * the latest price recorded for its fineness.
 */
export function GoldPage() {
  const [params, setParams] = useSearchParams();
  const metal: Metal = params.get('metal') === 'silver' ? 'silver' : 'gold';
  const choose = (m: Metal) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (m === 'gold') next.delete('metal');
        else next.set('metal', m);
        return next;
      },
      { replace: true },
    );
  return (
    <div className="flex flex-col gap-5">
      <div role="tablist" aria-label={tl('المعدن')} className="inline-flex w-fit gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800/70">
        {METALS.map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            id={`metal-tab-${m}`}
            aria-selected={metal === m}
            aria-controls="metal-panel"
            onClick={() => choose(m)}
            className={cn(
              'inline-flex h-9 items-center gap-2 rounded-lg px-4 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50',
              metal === m ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white' : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200',
            )}
          >
            <span aria-hidden className={cn('size-2.5 rounded-full', m === 'gold' ? 'bg-amber-400' : 'bg-slate-400')} />
            {METAL_LABELS[m]}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="metal-panel" aria-labelledby={`metal-tab-${metal}`}>
        <MetalPage key={metal} metal={metal} />
      </div>
    </div>
  );
}

function MetalPage({ metal }: { metal: Metal }) {
  const silver = metal === 'silver';
  const toast = useToast();
  const q = useGold(metal);
  const weights = useWeightPrices();
  const { remove, removeSale, removeWeightPrice } = useGoldMutations();
  // The calculator's karat (each karat has its own rows and price).
  const [calcKarat, setCalcKarat] = useState<GoldKarat>(24);
  const calculator = useGoldCalculator(calcKarat);
  const [purchaseForm, setPurchaseForm] = useState<{ purchase?: GoldTransactionItem; initial?: PurchaseInitial } | null>(null);
  // The calculator row in use (by id: edits to the row apply to the next calculation).
  const [rowId, setRowId] = useState<number | null>(null);
  const activeRow = calculator.data?.rows.find((r) => r.id === rowId) ?? null;
  const [weightForm, setWeightForm] = useState<{ initial?: Partial<GoldWeightPriceItem> } | null>(null);
  const [marketForm, setMarketForm] = useState(false);
  const [toDelete, setToDelete] = useState<GoldTransactionItem | null>(null);
  const [weightToDelete, setWeightToDelete] = useState<GoldWeightPriceItem | null>(null);
  const [saleForm, setSaleForm] = useState<{ sale?: GoldSaleItem; pieceId?: number } | null>(null);
  const [saleToDelete, setSaleToDelete] = useState<GoldSaleItem | null>(null);

  if (q.isPending) {
    return (
      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
        {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
          <Card key={i} className="px-5 py-4">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="mt-3 h-7 w-28" />
          </Card>
        ))}
      </div>
    );
  }
  if (q.isError) {
    return (
      <Card>
        <ErrorState message={q.error instanceof ApiError ? q.error.message : tl('حدث خطأ غير متوقع')} onRetry={() => q.refetch()} />
      </Card>
    );
  }

  const { transactions, summary: s, latestPrices, sales, realized } = q.data;
  // The price in "current price" (the server's choice: the latest 24K gold / 999 silver, else the first karat recorded).
  const currentShown = latestPrices.find((p) => p.karat === DEFAULT_PURITY[metal]) ?? latestPrices[0] ?? null;
  const isHeld = (t: GoldTransactionItem) => !new FinanceDecimal(t.remainingGrams).isZero();
  const anyHeld = transactions.some(isHeld);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast.success(ok);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : tl('تعذر تنفيذ العملية'));
    }
  };

  const columns: Column<GoldTransactionItem>[] = [
    {
      key: 'date',
      header: tl('التاريخ'),
      sortValue: (t) => t.date,
      render: (t) => (
        <span className="num whitespace-nowrap text-slate-600 dark:text-slate-300" title={formatDate(t.date)}>
          {formatShortDate(t.date)}
        </span>
      ),
    },
    {
      key: 'weight',
      header: tl('الوزن'),
      // Exact decimal comparison of gram weights (3 dp).
      compare: (a, b) => new FinanceDecimal(a.weightGrams).comparedTo(b.weightGrams),
      render: (t) => (
        <span className="flex flex-col">
          <span className="font-medium text-slate-800 dark:text-slate-100">{grams(t.weightGrams)}</span>
          <span className="text-[11px] text-slate-400">
            {purityLabel(t.metal, t.karat)}
            {t.description ? ` · ${t.description}` : ''}
          </span>
          {t.saleCount > 0 &&
            (isHeld(t) ? (
              <span className="text-[11px] text-amber-700 dark:text-amber-300">
                {tl('بِيع {0} جم · يتبقى {1} جم', [formatDecimal(t.soldGrams), formatDecimal(t.remainingGrams)])}
              </span>
            ) : (
              <span className="mt-0.5">
                <Badge tone="neutral" dot={false}>
                  {tl('بِيعت بالكامل')}
                </Badge>
              </span>
            ))}
        </span>
      ),
    },
    { key: 'price', header: tl('سعر الشراء'), align: 'end', compare: (a, b) => Money.of(a.purchasePrice).compare(b.purchasePrice), render: (t) => <MoneyText value={t.purchasePrice} className="font-semibold" /> },
    { key: 'ppg', header: tl('سعر الجرام'), align: 'end', hideOnMobile: true, render: (t) => <MoneyText value={t.pricePerGram} /> },
    { key: 'gold', header: silver ? tl('سعر الفضة وقت الشراء') : tl('سعر الذهب وقت الشراء'), align: 'end', hideOnMobile: true, render: (t) => (t.goldPricePerGram === null ? none : <MoneyText value={t.goldPricePerGram} className="text-slate-500" />) },
    {
      key: 'commission',
      header: tl('العمولة'),
      align: 'end',
      hideOnMobile: true,
      render: (t) =>
        t.commission === null || t.commissionPerGram === null ? (
          none
        ) : (
        <span className="flex flex-col items-end">
          <MoneyText value={t.commission} />
          <span className="text-[11px] text-slate-400">
            <MoneyText value={t.commissionPerGram} />{tl('/جم')}
          </span>
        </span>
      ),
    },
    {
      key: 'sale',
      header: tl('قيمة البيع الحالية'),
      align: 'end',
      render: (t) =>
        !isHeld(t) ? (
          none
        ) : t.saleValue === null ? (
          <span className="text-xs text-amber-600">{silver ? tl('لا يوجد سعر لهذا العيار — محسوبة بسعر الشراء') : tl('لا يوجد سعر لهذا الوزن — محسوبة بسعر الشراء')}</span>
        ) : (
          <span className="flex flex-col items-end">
            <MoneyText value={t.saleValue} className="font-semibold" />
            <span className="text-[11px] text-slate-400">
              {t.valueSource === 'calculator' ? tl('من حاسبة الذهب') : t.valueSource === 'market_price' ? tl('بآخر سعر يدوي لعيارها') : tl('من قائمة الأوزان')}
            </span>
          </span>
        ),
    },
    {
      key: 'profit',
      header: tl('الربح'),
      align: 'end',
      compare: (a, b) => (a.profit === null ? -1 : b.profit === null ? 1 : Money.of(a.profit).compare(b.profit)),
      render: (t) =>
        t.profit === null ? (
          none
        ) : (
          <span className="flex flex-col items-end">
            <MoneyText value={t.profit} signed colored className="font-semibold" />
            {t.profitPercent !== null && <span className="num text-[11px] text-slate-400">{t.profitPercent}%</span>}
          </span>
        ),
    },
    {
      key: 'actions',
      header: '',
      align: 'end',
      render: (t) => (
        <div className="flex justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
          {isHeld(t) && (
            <Button size="sm" variant="ghost" aria-label={tl('بيع من {0} جم', [formatDecimal(t.weightGrams)])} title={tl('بيع')} onClick={() => setSaleForm({ pieceId: t.id })} icon={<HandCoins className="size-4" />} />
          )}
          <Button size="sm" variant="ghost" aria-label={tl('تعديل')} title={tl('تعديل')} onClick={() => setPurchaseForm({ purchase: t })} icon={<Pencil className="size-4" />} />
          <Button
            size="sm"
            variant="ghost"
            aria-label={tl('حذف')}
            title={t.saleCount ? tl('لهذه القطعة عمليات بيع؛ احذفها أولاً') : tl('حذف')}
            disabled={t.saleCount > 0}
            onClick={() => setToDelete(t)}
            icon={<Trash2 className="size-4" />}
          />
        </div>
      ),
    },
  ];

  const saleColumns: Column<GoldSaleItem>[] = [
    {
      key: 'date',
      header: tl('التاريخ'),
      sortValue: (t) => t.date,
      render: (t) => (
        <span className="num whitespace-nowrap text-slate-600 dark:text-slate-300" title={formatDate(t.date)}>
          {formatShortDate(t.date)}
        </span>
      ),
    },
    {
      key: 'weight',
      header: tl('المباع'),
      render: (t) => (
        <span className="flex flex-col">
          <span className="font-medium text-slate-800 dark:text-slate-100">{grams(t.weightGrams)}</span>
          <span className="text-[11px] text-slate-400">{t.source ? tl('من {0}', [pieceLabel({ ...t.source, metal: t.metal, karat: t.karat })]) : tl('قطعة غير محددة')}</span>
        </span>
      ),
    },
    { key: 'gross', header: tl('إجمالي البيع'), align: 'end', hideOnMobile: true, render: (t) => <MoneyText value={t.grossProceeds} /> },
    { key: 'fees', header: tl('الخصومات'), align: 'end', hideOnMobile: true, render: (t) => (Money.of(t.saleFees).isZero() ? none : <MoneyText value={t.saleFees} className="text-slate-500" />) },
    { key: 'net', header: tl('صافي المتحصل'), align: 'end', compare: (a, b) => Money.of(a.netProceeds).compare(b.netProceeds), render: (t) => <MoneyText value={t.netProceeds} className="font-semibold" /> },
    { key: 'cost', header: tl('تكلفة المباع'), align: 'end', hideOnMobile: true, render: (t) => (t.costOfSold === null ? none : <MoneyText value={t.costOfSold} />) },
    {
      key: 'profit',
      header: tl('الربح المحقق'),
      align: 'end',
      render: (t) =>
        t.realizedProfit === null ? (
          <span className="text-xs text-amber-600">{tl('غير متاح — القطعة غير معروفة')}</span>
        ) : (
          <span className="flex flex-col items-end">
            <MoneyText value={t.realizedProfit} signed colored className="font-semibold" />
            {t.realizedPercent !== null && <span className="num text-[11px] text-slate-400">{t.realizedPercent}%</span>}
          </span>
        ),
    },
    { key: 'wallet', header: tl('المحفظة'), hideOnMobile: true, render: (t) => (t.walletName ? <span className="text-sm">{t.walletName}</span> : <span className="text-xs text-slate-400">{tl('بدون محفظة')}</span>) },
    {
      key: 'actions',
      header: '',
      align: 'end',
      render: (t) => (
        <div className="flex justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="ghost" aria-label={tl('تعديل البيع')} title={tl('تعديل')} onClick={() => setSaleForm({ sale: t })} icon={<Pencil className="size-4" />} />
          <Button size="sm" variant="ghost" aria-label={tl('حذف البيع')} title={tl('حذف')} onClick={() => setSaleToDelete(t)} icon={<Trash2 className="size-4" />} />
        </div>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <FirstUseHint id="metals" />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="flex max-w-3xl items-start gap-2 text-sm leading-6 text-slate-500">
          <Info className="mt-1 size-4 shrink-0 text-brand-600" />
          {silver
            ? tl('الفضة استثمار وليست مصروفاً استهلاكياً، وتُتابع منفصلة عن الذهب بأسعارها الخاصة. قيمة كل قطعة = وزنها × آخر سعر بيع سجلته لنفس عيارها (999، 925، …)؛ القطعة التي لا يوجد سعر لعيارها تُحسب بسعر شرائها ولا يُخترع لها سعر، ولا تدخل في الربح. لا يُستخدم سعر الذهب للفضة أبداً.')
            : tl('الذهب استثمار وليس مصروفاً استهلاكياً. قيمة البيع الحالية لكل قطعة عيار 24 هي سعر البيع في حاسبة الذهب لنفس الوزن تماماً، وإلا من قائمة أسعار الأوزان؛ القطعة التي لا يوجد سعر لوزنها تُحسب بسعر شرائها ولا يُخترع لها سعر، ولا تدخل في الربح. عند البيع من قطعة يُقيَّم المتبقي منها بوزنه المتبقي.')}
        </p>
        <div className="flex flex-wrap gap-2">
          <Link
            to={silver ? '/gold/report?metal=silver' : '/gold/report'}
            className="inline-flex h-10 items-center gap-2 rounded-xl px-3.5 text-sm font-semibold text-brand-700 ring-1 ring-inset ring-slate-200 hover:bg-slate-50 dark:text-brand-400 dark:ring-slate-700 dark:hover:bg-slate-800"
          >
            <ChartColumn className="size-4" aria-hidden />
            {tl('تقرير الأرباح')}
          </Link>
          <Button variant="secondary" onClick={() => setMarketForm(true)}>
            {silver ? tl('سعر الفضة اليوم') : tl('سعر الذهب اليوم')}
          </Button>
          <Button variant="secondary" icon={<HandCoins className="size-4" />} disabled={!anyHeld} title={anyHeld ? undefined : tl('لا توجد قطع متاحة للبيع')} onClick={() => setSaleForm({})}>
            {silver ? tl('بيع فضة') : tl('بيع ذهب')}
          </Button>
          <Button icon={<Plus className="size-4" />} onClick={() => setPurchaseForm({})}>
            {silver ? tl('شراء فضة') : tl('شراء ذهب')}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
        <StatTile label={tl('الجرامات المملوكة')}>{grams(s.totalGrams)}</StatTile>
        <StatTile label={silver ? tl('تكلفة الفضة المملوكة') : tl('تكلفة الذهب المملوك')} hint={realized.saleCount ? tl('بعد خصم تكلفة ما بِيع') : undefined}>
          <MoneyText value={s.totalInvested} />
        </StatTile>
        <StatTile
          label={tl('القيمة الحالية التقديرية')}
          hint={s.unvaluedCount ? tl('منها {0} بسعر الشراء لـ {1} عملية ({2} جم) بلا سعر', [formatMoney(s.unpricedCost), s.unvaluedCount, formatDecimal(s.unvaluedGrams)]) : undefined}
        >
          <MoneyText value={s.estimatedCurrentValue} />
        </StatTile>
        <StatTile label={tl('الربح غير المحقق')} hint={s.profitPercent !== null ? tl('{0}% من تكلفة القطع المُقيّمة · بأسعار اليوم', [s.profitPercent]) : tl('بأسعار اليوم')}>
          <MoneyText value={s.totalProfit} signed colored />
        </StatTile>
        <StatTile
          label={tl('الربح المحقق')}
          hint={
            realized.saleCount
              ? tl('{0} عملية بيع{1}', [realized.saleCount, realized.unavailableCount ? tl(' · {0} بلا تكلفة معروفة غير محسوبة', [realized.unavailableCount]) : ''])
              : tl('لا توجد مبيعات بعد')
          }
        >
          <MoneyText value={realized.realizedProfit} signed colored />
        </StatTile>
        <StatTile label={tl('متوسط سعر الشراء/جرام')}>{s.averagePricePerGram === null ? none : <MoneyText value={s.averagePricePerGram} />}</StatTile>
        <StatTile
          label={silver ? tl('سعر الفضة الحالي/جرام') : tl('سعر الذهب الحالي/جرام')}
          hint={currentShown ? `${purityLabel(metal, currentShown.karat)} · ${priceSourceNote(currentShown)}` : priceSourceNote(null)}
        >
          {s.currentGoldPrice === null ? none : <MoneyText value={s.currentGoldPrice} />}
        </StatTile>
        <StatTile label={tl('القطع المملوكة')} hint={transactions.length > s.transactionCount ? tl('من {0} قطعة مشتراة', [transactions.length]) : undefined}>
          <span className="num">{s.transactionCount}</span>
        </StatTile>
      </div>

      <GoldPriceHistoryPanel metal={metal} />

      <Card>
        <CardHeader
          title={silver ? tl('مشتريات الفضة') : tl('مشتريات الذهب')}
          subtitle={tl('سعر الجرام = سعر الشراء ÷ الوزن · العمولة/جرام = سعر الجرام − سعر الذهب وقت الشراء · القيمة والربح غير المحقق للجزء الذي لم يُبع من كل قطعة')}
        />
        <DataTable
          rows={transactions}
          columns={columns}
          mobile={cardFromColumns(columns, { title: 'weight', subtitle: 'date', value: 'sale' })}
          rowKey={(t) => t.id}
          pageSize={15}
          searchText={(t) => `${t.description ?? ''} ${t.weightGrams} ${t.notes ?? ''}`}
          searchPlaceholder={tl('بحث بالوصف أو الوزن…')}
          initialSort={{ key: 'date', dir: 'desc' }}
          onRowClick={(t) => setPurchaseForm({ purchase: t })}
          empty={
            <EmptyState
              icon={<Coins className="size-7" />}
              title={silver ? tl('لا توجد مشتريات فضة') : tl('لا توجد مشتريات ذهب')}
              description={tl('سجّل مشترياتك لتتابع قيمتها الحالية وربحك.')}
              action={
                <Button icon={<Plus className="size-4" />} onClick={() => setPurchaseForm({})}>
                  {silver ? tl('شراء فضة') : tl('شراء ذهب')}
                </Button>
              }
            />
          }
        />
      </Card>

      {sales.length > 0 && (
        <Card>
          <CardHeader
            title={silver ? tl('مبيعات الفضة') : tl('مبيعات الذهب')}
            subtitle={tl('صافي المتحصل = إجمالي البيع − الخصومات · تكلفة المباع = تكلفة القطعة × الوزن المباع ÷ وزنها · الربح المحقق = صافي المتحصل − تكلفة المباع')}
          />
          <DataTable
            rows={sales}
            columns={saleColumns}
            mobile={cardFromColumns(saleColumns, { title: 'weight', subtitle: 'date', value: 'net' })}
            rowKey={(t) => t.id}
            pageSize={10}
            initialSort={{ key: 'date', dir: 'desc' }}
            onRowClick={(t) => setSaleForm({ sale: t })}
            empty={null}
          />
        </Card>
      )}

      {!silver && (
        <>
          <GoldCalculatorTable
            karat={calcKarat}
            onKaratChange={(k) => {
              setCalcKarat(k);
              setRowId(null);
            }}
            selectedId={activeRow?.id ?? null}
            actions={{ onUse: (r) => setRowId(r.id), onBuy: (initial) => setPurchaseForm({ initial }), onSetPrice: () => setMarketForm(true) }}
          />

          <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <GoldCalculatorPanel
              key={calcKarat}
              karat={calcKarat}
              latest={latestPrices}
              prices={calculator.data?.prices ?? null}
              row={activeRow}
              onUnlink={() => setRowId(null)}
              onSaveWeightPrice={(weightGrams, salePrice) => setWeightForm({ initial: { weightGrams, salePrice } })}
              onBuy={(initial) => setPurchaseForm({ initial })}
            />

            <Card>
              <CardHeader
                title={tl('أسعار البيع حسب الوزن')}
                subtitle={tl('للأوزان أو الأعيرة غير الموجودة في حاسبة الذهب (مطابقة الوزن والعيار تماماً)')}
                actions={
                  <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setWeightForm({})}>
                    {tl('إضافة')}
                  </Button>
                }
              />
              {weights.isPending ? (
                <div className="p-5">
                  <Skeleton className="h-24" />
                </div>
              ) : !weights.data?.length ? (
                <EmptyState icon={<Calculator className="size-7" />} title={tl('لا توجد أسعار أوزان')} description={tl('أضف سعر البيع الحالي لكل وزن تملكه (مثل جنيه 8 جم).')} />
              ) : (
                <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                  {weights.data.map((w) => (
                    <li key={w.id} className="flex items-center gap-3 px-5 py-3 text-sm">
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium text-slate-800 dark:text-slate-100">
                          {w.label ?? grams(w.weightGrams)} {w.label && <span className="text-xs font-normal text-slate-500">({grams(w.weightGrams)})</span>}
                        </span>
                        <span className="text-xs text-slate-500">
                          {tl('عيار {0} · يطابق', [w.karat])}{' '}<span className="num">{w.matchedTransactions}</span>{' '}{tl('عملية')}
                        </span>
                      </span>
                      <MoneyText value={w.salePrice} className="font-semibold" />
                      <Button size="sm" variant="ghost" aria-label={tl('تعديل')} title={tl('تعديل')} onClick={() => setWeightForm({ initial: w })} icon={<Pencil className="size-4" />} />
                      <Button size="sm" variant="ghost" aria-label={tl('حذف')} title={tl('حذف')} onClick={() => setWeightToDelete(w)} icon={<Trash2 className="size-4" />} />
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </>
      )}

      {purchaseForm && (
        <GoldPurchaseModal key={purchaseForm.purchase?.id ?? 'new'} metal={metal} purchase={purchaseForm.purchase} initial={purchaseForm.initial} latestPrices={latestPrices} onClose={() => setPurchaseForm(null)} />
      )}
      {weightForm && <WeightPriceModal key={weightForm.initial?.id ?? `w-${weightForm.initial?.weightGrams ?? 'new'}`} initial={weightForm.initial} onClose={() => setWeightForm(null)} />}
      {marketForm && <MarketPriceModal metal={metal} latest={latestPrices} onClose={() => setMarketForm(false)} />}
      {saleForm && <GoldSaleModal key={saleForm.sale?.id ?? `new-${saleForm.pieceId ?? ''}`} sale={saleForm.sale} pieceId={saleForm.pieceId} pieces={transactions} sales={sales} latestPrices={latestPrices} metal={metal} onClose={() => setSaleForm(null)} />}
      <ConfirmDialog
        open={!!saleToDelete}
        title={tl('حذف عملية البيع')}
        message={
          saleToDelete
            ? tl('سيتم حذف بيع {0} جم بصافي {1}، ويعود الوزن إلى القطعة.{2}', [formatDecimal(saleToDelete.weightGrams), formatMoney(saleToDelete.netProceeds), saleToDelete.walletName ? tl('\nسيُخصم صافي المتحصل من "{0}".', [saleToDelete.walletName]) : ''])
            : ''
        }
        confirmLabel={tl('حذف')}
        busy={removeSale.isPending}
        onConfirm={() => saleToDelete && run(() => removeSale.mutateAsync(saleToDelete.id), tl('تم حذف عملية البيع')).then(() => setSaleToDelete(null))}
        onCancel={() => setSaleToDelete(null)}
      />
      <ConfirmDialog
        open={!!toDelete}
        title={silver ? tl('حذف عملية الفضة') : tl('حذف عملية الذهب')}
        message={
          toDelete
            ? tl('سيتم حذف شراء {0} جم بمبلغ {1}.{2}', [formatDecimal(toDelete.weightGrams), formatMoney(toDelete.purchasePrice), toDelete.walletName ? tl('\nسيعود المبلغ إلى "{0}".', [toDelete.walletName]) : ''])
            : ''
        }
        confirmLabel={tl('حذف')}
        busy={remove.isPending}
        onConfirm={() => toDelete && run(() => remove.mutateAsync(toDelete.id), tl('تم حذف العملية')).then(() => setToDelete(null))}
        onCancel={() => setToDelete(null)}
      />
      <ConfirmDialog
        open={!!weightToDelete}
        title={tl('حذف سعر الوزن')}
        message={weightToDelete ? tl('المشتريات بوزن {0} جم لن يكون لها قيمة بيع حتى تضيف سعراً جديداً.', [formatDecimal(weightToDelete.weightGrams)]) : ''}
        confirmLabel={tl('حذف')}
        busy={removeWeightPrice.isPending}
        onConfirm={() => weightToDelete && run(() => removeWeightPrice.mutateAsync(weightToDelete.id), tl('تم حذف سعر الوزن')).then(() => setWeightToDelete(null))}
        onCancel={() => setWeightToDelete(null)}
      />
    </div>
  );
}
