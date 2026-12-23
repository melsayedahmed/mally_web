/**
 * A wallet's or card's own conversion settings (optional), for each pair of
 * its currency with another the account can use (USD/EGP): the bank's buying
 * and selling rates — both or neither; without them the saved rates
 * (Settings → Exchange rates) apply — and the conversion fee: a percentage
 * of the amount on this wallet's side plus an optional fixed fee in its
 * currency. They apply to new conversions only: a recorded transfer keeps
 * the rate and fee it applied.
 */
import { type ConversionSetting, type CurrencyPair, FinanceDecimal, Money, conversionSettingsSchema, issuesToFieldErrors, pairLabel, ratePair, t, walletCurrencies } from '@pfm/shared';
import { ArrowLeftRight } from 'lucide-react';
import { useState } from 'react';
import { MoneyField, TextField } from '../../components/ui/Field';
import { ApiError } from '../../lib/api';
import { pageCurrency } from '../../lib/locale';
import { rateFormula } from './ConversionFields';
import { useConversionSettings, useSaveConversionSettings } from './hooks';

export interface ConversionSettingDraft {
  buyRate: string;
  sellRate: string;
  feePercent: string;
  feeFixed: string;
}
/** One draft per pair ("USD/EGP"). */
export type ConversionSettingsDraft = Record<string, ConversionSettingDraft>;

/** The pairs a wallet in `currency` can convert in: its currency with each other one the account can use. */
export function settingPairs(currency: string): CurrencyPair[] {
  const account = pageCurrency();
  return walletCurrencies(account)
    .filter((c) => c !== currency)
    .map((c) => ratePair(currency, c, account));
}

const blank = (): ConversionSettingDraft => ({ buyRate: '', sellRate: '', feePercent: '', feeFixed: '' });

/** The form strings of a wallet's saved settings (empty for none). */
export function conversionSettingsDraft(settings: readonly ConversionSetting[] | undefined, walletId: number | undefined): ConversionSettingsDraft {
  const draft: ConversionSettingsDraft = {};
  for (const s of settings ?? []) {
    if (s.walletId !== walletId) continue;
    draft[`${s.baseCurrency}/${s.quoteCurrency}`] = {
      buyRate: s.buyRate ?? '',
      sellRate: s.sellRate ?? '',
      feePercent: new FinanceDecimal(s.feePercent).gt(0) ? s.feePercent : '',
      feeFixed: Money.of(s.feeFixed).isPositive() ? s.feeFixed : '',
    };
  }
  return draft;
}

/** The API body (PUT /wallets/:id/conversion-settings) for the pairs of a wallet in `currency`. */
export function conversionSettingsPayload(draft: ConversionSettingsDraft, currency: string) {
  return settingPairs(currency).map((p) => {
    const d = draft[pairLabel(p)] ?? blank();
    return { baseCurrency: p.base, quoteCurrency: p.quote, buyRate: d.buyRate.trim(), sellRate: d.sellRate.trim(), feePercent: d.feePercent.trim(), feeFixed: d.feeFixed.trim() };
  });
}

const same = (a: ConversionSettingDraft | undefined, b: ConversionSettingDraft | undefined) =>
  (['buyRate', 'sellRate', 'feePercent', 'feeFixed'] as const).every((k) => (a?.[k] ?? '').trim() === (b?.[k] ?? '').trim());

/** Whether the draft differs from what is saved (only then is it sent). */
export function conversionSettingsChanged(draft: ConversionSettingsDraft, saved: ConversionSettingsDraft, currency: string): boolean {
  return settingPairs(currency).some((p) => !same(draft[pairLabel(p)], saved[pairLabel(p)]));
}

/** Field errors of PUT /conversion-settings ("settings.0.sellRate") as the draft's ("USD/EGP.sellRate"). */
export function conversionSettingsErrors(fields: Record<string, string>, currency: string): Record<string, string> {
  const pairs = settingPairs(currency);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields)) {
    const m = /^settings\.(\d+)\.(\w+)$/.exec(k);
    const p = m ? pairs[Number(m[1])] : undefined;
    if (m && p) out[`${pairLabel(p)}.${m[2] === 'baseCurrency' || m[2] === 'quoteCurrency' ? 'buyRate' : m[2]}`] = v;
  }
  return out;
}

/**
 * The settings of one wallet in a form: the draft (the saved values until
 * edited), its errors, `check()` before the form saves anything (so a wallet
 * is never created with settings that can't be saved), and `save(walletId)`
 * after the wallet itself is saved — only when something changed.
 */
export function useConversionSettingsDraft(walletId: number | undefined, currency: string) {
  const settings = useConversionSettings();
  const saveSettings = useSaveConversionSettings();
  const saved = conversionSettingsDraft(settings.data, walletId);
  const [draft, setDraft] = useState<ConversionSettingsDraft | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const value = draft ?? saved;
  const body = () => ({ settings: conversionSettingsPayload(value, currency) });
  return {
    value,
    errors,
    onChange: (v: ConversionSettingsDraft) => {
      setDraft(v);
      setErrors({});
    },
    check: () => {
      const parsed = conversionSettingsSchema.safeParse(body());
      setErrors(parsed.success ? {} : conversionSettingsErrors(issuesToFieldErrors(parsed.error.issues), currency));
      return parsed.success;
    },
    save: async (id: number) => {
      if (!conversionSettingsChanged(value, saved, currency)) return;
      try {
        await saveSettings.mutateAsync({ walletId: id, settings: body().settings });
      } catch (err) {
        if (err instanceof ApiError) setErrors(conversionSettingsErrors(err.fields, currency));
        throw err;
      }
    },
    busy: saveSettings.isPending,
  };
}

