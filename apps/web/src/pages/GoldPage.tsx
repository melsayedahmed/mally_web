import { FinanceDecimal, type GoldTransactionItem, type GoldWeightPriceItem, Money, formatMoney } from '@pfm/shared';
import { Calculator, Coins, Info, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../components/ui/Button';
import { Card, CardHeader, MoneyText } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { type Column, DataTable } from '../components/ui/DataTable';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { GoldCalculatorPanel, GoldCalculatorTable, type PurchaseInitial } from '../features/gold/calculator';
import { GoldPurchaseModal, MarketPriceModal, WeightPriceModal } from '../features/gold/forms';
import { useGold, useGoldCalculator, useGoldMutations, useWeightPrices } from '../features/gold/hooks';
import { StatTile } from '../features/transactions/charts';
import { ApiError } from '../lib/api';
import { formatDate, formatShortDate, trimDecimal } from '../lib/format';

const grams = (g: string) => <span className="num">{trimDecimal(g)} جم</span>;
const none = <span className="text-xs text-slate-400">—</span>;

export function GoldPage() {
  const toast = useToast();
  const q = useGold();
  const weights = useWeightPrices();
  const { remove, removeWeightPrice } = useGoldMutations();
  const calculator = useGoldCalculator();
  const [purchaseForm, setPurchaseForm] = useState<{ purchase?: GoldTransactionItem; initial?: PurchaseInitial } | null>(null);
  // The calculator row in use (by id: edits to the row apply to the next calculation).
  const [rowId, setRowId] = useState<number | null>(null);
  const activeRow = calculator.data?.rows.find((r) => r.id === rowId) ?? null;
  const [weightForm, setWeightForm] = useState<{ initial?: Partial<GoldWeightPriceItem> } | null>(null);
  const [marketForm, setMarketForm] = useState(false);
  const [toDelete, setToDelete] = useState<GoldTransactionItem | null>(null);
  const [weightToDelete, setWeightToDelete] = useState<GoldWeightPriceItem | null>(null);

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
        <ErrorState message={q.error instanceof ApiError ? q.error.message : 'حدث خطأ غير متوقع'} onRetry={() => q.refetch()} />
      </Card>
    );
  }

  const { transactions, summary: s, latestPrices } = q.data;
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast.success(ok);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'تعذر تنفيذ العملية');
    }
  };

  const columns: Column<GoldTransactionItem>[] = [
    {
      key: 'date',
      header: 'التاريخ',
      sortValue: (t) => t.date,
      render: (t) => (
        <span className="num whitespace-nowrap text-slate-600 dark:text-slate-300" title={formatDate(t.date)}>
          {formatShortDate(t.date)}
        </span>
      ),
    },
    {
      key: 'weight',
      header: 'الوزن',
      // Exact decimal comparison of gram weights (3 dp).
      compare: (a, b) => new FinanceDecimal(a.weightGrams).comparedTo(b.weightGrams),
      render: (t) => (
        <span className="flex flex-col">
          <span className="font-medium text-slate-800 dark:text-slate-100">{grams(t.weightGrams)}</span>
          <span className="text-[11px] text-slate-400">
            عيار {t.karat}
            {t.description ? ` · ${t.description}` : ''}
          </span>
        </span>
      ),
    },
    { key: 'price', header: 'سعر الشراء', align: 'end', compare: (a, b) => Money.of(a.purchasePrice).compare(b.purchasePrice), render: (t) => <MoneyText value={t.purchasePrice} className="font-semibold" /> },
    { key: 'ppg', header: 'سعر الجرام', align: 'end', hideOnMobile: true, render: (t) => <MoneyText value={t.pricePerGram} /> },
    { key: 'gold', header: 'سعر الذهب وقت الشراء', align: 'end', hideOnMobile: true, render: (t) => (t.goldPricePerGram === null ? none : <MoneyText value={t.goldPricePerGram} className="text-slate-500" />) },
    {
      key: 'commission',
      header: 'العمولة',
      align: 'end',
      hideOnMobile: true,
      render: (t) =>
        t.commission === null || t.commissionPerGram === null ? (
          none
        ) : (
        <span className="flex flex-col items-end">
          <MoneyText value={t.commission} />
          <span className="text-[11px] text-slate-400">
            <MoneyText value={t.commissionPerGram} />/جم
          </span>
        </span>
      ),
    },
    {
      key: 'sale',
      header: 'قيمة البيع الحالية',
      align: 'end',
      render: (t) =>
        t.saleValue === null ? (
          <span className="text-xs text-amber-600">لا يوجد سعر لهذا الوزن — محسوبة بسعر الشراء</span>
        ) : (
          <span className="flex flex-col items-end">
            <MoneyText value={t.saleValue} className="font-semibold" />
            <span className="text-[11px] text-slate-400">{t.valueSource === 'calculator' ? 'من حاسبة الذهب' : 'من قائمة الأوزان'}</span>
          </span>
        ),
    },
    {
      key: 'profit',
      header: 'الربح',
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
          <Button size="sm" variant="ghost" aria-label="تعديل" title="تعديل" onClick={() => setPurchaseForm({ purchase: t })} icon={<Pencil className="size-4" />} />
          <Button size="sm" variant="ghost" aria-label="حذف" title="حذف" onClick={() => setToDelete(t)} icon={<Trash2 className="size-4" />} />
        </div>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="flex max-w-3xl items-start gap-2 text-sm leading-6 text-slate-500">
          <Info className="mt-1 size-4 shrink-0 text-brand-600" />
          الذهب استثمار وليس مصروفاً استهلاكياً. قيمة البيع الحالية لكل قطعة عيار 24 هي سعر البيع في حاسبة الذهب لنفس الوزن تماماً، وإلا من قائمة أسعار الأوزان؛ القطعة التي لا يوجد سعر لوزنها تُحسب بسعر شرائها ولا يُخترع لها سعر، ولا تدخل في الربح.
        </p>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setMarketForm(true)}>
            سعر الذهب اليوم
          </Button>
          <Button icon={<Plus className="size-4" />} onClick={() => setPurchaseForm({})}>
            شراء ذهب
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
        <StatTile label="إجمالي الجرامات">{grams(s.totalGrams)}</StatTile>
        <StatTile label="رأس المال المستثمر">
          <MoneyText value={s.totalInvested} />
        </StatTile>
        <StatTile
          label="القيمة الحالية التقديرية"
          hint={s.unvaluedCount ? `منها ${formatMoney(s.unpricedCost)} بسعر الشراء لـ ${s.unvaluedCount} عملية (${trimDecimal(s.unvaluedGrams)} جم) بلا سعر` : undefined}
        >
          <MoneyText value={s.estimatedCurrentValue} />
        </StatTile>
        <StatTile label="الربح غير المحقق" hint={s.profitPercent !== null ? `${s.profitPercent}% من تكلفة القطع المُقيّمة` : undefined}>
          <MoneyText value={s.totalProfit} signed colored />
        </StatTile>
        <StatTile label="متوسط سعر الشراء/جرام">{s.averagePricePerGram === null ? none : <MoneyText value={s.averagePricePerGram} />}</StatTile>
        <StatTile label="سعر الذهب الحالي/جرام" hint={latestPrices[0] ? `آخر تحديث ${formatShortDate((latestPrices.find((p) => p.karat === 24) ?? latestPrices[0]).date)}` : 'لم يُسجل سعر بعد'}>
          {s.currentGoldPrice === null ? none : <MoneyText value={s.currentGoldPrice} />}
        </StatTile>
        <StatTile label="نسبة الربح">{s.profitPercent === null ? none : <span className="num">{s.profitPercent}%</span>}</StatTile>
        <StatTile label="عدد العمليات">
          <span className="num">{s.transactionCount}</span>
        </StatTile>
      </div>

      <Card>
        <CardHeader title="مشتريات الذهب" subtitle="سعر الجرام = سعر الشراء ÷ الوزن · العمولة/جرام = سعر الجرام − سعر الذهب وقت الشراء · الربح = قيمة البيع − سعر الشراء" />
        <DataTable
          rows={transactions}
          columns={columns}
          rowKey={(t) => t.id}
          pageSize={15}
          searchText={(t) => `${t.description ?? ''} ${t.weightGrams} ${t.notes ?? ''}`}
          searchPlaceholder="بحث بالوصف أو الوزن…"
          initialSort={{ key: 'date', dir: 'desc' }}
          onRowClick={(t) => setPurchaseForm({ purchase: t })}
          empty={
            <EmptyState
              icon={<Coins className="size-7" />}
              title="لا توجد مشتريات ذهب"
              description="سجّل مشترياتك لتتابع قيمتها الحالية وربحك."
              action={
                <Button icon={<Plus className="size-4" />} onClick={() => setPurchaseForm({})}>
                  شراء ذهب
                </Button>
              }
            />
          }
        />
      </Card>

      <GoldCalculatorTable
        selectedId={activeRow?.id ?? null}
        actions={{ onUse: (r) => setRowId(r.id), onBuy: (initial) => setPurchaseForm({ initial }), onSetPrice: () => setMarketForm(true) }}
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <GoldCalculatorPanel
          latest={latestPrices}
          prices={calculator.data?.prices ?? null}
          row={activeRow}
          onUnlink={() => setRowId(null)}
          onSaveWeightPrice={(weightGrams, salePrice) => setWeightForm({ initial: { weightGrams, salePrice } })}
          onBuy={(initial) => setPurchaseForm({ initial })}
        />

        <Card>
          <CardHeader
            title="أسعار البيع حسب الوزن"
            subtitle="للأوزان أو الأعيرة غير الموجودة في حاسبة الذهب (مطابقة الوزن والعيار تماماً)"
            actions={
              <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setWeightForm({})}>
                إضافة
              </Button>
            }
          />
          {weights.isPending ? (
            <div className="p-5">
              <Skeleton className="h-24" />
            </div>
          ) : !weights.data?.length ? (
            <EmptyState icon={<Calculator className="size-7" />} title="لا توجد أسعار أوزان" description="أضف سعر البيع الحالي لكل وزن تملكه (مثل جنيه 8 جم)." />
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {weights.data.map((w) => (
                <li key={w.id} className="flex items-center gap-3 px-5 py-3 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-slate-800 dark:text-slate-100">
                      {w.label ?? grams(w.weightGrams)} {w.label && <span className="text-xs font-normal text-slate-500">({grams(w.weightGrams)})</span>}
                    </span>
                    <span className="text-xs text-slate-500">
                      عيار {w.karat} · يطابق <span className="num">{w.matchedTransactions}</span> عملية
                    </span>
                  </span>
                  <MoneyText value={w.salePrice} className="font-semibold" />
                  <Button size="sm" variant="ghost" aria-label="تعديل" title="تعديل" onClick={() => setWeightForm({ initial: w })} icon={<Pencil className="size-4" />} />
                  <Button size="sm" variant="ghost" aria-label="حذف" title="حذف" onClick={() => setWeightToDelete(w)} icon={<Trash2 className="size-4" />} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {purchaseForm && (
        <GoldPurchaseModal key={purchaseForm.purchase?.id ?? 'new'} purchase={purchaseForm.purchase} initial={purchaseForm.initial} latestPrices={latestPrices} onClose={() => setPurchaseForm(null)} />
      )}
      {weightForm && <WeightPriceModal key={weightForm.initial?.id ?? `w-${weightForm.initial?.weightGrams ?? 'new'}`} initial={weightForm.initial} onClose={() => setWeightForm(null)} />}
      {marketForm && <MarketPriceModal latest={latestPrices} onClose={() => setMarketForm(false)} />}
      <ConfirmDialog
        open={!!toDelete}
        title="حذف عملية الذهب"
        message={
          toDelete
            ? `سيتم حذف شراء ${trimDecimal(toDelete.weightGrams)} جم بمبلغ ${formatMoney(toDelete.purchasePrice)}.${toDelete.walletName ? `\nسيعود المبلغ إلى "${toDelete.walletName}".` : ''}`
            : ''
        }
        confirmLabel="حذف"
        busy={remove.isPending}
        onConfirm={() => toDelete && run(() => remove.mutateAsync(toDelete.id), 'تم حذف العملية').then(() => setToDelete(null))}
        onCancel={() => setToDelete(null)}
      />
      <ConfirmDialog
        open={!!weightToDelete}
        title="حذف سعر الوزن"
        message={weightToDelete ? `المشتريات بوزن ${trimDecimal(weightToDelete.weightGrams)} جم لن يكون لها قيمة بيع حتى تضيف سعراً جديداً.` : ''}
        confirmLabel="حذف"
        busy={removeWeightPrice.isPending}
        onConfirm={() => weightToDelete && run(() => removeWeightPrice.mutateAsync(weightToDelete.id), 'تم حذف سعر الوزن').then(() => setWeightToDelete(null))}
        onCancel={() => setWeightToDelete(null)}
      />
    </div>
  );
}
