/**
 * Settings → اللغة والعملات → أسعار الصرف (#exchange-rates): the exchange
 * rates the user keeps (no provider).
 *
 * One card per pair of the account's currencies (USD/EGP: 1 USD = rate EGP):
 * the rate in effect today and the history — every entry with its effective
 * date and when it was recorded. A rate is used only when it is chosen (a
 * transfer between currencies, a consolidated report); a transfer keeps the
 * rate it applied, so adding or correcting a rate never changes one. An
 * entry a transfer applied stays in the history (it can be corrected, not
 * deleted).
 */
import {
  type CurrencyPair,
  type ExchangeRateEntry,
  applicableRate,
  exchangeRateCreateSchema,
  exchangeRateUpdateSchema,
  pairLabel,
  ratePair,
  t,
  today,
  walletCurrencies,
} from '@pfm/shared';
import { ArrowLeftRight, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, Card, CardHeader } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { formatDate, formatTimestamp } from '../../lib/format';
import { pageCurrency } from '../../lib/locale';
import { useEntityForm } from '../settings/useEntityForm';
import { useExchangeRateMutations, useExchangeRates } from './hooks';

/** Every pair of the account's currencies, written the market's way (USD/EGP). */
function accountPairs(entries: readonly ExchangeRateEntry[]): CurrencyPair[] {
  const account = pageCurrency();
  const codes = walletCurrencies(account);
  const out = new Map<string, CurrencyPair>();
  for (let i = 0; i < codes.length; i++) for (let j = i + 1; j < codes.length; j++) {
    const p = ratePair(codes[i]!, codes[j]!, account);
    out.set(pairLabel(p), p);
  }
  for (const e of entries) out.set(`${e.baseCurrency}/${e.quoteCurrency}`, { base: e.baseCurrency, quote: e.quoteCurrency });
  return [...out.values()];
}

function RateFormModal({ pair, entry, onClose }: { pair: CurrencyPair; entry?: ExchangeRateEntry; onClose: () => void }) {
  const { create, update } = useExchangeRateMutations();
  const { form, set, errors, submit } = useEntityForm({
    effectiveDate: entry?.effectiveDate ?? today(),
    buyRate: entry?.buyRate ?? '',
    sellRate: entry?.sellRate ?? '',
    midRate: entry?.midRate ?? '',
    notes: entry?.notes ?? '',
  });
  const busy = create.isPending || update.isPending;
  const onSubmit = entry
    ? submit(exchangeRateUpdateSchema, (data) => update.mutateAsync({ id: entry.id, patch: data }), t('تم حفظ سعر الصرف'), onClose)
    : submit(exchangeRateCreateSchema, (data) => create.mutateAsync(data), t('تمت إضافة سعر الصرف'), onClose, (f) => ({ ...f, baseCurrency: pair.base, quoteCurrency: pair.quote }));
  const field = (key: 'buyRate' | 'sellRate' | 'midRate', label: string, hint: string, required = true) => (
    <TextField
      label={label}
      required={required}
      inputMode="decimal"
      dir="ltr"
      value={form[key]}
      onChange={(e) => set(key, e.target.value)}
      error={errors[key]}
      hint={hint}
      placeholder={key === 'buyRate' ? '48.50' : key === 'sellRate' ? '49.00' : '48.75'}
    />
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      title={entry ? t('تعديل سعر {0}', [pairLabel(pair)]) : t('سعر جديد لـ {0}', [pairLabel(pair)])}
      description={t('1 {0} = كم {1}. السعر يُستخدم فقط عندما تختاره، والتحويلات المسجلة تحتفظ بالسعر الذي طُبق عليها.', [pair.base, pair.quote])}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="exchange-rate-form" loading={busy}>
            {entry ? t('حفظ التعديلات') : t('إضافة السعر')}
          </Button>
        </>
      }
    >
      <form id="exchange-rate-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <TextField label={t('ساري من تاريخ')} type="date" required value={form.effectiveDate} onChange={(e) => set('effectiveDate', e.target.value)} error={errors.effectiveDate} />
        <div className="grid gap-4 sm:grid-cols-2">
          {field('buyRate', t('سعر شراء البنك'), t('ما يدفعه البنك مقابل 1 {0} (عند بيعك له)', [pair.base]))}
          {field('sellRate', t('سعر بيع البنك'), t('ما يطلبه البنك مقابل 1 {0} (عند شرائك له)', [pair.base]))}
        </div>
        {field('midRate', t('السعر المرجعي (اختياري)'), t('سعر السوق أو البنك المركزي — للعرض الموحد مثلاً'), false)}
        <TextAreaField label={t('ملاحظات')} rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} placeholder={t('مثال: أسعار البنك الأهلي')} />
        {entry && entry.usageCount > 0 && (
          <p className="rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
            {t('طُبق هذا السعر على {0} تحويل؛ تعديله لا يغيّر تلك التحويلات — كل تحويل يحتفظ بالسعر والمبلغين كما سُجلوا.', [entry.usageCount])}
          </p>
        )}
      </form>
    </Modal>
  );
}

