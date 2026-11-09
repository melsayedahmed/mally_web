/**
 * Manage ONE installment of a plan: pay it (a card payment from a wallet,
 * assigned to this installment — or recorded without touching any wallet),
 * see the payments assigned to it and correct one (date, amount, method,
 * source), mark it unpaid (its payments are reversed — kept in the history
 * with the reason, the money returned once), assign an existing card payment
 * to it, or change its number. Paid status always comes from card payments;
 * nothing here is a stand-alone flag.
 */
import { type InstallmentPaymentMethod, type InstallmentPlanDetail, Money, installmentLinePaySchema, installmentPaymentCorrectSchema, today, type MoneyInput } from '@pfm/shared';
import { formatMoney as formatAmount } from '../../lib/money';
import { MoneyCurrency } from '../../lib/currency';
import { AlertTriangle, CalendarClock, Hash, Link2, Pencil, Undo2, Wallet } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, MoneyText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { formatShortDate } from '../../lib/format';
import { newRequestId } from '../../lib/request-id';
import { useMasterList } from '../settings/hooks';
import { Segmented } from '../payday/forms';
import { optionLabel, selectableOptions, inCurrency } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { useInstallmentMutations } from './hooks';
import { LINE_STATUS, lineTitle } from './installments';
import { t } from '@pfm/shared';

/** Installments are paid from a wallet in the card's currency (`currency`). */
function WalletSelect({ value, onChange, error, exclude, currency, label = t('من محفظة') }: { value: string; onChange: (v: string) => void; error?: string | undefined; exclude?: number | undefined; currency: string; label?: string }) {
  const wallets = useMasterList('wallets');
  return (
    <SelectField label={label} required value={value} onChange={(e) => onChange(e.target.value)} error={error}>
      <option value="">{t('اختر المحفظة…')}</option>
      {selectableOptions(inCurrency(wallets.data, currency))
        .filter((w) => w.id !== exclude)
        .map((o) => (
          <option key={o.id} value={o.id}>
            {optionLabel(o)}
          </option>
        ))}
    </SelectField>
  );
}

const METHODS: { value: InstallmentPaymentMethod; label: string; hint: string }[] = [
  { value: 'wallet', label: t('من محفظة'), hint: t('سداد للبطاقة من محفظتك مخصص لهذا القسط: يُخصم من المحفظة مرة واحدة ويُسدد هذا القسط أولاً، ولا يُحسب مصروفاً جديداً.') },
  {
    value: 'external',
    label: t('تسجيل السداد بدون التأثير على المحفظة'),
    hint: t('سيتم تسجيل القسط كمدفوع دون خصم أي مبلغ من المحافظ المسجلة في التطبيق. ينخفض المستحق على البطاقة فقط.'),
  },
];

/** How a payment is recorded: from a wallet (its picker shown), or without touching any wallet (no picker). */
function MethodField({ value, onChange }: { value: InstallmentPaymentMethod; onChange: (v: InstallmentPaymentMethod) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Segmented label={t('طريقة السداد')} value={value} onChange={onChange} options={METHODS} className="[&>button]:whitespace-normal [&>button]:py-1.5" />
      <p className="text-xs leading-5 text-slate-500">{METHODS.find((x) => x.value === value)!.hint}</p>
    </div>
  );
}

const paidFrom = (p: { method: InstallmentPaymentMethod; fromWalletName: string | null }) => (p.method === 'external' ? t('بدون محفظة') : t('من {0}', [p.fromWalletName ?? t('محفظة')]));

const section = 'flex flex-col gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700';
const heading = 'flex items-center gap-1.5 text-[13px] font-bold text-slate-800 dark:text-slate-100';

