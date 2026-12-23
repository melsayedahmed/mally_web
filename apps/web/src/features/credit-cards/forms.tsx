import {
  CREDIT_CARD_REMINDER_LABELS,
  CREDIT_CARD_REMINDER_STAGES,
  type CreditCardDetail,
  type CreditCardDueRule,
  type CreditCardMinPaymentType,
  type CreditCardOverLimitPolicy,
  type CreditCardRepaymentMode,
  type CreditCardSummary,
  creditCardCreateSchema,
  creditCardPurchaseSchema,
  creditCardRepaymentReverseSchema,
  creditCardRepaymentSchema,
  creditCardUpdateSchema,
  Money,
  isValidIsoDate,
  purchaseDueDate,
  statementCycleFor,
  statementDueDate,
  today,
} from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { Info } from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { cn } from '../../lib/cn';
import { formatDate } from '../../lib/format';
import { Segmented } from '../payday/forms';
import { useMasterList } from '../settings/hooks';
import { optionLabel, selectableOptions, walletOptionLabel } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { MoneyCurrency } from '../../lib/currency';
import type { ConversionSide } from '@pfm/shared';
import { pageCurrency } from '../../lib/locale';
import { type ConversionValue, ConversionFields, ConversionReview, conversionPayload, emptyConversion, useConversion } from '../currency/ConversionFields';
import { ConversionSettingsFields, useConversionSettingsDraft } from '../currency/ConversionSettingsFields';
import { CurrencySelect } from '../currency/CurrencySelect';
import { useCurrencies, useExchangeRates } from '../currency/hooks';
import { ForeignPaymentFields, savedRateFor, useForeignConfirm, walletAmountFor } from '../transactions/ForeignPayment';
import { type AppearanceValues, CardAppearanceFields, appearanceOf, firstUnusedColor } from './appearance';
import { useCardMutations, useCreditCards } from './hooks';
import { newRequestId } from '../../lib/request-id';
import { t } from '@pfm/shared';

const DAYS = Array.from({ length: 31 }, (_, i) => i + 1);

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-t border-slate-100 pt-4 first:border-0 first:pt-0 dark:border-slate-800">
      <div>
        <h3 className="text-[13px] font-bold text-slate-800 dark:text-slate-100">{title}</h3>
        {hint && <p className="mt-0.5 text-xs leading-5 text-slate-500">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

const str = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(v));
const num = (v: string) => (v === '' ? null : Number(v));

// ---------------------------------------------------------------- card settings

