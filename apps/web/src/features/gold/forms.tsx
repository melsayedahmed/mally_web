import {
  DEFAULT_PURITY,
  type GoldKarat,
  METAL_PURITIES,
  type Metal,
  purityLabel,
  type GoldPrice,
  type GoldTransactionItem,
  type GoldWeightPriceItem,
  analyzeGoldPurchase,
  goldPriceUpsertSchema,
  goldTransactionCreateSchema,
  goldTransactionUpdateSchema,
  goldWeightPriceUpsertSchema,
  today,
} from '@pfm/shared';
import { formatPrice } from '../investments/ui';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { useState } from 'react';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { newRequestId } from '../../lib/request-id';
import { useMasterList } from '../settings/hooks';
import { useEntityForm } from '../settings/useEntityForm';
import { CalculatorRowPicker } from './calculator';
import { useGoldMutations } from './hooks';
import { WalletImpactField, WalletImpactSummary } from './wallet-impact';
import { t } from '@pfm/shared';

/** The latest recorded market price of exactly this karat (never another karat's), or null. */
export function latestPriceOf(latest: readonly GoldPrice[], karat: number | string): GoldPrice | null {
  return latest.find((p) => p.karat === Number(karat)) ?? null;
}

/** The price form's fields for a karat: its own latest price, or empty when it has none (nothing is borrowed or derived). */
export function marketPriceFields(latest: readonly GoldPrice[], karat: number | string) {
  const p = latestPriceOf(latest, karat);
  return { buyPricePerGram: p?.buyPricePerGram ?? '', sellPricePerGram: p?.sellPricePerGram ?? '', cashbackPerGram: p?.cashbackPerGram ?? '0.00' };
}

const footer = (formId: string, busy: boolean, onClose: () => void, label = t('حفظ')) => (
  <>
    <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
      {t('إلغاء')}
    </Button>
    <Button type="submit" form={formId} loading={busy}>
      {label}
    </Button>
  </>
);

/** Gold karats (18–24) or silver fineness (999, 925, …): only the purities of the metal. */
function KaratSelect({ metal, value, onChange, error }: { metal: Metal; value: string; onChange: (v: string) => void; error?: string }) {
  return (
    <SelectField label={t('العيار')} value={value} onChange={(e) => onChange(e.target.value)} error={error} hint={metal === 'silver' ? t('نقاء الفضة من 1000 (999 فضة خالصة، 925 استرليني)') : undefined}>
      {METAL_PURITIES[metal].map((k) => (
        <option key={k} value={k}>
          {purityLabel(metal, k)}
        </option>
      ))}
    </SelectField>
  );
}

/** The latest price's source and time: every price here is entered by hand — never a live market feed. */
export function priceSourceNote(p: GoldPrice | null): string {
  return p ? t('سعر يدوي · {0} · حُفظ {1}', [formatShortDate(p.date), formatTimestamp(p.updatedAt)]) : t('لم يُسجل سعر بعد — غير متاح');
}

/** "Yes, a wallet" requires choosing one (the API accepts no wallet as "no wallet"). */
export function requireChosenWallet<S extends { refine: (check: (v: { walletId?: number | null }) => boolean, opts: { error: string; path: string[] }) => S }>(schema: S, useWallet: boolean): S {
  return useWallet ? schema.refine((v) => v.walletId !== null && v.walletId !== undefined, { error: t('اختر المحفظة أو اختر «لا»'), path: ['walletId'] }) : schema;
}