function RateValue({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="num text-lg font-bold text-slate-900 dark:text-white">{value ?? '—'}</dd>
    </div>
  );
}

function PairCard({ pair, entries, onAdd, onEdit, onDelete }: { pair: CurrencyPair; entries: ExchangeRateEntry[]; onAdd: () => void; onEdit: (e: ExchangeRateEntry) => void; onDelete: (e: ExchangeRateEntry) => void }) {
  const current = applicableRate(entries, pair, today());
  return (
    <Card>
      <CardHeader
        title={pairLabel(pair)}
        subtitle={t('1 {0} = كم {1}', [pair.base, pair.quote])}
        icon={<ArrowLeftRight className="size-4" />}
        actions={
          <Button size="sm" icon={<Plus className="size-4" />} onClick={onAdd}>
            {t('إضافة سعر')}
          </Button>
        }
      />
      {current ? (
        <div className="mx-5 mb-4 rounded-xl border border-sky-200/80 bg-sky-50/60 p-4 dark:border-sky-900/50 dark:bg-sky-950/20">
          <p className="mb-2 text-xs font-semibold text-sky-900 dark:text-sky-200">{t('الساري اليوم — من {0}', [formatDate(current.effectiveDate)])}</p>
          <dl className="grid grid-cols-3 gap-3">
            <RateValue label={t('سعر شراء البنك')} value={current.buyRate} />
            <RateValue label={t('سعر بيع البنك')} value={current.sellRate} />
            <RateValue label={t('السعر المرجعي')} value={current.midRate} />
          </dl>
        </div>
      ) : (
        <p className="mx-5 mb-4 rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
          {entries.length
            ? t('لا يوجد سعر ساري اليوم (كل الأسعار المسجلة تبدأ بعد اليوم).')
            : t('لا يوجد سعر بعد. التحويل بين {0} و{1} يطلب السعر في كل مرة حتى تضيفه هنا.', [pair.base, pair.quote])}
        </p>
      )}
      {entries.length > 0 && (
        <ol aria-label={t('سجل أسعار {0}', [pairLabel(pair)])} className="divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800">
          {entries.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-5 py-3 text-sm">
              <span className="min-w-0 flex-1 basis-48">
                <span className="block font-semibold text-slate-800 dark:text-slate-100">
                  {formatDate(e.effectiveDate)}
                  {current?.id === e.id && (
                    <span className="ms-2">
                      <Badge tone="info">{t('الساري')}</Badge>
                    </span>
                  )}
                </span>
                <span className="block text-[11px] text-slate-400">
                  {t('سُجل {0}', [formatTimestamp(e.createdAt)])}
                  {e.updatedAt !== e.createdAt && t(' · عُدل {0}', [formatTimestamp(e.updatedAt)])}
                </span>
                {e.notes && <span className="block text-xs text-slate-500">{e.notes}</span>}
              </span>
              <span className="num text-xs text-slate-600 dark:text-slate-300">
                {t('شراء {0} · بيع {1}', [e.buyRate, e.sellRate])}
                {e.midRate && t(' · مرجعي {0}', [e.midRate])}
              </span>
              {e.usageCount > 0 && <Badge tone="neutral">{t('مطبق على {0} تحويل', [e.usageCount])}</Badge>}
              <span className="flex gap-0.5">
                <Button size="icon-sm" variant="ghost" aria-label={t('تعديل')} title={t('تعديل')} icon={<Pencil className="size-4" />} onClick={() => onEdit(e)} />
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('حذف')}
                  title={e.usageCount > 0 ? t('سعر مطبق على تحويلات — يبقى في السجل') : t('حذف')}
                  disabled={e.usageCount > 0}
                  icon={<Trash2 className="size-4" />}
                  onClick={() => onDelete(e)}
                />
              </span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

export function ExchangeRatesSection() {
  const toast = useToast();
  const q = useExchangeRates();
  const { remove } = useExchangeRateMutations();
  const [form, setForm] = useState<{ pair: CurrencyPair; entry?: ExchangeRateEntry } | null>(null);
  const [toDelete, setToDelete] = useState<ExchangeRateEntry | null>(null);
  const pairs = q.data ? accountPairs(q.data) : [];
  const confirmDelete = async () => {
    if (!toDelete) return;
    try {
      await remove.mutateAsync(toDelete.id);
      toast.success(t('تم حذف السعر'));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('تعذر الحذف'));
    }
    setToDelete(null);
  };
  return (
    <section id="exchange-rates" aria-labelledby="exchange-rates-title" className="flex scroll-mt-24 flex-col gap-4">
      <div>
        <h2 id="exchange-rates-title" className="text-lg font-bold text-slate-900 dark:text-white">{t('أسعار الصرف')}</h2>
        <p className="mt-1 text-sm leading-6 text-slate-500">
          {t('أسعار تُدخلها بنفسك، ويُحتفظ بكل سعر في السجل بتاريخه. لا يُطبق أي سعر تلقائياً: تختاره عند التحويل بين محفظتين بعملتين مختلفتين أو للعرض الموحد في التقارير، وكل تحويل يحتفظ بالسعر الذي طُبق عليه.')}
        </p>
      </div>
      {q.isPending ? (
        <Skeleton className="h-64 rounded-2xl" />
      ) : q.isError ? (
        <Card>
          <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل أسعار الصرف')} onRetry={() => q.refetch()} />
        </Card>
      ) : pairs.length === 0 ? (
        <Card>
          <EmptyState compact icon={<ArrowLeftRight />} title={t('حسابك بعملة واحدة')} description={t('أضف محفظة بعملة أخرى لتحتاج إلى سعر صرف.')} />
        </Card>
      ) : (
        pairs.map((p) => (
          <PairCard
            key={pairLabel(p)}
            pair={p}
            entries={q.data!.filter((e) => e.baseCurrency === p.base && e.quoteCurrency === p.quote)}
            onAdd={() => setForm({ pair: p })}
            onEdit={(entry) => setForm({ pair: p, entry })}
            onDelete={setToDelete}
          />
        ))
      )}
      {form && <RateFormModal pair={form.pair} {...(form.entry ? { entry: form.entry } : {})} onClose={() => setForm(null)} />}
      <ConfirmDialog
        open={toDelete !== null}
        title={t('حذف السعر')}
        message={toDelete ? t('سيُحذف سعر {0} بتاريخ {1} من السجل.', [`${toDelete.baseCurrency}/${toDelete.quoteCurrency}`, formatDate(toDelete.effectiveDate)]) : ''}
        confirmLabel={t('حذف')}
        busy={remove.isPending}
        onConfirm={confirmDelete}
        onCancel={() => setToDelete(null)}
      />
    </section>
  );
}
