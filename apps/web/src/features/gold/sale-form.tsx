import {
  FinanceDecimal,
  type GoldKarat,
  type GoldPrice,
  type GoldSaleItem,
  type GoldTransactionItem,
  Money,
  allocateGoldSales,
  goldPieceAvailableGrams,
  goldPurchaseSaleValue,
  goldSaleCreateSchema,
  goldSaleUpdateSchema,
  isValidGrams,
  purityLabel,
  silverPieceSaleValue,
  today,
} from '@pfm/shared';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { formatDecimal, formatShortDate } from '../../lib/format';
import { newRequestId } from '../../lib/request-id';
import { useMasterList } from '../settings/hooks';
import { useEntityForm } from '../settings/useEntityForm';
import { requireChosenWallet } from './forms';
import { useGoldCalculator, useGoldMutations, useWeightPrices } from './hooks';
import { WalletImpactField, WalletImpactSummary } from './wallet-impact';
import { t } from '@pfm/shared';

/** "5 جم عيار 24 · 2026-05-07 · سبيكة" (silver: "100 جم فضة 999 · …") */
export const pieceLabel = (p: Pick<GoldTransactionItem, 'metal' | 'weightGrams' | 'karat' | 'date' | 'description'>) =>
  t('{0} جم {1} · {2}{3}', [formatDecimal(p.weightGrams), purityLabel(p.metal, p.karat), formatShortDate(p.date), p.description ? ` · ${p.description}` : '']);

const money = (v: string) => {
  try {
    return Money.of(v.trim() || '0');
  } catch {
    return null;
  }
};

/**
 * Sell all or part of one gold or silver piece. The cost of what is sold, the
 * realized profit and what remains are previewed with the server's own engine
 * (allocateGoldSales).
 */
