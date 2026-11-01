/**
 * Goal forms: add / edit a goal, and a contribution or withdrawal. The server
 * enforces the same rules: the linked wallet is of the goal's currency, an
 * entry with a wallet is a transfer between that wallet and the goal's (never
 * an expense), and a retried submission records nothing twice.
 */
import { type GoalEntryKind, type GoalItem, goalCreateSchema, goalEntrySchema, t, today } from '@pfm/shared';
import { Info } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { formatMoney } from '../../lib/money';
import { newRequestId } from '../../lib/request-id';
import { useCurrencies } from '../currency/hooks';
import { Segmented } from '../payday/forms';
import { useMasterList } from '../settings/hooks';
import { useEntityForm } from '../settings/useEntityForm';
import { useGoalMutations } from './hooks';
import { WALLET_SEARCH_FROM, type WalletChoice, entryWalletChoices, goalWalletChoices, searchChoices } from './wallet-options';

const footer = (formId: string, busy: boolean, onClose: () => void, label = t('حفظ')) => (
  <>
    <Button variant="secondary" onClick={onClose} disabled={busy}>
      {t('إلغاء')}
    </Button>
    <Button type="submit" form={formId} loading={busy}>
      {label}
    </Button>
  </>
);

export function Note({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-xl bg-sky-50 p-3 text-[13px] leading-6 text-sky-900 ring-1 ring-inset ring-sky-200 dark:bg-sky-950/40 dark:text-sky-100 dark:ring-sky-900">
      <Info className="mt-1 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

/**
 * Every wallet and card, with its type and currency; those the rules don't
 * allow here are shown disabled with the reason. A search box filters a long
 * list (the chosen wallet always stays).
 */
function WalletPicker({ label, value, onChange, choices, none, hint, error }: { label: string; value: string; onChange: (id: string) => void; choices: WalletChoice[]; none: string; hint?: string; error?: string }) {
  const [query, setQuery] = useState('');
  const shown = searchChoices(choices, query, value ? Number(value) : null);
  return (
    <div className="flex flex-col gap-2">
      {choices.length > WALLET_SEARCH_FROM && (
        <TextField type="search" label={t('ابحث في المحافظ والبطاقات')} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('الاسم أو النوع أو العملة')} />
      )}
      <SelectField label={label} value={value} onChange={(e) => onChange(e.target.value)} error={error} hint={hint} data-wallet-picker="">
        <option value="">{none}</option>
        {shown.map((c) => (
          <option key={c.id} value={c.id} disabled={c.disabled}>
            {c.reason ? `${c.label} — ${c.reason}` : c.label}
          </option>
        ))}
      </SelectField>
      {query && shown.length === 0 && <p className="text-xs text-slate-500">{t('لا محفظة ولا بطاقة بهذا الاسم.')}</p>}
    </div>
  );
}

/** Ready-made names to start from (the user can type anything). */
const SUGGESTIONS = [t('صندوق الطوارئ'), t('سيارة'), t('هاتف جديد'), t('رحلة'), t('الزواج'), t('مقدم شقة')];

export function GoalFormModal({ goal, onClose }: { goal?: GoalItem; onClose: () => void }) {
  const { create, update } = useGoalMutations();
  const wallets = useMasterList('wallets');
  const currencies = useCurrencies();
  const account = currencies.data?.account ?? 'EGP';
  const { form, set, errors, submit } = useEntityForm({
    name: goal?.name ?? '',
    description: goal?.description ?? '',
    targetAmount: goal?.targetAmount ?? '',
    currency: goal?.currency ?? account,
    targetDate: goal?.targetDate ?? '',
    walletId: goal?.walletId ? String(goal.walletId) : '',
  });
  const busy = create.isPending || update.isPending;
  const locked = !!goal && goal.entries > 0;
  // Every wallet and card; one of the other currency switches the goal to it (unless its currency is fixed).
  const walletChoices = goalWalletChoices(wallets.data, { currency: form.currency, currencyLocked: locked, keepId: goal?.walletId ?? null });
  const pickWallet = (id: string) => {
    set('walletId', id);
    const w = walletChoices.find((c) => String(c.id) === id);
    if (w && w.currency !== form.currency && !locked) set('currency', w.currency);
  };
  const onSubmit = submit(
    goalCreateSchema,
    (d) => (goal ? update.mutateAsync({ ...d, id: goal.id }) : create.mutateAsync(d)),
    goal ? t('تم حفظ الهدف') : t('تمت إضافة الهدف'),
    onClose,
    (f) => ({ ...f, description: f.description || null, targetDate: f.targetDate || null, walletId: f.walletId ? Number(f.walletId) : null }),
  );
  return (
    <Modal open onClose={onClose} busy={busy} title={goal ? t('تعديل الهدف') : t('هدف ادخار جديد')} footer={footer('goal-form', busy, onClose)}>
      <form id="goal-form" onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <TextField label={t('اسم الهدف')} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name || undefined} maxLength={120} required list="goal-suggestions" />
        <datalist id="goal-suggestions">
          {SUGGESTIONS.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label={t('المبلغ المستهدف')} value={form.targetAmount} onChange={(e) => set('targetAmount', e.target.value)} error={errors.targetAmount || undefined} currency={form.currency} required />
          <SelectField
            label={t('العملة')}
            value={form.currency}
            onChange={(e) => {
              set('currency', e.target.value);
              // A wallet of another currency can't hold the goal any more.
              if (walletChoices.find((c) => String(c.id) === form.walletId)?.currency !== e.target.value) set('walletId', '');
            }}
            error={errors.currency || undefined}
            disabled={locked}
            hint={locked ? t('لا تتغير عملة هدف له إيداعات أو سحوبات.') : undefined}
          >
            {(currencies.data?.available ?? [account]).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </SelectField>
        </div>
        <TextField type="date" label={t('الموعد المستهدف (اختياري)')} value={form.targetDate} onChange={(e) => set('targetDate', e.target.value)} error={errors.targetDate || undefined} min={goal ? undefined : today()} />
        <WalletPicker
          label={t('محفظة الهدف (اختياري)')}
          value={form.walletId}
          onChange={pickWallet}
          choices={walletChoices}
          none={t('بدون محفظة')}
          error={errors.walletId || undefined}
          hint={t('المحفظة التي تحفظ فيها مال الهدف، بعملته. بدونها تسجّل ادخارك فقط دون نقل أي مال.')}
        />
        <TextAreaField label={t('وصف (اختياري)')} value={form.description} onChange={(e) => set('description', e.target.value)} error={errors.description || undefined} maxLength={1000} rows={2} />
      </form>
    </Modal>
  );
}

export function EntryFormModal({ goal, kind: initialKind, onClose }: { goal: GoalItem; kind: GoalEntryKind; onClose: () => void }) {
  const { addEntry } = useGoalMutations();
  const wallets = useMasterList('wallets');
  // Fixed for this form: a double submit or a retry records it once.
  const [requestId] = useState(newRequestId);
  const { form, set, errors, submit } = useEntityForm({ kind: initialKind, amount: '', date: today(), notes: '', walletId: '' });
  const contribution = form.kind === 'contribution';
  const others = entryWalletChoices(wallets.data, { currency: goal.currency, goalWalletId: goal.walletId });
  const onSubmit = submit(
    goalEntrySchema,
    (d) => addEntry.mutateAsync({ ...d, id: goal.id }),
    contribution ? t('تم تسجيل الإيداع') : t('تم تسجيل السحب'),
    onClose,
    (f) => ({ ...f, notes: f.notes || null, walletId: f.walletId ? Number(f.walletId) : null, requestId }),
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={addEntry.isPending}
      title={contribution ? t('إيداع في الهدف') : t('سحب من الهدف')}
      description={goal.name}
      footer={footer('goal-entry', addEntry.isPending, onClose, contribution ? t('تسجيل الإيداع') : t('تسجيل السحب'))}
    >
      <form id="goal-entry" onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <Segmented
          label={t('النوع')}
          value={form.kind}
          onChange={(v) => set('kind', v)}
          options={[
            { value: 'contribution', label: t('إيداع') },
            { value: 'withdrawal', label: t('سحب') },
          ]}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField
            label={t('المبلغ')}
            value={form.amount}
            onChange={(e) => set('amount', e.target.value)}
            error={errors.amount || undefined}
            currency={goal.currency}
            hint={contribution ? undefined : t('المتاح للسحب: {0}', [formatMoney(goal.figures.saved, { currency: goal.currency })])}
            required
          />
          <TextField type="date" label={t('التاريخ')} value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date || undefined} max={today()} required />
        </div>
        {goal.walletId ? (
          <WalletPicker
            label={contribution ? t('من محفظة (اختياري)') : t('إلى محفظة (اختياري)')}
            value={form.walletId}
            onChange={(id) => set('walletId', id)}
            choices={others}
            none={t('تسجيل فقط — بدون نقل مال')}
            error={errors.walletId || undefined}
            hint={
              form.walletId
                ? contribution
                  ? t('يُسجَّل تحويلاً من هذه المحفظة إلى «{0}» — ليس مصروفاً.', [goal.walletName ?? ''])
                  : t('يُسجَّل تحويلاً من «{0}» إلى هذه المحفظة — ليس دخلاً.', [goal.walletName ?? ''])
                : t('بدون محفظة: يُسجَّل للهدف فقط ولا يتغير رصيد أي محفظة.')
            }
          />
        ) : (
          <Note>{t('يُسجَّل للهدف فقط ولا يتغير رصيد أي محفظة. لتنقل المال فعلاً، اربط الهدف بمحفظة من «تعديل».')}</Note>
        )}
        <TextField label={t('ملاحظة (اختياري)')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes || undefined} maxLength={500} />
      </form>
    </Modal>
  );
}
