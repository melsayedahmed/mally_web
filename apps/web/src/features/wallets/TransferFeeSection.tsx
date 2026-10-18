import {
  TRANSFER_FEE_METHODS,
  TRANSFER_FEE_METHOD_LABELS,
  TRANSFER_FEE_PAYERS,
  TRANSFER_FEE_PAYER_LABELS,
  TRANSFER_FEE_UNIT_ROUNDINGS,
  TRANSFER_FEE_UNIT_ROUNDING_LABELS,
  type TransferFeeMethod,
  type TransferFeePayer,
  type TransferFeeQuote,
  type TransferFeeUnitRounding,
  type WalletTransferFeeFields,
  FinanceDecimal,
  Money,
  quoteTransferFee,
  walletTransferFeeRule,
} from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { useState } from 'react';
import { MoneyText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextField } from '../../components/ui/Field';

const egp = (v: string) => `${formatMoney(v, { withCurrency: false })} ج.م`;

/** The wallet's transfer-fee rule in one line (null when transfers from it carry no fee). */
export function transferFeeSummary(w: WalletTransferFeeFields): string | null {
  if (!w.transferFeeEnabled || !w.transferFeeMethod) return null;
  const parts: string[] = [];
  if (w.transferFeeMethod === 'percentage' && w.transferFeePercent) parts.push(`${new FinanceDecimal(w.transferFeePercent).toString()}% من المبلغ`);
  if (w.transferFeeMethod === 'per_unit' && w.transferFeePerUnit && w.transferFeeUnitAmount) parts.push(`${egp(w.transferFeePerUnit)} لكل ${egp(w.transferFeeUnitAmount)}`);
  if (w.transferFeeFixed && !Money.of(w.transferFeeFixed).isZero()) parts.push(w.transferFeeMethod === 'fixed' ? egp(w.transferFeeFixed) : `+ ${egp(w.transferFeeFixed)} ثابتة`);
  if (w.transferFeeMin) parts.push(`حد أدنى ${egp(w.transferFeeMin)}`);
  if (w.transferFeeMax) parts.push(`حد أقصى ${egp(w.transferFeeMax)}`);
  parts.push(w.transferFeePayer === 'source' ? 'تُخصم من هذه المحفظة فوق المبلغ' : 'تُخصم من المبلغ الواصل للمستلم');
  return parts.join(' · ');
}

/** The fee settings as form strings (empty = not set). */
export interface TransferFeeForm {
  transferFeeEnabled: boolean;
  transferFeeMethod: TransferFeeMethod;
  transferFeeFixed: string;
  transferFeePercent: string;
  transferFeePerUnit: string;
  transferFeeUnitAmount: string;
  transferFeeUnitRounding: TransferFeeUnitRounding;
  transferFeeMin: string;
  transferFeeMax: string;
  transferFeePayer: TransferFeePayer;
}

export function transferFeeForm(w?: WalletTransferFeeFields): TransferFeeForm {
  return {
    transferFeeEnabled: w?.transferFeeEnabled ?? false,
    transferFeeMethod: w?.transferFeeMethod ?? 'per_unit',
    transferFeeFixed: w?.transferFeeFixed ?? '',
    transferFeePercent: w?.transferFeePercent ? String(Number(w.transferFeePercent)) : '',
    transferFeePerUnit: w?.transferFeePerUnit ?? '',
    transferFeeUnitAmount: w?.transferFeeUnitAmount ?? '',
    transferFeeUnitRounding: w?.transferFeeUnitRounding ?? 'proportional',
    transferFeeMin: w?.transferFeeMin ?? '',
    transferFeeMax: w?.transferFeeMax ?? '',
    transferFeePayer: w?.transferFeePayer ?? 'source',
  };
}

