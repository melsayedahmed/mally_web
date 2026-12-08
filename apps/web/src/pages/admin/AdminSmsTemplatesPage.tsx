import { SMS_TEMPLATE_CURRENCIES, type SmsTemplate, type SmsTemplateDirection, readWithTemplates, t } from '@pfm/shared';
import { Eye, MessageSquareText, Save, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, Card, CardHeader } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { type SmsTemplatePreview, useSmsTemplateMutations, useSmsTemplates } from '../../features/admin/sms-templates';
import { ApiError } from '../../lib/api';

const EMPTY = { sender: '', direction: 'debit' as SmsTemplateDirection, currency: 'EGP' as (typeof SMS_TEMPLATE_CURRENCIES)[number], sample: '', amount: '', card: '', merchant: '' };
const DIRECTION_LABEL: Record<SmsTemplateDirection, string> = { debit: t('خصم (مصروف)'), credit: t('إيداع (دخل)') };

/** The template with its value names shown as labels («المبلغ», «الكارت», «التاجر», «رقم»). */
function TemplateText({ template }: { template: string }) {
  const names: Record<string, string> = { amount: t('المبلغ'), card: t('الكارت'), merchant: t('التاجر'), '#': t('رقم') };
  const parts = template.split(/(\{(?:amount|card|merchant|#)\})/g);
  return (
    <p dir="auto" className="rounded-xl bg-slate-50 p-3 text-sm leading-7 text-slate-700 dark:bg-slate-800/60 dark:text-slate-200">
      {parts.map((p, i) => {
        const m = /^\{(amount|card|merchant|#)\}$/.exec(p);
        return m ? (
          <span key={i} className="mx-0.5 rounded-md bg-brand-500/15 px-1.5 py-0.5 text-xs font-bold text-brand-700 dark:text-brand-300">
            {names[m[1]!]}
          </span>
        ) : (
          <span key={i}>{p}</span>
        );
      })}
    </p>
  );
}

/**
 * /admin/sms-templates — teaching the app how each bank writes its messages. Paste one message, say what in it is the
 * amount (and the card's last four digits and the shop), preview the template — every other number becomes «رقم»,
 * the words stay — and save it. Only the template is stored, never the message. The Android app (direct download,
 * when its user turned «رسائل البنك» on) downloads the active ones and reads its messages with them on the phone.
 */
export function AdminSmsTemplatesPage() {
  const list = useSmsTemplates();
  const m = useSmsTemplateMutations();
  const toast = useToast();
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<SmsTemplatePreview | null>(null);
  const [trial, setTrial] = useState({ sender: '', message: '' });
  const [removing, setRemoving] = useState<SmsTemplate | null>(null);
  const set = <K extends keyof typeof EMPTY>(k: K, v: (typeof EMPTY)[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    // Another message or other values: the preview no longer matches them.
    if (k === 'sample' || k === 'amount' || k === 'card' || k === 'merchant') setPreview(null);
    setErrors((e) => ({ ...e, [k]: '' }));
  };
  const fail = (e: unknown) => {
    if (e instanceof ApiError && Object.keys(e.fields).length) setErrors(e.fields);
    else toast.error(e instanceof Error ? e.message : t('حدث خطأ غير متوقع'));
  };

  const onPreview = (e: FormEvent) => {
    e.preventDefault();
    m.preview.mutate({ sample: form.sample, amount: form.amount, card: form.card.trim() || null, merchant: form.merchant.trim() || null }, { onSuccess: setPreview, onError: fail });
  };
  const onSave = () => {
    if (!preview) return;
    if (form.sender.trim().length < 2) return setErrors({ sender: t('اكتب اسم المرسل زي ما بيظهر على الموبايل') });
    m.create.mutate(
      { sender: form.sender.trim(), direction: form.direction, currency: form.currency, template: preview.template },
      {
        onSuccess: (saved) => {
          toast.success(t('اتحفظ قالب «{0}»', [saved.sender]));
          setForm(EMPTY);
          setPreview(null);
        },
        onError: fail,
      },
    );
  };

  const read = trial.message.trim() ? readWithTemplates(list.data ?? [], trial.message, trial.sender.trim() || undefined) : undefined;

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="flex flex-col gap-5">
        <Card className="self-start">
          <CardHeader title={t('تعليم صيغة رسالة جديدة')} subtitle={t('الصق رسالة بنك واكتب المبلغ اللي فيها — القالب بس اللي بيتحفظ، مش الرسالة')} icon={<MessageSquareText className="size-4" />} />
          <form noValidate onSubmit={onPreview} className="flex flex-col gap-4 p-5">
            <div className="grid gap-4 sm:grid-cols-3">
              <TextField label={t('اسم المرسل')} required value={form.sender} onChange={(e) => set('sender', e.target.value)} error={errors.sender} placeholder="NBE" hint={t('زي ما بيظهر على الموبايل')} />
              <SelectField label={t('نوع الرسالة')} value={form.direction} onChange={(e) => set('direction', e.target.value as SmsTemplateDirection)}>
                <option value="debit">{DIRECTION_LABEL.debit}</option>
                <option value="credit">{DIRECTION_LABEL.credit}</option>
              </SelectField>
              <SelectField label={t('العملة')} value={form.currency} onChange={(e) => set('currency', e.target.value as typeof form.currency)}>
                {SMS_TEMPLATE_CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </SelectField>
            </div>
            <TextAreaField label={t('رسالة البنك')} required rows={4} value={form.sample} onChange={(e) => set('sample', e.target.value)} error={errors.sample} placeholder={t('الصق الرسالة كاملة هنا')} />
            <div className="grid gap-4 sm:grid-cols-3">
              <TextField label={t('المبلغ')} required inputMode="decimal" value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} hint={t('زي ما هو في الرسالة')} />
              <TextField label={t('آخر 4 أرقام')} inputMode="numeric" maxLength={4} value={form.card} onChange={(e) => set('card', e.target.value)} error={errors.card} hint={t('لو موجودة')} />
              <TextField label={t('التاجر')} value={form.merchant} onChange={(e) => set('merchant', e.target.value)} error={errors.merchant} hint={t('أو اسم شخص — عشان يتشال')} />
            </div>
            <p className="text-xs leading-5 text-slate-500">
              {t('أي رقم تاني في الرسالة (تاريخ، رصيد، رقم عملية) بيتحول لـ«رقم» لوحده. لو فيها اسم شخص، اكتبه في خانة التاجر عشان مايتحفظش في القالب.')}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="secondary" loading={m.preview.isPending} icon={<Eye className="size-4" />}>
                {t('معاينة')}
              </Button>
              <Button type="button" disabled={!preview} loading={m.create.isPending} icon={<Save className="size-4" />} onClick={onSave}>
                {t('حفظ القالب')}
              </Button>
            </div>
            {preview && (
              <div className="flex flex-col gap-2" aria-live="polite">
                <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">{t('القالب')}</span>
                <TemplateText template={preview.template} />
                {preview.reads && (
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    {t('قرأ منها: المبلغ {0}', [preview.reads.amount])}
                    {preview.reads.card ? ` · ${t('الكارت {0}', [preview.reads.card])}` : ''}
                    {preview.reads.merchant ? ` · ${t('التاجر {0}', [preview.reads.merchant])}` : ''}
                  </p>
                )}
              </div>
            )}
          </form>
        </Card>

        <Card>
          <CardHeader title={t('تجربة رسالة')} subtitle={t('الصق أي رسالة تشوف أنهي قالب هيقراها — مفيش حاجة بتتبعت أو تتحفظ')} />
          <div className="flex flex-col gap-3 p-5">
            <TextField label={t('اسم المرسل')} value={trial.sender} onChange={(e) => setTrial((s) => ({ ...s, sender: e.target.value }))} placeholder="NBE" />
            <TextAreaField label={t('الرسالة')} rows={3} value={trial.message} onChange={(e) => setTrial((s) => ({ ...s, message: e.target.value }))} />
            {read === null && <p className="text-sm font-semibold text-amber-700 dark:text-amber-400">{t('مفيش قالب بيقرأ الرسالة دي — علّمه صيغتها فوق')}</p>}
            {read && (
              <p className="text-sm text-emerald-700 dark:text-emerald-400">
                {t('قرأها قالب «{0}»: {1} {2} {3}', [read.sender, DIRECTION_LABEL[read.direction], read.amount, read.currency])}
                {read.card ? ` · ${t('الكارت {0}', [read.card])}` : ''}
                {read.merchant ? ` · ${t('التاجر {0}', [read.merchant])}` : ''}
              </p>
            )}
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader title={t('القوالب')} subtitle={t('الموبايلات بتنزّل القوالب الشغالة وتقرأ بيها رسايل مستخدميها على الموبايل نفسه')} />
        {list.isPending ? (
          <div className="flex flex-col gap-3 p-5">
            <Skeleton className="h-20" />
            <Skeleton className="h-20" />
          </div>
        ) : list.isError ? (
          <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
        ) : list.data.length === 0 ? (
          <EmptyState icon={<MessageSquareText className="size-6" />} title={t('مفيش قوالب لسه')} description={t('علّم النظام أول صيغة من رسالة بنك حقيقية.')} />
        ) : (
          <ul className="flex flex-col divide-y divide-slate-100 dark:divide-slate-800">
            {list.data.map((tpl) => (
              <li key={tpl.id} className="flex flex-col gap-2 px-5 py-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-slate-900 dark:text-white">{tpl.sender}</span>
                  <Badge tone={tpl.direction === 'debit' ? 'danger' : 'success'}>{DIRECTION_LABEL[tpl.direction]}</Badge>
                  <Badge tone="neutral">{tpl.currency}</Badge>
                  {!tpl.active && <Badge tone="warning">{t('موقوف')}</Badge>}
                  <span className="ms-auto flex gap-1">
                    <Button size="sm" variant="ghost" loading={m.setActive.isPending && m.setActive.variables?.id === tpl.id} onClick={() => m.setActive.mutate({ id: tpl.id, active: !tpl.active }, { onError: fail })}>
                      {tpl.active ? t('إيقاف') : t('تشغيل')}
                    </Button>
                    <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} aria-label={t('حذف قالب {0}', [tpl.sender])} title={t('حذف')} onClick={() => setRemoving(tpl)} />
                  </span>
                </div>
                <TemplateText template={tpl.template} />
              </li>
            ))}
          </ul>
        )}
      </Card>

      <ConfirmDialog
        open={removing !== null}
        tone="danger"
        title={t('حذف القالب؟')}
        message={removing ? t('الموبايلات هتبطّل تقرأ رسايل «{0}» بالصيغة دي من أول فحص جاي.', [removing.sender]) : ''}
        confirmLabel={t('حذف')}
        busy={m.remove.isPending}
        onCancel={() => setRemoving(null)}
        onConfirm={() => removing && m.remove.mutate(removing.id, { onSuccess: () => setRemoving(null), onError: fail })}
      />
    </div>
  );
}
