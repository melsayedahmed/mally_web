import {
  GOLD_KARATS,
  type GoldKarat,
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
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { useState } from 'react';
import { newRequestId } from '../../lib/request-id';
import { useMasterList } from '../settings/hooks';
import { useEntityForm } from '../settings/useEntityForm';
import { CalculatorRowPicker } from './calculator';
import { useGoldMutations } from './hooks';
import { WalletImpactField, WalletImpactSummary } from './wallet-impact';

const footer = (formId: string, busy: boolean, onClose: () => void, label = 'حفظ') => (
  <>
    <Button variant="secondary" onClick={onClose} disabled={busy}>
      إلغاء
    </Button>
    <Button type="submit" form={formId} loading={busy}>
      {label}
    </Button>
  </>
);

function KaratSelect({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string }) {
  return (
    <SelectField label="العيار" value={value} onChange={(e) => onChange(e.target.value)} error={error}>
      {GOLD_KARATS.map((k) => (
        <option key={k} value={k}>
          عيار {k}
        </option>
      ))}
    </SelectField>
  );
}

/** "Yes, a wallet" requires choosing one (the API accepts no wallet as "no wallet"). */
export function requireChosenWallet<S extends { refine: (check: (v: { walletId?: number | null }) => boolean, opts: { error: string; path: string[] }) => S }>(schema: S, useWallet: boolean): S {
  return useWallet ? schema.refine((v) => v.walletId !== null && v.walletId !== undefined, { error: 'اختر المحفظة أو اختر «لا»', path: ['walletId'] }) : schema;
}

/** Purchase form: stores the inputs, shows the derived figures live (same engine as the server). */
export function GoldPurchaseModal({
  purchase,
  initial,
  latestPrices,
  onClose,
}: {
  purchase?: GoldTransactionItem;
  /** A new purchase pre-filled from the calculator table (24K). */
  initial?: { weightGrams: string; purchasePrice: string; goldPricePerGram: string };
  latestPrices: GoldPrice[];
  onClose: () => void;
}) {
  const wallets = useMasterList('wallets');
  const { create, update } = useGoldMutations();
  // One id per opened form: a retried or double-sent save records (and deducts) once.
  const [requestId] = useState(newRequestId);
  const latest24 = latestPrices.find((p) => p.karat === 24);
  const { form, set, errors, submit } = useEntityForm({
    useWallet: purchase ? purchase.walletId !== null : true,
    date: purchase?.date ?? today(),
    karat: String(purchase?.karat ?? 24),
    weightGrams: purchase?.weightGrams ?? initial?.weightGrams ?? '',
    purchasePrice: purchase?.purchasePrice ?? initial?.purchasePrice ?? '',
    goldPricePerGram: purchase?.goldPricePerGram ?? initial?.goldPricePerGram ?? latest24?.buyPricePerGram ?? '',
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
    ...(purchase ? {} : { requestId }),
  });
  const onSubmit = purchase
    ? submit(requireChosenWallet(goldTransactionUpdateSchema, form.useWallet), (data) => update.mutateAsync({ id: purchase.id, patch: data }), 'تم حفظ عملية الذهب', onClose, prepare)
    : submit(requireChosenWallet(goldTransactionCreateSchema, form.useWallet), (data) => create.mutateAsync(data), 'تم تسجيل شراء الذهب', onClose, prepare);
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
      title={purchase ? 'تعديل شراء ذهب' : 'شراء ذهب'}
      description="الذهب استثمار وليس مصروفاً. عند اختيار محفظة يُخصم المبلغ منها كشراء أصل ولا يُحتسب ضمن المصروفات."
      footer={footer('gold-form', busy, onClose, purchase ? 'حفظ التعديلات' : 'حفظ')}
    >
      <form id="gold-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {!purchase && (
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
          <TextField label="التاريخ" type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
          <KaratSelect value={form.karat} onChange={(v) => set('karat', v)} error={errors.karat} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="الوزن (جرام)"
            required
            dir="ltr"
            inputMode="decimal"
            placeholder="0.000"
            value={form.weightGrams}
            onChange={(e) => set('weightGrams', e.target.value)}
            error={errors.weightGrams}
            hint="حتى 3 منازل عشرية"
          />
          <MoneyField label="سعر الشراء (الإجمالي)" required value={form.purchasePrice} onChange={(e) => set('purchasePrice', e.target.value)} error={errors.purchasePrice} />
        </div>
        <MoneyField
          label="سعر جرام الذهب وقت الشراء"
          value={form.goldPricePerGram}
          onChange={(e) => set('goldPricePerGram', e.target.value)}
          error={errors.goldPricePerGram}
          hint="اختياري — سعر السوق للجرام بدون مصنعية، لحساب العمولة"
        />

        {preview && (
          <dl className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-3 text-center text-xs dark:bg-slate-800/50">
            {[
              { l: 'سعر الجرام', v: preview.pricePerGram },
              { l: 'العمولة/جرام', v: preview.commissionPerGram },
              { l: 'العمولة', v: preview.commission },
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
        <TextField label="الوصف" maxLength={200} value={form.description} onChange={(e) => set('description', e.target.value)} placeholder="مثال: جنيه ذهب، سبيكة 10 جرام" />
        <TextAreaField label="ملاحظات" value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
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
  const onSubmit = submit(goldWeightPriceUpsertSchema, (data) => setWeightPrice.mutateAsync(data), 'تم حفظ سعر الوزن', onClose, (f) => ({
    ...f,
    karat: Number(f.karat) as GoldKarat,
  }));
  return (
    <Modal
      open
      onClose={onClose}
      busy={setWeightPrice.isPending}
      size="sm"
      title="سعر بيع لوزن محدد"
      description="تُقيّم مشترياتك بمطابقة الوزن والعيار تماماً. الأوزان غير الموجودة هنا لا تُقيّم."
      footer={footer('weight-price-form', setWeightPrice.isPending, onClose)}
    >
      <form id="weight-price-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="الوزن (جرام)"
            required
            dir="ltr"
            inputMode="decimal"
            value={form.weightGrams}
            onChange={(e) => set('weightGrams', e.target.value)}
            error={errors.weightGrams}
          />
          <KaratSelect value={form.karat} onChange={(v) => set('karat', v)} error={errors.karat} />
        </div>
        <MoneyField label="سعر البيع الحالي" required value={form.salePrice} onChange={(e) => set('salePrice', e.target.value)} error={errors.salePrice} />
        <TextField label="الاسم" maxLength={60} value={form.label} onChange={(e) => set('label', e.target.value)} placeholder="مثال: جنيه ذهب" error={errors.label} />
      </form>
    </Modal>
  );
}

/** Record today's market price per gram for a karat. */
export function MarketPriceModal({ latest, onClose }: { latest: GoldPrice[]; onClose: () => void }) {
  const { setMarketPrice } = useGoldMutations();
  const l24 = latest.find((p) => p.karat === 24);
  const { form, set, errors, submit } = useEntityForm({
    date: today(),
    karat: '24',
    buyPricePerGram: l24?.buyPricePerGram ?? '',
    sellPricePerGram: l24?.sellPricePerGram ?? '',
    cashbackPerGram: l24?.cashbackPerGram ?? '0.00',
  });
  const onSubmit = submit(goldPriceUpsertSchema, (data) => setMarketPrice.mutateAsync(data), 'تم حفظ سعر الذهب', onClose, (f) => ({
    ...f,
    karat: Number(f.karat),
  }));
  return (
    <Modal open onClose={onClose} busy={setMarketPrice.isPending} size="sm" title="سعر الذهب اليوم" footer={footer('market-price-form', setMarketPrice.isPending, onClose)}>
      <form id="market-price-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label="التاريخ" type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
          <KaratSelect value={form.karat} onChange={(v) => set('karat', v)} error={errors.karat} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label="سعر الشراء للجرام" required value={form.buyPricePerGram} onChange={(e) => set('buyPricePerGram', e.target.value)} error={errors.buyPricePerGram} />
          <MoneyField label="سعر البيع للجرام" required value={form.sellPricePerGram} onChange={(e) => set('sellPricePerGram', e.target.value)} error={errors.sellPricePerGram} />
        </div>
        <MoneyField label="الكاش باك للجرام" value={form.cashbackPerGram} onChange={(e) => set('cashbackPerGram', e.target.value)} error={errors.cashbackPerGram} hint="يُضاف لسعر البيع في الحاسبة" />
      </form>
    </Modal>
  );
}