/** API payload: only the fields the method uses are kept; the rest are cleared. */
export function transferFeePayload(f: TransferFeeForm) {
  const m = f.transferFeeMethod;
  const v = (s: string) => (s.trim() === '' ? null : s.trim());
  return {
    transferFeeEnabled: f.transferFeeEnabled,
    transferFeeMethod: m,
    transferFeeFixed: v(f.transferFeeFixed),
    transferFeePercent: m === 'percentage' ? v(f.transferFeePercent) : null,
    transferFeePerUnit: m === 'per_unit' ? v(f.transferFeePerUnit) : null,
    transferFeeUnitAmount: m === 'per_unit' ? v(f.transferFeeUnitAmount) : null,
    transferFeeUnitRounding: f.transferFeeUnitRounding,
    transferFeeMin: v(f.transferFeeMin),
    transferFeeMax: v(f.transferFeeMax),
    transferFeePayer: f.transferFeePayer,
  };
}

function quote(f: TransferFeeForm, amount: string): TransferFeeQuote | null {
  try {
    return quoteTransferFee(walletTransferFeeRule(transferFeePayload(f) as WalletTransferFeeFields), amount);
  } catch {
    return null;
  }
}

const SAMPLES = ['100', '1000', '1100', '5000', '30000'];

/** "رسوم التحويل": the wallet's own fee rule for transfers made from it, with a live preview. */
export function TransferFeeSection({
  form,
  set,
  errors,
}: {
  form: TransferFeeForm;
  set: <K extends keyof TransferFeeForm>(key: K, value: TransferFeeForm[K]) => void;
  errors: Record<string, string | undefined>;
}) {
  const [custom, setCustom] = useState('');
  const m = form.transferFeeMethod;
  const amounts = custom && Number(custom) > 0 ? [...SAMPLES, custom] : SAMPLES;

  return (
    <fieldset className="flex flex-col gap-4 rounded-xl border border-slate-200 p-3 sm:p-4 dark:border-slate-700">
      <legend className="px-1 text-sm font-semibold text-slate-800 dark:text-slate-100">رسوم التحويل</legend>
      <label className="flex items-start gap-2.5">
        <input
          type="checkbox"
          className="mt-1 size-4 accent-brand-600"
          checked={form.transferFeeEnabled}
          onChange={(e) => set('transferFeeEnabled', e.target.checked)}
        />
        <span className="text-[13px] leading-6 text-slate-700 dark:text-slate-300">
          تُحسب رسوم على التحويلات من هذه المحفظة
          <span className="block text-xs text-slate-500">عند الإيقاف لا تُحسب أي رسوم. التعديل يسري على التحويلات الجديدة فقط ولا يغيّر رسوماً مسجلة.</span>
        </span>
      </label>

      {form.transferFeeEnabled && (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField label="طريقة الحساب" required value={m} onChange={(e) => set('transferFeeMethod', e.target.value as TransferFeeMethod)} error={errors.transferFeeMethod}>
              {TRANSFER_FEE_METHODS.map((x) => (
                <option key={x} value={x}>
                  {TRANSFER_FEE_METHOD_LABELS[x]}
                </option>
              ))}
            </SelectField>
            <SelectField label="من يتحمل الرسوم" required value={form.transferFeePayer} onChange={(e) => set('transferFeePayer', e.target.value as TransferFeePayer)} error={errors.transferFeePayer}>
              {TRANSFER_FEE_PAYERS.map((x) => (
                <option key={x} value={x}>
                  {TRANSFER_FEE_PAYER_LABELS[x]}
                </option>
              ))}
            </SelectField>
          </div>

          {m === 'percentage' && (
            <TextField
              label="النسبة (%)"
              required
              dir="ltr"
              inputMode="decimal"
              placeholder="0.1"
              value={form.transferFeePercent}
              onChange={(e) => set('transferFeePercent', e.target.value)}
              error={errors.transferFeePercent}
            />
          )}
          {m === 'per_unit' && (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <MoneyField label="الرسوم لكل شريحة" required placeholder="1" value={form.transferFeePerUnit} onChange={(e) => set('transferFeePerUnit', e.target.value)} error={errors.transferFeePerUnit} />
                <MoneyField label="قيمة الشريحة" required placeholder="1000" value={form.transferFeeUnitAmount} onChange={(e) => set('transferFeeUnitAmount', e.target.value)} error={errors.transferFeeUnitAmount} hint="مثال: 1 جنيه لكل 1,000 جنيه" />
              </div>
              <SelectField
                label="عدّ الشرائح"
                value={form.transferFeeUnitRounding}
                onChange={(e) => set('transferFeeUnitRounding', e.target.value as TransferFeeUnitRounding)}
                error={errors.transferFeeUnitRounding}
              >
                {TRANSFER_FEE_UNIT_ROUNDINGS.map((x) => (
                  <option key={x} value={x}>
                    {TRANSFER_FEE_UNIT_ROUNDING_LABELS[x]}
                  </option>
                ))}
              </SelectField>
            </>
          )}
          <div className="grid gap-4 sm:grid-cols-3">
            <MoneyField
              label={m === 'fixed' ? 'الرسوم الثابتة' : 'رسوم ثابتة إضافية'}
              required={m === 'fixed'}
              value={form.transferFeeFixed}
              onChange={(e) => set('transferFeeFixed', e.target.value)}
              error={errors.transferFeeFixed}
              hint={m === 'fixed' ? undefined : 'اختياري — تُضاف قبل الحد الأدنى والأقصى'}
            />
            <MoneyField label="الحد الأدنى" value={form.transferFeeMin} onChange={(e) => set('transferFeeMin', e.target.value)} error={errors.transferFeeMin} hint="اختياري" />
            <MoneyField label="الحد الأقصى" value={form.transferFeeMax} onChange={(e) => set('transferFeeMax', e.target.value)} error={errors.transferFeeMax} hint="اختياري" />
          </div>

          <div className="rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-800/50">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-medium text-slate-500">معاينة الرسوم</p>
              <input
                dir="ltr"
                inputMode="decimal"
                placeholder="مبلغ آخر…"
                aria-label="مبلغ للمعاينة"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                className="h-8 w-32 rounded-lg border border-slate-200 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[300px] text-xs">
                <thead className="text-slate-500">
                  <tr>
                    <th className="py-1 text-start font-medium">المبلغ</th>
                    <th className="py-1 text-end font-medium">المحسوب</th>
                    <th className="py-1 text-end font-medium">الرسوم</th>
                    <th className="py-1 text-end font-medium">{form.transferFeePayer === 'source' ? 'يُخصم من المحفظة' : 'يصل للمستلم'}</th>
                  </tr>
                </thead>
                <tbody>
                  {amounts.map((a) => {
                    const q = quote(form, a);
                    return (
                      <tr key={a} className="border-t border-slate-200/70 dark:border-slate-700/70">
                        <td className="py-1">
                          <MoneyText value={a} />
                        </td>
                        <td className="py-1 text-end text-slate-500">{q ? <MoneyText value={q.calculatedFee} /> : '—'}</td>
                        <td className="py-1 text-end font-semibold">
                          {q ? (
                            <>
                              <MoneyText value={q.fee} />
                              {q.limit && <span className="ms-1 text-[10px] font-normal text-slate-400">({q.limit === 'min' ? 'الحد الأدنى' : 'الحد الأقصى'})</span>}
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-1 text-end">{q ? <MoneyText value={form.transferFeePayer === 'source' ? q.sourceDebit : q.destinationCredit} /> : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-[11px] leading-5 text-slate-500">الرسوم = الرسوم الثابتة + الجزء المتغير، ثم تُحصر بين الحد الأدنى والأقصى. القيم أمثلة توضيحية لطريقة الحساب.</p>
          </div>
        </>
      )}
    </fieldset>
  );
}
