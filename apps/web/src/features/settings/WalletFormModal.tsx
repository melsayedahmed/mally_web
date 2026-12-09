import {
  WALLET_TYPES,
  WALLET_TYPE_LABELS,
  type WalletListItem,
  cardLastFour,
  Money,
  type WalletType,
  openingBalanceMessage,
  openingBalanceProblem,
  today,
  walletCreateSchema,
  walletUpdateSchema,
} from '@pfm/shared';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { pageCurrency } from '../../lib/locale';
import { ConversionSettingsFields, useConversionSettingsDraft } from '../currency/ConversionSettingsFields';
import { CurrencySelect } from '../currency/CurrencySelect';
import { TransferFeeSection, transferFeeForm, transferFeePayload } from '../wallets/TransferFeeSection';
import { ColorPicker } from './ColorPicker';
import { useMasterMutations } from './hooks';
import { useInstrumentMutations } from '../instruments/hooks';
import { useToast } from '../../components/ui/Toast';
import { useEntityForm } from './useEntityForm';
import { t as tl } from '@pfm/shared';

/**
 * Create or edit a wallet. `cardName`: the wallet belongs to that credit card
 * (its name and type are managed on the card page; the API refuses them here).
 */
export function WalletFormModal({ wallet, cardName, onClose }: { wallet?: WalletListItem; cardName?: string; onClose: () => void }) {
  const { create, update } = useMasterMutations('wallets');
  const { form, set, errors, submit } = useEntityForm({
    name: wallet?.name ?? '',
    type: (wallet?.type ?? 'cash') as WalletType,
    openingBalance: wallet?.openingBalance ?? '0',
    openingDate: wallet?.openingDate ?? today(),
    color: wallet?.color ?? '#0f766e',
    notes: wallet?.notes ?? '',
    isSavings: wallet?.isSavings ?? false,
    currency: wallet?.currency ?? pageCurrency(),
    ...transferFeeForm(wallet),
  });
  // Every amount of a wallet with records is in its currency: it stays (a card's changes on the card page).
  const currencyLocked = Boolean(cardName) || (wallet?.usageCount ?? 0) > 0;
  // Its own conversion rates and fee (optional), saved with it.
  const conversion = useConversionSettingsDraft(wallet?.id, form.currency);
  // A new bank account: its bank and card, kept as a debit card among its payment methods. Only the card's last 4
  // digits are ever sent; a whole number typed here stays in the form.
  const [bank, setBank] = useState('');
  const [card, setCard] = useState('');
  const [cardError, setCardError] = useState<string | undefined>();
  const instruments = useInstrumentMutations();
  const toast = useToast();
  const offersCard = !wallet && form.type === 'bank';
  const addCard = async (walletId: number) => {
    const four = cardLastFour(card) ?? '';
    const bankName = bank.trim();
    if (!offersCard || (!four && !bankName)) return;
    try {
      await instruments.create.mutateAsync({ walletId, kind: 'debit_card', name: (bankName ? tl('كارت {0}', [bankName]) : tl('كارت الحساب')).slice(0, 60), provider: bankName || null, lastFour: four || null });
    } catch {
      toast.error(tl('تمت إضافة المحفظة، بس الكارت ما اتضافش — ضيفه من صفحة المحفظة ← وسائل الدفع'));
    }
  };
  const busy = create.isPending || update.isPending || conversion.busy || instruments.create.isPending;

  // The opening-balance rule the server applies, checked here first: below zero only for a credit card's ledger
  // (its card link); a wallet kept from before the rule keeps its own negative value, unchanged and of type «بطاقة».
  const isCreditCard = Boolean(cardName) || wallet?.isCreditCard === true;
  const legacyNegative = Boolean(wallet) && !isCreditCard && Money.isValid(wallet!.openingBalance) && Money.of(wallet!.openingBalance).isNegative();
  const updateSchema = walletUpdateSchema.superRefine((d, ctx) => {
    if (!wallet) return;
    const problem = openingBalanceProblem({ openingBalance: d.openingBalance ?? wallet.openingBalance, type: d.type ?? wallet.type, isCreditCard, previous: wallet });
    if (problem) ctx.addIssue({ code: 'custom', message: openingBalanceMessage(problem), path: [problem === 'type_change' ? 'type' : 'openingBalance'] });
  });
  // «بطاقة» is not offered for a new wallet (a credit card is added from the cards page); a wallet that already has it keeps it.
  const types = WALLET_TYPES.filter((t) => t !== 'card' || wallet?.type === 'card');

  const prepare = (f: typeof form) => ({ ...f, ...transferFeePayload(f) });
  const submitWallet = wallet
    ? submit(updateSchema, async (data) => conversion.save((await update.mutateAsync({ id: wallet.id, patch: data })).id), tl('تم حفظ المحفظة'), onClose, prepare)
    : submit(
        walletCreateSchema,
        async (data) => {
          const created = await create.mutateAsync(data);
          await conversion.save(created.id);
          await addCard(created.id);
          return created;
        },
        tl('تمت إضافة محفظة "{0}"', [form.name.trim()]),
        onClose,
        prepare,
      );
  const onSubmit = (e: FormEvent) => {
    if (offersCard && cardLastFour(card) === null) {
      e.preventDefault();
      setCardError(tl('اكتب آخر 4 أرقام من الكارت أو رقمه كله'));
      return;
    }
    if (!conversion.check()) {
      e.preventDefault();
      return;
    }
    return submitWallet(e);
  };

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={wallet ? tl('تعديل المحفظة') : tl('محفظة جديدة')}
      description={tl('الرصيد الحالي يُحسب تلقائياً من الرصيد الافتتاحي وكل العمليات المسجلة. تغيير الاسم لا يغيّر أي عملية سابقة.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {tl('إلغاء')}
          </Button>
          <Button type="submit" form="wallet-form" loading={busy}>
            {wallet ? tl('حفظ التعديلات') : tl('إضافة المحفظة')}
          </Button>
        </>
      }
    >
      <form id="wallet-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <TextField
          label={tl('اسم المحفظة')}
          required
          maxLength={60}
          value={form.name}
          onChange={(e) => set('name', e.target.value)}
          error={errors.name}
          placeholder={tl('مثال: كاش، إنستاباي، فودافون كاش')}
          disabled={Boolean(cardName)}
          hint={cardName ? tl('محفظة البطاقة «{0}» — يُغيَّر الاسم من صفحة البطاقة', [cardName]) : undefined}
        />
        <SelectField label={tl('النوع')} required value={form.type} onChange={(e) => set('type', e.target.value as WalletType)} error={errors.type} disabled={Boolean(cardName)}>
          {types.map((t) => (
            <option key={t} value={t}>
              {WALLET_TYPE_LABELS[t]}
            </option>
          ))}
        </SelectField>
        {offersCard && (
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label={tl('اسم البنك (اختياري)')} maxLength={60} value={bank} onChange={(e) => setBank(e.target.value)} placeholder={tl('مثل: البنك الأهلي')} />
            <TextField
              label={tl('رقم الكارت (اختياري)')}
              dir="ltr"
              inputMode="numeric"
              autoComplete="off"
              maxLength={23}
              value={card}
              onChange={(e) => {
                setCard(e.target.value);
                setCardError(undefined);
              }}
              error={cardError}
              placeholder={tl('آخر 4 أرقام أو الرقم كله')}
              hint={tl('بنحفظ آخر 4 أرقام بس عشان نعرف الكارت في العمليات ورسائل البنك — رقم الكارت كله مش بيتبعت ولا بيتحفظ.')}
            />
          </div>
        )}
        <CurrencySelect
          value={form.currency}
          onChange={(c) => set('currency', c)}
          error={errors.currency}
          locked={currencyLocked}
          lockedHint={cardName ? tl('عملة البطاقة «{0}» — تُختار من صفحة البطاقة', [cardName]) : undefined}
        />
        {form.type === 'card' && !cardName && (
          <p className="rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
            {tl('محفظة «بطاقة» هنا رصيد فقط، بلا حد ائتماني ولا كشوف ولا مواعيد سداد ولا تقسيط. لمتابعة بطاقة ائتمان كاملة أضفها من{0}', [' '])}
            <Link to="/credit-cards" onClick={onClose} className="font-semibold underline">
              {tl('صفحة البطاقات')}
            </Link>{tl('{0}وتُنشأ محفظتها تلقائياً.', [' '])}
          </p>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField
            label={tl('الرصيد الافتتاحي')}
            currency={form.currency}
            value={form.openingBalance}
            onChange={(e) => set('openingBalance', e.target.value)}
            error={errors.openingBalance}
            hint={
              isCreditCard
                ? tl('يمكن أن يكون سالباً للبطاقات الائتمانية')
                : legacyNegative
                  ? tl('الرصيد الافتتاحي السالب الحالي يبقى كما هو، ويمكن تغييره إلى صفر أو أكثر فقط')
                  : tl('المبلغ المتاح في بداية فترة المتابعة')
            }
          />
          <TextField
            label={tl('تاريخ بداية المتابعة')}
            type="date"
            required
            value={form.openingDate}
            onChange={(e) => set('openingDate', e.target.value)}
            error={errors.openingDate}
          />
        </div>
        <ColorPicker value={form.color} onChange={(c) => set('color', c)} />
        <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700">
          <input type="checkbox" className="mt-0.5 size-4 accent-brand-600" checked={form.isSavings} onChange={(e) => set('isSavings', e.target.checked)} />
          <span>
            <span className="block font-semibold text-slate-800 dark:text-slate-100">{tl('محفظة ادخار')}</span>
            <span className="block text-xs leading-5 text-slate-500">
              {tl('ما تضيفه إليها (تحويل من محفظة أخرى أو دخل فيها) يُحسب ادخاراً في تحديات رحلتك المالية. التحويل بين محفظتي ادخار لا يُحسب ادخاراً جديداً.')}
            </span>
          </span>
        </label>
        <TransferFeeSection form={form} set={(k, v) => set(k, v as never)} errors={errors} />
        <ConversionSettingsFields currency={form.currency} name={tl('هذه المحفظة')} value={conversion.value} onChange={conversion.onChange} errors={conversion.errors} />
        <TextAreaField label={tl('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}
