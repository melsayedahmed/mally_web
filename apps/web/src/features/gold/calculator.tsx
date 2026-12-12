/**
 * حاسبة الذهب — the workbook's calculator sheet, one per karat (0135). L2 / L3
 * are the karat's latest «سعر الذهب اليوم» (buy / sell per gram); each row is a weight with its
 * commission and cash back per gram, and its prices are formulas:
 *   سعر الشراء R = (L2 + العمولة) × الوزن    سعر البيع S = (L3 + الكاش باك) × الوزن
 * S values the purchases of exactly that weight and karat. Values are shown
 * exactly (no rounding). Editing a row or today's price never changes a
 * recorded purchase's cost.
 */
import {
  GOLD_KARATS,
  type GoldKarat,
  type GoldCalculatorRowItem,
  type GoldCalculatorView,
  type GoldPrice,
  exactDecimal,
  goldCalculator,
  goldCalculatorRowSchema,
  quoteFromCalculatorRow,
} from '@pfm/shared';
import { Calculator, Pencil, Plus, Save, ShoppingCart, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { MoneyField, SelectField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { useEntityForm } from '../settings/useEntityForm';
import { useGoldCalculator, useGoldCalculatorMutations } from './hooks';
import { t } from '@pfm/shared';

/** A decimal string with thousands separators and every stored decimal (no rounding): "853469.725" → "853,469.725". */
export function formatExact(value: string): string {
  const negative = value.startsWith('-');
  const [int = '0', frac] = (negative ? value.slice(1) : value).split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${grouped}${frac ? `.${frac}` : ''}`;
}

const Exact = ({ value, className }: { value: string | null; className?: string }) =>
  value === null ? (
    <span className="text-xs text-slate-400">—</span>
  ) : (
    <bdi dir="ltr" className={cn('num whitespace-nowrap', className)}>
      {formatExact(value)}
    </bdi>
  );

const COLUMNS = [
  { key: 'weightGrams', label: t('الوزن بالجرام') },
  { key: 'commissionPerGram', label: t('العمولة') },
  { key: 'cashbackPerGram', label: t('الكاش باك') },
  { key: 'buyPrice', label: t('سعر الشراء') },
  { key: 'sellPrice', label: t('سعر البيع') },
] as const;

type Prices = NonNullable<GoldCalculatorView['prices']>;
export type PurchaseInitial = { weightGrams: string; purchasePrice: string; goldPricePerGram: string; karat?: number };

/** Add or edit a row of a karat: weight, commission and cash back per gram (the prices are calculated). */
function CalculatorRowModal({ row, karat, onClose }: { row?: GoldCalculatorRowItem; karat: GoldKarat; onClose: () => void }) {
  const { create, update } = useGoldCalculatorMutations();
  const { form, set, errors, submit } = useEntityForm({
    weightGrams: row?.weightGrams ?? '',
    commissionPerGram: row?.commissionPerGram ?? '',
    cashbackPerGram: row?.cashbackPerGram ?? '',
  });
  const busy = create.isPending || update.isPending;
  const onSubmit = row
    ? submit(goldCalculatorRowSchema, (data) => update.mutateAsync({ id: row.id, patch: data }), t('تم حفظ الصف'), onClose)
    : submit(goldCalculatorRowSchema, (data) => create.mutateAsync(data), t('تمت إضافة الصف'), onClose, (f) => ({ ...f, karat }));
  const field = (key: 'weightGrams' | 'commissionPerGram' | 'cashbackPerGram', hint?: string) => (
    <TextField
      label={COLUMNS.find((c) => c.key === key)!.label}
      required
      dir="ltr"
      inputMode="decimal"
      placeholder="0"
      value={form[key]}
      onChange={(e) => set(key, e.target.value)}
      error={errors[key]}
      hint={hint}
    />
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="sm"
      title={row ? t('تعديل صف الحاسبة — عيار {0}', [karat]) : t('إضافة صف للحاسبة — عيار {0}', [karat])}
      description={t('سعرا الشراء والبيع يُحسبان من سعر الذهب اليوم. تعديل الصف يغيّر القيمة الحالية لمشترياتك بهذا الوزن، ولا يغيّر تكلفتها.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="calculator-row-form" loading={busy}>
            {t('حفظ')}
          </Button>
        </>
      }
    >
      <form id="calculator-row-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {field('weightGrams', t('أكبر من صفر، حتى 3 منازل عشرية، ولا يتكرر في الجدول'))}
        <div className="grid gap-4 sm:grid-cols-2">
          {field('commissionPerGram', t('للجرام، تُضاف لسعر الشراء'))}
          {field('cashbackPerGram', t('للجرام، يُضاف لسعر البيع'))}
        </div>
      </form>
    </Modal>
  );
}

export interface CalculatorActions {
  /** Load a row into the calculator. */
  onUse: (row: GoldCalculatorRowItem) => void;
  /** Start a purchase from a row. */
  onBuy: (initial: PurchaseInitial) => void;
  /** Record today's gold price (L2 / L3). */
  onSetPrice: () => void;
}

/** The calculator table of one karat (its tabs switch karat): a table on wider screens, one card per row on phones. */
export function GoldCalculatorTable({
  selectedId,
  actions,
  karat,
  onKaratChange,
}: {
  selectedId: number | null;
  actions: CalculatorActions;
  karat: GoldKarat;
  onKaratChange: (karat: GoldKarat) => void;
}) {
  const q = useGoldCalculator(karat);
  const toast = useToast();
  const { remove } = useGoldCalculatorMutations();
  const [form, setForm] = useState<{ row?: GoldCalculatorRowItem } | null>(null);
  const [toDelete, setToDelete] = useState<GoldCalculatorRowItem | null>(null);
  const prices = q.data?.prices ?? null;

  const confirmDelete = async () => {
    if (!toDelete) return;
    try {
      await remove.mutateAsync(toDelete.id);
      toast.success(t('تم حذف الصف'));
      setToDelete(null);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('تعذر الحذف'));
    }
  };

  const buy = (r: GoldCalculatorRowItem, p: Prices) => {
    const quote = quoteFromCalculatorRow(r, p);
    actions.onBuy({ weightGrams: r.weightGrams, purchasePrice: quote.purchaseAmount, goldPricePerGram: quote.buyGoldPricePerGram, karat });
  };
  const rowActions = (r: GoldCalculatorRowItem) => (
    <div className="flex flex-wrap justify-end gap-0.5">
      <Button size="sm" variant={selectedId === r.id ? 'primary' : 'ghost'} aria-label={t('استخدام {0} جم في الحاسبة', [r.weightGrams])} title={t('استخدام في الحاسبة')} disabled={!prices} onClick={() => actions.onUse(r)} icon={<Calculator className="size-4" />} />
      <Button size="sm" variant="ghost" aria-label={t('شراء {0} جم', [r.weightGrams])} title={t('تسجيل شراء بهذا السعر')} disabled={!prices} onClick={() => prices && buy(r, prices)} icon={<ShoppingCart className="size-4" />} />
      <Button size="sm" variant="ghost" aria-label={t('تعديل {0} جم', [r.weightGrams])} title={t('تعديل')} onClick={() => setForm({ row: r })} icon={<Pencil className="size-4" />} />
      <Button size="sm" variant="ghost" aria-label={t('حذف {0} جم', [r.weightGrams])} title={t('حذف')} onClick={() => setToDelete(r)} icon={<Trash2 className="size-4" />} />
    </div>
  );

  return (
    <Card>
      <CardHeader
        title={t('حاسبة الذهب')}
        subtitle={t('سعر الشراء = (سعر شراء الجرام + العمولة) × الوزن · سعر البيع = (سعر بيع الجرام + الكاش باك) × الوزن. لكل عيار صفوفه وسعره؛ سعر البيع يقيّم مشترياتك من نفس العيار والوزن تماماً.')}
        actions={
          <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setForm({})}>
            {t('إضافة صف')}
          </Button>
        }
      />
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-5 py-3 dark:border-slate-800" role="tablist" aria-label={t('العيار')}>
        {GOLD_KARATS.slice().reverse().map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={k === karat}
            onClick={() => onKaratChange(k)}
            className={cn(
              'rounded-full px-3 py-1 text-[13px] font-semibold ring-1 ring-inset transition',
              k === karat ? 'bg-brand-600 text-white ring-brand-600' : 'text-slate-600 ring-slate-200 hover:bg-slate-50 dark:text-slate-300 dark:ring-slate-700 dark:hover:bg-slate-800',
            )}
          >
            {t('عيار {0}', [k])}
            {q.data && q.data.rowCounts[k] > 0 && <span className={cn('ms-1.5 text-[11px]', k === karat ? 'text-white/80' : 'text-slate-400')}>({q.data.rowCounts[k]})</span>}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-slate-100 px-5 py-3 text-sm dark:border-slate-800">
        {prices ? (
          <>
            <span>
              <span className="text-slate-500">{t('سعر شراء الجرام')}{' '}</span>
              <MoneyText value={prices.buyPricePerGram} className="font-semibold" />
            </span>
            <span>
              <span className="text-slate-500">{t('سعر بيع الجرام')}{' '}</span>
              <MoneyText value={prices.sellPricePerGram} className="font-semibold" />
            </span>
            <span className="text-xs text-slate-400">{t('عيار {0} · سعر {1}', [karat, formatShortDate(prices.date)])}</span>
          </>
        ) : (
          <span className="text-amber-700 dark:text-amber-300">{t('لا يوجد سعر ذهب مسجل لعيار {0} — سجّل سعر اليوم ليُحسب سعرا الشراء والبيع.', [karat])}</span>
        )}
        <Button size="sm" variant="ghost" className="ms-auto" onClick={actions.onSetPrice}>
          {prices ? t('تحديث سعر اليوم') : t('تسجيل سعر اليوم')}
        </Button>
      </div>
      {q.isPending ? (
        <div className="p-5">
          <Skeleton className="h-40" />
        </div>
      ) : q.isError ? (
        <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل الحاسبة')} onRetry={() => q.refetch()} />
      ) : q.data.rows.length === 0 ? (
        <EmptyState
          icon={<Calculator className="size-7" />}
          title={t('لا توجد صفوف لعيار {0}', [karat])}
          description={t('أضف وزناً بعمولته (المصنعية) والكاش باك للجرام؛ يُحسب سعراه من سعر عيار {0}.', [karat])}
          action={
            <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
              {t('إضافة صف')}
            </Button>
          }
        />
      ) : (
        <>
          {/* Phones: one card per row. */}
          <ul className="divide-y divide-slate-100 sm:hidden dark:divide-slate-800" aria-label={t('صفوف حاسبة الذهب')}>
            {q.data.rows.map((r) => (
              <li key={r.id} className={cn('px-4 py-3', selectedId === r.id && 'bg-brand-50 dark:bg-brand-500/10')}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-800 dark:text-slate-100">
                    <Exact value={r.weightGrams} />{' '}{t('جم')}
                  </span>
                  {rowActions(r)}
                </div>
                <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                  {COLUMNS.slice(1).map((c) => (
                    <div key={c.key} className="flex justify-between gap-2">
                      <dt className="text-slate-500">{c.label}</dt>
                      <dd className="font-semibold text-slate-800 dark:text-slate-100">
                        <Exact value={r[c.key]} />
                      </dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
          {/* Wider screens: the table. */}
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
                  {COLUMNS.map((c) => (
                    <th key={c.key} scope="col" className="px-4 py-2 text-start font-medium">
                      {c.label}
                    </th>
                  ))}
                  <th scope="col" className="px-4 py-2">
                    <span className="sr-only">{t('إجراءات')}</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {q.data.rows.map((r) => (
                  <tr key={r.id} className={cn(selectedId === r.id && 'bg-brand-50 dark:bg-brand-500/10')}>
                    {COLUMNS.map((c) => (
                      <td key={c.key} className={cn('px-4 py-2.5 text-slate-700 dark:text-slate-200', c.key === 'weightGrams' && 'font-semibold')}>
                        <Exact value={r[c.key]} />
                      </td>
                    ))}
                    <td className="px-2 py-1.5">{rowActions(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="border-t border-slate-100 px-5 py-2 text-[11px] leading-5 text-slate-400 dark:border-slate-800">
            {t('المبالغ بالجنيه المصري بدون تقريب. عند تسجيل شراء أو تقييم قطعة يُقرّب المبلغ لأقرب قرش. تكلفة مشترياتك المسجلة لا تتغير بتغيير الجدول أو السعر.')}
          </p>
        </>
      )}
      {form && <CalculatorRowModal key={form.row?.id ?? 'new'} row={form.row} karat={karat} onClose={() => setForm(null)} />}
      <ConfirmDialog
        open={!!toDelete}
        title={t('حذف صف من الحاسبة')}
        message={
          toDelete
            ? t('سيتم حذف صف {0} جم عيار {1} من الحاسبة. مشترياتك بهذا الوزن والعيار تُقيّم بعدها من قائمة أسعار الأوزان إن وُجد سعر، وإلا تُحسب بسعر شرائها.', [formatExact(toDelete.weightGrams), karat])
            : ''
        }
        confirmLabel={t('حذف')}
        busy={remove.isPending}
        onConfirm={confirmDelete}
        onCancel={() => setToDelete(null)}
      />
    </Card>
  );
}

const none = <span className="text-xs text-slate-400">—</span>;

/**
 * The calculator. With a table row: today's price + the row's commission and
 * cash back, for the weight entered (exact). Manual: (gold price + commission)
 * × weight and (gold price + cash back) × weight. The row is read as it is
 * now, so edits apply to the next calculation; changing a price field
 * switches to manual.
 */
export function GoldCalculatorPanel({
  latest,
  karat = 24,
  prices,
  row,
  onUnlink,
  onSaveWeightPrice,
  onBuy,
}: {
  latest: GoldPrice[];
  /** The karat of the calculator shown: its latest price starts a manual calculation. */
  karat?: GoldKarat;
  prices: Prices | null;
  /** The table row in use (null: manual). */
  row: GoldCalculatorRowItem | null;
  onUnlink: () => void;
  onSaveWeightPrice: (weight: string, salePrice: string) => void;
  onBuy: (initial: PurchaseInitial) => void;
}) {
  const lk = latest.find((p) => p.karat === karat);
  const [v, setV] = useState({
    weight: '',
    purchaseGoldPrice: lk?.buyPricePerGram ?? '',
    commission: '',
    saleGoldPrice: lk?.sellPricePerGram ?? '',
    cashback: lk?.cashbackPerGram && lk.cashbackPerGram !== '0.00' ? lk.cashbackPerGram : '',
  });
  const [rowWeight, setRowWeight] = useState<{ id: number; weight: string } | null>(null);
  const clean = (x: string) => (x.trim() === '' ? null : x.trim());
  const linked = row && prices ? row : null;

  const weight = linked ? (rowWeight?.id === linked.id ? rowWeight.weight : linked.weightGrams) : v.weight;
  let quote: ReturnType<typeof quoteFromCalculatorRow> | null = null;
  let manual: ReturnType<typeof goldCalculator> | null = null;
  let error = '';
  if (weight.trim()) {
    try {
      if (linked) quote = quoteFromCalculatorRow(linked, prices!, weight.trim());
      else
        manual = goldCalculator({
          weightGrams: weight.trim(),
          purchaseGoldPrice: clean(v.purchaseGoldPrice),
          commissionPerGram: clean(v.commission),
          saleGoldPrice: clean(v.saleGoldPrice),
          cashbackPerGram: clean(v.cashback),
        });
    } catch {
      error = t('تأكد من الوزن والأسعار (أرقام موجبة، الوزن حتى 3 منازل والأسعار حتى منزلتين)');
    }
  }
  const shown = linked
    ? { purchaseGoldPrice: prices!.buyPricePerGram, commission: linked.commissionPerGram, saleGoldPrice: prices!.sellPricePerGram, cashback: linked.cashbackPerGram }
    : v;

  const setWeight = (value: string) => (linked ? setRowWeight({ id: linked.id, weight: value }) : setV((s) => ({ ...s, weight: value })));
  // Editing a price leaves the row: the calculator continues manually from the values shown.
  const setPrice = (k: 'purchaseGoldPrice' | 'commission' | 'saleGoldPrice' | 'cashback') => (e: { target: { value: string } }) => {
    if (linked) {
      setV({ ...shown, weight, [k]: e.target.value });
      onUnlink();
    } else setV((s) => ({ ...s, [k]: e.target.value }));
  };

  const results = quote
    ? [
        { l: t('سعر الشراء'), node: <Exact value={quote.purchasePrice} /> },
        { l: t('سعر البيع'), node: <Exact value={quote.salePrice} /> },
        { l: t('الفرق'), node: <Exact value={quote.difference} className={quote.difference.startsWith('-') ? 'text-rose-600' : 'text-emerald-600'} /> },
      ]
    : [
        { l: t('سعر الشراء'), node: manual?.purchasePrice ? <MoneyText value={manual.purchasePrice} /> : none },
        { l: t('سعر البيع'), node: manual?.salePrice ? <MoneyText value={manual.salePrice} /> : none },
        { l: t('الفرق'), node: manual?.difference ? <MoneyText value={manual.difference} signed colored /> : none },
      ];
  const salePrice = quote?.saleAmount ?? manual?.salePrice ?? null;

  return (
    <Card>
      <CardHeader
        title={t('الحساب')}
        subtitle={
          linked
            ? t('من صف {0} جم: (سعر الجرام + العمولة أو الكاش باك للصف) × الوزن', [formatExact(linked.weightGrams)])
            : t('الشراء = (سعر الجرام + العمولة) × الوزن · البيع = (سعر الجرام + الكاش باك) × الوزن')
        }
        actions={
          linked && (
            <Button size="sm" variant="ghost" onClick={onUnlink}>
              {t('حساب يدوي')}
            </Button>
          )
        }
      />
      <div className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-5">
        <TextField grouped label={t('الوزن (جرام)')} dir="ltr" inputMode="decimal" placeholder="0.000" value={weight} onChange={(e) => setWeight(e.target.value)} />
        <MoneyField compact label={t('سعر جرام الشراء')} value={shown.purchaseGoldPrice} onChange={setPrice('purchaseGoldPrice')} />
        <MoneyField compact label={t('العمولة/جرام')} value={shown.commission} onChange={setPrice('commission')} />
        <MoneyField compact label={t('سعر جرام البيع')} value={shown.saleGoldPrice} onChange={setPrice('saleGoldPrice')} />
        <MoneyField compact label={t('الكاش باك/جرام')} value={shown.cashback} onChange={setPrice('cashback')} />
      </div>
      {error && <p className="px-5 pb-3 text-sm text-rose-600">{error}</p>}
      <div className="grid gap-px border-t border-slate-100 bg-slate-100 sm:grid-cols-3 dark:border-slate-800 dark:bg-slate-800">
        {results.map((x) => (
          <div key={x.l} className="bg-white px-5 py-3 text-center dark:bg-slate-900">
            <p className="text-xs text-slate-500">{x.l}</p>
            <div className="mt-1 text-lg font-bold text-slate-900 dark:text-white">{x.node}</div>
          </div>
        ))}
      </div>
      {(quote || (!linked && salePrice)) && (
        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 px-5 py-3 dark:border-slate-800">
          {quote && (
            <Button
              size="sm"
              variant="secondary"
              icon={<ShoppingCart className="size-4" />}
              onClick={() => onBuy({ weightGrams: exactDecimal(quote!.weightGrams), purchasePrice: quote!.purchaseAmount, goldPricePerGram: quote!.buyGoldPricePerGram, karat })}
            >
              {t('تسجيل شراء بهذا السعر')}
            </Button>
          )}
          {/* A weight the calculator doesn't price (or another karat) can still get a sale price in the weight list. */}
          {!linked && salePrice && (
            <Button size="sm" variant="secondary" icon={<Save className="size-4" />} onClick={() => onSaveWeightPrice(weight.trim(), salePrice)}>
              {t('حفظ سعر البيع لهذا الوزن')}
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}

/** Pick a calculator row to pre-fill a new purchase (weight, buy price to the piaster, today's buy price per gram). */
export function CalculatorRowPicker({ onPick }: { onPick: (initial: PurchaseInitial) => void }) {
  const q = useGoldCalculator();
  const [value, setValue] = useState('');
  const prices = q.data?.prices;
  if (!q.data?.rows.length || !prices) return null;
  return (
    <SelectField
      label={t('من حاسبة الذهب (اختياري)')}
      value={value}
      hint={t('يملأ الوزن وسعر الشراء وسعر الجرام اليوم؛ يمكنك تعديلها قبل الحفظ')}
      onChange={(e) => {
        setValue(e.target.value);
        const row = q.data.rows.find((r) => String(r.id) === e.target.value);
        if (!row) return;
        const quote = quoteFromCalculatorRow(row, prices);
        onPick({ weightGrams: row.weightGrams, purchasePrice: quote.purchaseAmount, goldPricePerGram: quote.buyGoldPricePerGram });
      }}
    >
      <option value="">{t('بدون')}</option>
      {q.data.rows.map((r) => (
        <option key={r.id} value={r.id}>
          {t('{0} جم — شراء {1}', [formatExact(r.weightGrams), r.buyPrice === null ? '—' : formatExact(r.buyPrice)])}
        </option>
      ))}
    </SelectField>
  );
}
