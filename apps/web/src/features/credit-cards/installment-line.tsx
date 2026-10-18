/**
 * Manage ONE installment of a plan: pay it (a card payment from a wallet,
 * assigned to this installment — or recorded without touching any wallet),
 * see the payments assigned to it and correct one (date, amount, method,
 * source), mark it unpaid (its payments are reversed — kept in the history
 * with the reason, the money returned once), assign an existing card payment
 * to it, or change its number. Paid status always comes from card payments;
 * nothing here is a stand-alone flag.
 */
import { type InstallmentPaymentMethod, type InstallmentPlanDetail, Money, installmentLinePaySchema, installmentPaymentCorrectSchema, today } from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { AlertTriangle, Hash, Link2, Pencil, Undo2, Wallet } from 'lucide-react';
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
import { optionLabel, selectableOptions } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { useInstallmentMutations } from './hooks';
import { LINE_STATUS, lineTitle } from './installments';

function WalletSelect({ value, onChange, error, exclude, label = 'من محفظة' }: { value: string; onChange: (v: string) => void; error?: string | undefined; exclude?: number | undefined; label?: string }) {
  const wallets = useMasterList('wallets');
  return (
    <SelectField label={label} required value={value} onChange={(e) => onChange(e.target.value)} error={error}>
      <option value="">اختر المحفظة…</option>
      {selectableOptions(wallets.data)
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
  { value: 'wallet', label: 'من محفظة', hint: 'سداد للبطاقة من محفظتك مخصص لهذا القسط: يُخصم من المحفظة مرة واحدة ويُسدد هذا القسط أولاً، ولا يُحسب مصروفاً جديداً.' },
  {
    value: 'external',
    label: 'تسجيل السداد بدون التأثير على المحفظة',
    hint: 'سيتم تسجيل القسط كمدفوع دون خصم أي مبلغ من المحافظ المسجلة في التطبيق. ينخفض المستحق على البطاقة فقط.',
  },
];

/** How a payment is recorded: from a wallet (its picker shown), or without touching any wallet (no picker). */
function MethodField({ value, onChange }: { value: InstallmentPaymentMethod; onChange: (v: InstallmentPaymentMethod) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Segmented label="طريقة السداد" value={value} onChange={onChange} options={METHODS} className="[&>button]:whitespace-normal [&>button]:py-1.5" />
      <p className="text-xs leading-5 text-slate-500">{METHODS.find((x) => x.value === value)!.hint}</p>
    </div>
  );
}

const paidFrom = (p: { method: InstallmentPaymentMethod; fromWalletName: string | null }) => (p.method === 'external' ? 'بدون محفظة' : `من ${p.fromWalletName ?? 'محفظة'}`);

const section = 'flex flex-col gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700';
const heading = 'flex items-center gap-1.5 text-[13px] font-bold text-slate-800 dark:text-slate-100';

export function InstallmentLineModal({ plan, lineId, walletIdOfCard, onClose }: { plan: InstallmentPlanDetail; lineId: number; walletIdOfCard?: number | undefined; onClose: () => void }) {
  const line = plan.lines.find((l) => l.id === lineId)!;
  const m = useInstallmentMutations();
  const toast = useToast();
  const active = plan.status !== 'cancelled' && !line.superseded;
  const busy = m.payLine.isPending || m.unpayLine.isPending || m.correctLinePayment.isPending || m.assignLinePayment.isPending || m.renumberLine.isPending;
  const fail = (err: unknown) => toast.error(err instanceof ApiError ? err.message : 'تعذر الحفظ');
  // One id per payment: a double click or a retry is recorded once; the next payment gets a new one.
  const [requestId, setRequestId] = useState(newRequestId);

  // Pay
  const pay = useEntityForm({ method: 'wallet' as InstallmentPaymentMethod, fromWalletId: '', date: today(), amount: line.remaining, notes: '' });
  const onPay = pay.submit(installmentLinePaySchema, (body) => m.payLine.mutateAsync({ lineId, body }), `تم سداد ${lineTitle(line, plan.count)}`, () => setRequestId(newRequestId()), (f) => ({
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
    'تم تصحيح السداد',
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
          toast.success(`${lineTitle(line, plan.count)} أصبح غير مدفوع`);
          setUnpaying(false);
          setReason('');
        }, fail)
      : toast.error('اكتب سبب التراجع');

  // Assign an existing card payment
  const assignable = plan.payments.filter((p) => p.method === 'wallet' && p.transferId !== null && !p.reversedAt && p.lineId !== lineId);
  const [assignId, setAssignId] = useState('');

  // Number
  const [number, setNumber] = useState(String(line.number));

  const st = LINE_STATUS[line.status];
  return (
    <Modal open onClose={onClose} busy={busy} variant="drawer" title={`${lineTitle(line, plan.count)} — ${plan.description}`} description="كل تغيير هنا يمر بمدفوعات البطاقة نفسها: لا يُكرر سداداً ولا يغيّر الرصيد إلا مرة واحدة.">
      <div className="flex flex-col gap-4">
        <dl className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 text-sm sm:grid-cols-4 dark:bg-slate-800/50">
          <div>
            <dt className="text-xs text-slate-500">الاستحقاق</dt>
            <dd className="num font-semibold">{formatShortDate(line.dueDate)}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">المبلغ</dt>
            <dd className="font-semibold">
              <MoneyText value={line.amount} />
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">المدفوع</dt>
            <dd className="font-semibold text-emerald-700 dark:text-emerald-400">
              <MoneyText value={line.paid} />
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">المتبقي</dt>
            <dd className="flex flex-wrap items-center gap-1.5 font-semibold">
              <MoneyText value={line.remaining} />
              <Badge tone={st.tone}>{line.superseded ? 'مستبدل' : st.label}</Badge>
            </dd>
          </div>
        </dl>

        {active && Money.of(line.remaining).isPositive() && (
          <form noValidate onSubmit={onPay} className={section} aria-label="سداد هذا القسط">
            <p className={heading}>
              <Wallet className="size-4" aria-hidden /> سداد هذا القسط
            </p>
            <MethodField value={pay.form.method} onChange={(v) => pay.set('method', v)} />
            <div className={pay.form.method === 'wallet' ? 'grid gap-3 sm:grid-cols-3' : 'grid gap-3 sm:grid-cols-2'}>
              {pay.form.method === 'wallet' && <WalletSelect value={pay.form.fromWalletId} onChange={(v) => pay.set('fromWalletId', v)} error={pay.errors.fromWalletId} exclude={walletIdOfCard} />}
              <TextField label="تاريخ السداد" type="date" required value={pay.form.date} onChange={(e) => pay.set('date', e.target.value)} error={pay.errors.date} />
              <MoneyField label="المبلغ" required value={pay.form.amount} onChange={(e) => pay.set('amount', e.target.value)} error={pay.errors.amount} hint={`المتبقي ${formatMoney(line.remaining)}`} />
            </div>
            {pay.form.method === 'external' && (
              <TextField label="ملاحظة (اختياري)" maxLength={300} placeholder="مثلاً: دُفع من حساب خارج التطبيق" value={pay.form.notes} onChange={(e) => pay.set('notes', e.target.value)} error={pay.errors.notes} />
            )}
            <Button type="submit" variant="success" className="self-start" loading={m.payLine.isPending} disabled={busy}>
              تأكيد السداد
            </Button>
          </form>
        )}

        {line.payments.length > 0 && (
          <section className={section} aria-label="مدفوعات هذا القسط">
            <p className={heading}>
              <Link2 className="size-4" aria-hidden /> مدفوعات مخصصة لهذا القسط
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
                            لم يمس أي محفظة
                          </Badge>
                        </span>
                      )}
                      {p.notes && <span className="block break-words text-xs text-slate-500">{p.notes}</span>}
                    </span>
                    <MoneyText value={p.amount} className="font-semibold" />
                    {active && editing !== p.id && (
                      <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => startEdit(p.id)} disabled={busy}>
                        تصحيح
                      </Button>
                    )}
                  </div>
                  {editing === p.id && editingPayment && (
                    <form noValidate onSubmit={onFix} className="flex flex-col gap-3 rounded-lg bg-slate-50 p-3 dark:bg-slate-800/50" aria-label="تصحيح السداد">
                      <p className="text-xs leading-5 text-slate-500">يُتراجع عن السداد الأصلي (يبقى في السجل مع السبب) ويُسجَّل السداد المصحح بدلاً منه في خطوة واحدة.</p>
                      <MethodField value={fix.form.method} onChange={(v) => fix.set('method', v)} />
                      <div className={fix.form.method === 'wallet' ? 'grid gap-3 sm:grid-cols-3' : 'grid gap-3 sm:grid-cols-2'}>
                        {fix.form.method === 'wallet' && <WalletSelect value={fix.form.fromWalletId} onChange={(v) => fix.set('fromWalletId', v)} error={fix.errors.fromWalletId} exclude={walletIdOfCard} />}
                        <TextField label="التاريخ" type="date" required value={fix.form.date} onChange={(e) => fix.set('date', e.target.value)} error={fix.errors.date} />
                        <MoneyField label="المبلغ" required value={fix.form.amount} onChange={(e) => fix.set('amount', e.target.value)} error={fix.errors.amount} />
                      </div>
                      <TextField label="سبب التصحيح" required maxLength={300} value={fix.form.reason} onChange={(e) => fix.set('reason', e.target.value)} error={fix.errors.reason} />
                      <div className="flex gap-2">
                        <Button type="submit" loading={m.correctLinePayment.isPending} disabled={busy}>
                          حفظ التصحيح
                        </Button>
                        <Button variant="secondary" onClick={() => setEditing(null)} disabled={busy}>
                          إلغاء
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
                    سيُتراجع عن {line.payments.length === 1 ? 'هذا السداد' : `${line.payments.length} مدفوعات`} ({formatMoney(Money.sum(line.payments.map((p) => p.amount)))}): يعود مستحقاً على البطاقة
                    {line.payments.some((p) => p.method === 'wallet') ? '، ويعود مبلغ السداد من محفظة إلى محفظته' : ''}
                    {line.payments.some((p) => p.method === 'external') ? '؛ السداد بدون محفظة يُلغى دون أي أثر على محافظك' : ''}. يبقى السداد في السجل مع السبب.
                  </p>
                  <TextField label="سبب التراجع" required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
                  <div className="flex gap-2">
                    <Button variant="danger" icon={<Undo2 className="size-4" />} loading={m.unpayLine.isPending} disabled={busy} onClick={unpay}>
                      تأكيد: غير مدفوع
                    </Button>
                    <Button variant="secondary" onClick={() => setUnpaying(false)} disabled={busy}>
                      إلغاء
                    </Button>
                  </div>
                </div>
              ) : (
                <Button variant="ghost" className="self-start text-rose-700 dark:text-rose-300" icon={<Undo2 className="size-4" />} onClick={() => setUnpaying(true)} disabled={busy}>
                  تعليم كغير مدفوع
                </Button>
              ))}
          </section>
        )}

        {active && Money.of(line.paid).isPositive() && line.payments.length === 0 && (
          <p className="flex items-start gap-2 rounded-xl bg-sky-50 px-3 py-2 text-xs leading-5 text-sky-900 dark:bg-sky-500/10 dark:text-sky-100">
            <Link2 className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            هذا القسط مسدد ضمن سداد عام للبطاقة (يُوزَّع على الأقدم استحقاقاً). لتعليمه كغير مدفوع أو تصحيح سداده، اربط ذلك السداد بهذا القسط أولاً من الأسفل.
          </p>
        )}

        {active && assignable.length > 0 && (
          <section className={section} aria-label="ربط سداد موجود">
            <p className={heading}>
              <Link2 className="size-4" aria-hidden /> ربط سداد مسجل بهذا القسط
            </p>
            <p className="text-xs leading-5 text-slate-500">لا تتحرك أي أموال: يُحسب السداد لهذا القسط أولاً بدلاً من الأقدم استحقاقاً.</p>
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-56 flex-1">
                <SelectField label="السداد" value={assignId} onChange={(e) => setAssignId(e.target.value)}>
                  <option value="">اختر سداداً…</option>
                  {assignable.map((p) => {
                    const other = p.lineId ? plan.lines.find((l) => l.id === p.lineId) : null;
                    return (
                      <option key={p.transferId} value={p.transferId ?? ''}>
                        {formatShortDate(p.date)} — {formatMoney(p.amount)} من {p.fromWalletName ?? 'محفظة'}
                        {other ? ` (مربوط حالياً بـ${lineTitle(other, plan.count)})` : ''}
                      </option>
                    );
                  })}
                </SelectField>
              </div>
              <Button
                variant="secondary"
                disabled={!assignId || busy}
                loading={m.assignLinePayment.isPending}
                onClick={() => m.assignLinePayment.mutateAsync({ lineId, transferId: Number(assignId) }).then(() => (toast.success('تم ربط السداد بهذا القسط'), setAssignId('')), fail)}
              >
                ربط
              </Button>
            </div>
          </section>
        )}

        {active && line.kind === 'installment' && (
          <section className={section} aria-label="رقم القسط">
            <p className={heading}>
              <Hash className="size-4" aria-hidden /> رقم القسط
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <div className="w-32">
                <TextField label="الرقم" inputMode="numeric" dir="ltr" value={number} onChange={(e) => setNumber(e.target.value)} />
              </div>
              <Button
                variant="secondary"
                disabled={busy || number === String(line.number)}
                loading={m.renumberLine.isPending}
                onClick={() => m.renumberLine.mutateAsync({ lineId, number: Number(number) }).then(() => toast.success('تم تغيير رقم القسط'), fail)}
              >
                حفظ الرقم
              </Button>
            </div>
            <p className="text-xs leading-5 text-slate-500">من 1 إلى {plan.count}. إن كان الرقم لقسط آخر يُبدَّل الرقمان. الاستحقاق والمبلغ والمدفوعات لا تتغير؛ ترتيب السداد العام يتبع تاريخ الاستحقاق.</p>
          </section>
        )}
      </div>
    </Modal>
  );
}