/** Purchase form (gold or silver): stores the inputs, shows the derived figures live (same engine as the server). */
export function GoldPurchaseModal({
  purchase,
  initial,
  latestPrices,
  metal: newMetal = 'gold',
  onClose,
}: {
  purchase?: GoldTransactionItem;
  /** A new purchase pre-filled from the calculator table (of its karat; 24 when not said). */
  initial?: { weightGrams: string; purchasePrice: string; goldPricePerGram: string; karat?: number };
  /** The latest prices of this metal. */
  latestPrices: GoldPrice[];
  /** The metal of a new purchase (an edited one keeps its own). */
  metal?: Metal;
  onClose: () => void;
}) {
  const metal = purchase?.metal ?? newMetal;
  const silver = metal === 'silver';
  const purity = DEFAULT_PURITY[metal];
  const wallets = useMasterList('wallets');
  const { create, update } = useGoldMutations();
  // One id per opened form: a retried or double-sent save records (and deducts) once.
  const [requestId] = useState(newRequestId);
  const { form, set, errors, submit } = useEntityForm({
    useWallet: purchase ? purchase.walletId !== null : true,
    date: purchase?.date ?? today(),
    karat: String(purchase?.karat ?? initial?.karat ?? purity),
    weightGrams: purchase?.weightGrams ?? initial?.weightGrams ?? '',
    purchasePrice: purchase?.purchasePrice ?? initial?.purchasePrice ?? '',
    // Editing keeps what was recorded (never fills in today's price); a new purchase starts from its karat's latest price.
    goldPricePerGram: purchase ? (purchase.goldPricePerGram ?? '') : (initial?.goldPricePerGram ?? latestPriceOf(latestPrices, purity)?.buyPricePerGram ?? ''),
    walletId: purchase?.walletId ? String(purchase.walletId) : '',
    description: purchase?.description ?? '',
    notes: purchase?.notes ?? '',
  });
  const busy = create.isPending || update.isPending;
  const prepare = ({ useWallet, ...f }: typeof form) => ({
    ...f,
    karat: Number(f.karat),
    goldPricePerGram: f.goldPricePerGram.trim() === '' ? null : f.goldPricePerGram,
    walletId: useWallet && f.walletId ? Number(f.walletId) : null,
    // The metal is set when the piece is bought and never changes.
    ...(purchase ? {} : { requestId, metal }),
  });
  const onSubmit = purchase
    ? submit(requireChosenWallet(goldTransactionUpdateSchema, form.useWallet), (data) => update.mutateAsync({ id: purchase.id, patch: data }), silver ? t('تم حفظ عملية الفضة') : t('تم حفظ عملية الذهب'), onClose, prepare)
    : submit(requireChosenWallet(goldTransactionCreateSchema, form.useWallet), (data) => create.mutateAsync(data), silver ? t('تم تسجيل شراء الفضة') : t('تم تسجيل شراء الذهب'), onClose, prepare);
  const walletName = form.useWallet && form.walletId ? (wallets.data?.find((w) => w.id === Number(form.walletId))?.name ?? null) : null;

  let preview: ReturnType<typeof analyzeGoldPurchase> | null = null;
  try {
    if (form.weightGrams && form.purchasePrice) preview = analyzeGoldPurchase({ ...form, goldPricePerGram: form.goldPricePerGram.trim() || null }, null);
  } catch {
    preview = null;
  }

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={silver ? (purchase ? t('تعديل شراء فضة') : t('شراء فضة')) : purchase ? t('تعديل شراء ذهب') : t('شراء ذهب')}
      description={
        silver
          ? t('الفضة استثمار وليست مصروفاً. عند اختيار محفظة يُخصم المبلغ منها كشراء أصل ولا يُحتسب ضمن المصروفات.')
          : t('الذهب استثمار وليس مصروفاً. عند اختيار محفظة يُخصم المبلغ منها كشراء أصل ولا يُحتسب ضمن المصروفات.')
      }
      footer={footer('gold-form', busy, onClose, purchase ? t('حفظ التعديلات') : t('حفظ'))}
    >
      <form id="gold-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {!purchase && !silver && (
          <CalculatorRowPicker
            onPick={(p) => {
              set('karat', '24');
              set('weightGrams', p.weightGrams);
              set('purchasePrice', p.purchasePrice);
              set('goldPricePerGram', p.goldPricePerGram);
            }}
          />
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label={t('التاريخ')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
          <KaratSelect
            metal={metal}
            value={form.karat}
            onChange={(v) => {
              // A gold price still showing the previous karat's latest price follows the new karat (or empties when it has none).
              if (form.goldPricePerGram === (latestPriceOf(latestPrices, form.karat)?.buyPricePerGram ?? '')) set('goldPricePerGram', latestPriceOf(latestPrices, v)?.buyPricePerGram ?? '');
              set('karat', v);
            }}
            error={errors.karat}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label={t('الوزن (جرام)')}
            required
            dir="ltr"
            inputMode="decimal"
            placeholder="0.000"
            value={form.weightGrams}
            onChange={(e) => set('weightGrams', e.target.value)}
            error={errors.weightGrams}
            hint={t('حتى 3 منازل عشرية')}
          />
          <MoneyField label={t('سعر الشراء (الإجمالي)')} required value={form.purchasePrice} onChange={(e) => set('purchasePrice', e.target.value)} error={errors.purchasePrice} />
        </div>
        <MoneyField
          label={silver ? t('سعر جرام الفضة وقت الشراء') : t('سعر جرام الذهب وقت الشراء')}
          value={form.goldPricePerGram}
          onChange={(e) => set('goldPricePerGram', e.target.value)}
          error={errors.goldPricePerGram}
          hint={t('اختياري — سعر السوق للجرام بدون مصنعية، لحساب العمولة')}
        />

        {preview && (
          <dl className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-3 text-center text-xs dark:bg-slate-800/50">
            {[
              { l: t('سعر الجرام'), v: preview.pricePerGram },
              { l: t('العمولة/جرام'), v: preview.commissionPerGram },
              { l: t('العمولة'), v: preview.commission },
            ].map((x) => (
              <div key={x.l}>
                <dt className="text-slate-500">{x.l}</dt>
                <dd>
                  {x.v === null ? <span className="text-slate-400">—</span> : <MoneyText value={x.v} className="text-sm font-semibold" />}
                </dd>
              </div>
            ))}
          </dl>
        )}

        <WalletImpactField
          direction="debit"
          enabled={form.useWallet}
          onEnabledChange={(v) => set('useWallet', v)}
          walletId={form.walletId}
          onWalletChange={(v) => set('walletId', v)}
          keepWalletId={purchase?.walletId ?? undefined}
          error={errors.walletId}
        />
        <TextField label={t('الوصف')} maxLength={200} value={form.description} onChange={(e) => set('description', e.target.value)} placeholder={silver ? t('مثال: سبيكة فضة 100 جرام') : t('مثال: جنيه ذهب، سبيكة 10 جرام')} />
        <TextAreaField label={t('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
        <WalletImpactSummary direction="debit" amount={form.purchasePrice.trim() || null} enabled={form.useWallet} walletName={walletName} />
      </form>
    </Modal>
  );
}

/** Add or edit a sale price for a predefined piece (karat + exact weight). */
export function WeightPriceModal({
  initial,
  onClose,
}: {
  initial?: Partial<Pick<GoldWeightPriceItem, 'karat' | 'weightGrams' | 'salePrice' | 'label'>>;
  onClose: () => void;
}) {
  const { setWeightPrice } = useGoldMutations();
  const { form, set, errors, submit } = useEntityForm({
    karat: String(initial?.karat ?? 24),
    weightGrams: initial?.weightGrams ?? '',
    salePrice: initial?.salePrice ?? '',
    label: initial?.label ?? '',
  });
  const onSubmit = submit(goldWeightPriceUpsertSchema, (data) => setWeightPrice.mutateAsync(data), t('تم حفظ سعر الوزن'), onClose, (f) => ({
    ...f,
    karat: Number(f.karat) as GoldKarat,
  }));
  return (
    <Modal
      open
      onClose={onClose}
      busy={setWeightPrice.isPending}
      size="sm"
      title={t('سعر بيع لوزن محدد')}
      description={t('تُقيّم مشترياتك بمطابقة الوزن والعيار تماماً. الأوزان غير الموجودة هنا لا تُقيّم.')}
      footer={footer('weight-price-form', setWeightPrice.isPending, onClose)}
    >
      <form id="weight-price-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label={t('الوزن (جرام)')}
            required
            dir="ltr"
            inputMode="decimal"
            value={form.weightGrams}
            onChange={(e) => set('weightGrams', e.target.value)}
            error={errors.weightGrams}
          />
          <KaratSelect metal="gold" value={form.karat} onChange={(v) => set('karat', v)} error={errors.karat} />
        </div>
        <MoneyField label={t('سعر البيع الحالي')} required value={form.salePrice} onChange={(e) => set('salePrice', e.target.value)} error={errors.salePrice} />
        <TextField label={t('الاسم')} maxLength={60} value={form.label} onChange={(e) => set('label', e.target.value)} placeholder={t('مثال: جنيه ذهب')} error={errors.label} />
      </form>
    </Modal>
  );
}

/**
 * Record today's market price per gram for a gold karat or a silver fineness,
 * by hand. Choosing a karat loads that karat's own latest price (of the same
 * metal — gold and silver prices never mix). Silver has no cash back.
 */
export function MarketPriceModal({ latest, metal = 'gold', onClose }: { latest: GoldPrice[]; metal?: Metal; onClose: () => void }) {
  const { setMarketPrice } = useGoldMutations();
  const silver = metal === 'silver';
  const purity = DEFAULT_PURITY[metal];
  const { form, set, errors, submit } = useEntityForm({ date: today(), karat: String(purity), ...marketPriceFields(latest, purity) });
  const current = latestPriceOf(latest, form.karat);
  const chooseKarat = (karat: string) => {
    set('karat', karat);
    const fields = marketPriceFields(latest, karat);
    set('buyPricePerGram', fields.buyPricePerGram);
    set('sellPricePerGram', fields.sellPricePerGram);
    set('cashbackPerGram', fields.cashbackPerGram);
  };
  const onSubmit = submit(goldPriceUpsertSchema, (data) => setMarketPrice.mutateAsync(data), silver ? t('تم حفظ سعر الفضة') : t('تم حفظ سعر الذهب'), onClose, (f) => ({
    ...f,
    metal,
    karat: Number(f.karat),
    cashbackPerGram: silver ? '0.00' : f.cashbackPerGram,
  }));
  return (
    <Modal
      open
      onClose={onClose}
      busy={setMarketPrice.isPending}
      size="sm"
      title={silver ? t('سعر الفضة اليوم') : t('سعر الذهب اليوم')}
      description={t('سعر تدخله بنفسك (يدوي)، يُحفظ بتاريخه ووقت حفظه. لا يجلب التطبيق أسعار السوق تلقائياً.')}
      footer={footer('market-price-form', setMarketPrice.isPending, onClose)}
    >
      <form id="market-price-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label={t('التاريخ')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
          <KaratSelect metal={metal} value={form.karat} onChange={chooseKarat} error={errors.karat} />
        </div>
        <p className="text-xs leading-5 text-slate-500" role="status">
          {current
            ? t('آخر سعر مسجل لـ {0} ({1}، حُفظ {2}): شراء {3} · بيع {4} ج.م للجرام', [purityLabel(metal, Number(form.karat)), formatShortDate(current.date), formatTimestamp(current.updatedAt), formatPrice(current.buyPricePerGram), formatPrice(current.sellPricePerGram)])
            : t('لا يوجد سعر مسجل لـ {0} بعد — أدخل سعره.', [purityLabel(metal, Number(form.karat))])}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label={t('سعر الشراء للجرام')} required value={form.buyPricePerGram} onChange={(e) => set('buyPricePerGram', e.target.value)} error={errors.buyPricePerGram} />
          <MoneyField label={t('سعر البيع للجرام')} required value={form.sellPricePerGram} onChange={(e) => set('sellPricePerGram', e.target.value)} error={errors.sellPricePerGram} />
        </div>
        {!silver && (
          <MoneyField label={t('الكاش باك للجرام')} value={form.cashbackPerGram} onChange={(e) => set('cashbackPerGram', e.target.value)} error={errors.cashbackPerGram} hint={t('يُضاف لسعر البيع في الحاسبة')} />
        )}
      </form>
    </Modal>
  );
}