export function CardFormModal({ card, onClose, onSaved }: { card?: CreditCardSummary; onClose: () => void; onSaved?: (c: CreditCardDetail) => void }) {
  const { create, update } = useCardMutations();
  const others = useCreditCards().data?.cards ?? [];
  const look = appearanceOf(card);
  const { form, set, errors, submit } = useEntityForm({
    ...look,
    // A new card starts on a colour no other card wears yet.
    color: card ? look.color : firstUnusedColor(others).replace(/^violet$/, ''),
    name: card?.name ?? '',
    issuer: card?.issuer ?? '',
    lastFour: card?.lastFour ?? '',
    creditLimit: card?.creditLimit ?? '',
    repaymentMode: (card?.repaymentMode ?? 'purchase_days') as CreditCardRepaymentMode,
    repaymentDays: str(card?.repaymentDays ?? 55),
    purchaseDayCounts: card?.purchaseDayCounts ?? false,
    statementClosingDay: str(card?.statementClosingDay ?? 20),
    dueRule: (card?.dueRule ?? 'days_after_close') as CreditCardDueRule,
    paymentDueDays: str(card?.paymentDueDays ?? 15),
    paymentDueDay: str(card?.paymentDueDay ?? 5),
    minPaymentType: (card?.minPaymentType ?? 'none') as CreditCardMinPaymentType,
    minPaymentValue: card?.minPaymentValue ?? '',
    reminderDays: card?.reminderDays ?? [3, 1, 0, -1],
    utilizationThresholds: (card?.utilizationThresholds ?? [70, 85, 95]).join(t('، ')),
    overLimitPolicy: (card?.overLimitPolicy ?? 'block') as CreditCardOverLimitPolicy,
    notes: card?.notes ?? '',
    initialBalance: '',
    initialDueDate: '',
    openingDate: today(),
    currency: card?.currency ?? pageCurrency(),
  });
  // The card's own conversion rates and fee (optional), on its wallet; saved with the card.
  const conversionSettings = useConversionSettingsDraft(card?.walletId, form.currency);
  const busy = create.isPending || update.isPending || conversionSettings.busy;
  // A card with records keeps its currency (every amount of it is in that currency); the server decides.
  const currencyLocked =
    !!card && (Money.of(card.figures.outstanding).isPositive() || Money.of(card.figures.creditBalance).isPositive() || Money.of(card.paidTotal).isPositive() || card.currentStatement !== null);
  const prepare = (f: typeof form) => ({
    name: f.name,
    nickname: f.nickname,
    network: f.network,
    color: f.color,
    accentColor: f.accentColor,
    numberDisplay: f.numberDisplay,
    issuer: f.issuer,
    lastFour: f.lastFour,
    creditLimit: f.creditLimit,
    repaymentMode: f.repaymentMode,
    repaymentDays: num(f.repaymentDays),
    purchaseDayCounts: f.purchaseDayCounts,
    statementClosingDay: num(f.statementClosingDay),
    dueRule: f.dueRule,
    paymentDueDays: num(f.paymentDueDays),
    paymentDueDay: num(f.paymentDueDay),
    minPaymentType: f.minPaymentType,
    minPaymentValue: f.minPaymentValue,
    reminderDays: f.reminderDays,
    utilizationThresholds: f.utilizationThresholds
      .split(/[,،\s]+/)
      .filter(Boolean)
      .map(Number),
    overLimitPolicy: f.overLimitPolicy,
    notes: f.notes,
    currency: f.currency,
    ...(card ? {} : { initialBalance: f.initialBalance || '0', initialDueDate: f.initialDueDate || null, openingDate: f.openingDate }),
  });
  const done = async (c: unknown) => {
    await conversionSettings.save((c as CreditCardDetail).walletId);
    onSaved?.(c as CreditCardDetail);
    onClose();
  };
  const submitCard = card
    ? submit(creditCardUpdateSchema, async (data) => done(await update.mutateAsync({ id: card.id, body: data })), t('تم حفظ إعدادات البطاقة'), () => undefined, prepare)
    : submit(creditCardCreateSchema, async (data) => done(await create.mutateAsync(data)), t('تمت إضافة البطاقة'), () => undefined, prepare);
  const onSubmit = (e: FormEvent) => {
    if (!conversionSettings.check()) {
      e.preventDefault();
      return;
    }
    return submitCard(e);
  };

  // Live example of the configured rule (user-configured, not the bank's official policy).
  const example = (() => {
    const d = today();
    if (form.repaymentMode === 'purchase_days') {
      const n = Number(form.repaymentDays);
      return Number.isInteger(n) && n >= 1 && n <= 120 ? t('مشتريات اليوم ({0}) تُستحق في {1}', [formatDate(d), formatDate(purchaseDueDate(d, n, form.purchaseDayCounts))]) : null;
    }
    const closing = Number(form.statementClosingDay);
    if (!Number.isInteger(closing) || closing < 1 || closing > 31) return null;
    const cycle = statementCycleFor(d, closing);
    const due =
      form.dueRule === 'days_after_close'
        ? Number(form.paymentDueDays) >= 1 && statementDueDate(cycle.end, 'days_after_close', Number(form.paymentDueDays), null)
        : Number(form.paymentDueDay) >= 1 && statementDueDate(cycle.end, 'fixed_day', null, Number(form.paymentDueDay));
    return due ? t('الكشف الحالي يُغلق {0} ويُستحق {1}', [formatDate(cycle.end), formatDate(due)]) : null;
  })();

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={card ? t('إعدادات {0}', [card.name]) : t('بطاقة ائتمان جديدة')}
      description={t('إعدادات كل بطاقة مستقلة تماماً عن غيرها. لا تُدخل رقم البطاقة كاملاً أو الرقم السري أو CVV.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="credit-card-form" loading={busy}>
            {card ? t('حفظ') : t('إضافة البطاقة')}
          </Button>
        </>
      }
    >
      <MoneyCurrency currency={form.currency}>
        <form id="credit-card-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-5">
          <Section title={t('البطاقة')}>
            <CurrencySelect
              value={form.currency}
              onChange={(c) => set('currency', c)}
              error={errors.currency}
              locked={currencyLocked}
              hint={t('الحد والمستحق والمشتريات والسداد والرسوم والكشوف كلها بعملة البطاقة. لا يمكن تغييرها بعد تسجيل أي عملية.')}
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField label={t('اسم البطاقة')} required maxLength={60} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} placeholder={t('مثال: فيزا البنك الأهلي')} />
              <TextField label={t('البنك المُصدر')} maxLength={60} value={form.issuer} onChange={(e) => set('issuer', e.target.value)} error={errors.issuer} />
              <MoneyField label={t('الحد الائتماني')} required value={form.creditLimit} onChange={(e) => set('creditLimit', e.target.value)} error={errors.creditLimit} />
              <TextField
                label={t('آخر 4 أرقام (اختياري)')}
                inputMode="numeric"
                maxLength={4}
                dir="ltr"
                value={form.lastFour}
                onChange={(e) => set('lastFour', e.target.value.replace(/\D/g, ''))}
                error={errors.lastFour}
                hint={t('للتمييز فقط.')}
              />
            </div>
          </Section>

          <Section title={t('مظهر البطاقة')} hint={t('لكل بطاقة لونها الخاص — يظهر أينما ظهرت البطاقة.')}>
            <CardAppearanceFields
              value={form}
              face={{ name: form.name.trim(), issuer: form.issuer.trim() || null, lastFour: /^\d{4}$/.test(form.lastFour) ? form.lastFour : null, status: card?.status ?? 'active' }}
              onChange={(patch) => (Object.entries(patch) as [keyof AppearanceValues, string][]).forEach(([k, v]) => set(k, v as never))}
              errors={errors}
            />
          </Section>

          <Section title={t('طريقة حساب موعد السداد')} hint={t('قاعدة تحددها أنت لهذه البطاقة — وليست سياسة البنك الرسمية. راجع اتفاقية بطاقتك.')}>
            <Segmented
              label={t('طريقة السداد')}
              value={form.repaymentMode}
              onChange={(v) => set('repaymentMode', v)}
              options={[
                { value: 'purchase_days', label: t('بعد عدد أيام من كل شراء') },
                { value: 'statement', label: t('كشف شهري وموعد سداد') },
              ]}
            />
            {errors.repaymentMode && <p className="text-xs text-rose-600">{errors.repaymentMode}</p>}
            {form.repaymentMode === 'purchase_days' ? (
              <div className="flex flex-col gap-3">
                <TextField label={t('عدد أيام السداد')} required inputMode="numeric" value={form.repaymentDays} onChange={(e) => set('repaymentDays', e.target.value)} error={errors.repaymentDays} hint={t('مثال: 55 يوماً بعد الشراء.')} />
                <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
                  <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={form.purchaseDayCounts} onChange={(e) => set('purchaseDayCounts', e.target.checked)} />
                  <span>
                    {t('يوم الشراء هو اليوم الأول')}
                    <span className="block text-xs text-slate-500">{t('بدونها يبدأ العد من اليوم التالي للشراء.')}</span>
                  </span>
                </label>
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <SelectField label={t('يوم إغلاق الكشف')} required value={form.statementClosingDay} onChange={(e) => set('statementClosingDay', e.target.value)} error={errors.statementClosingDay} hint={t('لو الشهر أقصر يُغلق في آخر يوم منه.')}>
                  {DAYS.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </SelectField>
                <SelectField label={t('موعد السداد')} value={form.dueRule} onChange={(e) => set('dueRule', e.target.value as CreditCardDueRule)}>
                  <option value="days_after_close">{t('بعد عدد أيام من الإغلاق')}</option>
                  <option value="fixed_day">{t('يوم ثابت بعد الإغلاق')}</option>
                </SelectField>
                {form.dueRule === 'days_after_close' ? (
                  <TextField label={t('أيام بعد الإغلاق')} required inputMode="numeric" value={form.paymentDueDays} onChange={(e) => set('paymentDueDays', e.target.value)} error={errors.paymentDueDays} />
                ) : (
                  <SelectField label={t('يوم السداد')} required value={form.paymentDueDay} onChange={(e) => set('paymentDueDay', e.target.value)} error={errors.paymentDueDay}>
                    {DAYS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </SelectField>
                )}
              </div>
            )}
            {example && (
              <p className="flex items-start gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
                <Info className="mt-0.5 size-3.5 shrink-0 text-brand-600" aria-hidden /> {example}
              </p>
            )}
            {card && <p className="text-xs text-slate-500">{t('تغيير القواعد يطبق على المشتريات والكشوف الجديدة فقط؛ المسجلة تحتفظ بمواعيدها.')}</p>}
          </Section>

          <Section title={t('الحد الأدنى والتنبيهات')}>
            <div className="grid gap-3 sm:grid-cols-2">
              <SelectField label={t('الحد الأدنى للسداد')} value={form.minPaymentType} onChange={(e) => set('minPaymentType', e.target.value as CreditCardMinPaymentType)}>
                <option value="none">{t('بدون')}</option>
                <option value="fixed">{t('مبلغ ثابت')}</option>
                <option value="percent">{t('نسبة من الكشف')}</option>
              </SelectField>
              {form.minPaymentType !== 'none' &&
                (form.minPaymentType === 'fixed' ? (
                  <MoneyField label={t('المبلغ')} required value={form.minPaymentValue} onChange={(e) => set('minPaymentValue', e.target.value)} error={errors.minPaymentValue} />
                ) : (
                  <TextField label={t('النسبة %')} required inputMode="decimal" value={form.minPaymentValue} onChange={(e) => set('minPaymentValue', e.target.value)} error={errors.minPaymentValue} />
                ))}
            </div>
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1 text-[13px] font-semibold text-slate-700 dark:text-slate-300">{t('تذكيرات السداد')}</legend>
              <div className="flex flex-wrap gap-1.5">
                {CREDIT_CARD_REMINDER_STAGES.map((d) => {
                  const on = form.reminderDays.includes(d);
                  return (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={on}
                      onClick={() => set('reminderDays', on ? form.reminderDays.filter((x) => x !== d) : [...form.reminderDays, d])}
                      className={cn(
                        'h-8 rounded-full px-3 text-xs font-semibold ring-1 ring-inset',
                        on ? 'bg-brand-50 text-brand-700 ring-brand-300 dark:bg-brand-500/15 dark:text-brand-300 dark:ring-brand-500/40' : 'text-slate-600 ring-slate-200 dark:text-slate-300 dark:ring-slate-700',
                      )}
                    >
                      {CREDIT_CARD_REMINDER_LABELS[d]}
                    </button>
                  );
                })}
              </div>
            </fieldset>
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField label={t('تنبيه نسبة الاستخدام %')} value={form.utilizationThresholds} onChange={(e) => set('utilizationThresholds', e.target.value)} error={errors.utilizationThresholds} hint={t('مثال: 70، 85، 95')} />
              <SelectField label={t('عند تجاوز الحد')} value={form.overLimitPolicy} onChange={(e) => set('overLimitPolicy', e.target.value as CreditCardOverLimitPolicy)}>
                <option value="block">{t('رفض الشراء')}</option>
                <option value="warn">{t('السماح مع تحذير')}</option>
              </SelectField>
            </div>
          </Section>

          {!card && (
            <Section title={t('بداية المتابعة')} hint={t('لو عليها مبلغ مستحق الآن سجّله هنا (بدون تفاصيل المشتريات السابقة).')}>
              <div className="grid gap-3 sm:grid-cols-3">
                <TextField label={t('تاريخ بدء المتابعة')} type="date" required value={form.openingDate} onChange={(e) => set('openingDate', e.target.value)} error={errors.openingDate} />
                <MoneyField label={t('المستحق حالياً')} value={form.initialBalance} onChange={(e) => set('initialBalance', e.target.value)} error={errors.initialBalance} />
                <TextField label={t('موعد سداده')} type="date" value={form.initialDueDate} onChange={(e) => set('initialDueDate', e.target.value)} error={errors.initialDueDate} />
              </div>
            </Section>
          )}
          <ConversionSettingsFields currency={form.currency} name={t('هذه البطاقة')} value={conversionSettings.value} onChange={conversionSettings.onChange} errors={conversionSettings.errors} />
          <TextAreaField label={t('ملاحظات')} rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
        </form>
      </MoneyCurrency>
    </Modal>
  );
}

// ---------------------------------------------------------------- purchase

export function PurchaseModal({
  cards,
  defaultCardId,
  onClose,
  onInstallments,
}: {
  cards: CreditCardSummary[];
  defaultCardId?: number;
  onClose: () => void;
  /** Switch to a purchase paid in installments. */
  onInstallments?: () => void;
}) {
  const categories = useMasterList('categories');
  const { purchase } = useCardMutations();
  const usable = cards.filter((c) => c.status === 'active');
  const [requestId] = useState(newRequestId);
  const { form, set, errors, submit } = useEntityForm({
    cardId: String(defaultCardId ?? usable[0]?.id ?? ''),
    date: today(),
    amount: '',
    categoryId: '',
    description: '',
    notes: '',
    // «الشراء كان بعملة تانية» (0142): the amount field then holds what was paid, in foreignCurrency.
    foreignOn: false,
    foreignCurrency: '',
    foreignRate: '',
  });
  const card = cards.find((c) => String(c.id) === form.cardId);
  const cardCurrency = card?.currency ?? '';
  const foreignOn = form.foreignOn && !!cardCurrency && !!form.foreignCurrency && form.foreignCurrency !== cardCurrency;
  const cardAmount = foreignOn ? walletAmountFor(form.amount, form.foreignCurrency, cardCurrency, form.foreignRate) : form.amount;
  const currencies = useCurrencies();
  const rates = useExchangeRates();
  const choices = [...new Set([...(currencies.data?.inUse ?? []), ...(currencies.data?.available ?? [])])];
  const toggleForeign = (on: boolean) => {
    set('foreignOn', on);
    if (!on || !cardCurrency) return;
    const code = form.foreignCurrency && form.foreignCurrency !== cardCurrency ? form.foreignCurrency : (choices.find((c) => c !== cardCurrency) ?? '');
    set('foreignCurrency', code);
    if (!form.foreignRate) set('foreignRate', savedRateFor(rates.data, code, cardCurrency, form.date));
  };
  const onSubmit = submit(
    creditCardPurchaseSchema,
    (data) => purchase.mutateAsync({ id: Number(form.cardId), body: data }),
    t('تم تسجيل المشتريات على البطاقة'),
    onClose,
    (f) => ({
      date: f.date,
      // Another currency: the card's amount (the server works it out again from what was paid and the rate).
      amount: foreignOn ? cardAmount || f.amount : f.amount,
      ...(foreignOn ? { foreign: { amount: f.amount, currency: f.foreignCurrency, rate: f.foreignRate } } : {}),
      categoryId: f.categoryId ? Number(f.categoryId) : undefined,
      description: f.description,
      notes: f.notes,
      requestId,
    }),
  );
  const confirmRate = useForeignConfirm({
    active: foreignOn,
    amount: form.amount,
    currency: form.foreignCurrency,
    rate: form.foreignRate,
    walletCurrency: cardCurrency,
    walletName: card?.name ?? '',
    walletAmount: cardAmount,
    onRate: (v) => set('foreignRate', v),
  });
  const due =
    card && isValidIsoDate(form.date)
      ? card.repaymentMode === 'purchase_days' && card.repaymentDays
        ? purchaseDueDate(form.date, card.repaymentDays, card.purchaseDayCounts)
        : card.statementClosingDay && card.dueRule
          ? statementDueDate(statementCycleFor(form.date, card.statementClosingDay).end, card.dueRule, card.paymentDueDays, card.paymentDueDay)
          : null
      : null;
  return (
    <Modal
      open
      onClose={onClose}
      busy={purchase.isPending}
      title={t('شراء ببطاقة ائتمان')}
      description={t('يُسجَّل مصروفاً على البطاقة ويزيد المستحق عليها — لا يُخصم شيء من محافظك الآن.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={purchase.isPending}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="card-purchase-form" loading={purchase.isPending} disabled={!usable.length}>
            {t('تسجيل الشراء')}
          </Button>
        </>
      }
    >
      <form id="card-purchase-form" noValidate onSubmit={confirmRate.guard(onSubmit)} className="flex flex-col gap-4">
        {onInstallments && (
          <Segmented
            label={t('طريقة الدفع')}
            value="full"
            options={[
              { value: 'full', label: t('دفع كامل') },
              { value: 'installments', label: t('تقسيط') },
            ]}
            onChange={(v) => v === 'installments' && onInstallments()}
          />
        )}
        <SelectField label={t('البطاقة')} required value={form.cardId} onChange={(e) => set('cardId', e.target.value)}>
          {usable.map((c) => (
            <option key={c.id} value={c.id}>
              {t('{0} — المتاح {1}', [c.name, formatMoney(c.figures.available, { currency: c.currency })])}
            </option>
          ))}
        </SelectField>
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label={t('المبلغ')} required currency={foreignOn ? form.foreignCurrency : card?.currency} value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} hint={card && !foreignOn && card.currency !== pageCurrency() ? t('بعملة البطاقة ({0})', [card.currency]) : undefined} />
          <TextField label={t('تاريخ الشراء')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        </div>
        {card && (
          <ForeignPaymentFields
            on={form.foreignOn}
            onToggle={toggleForeign}
            currency={form.foreignCurrency}
            onCurrency={(code) => {
              set('foreignCurrency', code);
              set('foreignRate', savedRateFor(rates.data, code, cardCurrency, form.date));
            }}
            rate={form.foreignRate}
            onRate={(v) => set('foreignRate', v)}
            walletCurrency={cardCurrency}
            walletName={card.name}
            currencies={choices}
            walletAmount={cardAmount}
            errors={errors}
          />
        )}
        <SelectField label={t('التصنيف')} required value={form.categoryId} onChange={(e) => set('categoryId', e.target.value)} error={errors.categoryId}>
          <option value="">{t('اختر التصنيف…')}</option>
          {selectableOptions(categories.data).map((o) => (
            <option key={o.id} value={o.id}>
              {optionLabel(o)}
            </option>
          ))}
        </SelectField>
        <TextField label={t('الوصف')} maxLength={200} value={form.description} onChange={(e) => set('description', e.target.value)} error={errors.description} />
        {due && <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">{t('موعد سداد هذا الشراء: {0}', [formatDate(due)])}</p>}
      </form>
      {confirmRate.dialog}
    </Modal>
  );
}

// ---------------------------------------------------------------- repayment

/**
 * Pay a card from a wallet. The amount is what the payment settles, in the
 * card's currency. From a wallet in another currency it is a conversion: at
 * the card's own rate (else the wallet's, else the saved one in effect —
 * never assumed) with the card's (else the wallet's) conversion fee; every
 * figure is reviewed before the payment is confirmed.
 */
export function RepaymentModal({ card, onClose }: { card: CreditCardSummary; onClose: () => void }) {
  const wallets = useMasterList('wallets');
  const { repay } = useCardMutations();
  const [requestId] = useState(newRequestId);
  const [conversion, setConversion] = useState<ConversionValue>(emptyConversion);
  const [reviewing, setReviewing] = useState(false);
  const dueNow = Money.of(card.figures.overdue).plus(card.figures.dueToday);
  const suggested = dueNow.isPositive() ? dueNow.toString() : (card.figures.nextDue?.amount ?? card.figures.outstanding);
  const { form, set, errors, submit } = useEntityForm({ fromWalletId: '', date: today(), amount: suggested === '0.00' ? '' : suggested, notes: '' });
  const from = wallets.data?.find((w) => String(w.id) === form.fromWalletId);
  const cardWallet = { id: card.walletId, name: card.name, currency: card.currency, type: 'card', isCreditCard: true };
  const isConversion = !!from && from.currency !== card.currency;
  const converting = useConversion({ from, to: cardWallet, date: form.date, amount: form.amount, amountIn: 'destination', value: conversion });
  const q = converting.quote;
  const save = submit(
    creditCardRepaymentSchema,
    (data) => repay.mutateAsync({ id: card.id, body: data }),
    t('تم تسجيل السداد'),
    onClose,
    (f) => ({
      fromWalletId: f.fromWalletId ? Number(f.fromWalletId) : undefined,
      date: f.date,
      amount: f.amount,
      notes: f.notes,
      requestId,
      ...(isConversion ? { ...conversionPayload(conversion, converting), ...(q ? { sourceAmount: q.amount } : {}) } : {}),
    }),
  );
  // A conversion is reviewed first, then confirmed; a refusal goes back to the form.
  const onSubmit = async (e: FormEvent) => {
    if (isConversion && !reviewing && q) {
      e.preventDefault();
      setReviewing(true);
      return;
    }
    await save(e);
    setReviewing(false);
  };
  const balances =
    isConversion && q
      ? [{ name: from.name, currency: from.currency, before: from.balance.balance, after: Money.of(from.balance.balance).minus(q.sourceDebit).toString() }]
      : undefined;
  return (
    <MoneyCurrency currency={card.currency}>
      <Modal
        open
        onClose={onClose}
        busy={repay.isPending}
        title={reviewing ? t('مراجعة سداد {0}', [card.name]) : t('سداد {0}', [card.name])}
        description={t('يُخصم المبلغ من المحفظة المختارة ويقل المستحق على البطاقة بنفس المبلغ — دون تسجيل مصروف جديد.')}
        footer={
          <>
            {reviewing ? (
              <Button variant="secondary" onClick={() => setReviewing(false)} disabled={repay.isPending}>
                {t('رجوع للتعديل')}
              </Button>
            ) : (
              <Button data-cancel variant="secondary" onClick={onClose} disabled={repay.isPending}>
                {t('إلغاء')}
              </Button>
            )}
            <Button type="submit" form="card-repay-form" variant="success" loading={repay.isPending}>
              {isConversion && q && !reviewing ? t('مراجعة السداد') : t('تأكيد السداد')}
            </Button>
          </>
        }
      >
        <form id="card-repay-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
          {reviewing && from && <ConversionReview state={converting} from={from} to={cardWallet} balances={balances} />}
          <div hidden={reviewing} className="flex flex-col gap-4">
          <dl className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-800/60">
            {[
              [t('المستحق الكلي'), card.figures.outstanding],
              [t('متأخر'), card.figures.overdue],
              [t('القادم'), card.figures.nextDue?.amount ?? '0.00'],
            ].map(([l, v]) => (
              <div key={l}>
                <dt className="text-slate-500">{l}</dt>
                <dd className="font-bold text-slate-800 dark:text-slate-100">{formatMoney(v!)}</dd>
              </div>
            ))}
          </dl>
          <div className="grid gap-4 sm:grid-cols-2">
            <MoneyField
              label={t('مبلغ السداد')}
              required
              value={form.amount}
              onChange={(e) => set('amount', e.target.value)}
              error={errors.amount}
              hint={isConversion ? t('بعملة البطاقة ({0}) — يُخصم من الأقدم استحقاقاً أولاً.', [card.currency]) : t('يُخصم من الأقدم استحقاقاً أولاً.')}
            />
            <TextField label={t('تاريخ السداد')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
          </div>
          <SelectField label={t('من محفظة')} required value={form.fromWalletId} onChange={(e) => set('fromWalletId', e.target.value)} error={errors.fromWalletId}>
            <option value="">{t('اختر المحفظة…')}</option>
            {selectableOptions(wallets.data)
              .filter((w) => w.id !== card.walletId)
              .map((o) => (
                <option key={o.id} value={o.id}>
                  {walletOptionLabel(o)}
                </option>
              ))}
          </SelectField>
          {isConversion && <ConversionFields from={from} to={cardWallet} value={conversion} onChange={setConversion} state={converting} errors={errors} />}
          <TextAreaField label={t('ملاحظات')} rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
          </div>
        </form>
      </Modal>
    </MoneyCurrency>
  );
}

/** The payment being reversed, as either history list shows it. */
export interface RepaymentToReverse {
  transferId: number;
  date: string;
  /** What the card received, in its currency. */
  amount: string;
  fromWalletName: string | null;
  /** In the paying wallet's currency (feeCurrency: the card's for a fee of its own conversion settings). */
  feeAmount?: string;
  feeCurrency?: string | undefined;
  /** A payment from a wallet in another currency: what left that wallet, in its currency, and the rate. */
  conversion?: ConversionSide | null;
}

/**
 * التراجع عن السداد: names the exact payment (date, amount, source wallet and,
 * from a plan, the plan), says what happens to the wallet, the card's debt and
 * the installments, and asks for an optional reason. Nothing else changes:
 * purchases, interest, fees and schedules stay as they are.
 */
export function ReverseRepaymentModal({
  card,
  payment,
  planDescription,
  onClose,
}: {
  card: Pick<CreditCardSummary, 'id' | 'name' | 'figures' | 'currency'>;
  payment: RepaymentToReverse;
  planDescription?: string;
  onClose: () => void;
}) {
  const { reverseRepayment } = useCardMutations();
  const { form, set, errors, submit } = useEntityForm({ reason: '' });
  const busy = reverseRepayment.isPending;
  const wallet = payment.fromWalletName ?? t('المحفظة');
  const fee = payment.feeAmount && Money.of(payment.feeAmount).isPositive() ? payment.feeAmount : null;
  // A conversion fee of the card's own settings was charged on the card: reversing removes it from what it owes.
  const feeOnCard = fee && payment.conversion && payment.feeCurrency === card.currency ? fee : null;
  // What goes back to the wallet, in its currency: a conversion's own amount (the card's is in the card's currency).
  const back = payment.conversion ? { amount: payment.conversion.amount, currency: payment.conversion.currency } : { amount: payment.amount, currency: card.currency };
  const onSubmit = submit(
    creditCardRepaymentReverseSchema,
    (data) => reverseRepayment.mutateAsync({ id: card.id, transferId: payment.transferId, body: data }),
    t('تم التراجع عن السداد وعاد {0} إلى «{1}»', [formatMoney(back.amount, { currency: back.currency }), wallet]),
    onClose,
  );
  return (
    <MoneyCurrency currency={card.currency}>
      <Modal
        open
        onClose={onClose}
        busy={busy}
        size="sm"
        title={t('التراجع عن السداد')}
        footer={
          <>
            <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
              {t('إلغاء')}
            </Button>
            <Button type="submit" form="reverse-repayment-form" variant="danger" loading={busy}>
              {t('التراجع عن السداد')}
            </Button>
          </>
        }
      >
        <form id="reverse-repayment-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4 text-sm">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl bg-slate-50 px-3 py-2.5 dark:bg-slate-800/50">
            <dt className="text-slate-500">{t('البطاقة')}</dt>
            <dd className="text-end font-semibold">{card.name}</dd>
            {planDescription && (
              <>
                <dt className="text-slate-500">{t('خطة التقسيط')}</dt>
                <dd className="text-end">{planDescription}</dd>
              </>
            )}
            <dt className="text-slate-500">{t('تاريخ السداد')}</dt>
            <dd className="num text-end">{formatDate(payment.date)}</dd>
            <dt className="text-slate-500">{t('من محفظة')}</dt>
            <dd className="text-end">{wallet}</dd>
            <dt className="text-slate-500">{t('المبلغ')}</dt>
            <dd className="text-end">
              <MoneyText value={payment.amount} className="font-bold" />
            </dd>
            {payment.conversion && (
              <>
                <dt className="text-slate-500">{t('خُصم من المحفظة')}</dt>
                <dd className="text-end">
                  <MoneyText value={payment.conversion.amount} currency={payment.conversion.currency} />
                  <span className="num block text-[11px] text-slate-500">{t('بسعر 1 {0} = {1} {2}', [payment.conversion.rateBase, payment.conversion.rate, payment.conversion.rateQuote])}</span>
                </dd>
              </>
            )}
            {fee && (
              <>
                <dt className="text-slate-500">{t('رسوم التحويل')}</dt>
                <dd className="text-end">
                  <MoneyText value={fee} currency={payment.feeCurrency ?? back.currency} />
                </dd>
              </>
            )}
          </dl>
          <ul className="flex list-disc flex-col gap-1 ps-5 text-slate-600 dark:text-slate-300">
            <li>
              {t('يعود')}{' '}<MoneyText value={back.amount} currency={back.currency} className="font-semibold" />{' '}{t('إلى «{0}»', [wallet])}{fee ? t('، وتُلغى رسوم التحويل المرتبطة به') : ''}.
            </li>
            <li>
              {t('يزيد المستحق على البطاقة بنفس المبلغ: من')}{' '}<MoneyText value={card.figures.outstanding} />{' '}{t('إلى{0}', [' '])}
              <MoneyText value={Money.of(card.figures.outstanding).plus(payment.amount).minus(feeOnCard ?? '0').toString()} className="font-semibold" />{t('، ويقل المتاح من الحد تبعاً لذلك.')}
            </li>
            <li>{t('يُعاد توزيع المدفوعات الباقية على الأقدم استحقاقاً، فقد يعود قسط أو كشف غير مدفوع أو مدفوعاً جزئياً.')}</li>
            <li>{t('لا تتغير المشتريات ولا الفوائد ولا المصاريف ولا جداول الأقساط، ويبقى السداد في السجل موسوماً «تم التراجع عنه».')}</li>
          </ul>
          <TextAreaField label={t('سبب التراجع (اختياري)')} value={form.reason} maxLength={300} onChange={(e) => set('reason', e.target.value)} error={errors.reason} />
        </form>
      </Modal>
    </MoneyCurrency>
  );
}