export function InstallmentLineModal({ plan, lineId, walletIdOfCard, onClose }: { plan: InstallmentPlanDetail; lineId: number; walletIdOfCard?: number | undefined; onClose: () => void }) {
  const formatMoney = (v: MoneyInput) => formatAmount(v, { currency: plan.currency });
  const line = plan.lines.find((l) => l.id === lineId)!;
  const m = useInstallmentMutations();
  const toast = useToast();
  const active = plan.status !== 'cancelled' && !line.superseded;
  const busy = m.payLine.isPending || m.unpayLine.isPending || m.correctLinePayment.isPending || m.assignLinePayment.isPending || m.renumberLine.isPending || m.moveLineDueDate.isPending;
  // Move the due date (an unpaid installment not billed yet; the server sets its billing date by the card's rule).
  const [dueDate, setDueDate] = useState(line.dueDate);
  const fail = (err: unknown) => toast.error(err instanceof ApiError ? err.message : t('تعذر الحفظ'));
  // One id per payment: a double click or a retry is recorded once; the next payment gets a new one.
  const [requestId, setRequestId] = useState(newRequestId);

  // Pay
  const pay = useEntityForm({ method: 'wallet' as InstallmentPaymentMethod, fromWalletId: '', date: today(), amount: line.remaining, notes: '' });
  const onPay = pay.submit(installmentLinePaySchema, (body) => m.payLine.mutateAsync({ lineId, body }), t('تم سداد {0}', [lineTitle(line, plan.count)]), () => setRequestId(newRequestId()), (f) => ({
    method: f.method,
    // Only a wallet payment names a wallet; without one the server refuses (never silently another method).
    fromWalletId: f.method === 'wallet' && f.fromWalletId ? Number(f.fromWalletId) : null,
    date: f.date,
    amount: f.amount,
    notes: f.notes,
    requestId,
  }));

  // Correct one assigned payment
  const [editing, setEditing] = useState<number | null>(null);
  const editingPayment = line.payments.find((p) => p.id === editing);
  const fix = useEntityForm({ method: 'wallet' as InstallmentPaymentMethod, fromWalletId: '', date: today(), amount: '', notes: '', reason: '' });
  const startEdit = (paymentId: number) => {
    const p = line.payments.find((x) => x.id === paymentId)!;
    fix.set('method', p.method);
    fix.set('fromWalletId', p.fromWalletId === null ? '' : String(p.fromWalletId));
    fix.set('date', p.date);
    fix.set('amount', p.amount);
    fix.set('notes', p.notes ?? '');
    fix.set('reason', '');
    setEditing(paymentId);
  };
  const [fixRequest, setFixRequest] = useState(newRequestId);
  const onFix = fix.submit(
    installmentPaymentCorrectSchema,
    (body) => m.correctLinePayment.mutateAsync({ lineId, paymentId: editing!, body }),
    t('تم تصحيح السداد'),
    () => {
      setEditing(null);
      setFixRequest(newRequestId());
    },
    (f) => ({
      reason: f.reason,
      method: f.method,
      fromWalletId: f.method === 'wallet' && f.fromWalletId ? Number(f.fromWalletId) : null,
      date: f.date,
      amount: f.amount,
      notes: f.notes,
      requestId: fixRequest,
    }),
  );

  // Mark unpaid (two steps: what will be reversed, then the reason)
  const [unpaying, setUnpaying] = useState(false);
  const [reason, setReason] = useState('');
  const unpay = () =>
    reason.trim()
      ? m.unpayLine.mutateAsync({ lineId, reason: reason.trim() }).then(() => {
          toast.success(t('{0} أصبح غير مدفوع', [lineTitle(line, plan.count)]));
          setUnpaying(false);
          setReason('');
        }, fail)
      : toast.error(t('اكتب سبب التراجع'));

  // Assign an existing card payment
  const assignable = plan.payments.filter((p) => p.method === 'wallet' && p.transferId !== null && !p.reversedAt && p.lineId !== lineId);
  const [assignId, setAssignId] = useState('');

  // Number
  const [number, setNumber] = useState(String(line.number));

  const st = LINE_STATUS[line.status];
  return (
    <MoneyCurrency currency={plan.currency}>
      <Modal open onClose={onClose} busy={busy} variant="drawer" title={`${lineTitle(line, plan.count)} — ${plan.description}`} description={t('كل تغيير هنا يمر بمدفوعات البطاقة نفسها: لا يُكرر سداداً ولا يغيّر الرصيد إلا مرة واحدة.')}>
        <div className="flex flex-col gap-4">
          <dl className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 text-sm sm:grid-cols-4 dark:bg-slate-800/50">
            <div>
              <dt className="text-xs text-slate-500">{t('الاستحقاق')}</dt>
              <dd className="num font-semibold">{formatShortDate(line.dueDate)}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">{t('المبلغ')}</dt>
              <dd className="font-semibold">
                <MoneyText value={line.amount} />
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">{t('المدفوع')}</dt>
              <dd className="font-semibold text-emerald-700 dark:text-emerald-400">
                <MoneyText value={line.paid} />
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">{t('المتبقي')}</dt>
              <dd className="flex flex-wrap items-center gap-1.5 font-semibold">
                <MoneyText value={line.remaining} />
                <Badge tone={st.tone}>{line.superseded ? t('مستبدل') : st.label}</Badge>
              </dd>
            </div>
          </dl>

          {active && Money.of(line.remaining).isPositive() && (
            <form noValidate onSubmit={onPay} className={section} aria-label={t('سداد هذا القسط')}>
              <p className={heading}>
                <Wallet className="size-4" aria-hidden />{' '}{t('سداد هذا القسط')}
              </p>
              <MethodField value={pay.form.method} onChange={(v) => pay.set('method', v)} />
              <div className={pay.form.method === 'wallet' ? 'grid gap-3 sm:grid-cols-3' : 'grid gap-3 sm:grid-cols-2'}>
                {pay.form.method === 'wallet' && <WalletSelect value={pay.form.fromWalletId} onChange={(v) => pay.set('fromWalletId', v)} error={pay.errors.fromWalletId} exclude={walletIdOfCard} currency={plan.currency} />}
                <TextField label={t('تاريخ السداد')} type="date" required value={pay.form.date} onChange={(e) => pay.set('date', e.target.value)} error={pay.errors.date} />
                <MoneyField label={t('المبلغ')} required value={pay.form.amount} onChange={(e) => pay.set('amount', e.target.value)} error={pay.errors.amount} hint={t('المتبقي {0}', [formatMoney(line.remaining)])} />
              </div>
              {pay.form.method === 'external' && (
                <TextField label={t('ملاحظة (اختياري)')} maxLength={300} placeholder={t('مثلاً: دُفع من حساب خارج التطبيق')} value={pay.form.notes} onChange={(e) => pay.set('notes', e.target.value)} error={pay.errors.notes} />
              )}
              <Button type="submit" variant="success" className="self-start" loading={m.payLine.isPending} disabled={busy}>
                {t('تأكيد السداد')}
              </Button>
            </form>
          )}

          {line.payments.length > 0 && (
            <section className={section} aria-label={t('مدفوعات هذا القسط')}>
              <p className={heading}>
                <Link2 className="size-4" aria-hidden />{' '}{t('مدفوعات مخصصة لهذا القسط')}
              </p>
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {line.payments.map((p) => (
                  <li key={p.id} className="flex flex-col gap-2 py-2">
                    <div className="flex items-center gap-3 text-sm">
                      <span className="min-w-0 flex-1">
                        {paidFrom(p)} · <span className="num">{formatShortDate(p.date)}</span>
                        {p.method === 'external' && (
                          <span className="ms-1.5 inline-block">
                            <Badge tone="neutral" dot={false}>
                              {t('لم يمس أي محفظة')}
                            </Badge>
                          </span>
                        )}
                        {p.notes && <span className="block break-words text-xs text-slate-500">{p.notes}</span>}
                      </span>
                      <MoneyText value={p.amount} className="font-semibold" />
                      {active && editing !== p.id && (
                        <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => startEdit(p.id)} disabled={busy}>
                          {t('تصحيح')}
                        </Button>
                      )}
                    </div>
                    {editing === p.id && editingPayment && (
                      <form noValidate onSubmit={onFix} className="flex flex-col gap-3 rounded-lg bg-slate-50 p-3 dark:bg-slate-800/50" aria-label={t('تصحيح السداد')}>
                        <p className="text-xs leading-5 text-slate-500">{t('يُتراجع عن السداد الأصلي (يبقى في السجل مع السبب) ويُسجَّل السداد المصحح بدلاً منه في خطوة واحدة.')}</p>
                        <MethodField value={fix.form.method} onChange={(v) => fix.set('method', v)} />
                        <div className={fix.form.method === 'wallet' ? 'grid gap-3 sm:grid-cols-3' : 'grid gap-3 sm:grid-cols-2'}>
                          {fix.form.method === 'wallet' && <WalletSelect value={fix.form.fromWalletId} onChange={(v) => fix.set('fromWalletId', v)} error={fix.errors.fromWalletId} exclude={walletIdOfCard} currency={plan.currency} />}
                          <TextField label={t('التاريخ')} type="date" required value={fix.form.date} onChange={(e) => fix.set('date', e.target.value)} error={fix.errors.date} />
                          <MoneyField label={t('المبلغ')} required value={fix.form.amount} onChange={(e) => fix.set('amount', e.target.value)} error={fix.errors.amount} />
                        </div>
                        <TextField label={t('سبب التصحيح')} required maxLength={300} value={fix.form.reason} onChange={(e) => fix.set('reason', e.target.value)} error={fix.errors.reason} />
                        <div className="flex gap-2">
                          <Button type="submit" loading={m.correctLinePayment.isPending} disabled={busy}>
                            {t('حفظ التصحيح')}
                          </Button>
                          <Button data-cancel variant="secondary" onClick={() => setEditing(null)} disabled={busy}>
                            {t('إلغاء')}
                          </Button>
                        </div>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
              {active &&
                (unpaying ? (
                  <div className="flex flex-col gap-2 rounded-lg bg-rose-50 p-3 text-sm text-rose-900 dark:bg-rose-500/10 dark:text-rose-100" role="alert">
                    <p className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                      {t('سيُتراجع عن')}{' '}{line.payments.length === 1 ? t('هذا السداد') : t('{0} مدفوعات', [line.payments.length])}{' '}{t('({0}): يعود مستحقاً على البطاقة', [formatMoney(Money.sum(line.payments.map((p) => p.amount)))])}
                      {line.payments.some((p) => p.method === 'wallet') ? t('، ويعود مبلغ السداد من محفظة إلى محفظته') : ''}
                      {line.payments.some((p) => p.method === 'external') ? t('؛ السداد بدون محفظة يُلغى دون أي أثر على محافظك') : ''}{t('. يبقى السداد في السجل مع السبب.')}
                    </p>
                    <TextField label={t('سبب التراجع')} required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
                    <div className="flex gap-2">
                      <Button variant="danger" icon={<Undo2 className="size-4" />} loading={m.unpayLine.isPending} disabled={busy} onClick={unpay}>
                        {t('تأكيد: غير مدفوع')}
                      </Button>
                      <Button data-cancel variant="secondary" onClick={() => setUnpaying(false)} disabled={busy}>
                        {t('إلغاء')}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button variant="ghost" className="self-start text-rose-700 dark:text-rose-300" icon={<Undo2 className="size-4" />} onClick={() => setUnpaying(true)} disabled={busy}>
                    {t('تعليم كغير مدفوع')}
                  </Button>
                ))}
            </section>
          )}

          {active && Money.of(line.paid).isPositive() && line.payments.length === 0 && (
            <p className="flex items-start gap-2 rounded-xl bg-sky-50 px-3 py-2 text-xs leading-5 text-sky-900 dark:bg-sky-500/10 dark:text-sky-100">
              <Link2 className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              {t('هذا القسط مسدد ضمن سداد عام للبطاقة (يُوزَّع على الأقدم استحقاقاً). لتعليمه كغير مدفوع أو تصحيح سداده، اربط ذلك السداد بهذا القسط أولاً من الأسفل.')}
            </p>
          )}

          {active && assignable.length > 0 && (
            <section className={section} aria-label={t('ربط سداد موجود')}>
              <p className={heading}>
                <Link2 className="size-4" aria-hidden />{' '}{t('ربط سداد مسجل بهذا القسط')}
              </p>
              <p className="text-xs leading-5 text-slate-500">{t('لا تتحرك أي أموال: يُحسب السداد لهذا القسط أولاً بدلاً من الأقدم استحقاقاً.')}</p>
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-56 flex-1">
                  <SelectField label={t('السداد')} value={assignId} onChange={(e) => setAssignId(e.target.value)}>
                    <option value="">{t('اختر سداداً…')}</option>
                    {assignable.map((p) => {
                      const other = p.lineId ? plan.lines.find((l) => l.id === p.lineId) : null;
                      return (
                        <option key={p.transferId} value={p.transferId ?? ''}>
                          {t('{0} — {1} من', [formatShortDate(p.date), formatMoney(p.amount)])}{' '}{p.fromWalletName ?? t('محفظة')}
                          {other ? t(' (مربوط حالياً بـ{0})', [lineTitle(other, plan.count)]) : ''}
                        </option>
                      );
                    })}
                  </SelectField>
                </div>
                <Button
                  variant="secondary"
                  disabled={!assignId || busy}
                  loading={m.assignLinePayment.isPending}
                  onClick={() => m.assignLinePayment.mutateAsync({ lineId, transferId: Number(assignId) }).then(() => (toast.success(t('تم ربط السداد بهذا القسط')), setAssignId('')), fail)}
                >
                  {t('ربط')}
                </Button>
              </div>
            </section>
          )}

          {active && line.kind === 'installment' && (
            <section className={section} aria-label={t('موعد الاستحقاق')}>
              <p className={heading}>
                <CalendarClock className="size-4" aria-hidden />{' '}{t('موعد الاستحقاق')}
              </p>
              {line.dueDateEditable ? (
                <>
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="w-48">
                      <TextField label={t('الموعد الجديد')} type="date" min={today()} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
                    </div>
                    <Button
                      variant="secondary"
                      disabled={busy || !dueDate || dueDate === line.dueDate}
                      loading={m.moveLineDueDate.isPending}
                      onClick={() =>
                        m.moveLineDueDate.mutateAsync({ lineId, dueDate }).then((p) => {
                          const moved = p.lines.find((l) => l.id === lineId);
                          toast.success(t('تم نقل موعد {0} إلى {1}', [lineTitle(line, plan.count), formatShortDate(moved?.dueDate ?? dueDate)]));
                        }, fail)
                      }
                    >
                      {t('حفظ الموعد')}
                    </Button>
                  </div>
                  <p className="text-xs leading-5 text-slate-500">
                    {t('يتغير موعد هذا القسط وحده؛ المبلغ والأقساط الأخرى والمدفوعات لا تتغير. في بطاقة الكشف يُضبط الموعد على تاريخ استحقاق الكشف الذي يُفوتر فيه.')}
                  </p>
                </>
              ) : (
                <p className="text-xs leading-5 text-slate-500">
                  {Money.of(line.paid).isPositive() || line.payments.length
                    ? t('لا يتغير موعد قسط عليه سداد — تراجع عن السداد أولاً.')
                    : t('هذا القسط مُفوتر أو حل موعد فوترته — يبقى موعده كما هو.')}
                </p>
              )}
            </section>
          )}

          {active && line.kind === 'installment' && (
            <section className={section} aria-label={t('رقم القسط')}>
              <p className={heading}>
                <Hash className="size-4" aria-hidden />{' '}{t('رقم القسط')}
              </p>
              <div className="flex flex-wrap items-end gap-2">
                <div className="w-32">
                  <TextField label={t('الرقم')} inputMode="numeric" dir="ltr" value={number} onChange={(e) => setNumber(e.target.value)} />
                </div>
                <Button
                  variant="secondary"
                  disabled={busy || number === String(line.number)}
                  loading={m.renumberLine.isPending}
                  onClick={() => m.renumberLine.mutateAsync({ lineId, number: Number(number) }).then(() => toast.success(t('تم تغيير رقم القسط')), fail)}
                >
                  {t('حفظ الرقم')}
                </Button>
              </div>
              <p className="text-xs leading-5 text-slate-500">{t('من 1 إلى {0}. إن كان الرقم لقسط آخر يُبدَّل الرقمان. الاستحقاق والمبلغ والمدفوعات لا تتغير؛ ترتيب السداد العام يتبع تاريخ الاستحقاق.', [plan.count])}</p>
            </section>
          )}
        </div>
      </Modal>
    </MoneyCurrency>
  );
}