export function GoldSaleModal({
  sale,
  pieceId,
  pieces,
  sales,
  latestPrices,
  metal = 'gold',
  onClose,
}: {
  sale?: GoldSaleItem;
  /** The piece to sell from, when opened from it. */
  pieceId?: number;
  /** The pieces and sales of this metal. */
  pieces: GoldTransactionItem[];
  sales: GoldSaleItem[];
  /** The latest prices of this metal (silver's quote; gold's comes from the calculator and the weight list). */
  latestPrices: GoldPrice[];
  metal?: 'gold' | 'silver';
  onClose: () => void;
}) {
  const silver = metal === 'silver';
  const wallets = useMasterList('wallets');
  const weightPrices = useWeightPrices();
  const { createSale, updateSale } = useGoldMutations();
  const [requestId] = useState(newRequestId);
  const { form, set, errors, submit } = useEntityForm({
    sourcePurchaseId: String(sale?.sourcePurchaseId ?? pieceId ?? ''),
    date: sale?.date ?? today(),
    weightGrams: sale?.weightGrams ?? '',
    grossProceeds: sale?.grossProceeds ?? '',
    saleFees: sale?.saleFees ?? '0.00',
    useWallet: sale ? sale.walletId !== null : true,
    walletId: sale?.walletId ? String(sale.walletId) : '',
    description: sale?.description ?? '',
    notes: sale?.notes ?? '',
  });
  const busy = createSale.isPending || updateSale.isPending;
  const piece = pieces.find((p) => p.id === Number(form.sourcePurchaseId)) ?? null;
  // The calculator of the chosen piece's own karat (a 21K piece is valued from 21K rows at the 21K price).
  const calculator = useGoldCalculator(silver || !piece ? 24 : (piece.karat as GoldKarat));
  // Pieces with gold left (and the sale's own piece when editing).
  const choices = pieces.filter((p) => !new FinanceDecimal(p.remainingGrams).isZero() || p.id === sale?.sourcePurchaseId);
  const records = sales;
  const available = piece ? goldPieceAvailableGrams(piece, records, sale?.id ?? null) : null;

  const prepare = ({ useWallet, sourcePurchaseId, ...f }: typeof form) => ({
    ...f,
    ...(sale ? {} : { sourcePurchaseId: sourcePurchaseId ? Number(sourcePurchaseId) : undefined, requestId }),
    walletId: useWallet && f.walletId ? Number(f.walletId) : null,
  });
  const onSubmit = sale
    ? submit(requireChosenWallet(goldSaleUpdateSchema, form.useWallet), (data) => updateSale.mutateAsync({ id: sale.id, patch: data }), t('تم حفظ عملية البيع'), onClose, prepare)
    : submit(requireChosenWallet(goldSaleCreateSchema, form.useWallet), (data) => createSale.mutateAsync(data), silver ? t('تم تسجيل بيع الفضة') : t('تم تسجيل بيع الذهب'), onClose, prepare);

  // Live figures, exactly as the server will compute them.
  const gross = form.grossProceeds.trim() ? money(form.grossProceeds) : null;
  const fees = money(form.saleFees);
  const net = gross && fees && !fees.gt(gross) ? gross.minus(fees) : null;
  let preview: { costOfSold: string; realizedProfit: string; remainingGrams: string } | null = null;
  if (piece && net && isValidGrams(form.weightGrams) && available && !new FinanceDecimal(form.weightGrams).isZero() && !new FinanceDecimal(form.weightGrams).greaterThan(available)) {
    const id = sale?.id ?? -1;
    const others = records.filter((s) => s.id !== id && s.sourcePurchaseId === piece.id);
    const draft = { id, date: form.date, karat: piece.karat, weightGrams: form.weightGrams, sourcePurchaseId: piece.id, netProceeds: net.toString(), saleFees: fees!.toString() };
    try {
      const a = allocateGoldSales([piece], [...others, draft]);
      const o = a.outcomes.get(id)!;
      preview = { costOfSold: o.costOfSold!, realizedProfit: o.realizedProfit!, remainingGrams: a.positions.get(piece.id)!.remainingGrams };
    } catch {
      preview = null;
    }
  }
  // Today's sale value of exactly this weight (gold: calculator, then weight list; silver: its fineness's latest price), offered — never filled in silently.
  const weighed = piece && isValidGrams(form.weightGrams) && !new FinanceDecimal(form.weightGrams).isZero() ? piece : null;
  const quote = !weighed
    ? null
    : silver
      ? silverPieceSaleValue({ karat: weighed.karat, weightGrams: form.weightGrams }, latestPrices).saleValue
      : calculator.data && weightPrices.data
        ? goldPurchaseSaleValue({ karat: weighed.karat as GoldKarat, weightGrams: form.weightGrams }, { calculator: calculator.data.rows, prices: null, pricesByKarat: { [calculator.data.karat]: calculator.data.prices }, weightPrices: weightPrices.data }).saleValue
        : null;
  const walletName = form.useWallet && form.walletId ? (wallets.data?.find((w) => w.id === Number(form.walletId))?.name ?? null) : null;

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={silver ? (sale ? t('تعديل بيع فضة') : t('بيع فضة')) : sale ? t('تعديل بيع ذهب') : t('بيع ذهب')}
      description={t('البيع من قطعة اشتريتها. تكلفة المباع = تكلفة القطعة × الوزن المباع ÷ وزنها، والربح المحقق = صافي المتحصل − هذه التكلفة.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="gold-sale-form" loading={busy}>
            {sale ? t('حفظ التعديلات') : t('حفظ البيع')}
          </Button>
        </>
      }
    >
      <form id="gold-sale-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <SelectField
          label={t('القطعة المباعة')}
          required
          value={form.sourcePurchaseId}
          onChange={(e) => set('sourcePurchaseId', e.target.value)}
          error={errors.sourcePurchaseId}
          disabled={!!sale}
          hint={sale ? t('لا تتغير القطعة بعد البيع؛ احذف البيع وسجّله من القطعة الصحيحة إن لزم.') : undefined}
        >
          <option value="">{t('اختر القطعة…')}</option>
          {choices.map((p) => (
            <option key={p.id} value={p.id}>
              {t('{0} — متاح {1} جم', [pieceLabel(p), formatDecimal(p.id === sale?.sourcePurchaseId ? goldPieceAvailableGrams(p, records, sale.id) : p.remainingGrams)])}
            </option>
          ))}
        </SelectField>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label={t('تاريخ البيع')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
          <div className="flex flex-col gap-1.5">
            <TextField
              label={t('الوزن المباع (جرام)')}
              required
              dir="ltr"
              inputMode="decimal"
              placeholder="0.000"
              value={form.weightGrams}
              onChange={(e) => set('weightGrams', e.target.value)}
              error={errors.weightGrams}
              hint={available !== null ? t('المتاح من القطعة {0} جم', [formatDecimal(available)]) : t('حتى 3 منازل عشرية')}
            />
            {available !== null && !new FinanceDecimal(available).isZero() && form.weightGrams !== available && (
              <button type="button" className="w-fit text-xs font-semibold text-brand-700 hover:underline dark:text-brand-400" onClick={() => set('weightGrams', available)}>
                {t('بيع كل المتاح ({0} جم)', [formatDecimal(available)])}
              </button>
            )}
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <MoneyField label={t('إجمالي البيع (قبل الخصومات)')} required value={form.grossProceeds} onChange={(e) => set('grossProceeds', e.target.value)} error={errors.grossProceeds} />
            {quote !== null && form.grossProceeds !== quote && (
              <button type="button" className="w-fit text-xs font-semibold text-brand-700 hover:underline dark:text-brand-400" onClick={() => set('grossProceeds', quote)}>
                {t('استخدم سعر اليوم لهذا الوزن (')}<MoneyText value={quote} />)
              </button>
            )}
          </div>
          <MoneyField label={t('الخصومات والرسوم')} value={form.saleFees} onChange={(e) => set('saleFees', e.target.value)} error={errors.saleFees} hint={t('ما خُصم من البيع (مصنعية، دمغة، عمولة)')} />
        </div>

        <dl className="grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-3 text-center text-xs sm:grid-cols-4 dark:bg-slate-800/50">
          {[
            { l: t('صافي المتحصل'), v: net?.toString() ?? null, signed: false },
            { l: t('تكلفة المباع'), v: preview?.costOfSold ?? null, signed: false },
            { l: t('الربح المحقق'), v: preview?.realizedProfit ?? null, signed: true },
          ].map((x) => (
            <div key={x.l}>
              <dt className="text-slate-500">{x.l}</dt>
              <dd>{x.v === null ? <span className="text-slate-400">—</span> : <MoneyText value={x.v} signed={x.signed} colored={x.signed} className="text-sm font-semibold" />}</dd>
            </div>
          ))}
          <div>
            <dt className="text-slate-500">{t('يتبقى من القطعة')}</dt>
            <dd className="num text-sm font-semibold">{preview ? t('{0} جم', [formatDecimal(preview.remainingGrams)]) : <span className="text-slate-400">—</span>}</dd>
          </div>
        </dl>

        <WalletImpactField
          direction="credit"
          enabled={form.useWallet}
          onEnabledChange={(v) => set('useWallet', v)}
          walletId={form.walletId}
          onWalletChange={(v) => set('walletId', v)}
          keepWalletId={sale?.walletId ?? undefined}
          error={errors.walletId}
        />
        <TextField label={t('الوصف')} maxLength={200} value={form.description} onChange={(e) => set('description', e.target.value)} placeholder={t('مثال: بيع للصاغة')} />
        <TextAreaField label={t('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
        <WalletImpactSummary direction="credit" amount={net?.toString() ?? null} enabled={form.useWallet} walletName={walletName} />
      </form>
    </Modal>
  );
}