export function ConversionSettingsFields({
  currency,
  name,
  value,
  onChange,
  errors = {},
}: {
  /** The wallet's (or card's) currency. */
  currency: string;
  /** "المحفظة" / "البطاقة": what the hints call it. */
  name: string;
  value: ConversionSettingsDraft;
  onChange: (v: ConversionSettingsDraft) => void;
  errors?: Record<string, string>;
}) {
  const pairs = settingPairs(currency);
  if (pairs.length === 0) return null;
  const account = pageCurrency();
  const filled = (p: CurrencyPair) => Object.values(value[pairLabel(p)] ?? {}).some((v) => String(v).trim() !== '');
  const shown = pairs.filter((p) => p.base === account || p.quote === account || filled(p));
  const folded = pairs.filter((p) => !shown.includes(p));
  const renderPair = (p: CurrencyPair) => {
        const d = value[pairLabel(p)] ?? blank();
        const key = (f: keyof ConversionSettingDraft) => errors[`${pairLabel(p)}.${f}`];
        return (
          <div key={pairLabel(p)} className="flex flex-col gap-3">
            {pairs.length > 1 && <p className="num text-xs font-semibold text-slate-600 dark:text-slate-300">{pairLabel(p)}</p>}
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField
                label={t('سعر شراء البنك: {0}', [rateFormula(p)])}
                inputMode="decimal"
                dir="ltr"
                value={d.buyRate}
                onChange={(e) => set(p, { buyRate: e.target.value })}
                error={key('buyRate')}
                hint={t('عند بيع {0} (تحويل {0} إلى {1}).', [p.base, p.quote])}
                placeholder="48.40"
              />
              <TextField
                label={t('سعر بيع البنك: {0}', [rateFormula(p)])}
                inputMode="decimal"
                dir="ltr"
                value={d.sellRate}
                onChange={(e) => set(p, { sellRate: e.target.value })}
                error={key('sellRate')}
                hint={t('عند شراء {0} (تحويل {1} إلى {0}).', [p.base, p.quote])}
                placeholder="48.60"
              />
              <TextField
                label={t('رسوم التحويل بين العملات (%)')}
                inputMode="decimal"
                dir="ltr"
                value={d.feePercent}
                onChange={(e) => set(p, { feePercent: e.target.value })}
                error={key('feePercent')}
                hint={t('نسبة من المبلغ بعملة {0}.', [currency])}
                placeholder="0"
              />
              <MoneyField
                label={t('رسوم ثابتة (اختياري)')}
                currency={currency}
                value={d.feeFixed}
                onChange={(e) => set(p, { feeFixed: e.target.value })}
                error={key('feeFixed')}
                hint={t('تُضاف للنسبة في كل عملية.')}
              />
            </div>
          </div>
        );
  };
  const set = (p: CurrencyPair, patch: Partial<ConversionSettingDraft>) => onChange({ ...value, [pairLabel(p)]: { ...(value[pairLabel(p)] ?? blank()), ...patch } });

  return (
    <fieldset className="flex flex-col gap-4 rounded-xl border border-slate-200 p-3 sm:p-4 dark:border-slate-700">
      <legend className="flex items-center gap-1.5 px-1 text-sm font-semibold text-slate-800 dark:text-slate-100">
        <ArrowLeftRight className="size-4 text-sky-600" aria-hidden />
        {t('التحويل بين العملات')}
      </legend>
      <p className="-mt-1 text-xs leading-5 text-slate-500">
        {t('اختياري. يُطبق عند التحويل أو السداد بين {0} ومحفظة أو بطاقة بعملة أخرى. بدون سعر خاص يُستخدم أحدث سعر في «أسعار الصرف». التعديل يسري على العمليات الجديدة فقط ولا يغيّر عملية مسجلة.', [name])}
      </p>
      {/* The pair with the account's currency (and any pair already filled in) first; the others folded away. */}
      {shown.map((p) => renderPair(p))}
      {folded.length > 0 && (
        <details className="rounded-lg border border-dashed border-slate-200 p-3 dark:border-slate-700">
          <summary className="cursor-pointer text-xs font-semibold text-slate-600 dark:text-slate-300">{t('عملات تانية ({0})', [folded.map((f) => pairLabel(f)).join('، ')])}</summary>
          <div className="mt-3 flex flex-col gap-4">{folded.map((p) => renderPair(p))}</div>
        </details>
      )}
      <p className="text-[11px] leading-5 text-slate-500">
        {t('الرسوم تُخصم من {0} بعملتها وتُسجل مصروفاً تحت «رسوم التحويل». عند السداد لبطاقة تُطبق إعدادات البطاقة أولاً.', [name])}
      </p>
    </fieldset>
  );
}
