import { type AdminAnnouncement, type AnnouncementInput, announcementSchema } from '@pfm/shared';
import { Megaphone, Send } from 'lucide-react';
import { type FormEvent, useRef, useState } from 'react';
import { useFormGuard } from '../../components/ui/UnsavedChanges';
import { Button } from '../../components/ui/Button';
import { Badge, type BadgeTone, Card, CardHeader } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { useAdminAnnouncements, useAdminMutations } from '../../features/admin/hooks';
import { count } from '../../features/admin/ui';
import { ApiError } from '../../lib/api';
import { formatTimestamp } from '../../lib/format';
import { t } from '@pfm/shared';

const KIND: Record<AdminAnnouncement['kind'], { label: string; tone: BadgeTone; hint: string }> = {
  announcement: { label: t('إعلان'), tone: 'brand', hint: t('يصل لمن لم يُوقف الإشعارات العامة') },
  product_update: { label: t('تحديث للمنتج'), tone: 'info', hint: t('يصل لمن لم يُوقف الإشعارات العامة') },
  maintenance: { label: t('صيانة'), tone: 'warning', hint: t('يصل لكل الحسابات النشطة (لا يمكن إيقافه)') },
};

const EMPTY = { kind: 'announcement' as AdminAnnouncement['kind'], title: '', message: '', actionUrl: '', email: false };

/**
 * /admin/announcements — send an in-app announcement (optionally by email)
 * to every active account, after a confirmation, and see what was sent with
 * how many accounts received and read it. Suspended accounts receive nothing.
 */
export function AdminAnnouncementsPage() {
  const list = useAdminAnnouncements();
  const { announce } = useAdminMutations();
  const toast = useToast();
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<AnnouncementInput | null>(null);
  const set = <K extends keyof typeof EMPTY>(k: K, v: (typeof EMPTY)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const formRef = useRef<HTMLFormElement>(null);
  const guard = useFormGuard(formRef);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = announcementSchema.safeParse({ ...form, actionUrl: form.actionUrl.trim() || null });
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setErrors({});
    setPending(parsed.data);
  };
  const send = () =>
    pending &&
    announce.mutateAsync(pending).then(
      (r) => {
        setPending(null);
        setForm(EMPTY);
        guard.markSaved();
        toast.success(t('أُرسل الإعلان إلى {0} حساب', [count(r.delivered)]));
      },
      (err: unknown) => {
        setPending(null);
        toast.error(err instanceof ApiError ? err.message : t('تعذر إرسال الإعلان'));
      },
    );

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <Card>
        <CardHeader title={t('إعلان جديد')} subtitle={t('يظهر في إشعارات كل حساب نشط')} icon={<Megaphone className="size-4" />} />
        <form ref={formRef} noValidate onSubmit={onSubmit} className="flex flex-col gap-4 p-5">
          <SelectField label={t('النوع')} value={form.kind} onChange={(e) => set('kind', e.target.value as AdminAnnouncement['kind'])} hint={KIND[form.kind].hint}>
            {Object.entries(KIND).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </SelectField>
          <TextField label={t('العنوان')} required maxLength={120} value={form.title} onChange={(e) => set('title', e.target.value)} error={errors.title} />
          <TextAreaField label={t('الرسالة')} required maxLength={1000} rows={4} value={form.message} onChange={(e) => set('message', e.target.value)} error={errors.message} hint={`${count(form.message.length)} / 1000`} />
          <TextField
            label={t('رابط داخلي (اختياري)')}
            dir="ltr"
            placeholder="/help"
            value={form.actionUrl}
            onChange={(e) => set('actionUrl', e.target.value)}
            error={errors.actionUrl}
            hint={t('صفحة داخل التطبيق تبدأ بـ / — لا تُقبل روابط خارجية')}
          />
          <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700">
            <input type="checkbox" className="mt-0.5 size-4 accent-brand-600" checked={form.email} onChange={(e) => set('email', e.target.checked)} />
            <span>
              <span className="block font-semibold text-slate-800 dark:text-slate-100">{t('إرسال بالبريد أيضاً')}</span>
              <span className="block text-xs leading-5 text-slate-500">{t('يُرسل لمن فعّل رسائل البريد، ضمن الحد اليومي للإرسال؛ والباقي مع المهمة اليومية.')}</span>
            </span>
          </label>
          <Button type="submit" icon={<Send className="size-4" />} className="self-start">
            {t('مراجعة وإرسال')}
          </Button>
        </form>
      </Card>

      <Card>
        <CardHeader title={t('الإعلانات المرسلة')} subtitle={t('آخر 20 إعلاناً — عدد من استلمها وقرأها فقط')} />
        {list.isError ? (
          <ErrorState message={t('تعذر تحميل الإعلانات')} onRetry={() => list.refetch()} />
        ) : list.isPending ? (
          <div className="flex flex-col gap-2 p-5">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-16" />
            ))}
          </div>
        ) : list.data.length === 0 ? (
          <EmptyState compact icon={<Megaphone />} title={t('لم يُرسل أي إعلان بعد')} />
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {list.data.map((a) => (
              <li key={a.id} className="flex flex-col gap-1 px-5 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2">
                    <Badge tone={KIND[a.kind].tone} dot={false}>
                      {KIND[a.kind].label}
                    </Badge>
                    <span className="truncate font-semibold text-slate-900 dark:text-white">{a.title}</span>
                  </span>
                  <span className="text-xs text-slate-500">{formatTimestamp(a.createdAt)}</span>
                </div>
                <p className="line-clamp-2 text-slate-600 dark:text-slate-300">{a.message}</p>
                <p className="text-xs text-slate-500">
                  {t('استلمه')}{' '}<span className="num">{count(a.delivered)}</span>{' '}{t('· قرأه')}{' '}<span className="num">{count(a.read)}</span>
                  {a.createdBy && (
                    <>
                      {t('{0}· بواسطة', [' '])}{' '}<span dir="ltr">{a.createdBy}</span>
                    </>
                  )}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <ConfirmDialog
        open={pending !== null}
        tone="primary"
        title={t('إرسال الإعلان؟')}
        message={pending ? t('«{0}» سيصل إلى كل الحسابات النشطة{1}{2}. لا يمكن سحبه بعد الإرسال.', [pending.title, pending.kind === 'maintenance' ? '' : t(' التي لم توقف الإشعارات العامة'), pending.email ? t('، وبالبريد أيضاً') : '']) : ''}
        confirmLabel={t('إرسال')}
        busy={announce.isPending}
        onCancel={() => setPending(null)}
        onConfirm={send}
      />
    </div>
  );
}
