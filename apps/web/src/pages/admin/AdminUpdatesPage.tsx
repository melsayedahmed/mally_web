import { APP_UPDATE_CATEGORIES, type AdminAppUpdate, type AppUpdateCategory, appUpdateCreateSchema, appUpdateEditSchema, currentLanguage, localizeUpdate } from '@pfm/shared';
import { Megaphone, Pencil, Send, Trash2, Undo2 } from 'lucide-react';
import { type FormEvent, useRef, useState } from 'react';
import { useFormGuard } from '../../components/ui/UnsavedChanges';
import { Button } from '../../components/ui/Button';
import { Badge, Card, CardHeader } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { count } from '../../features/admin/ui';
import { useAdminUpdateMutations, useAdminUpdates } from '../../features/updates/hooks';
import { CATEGORY_LOOK, categoryLabel } from '../../features/updates/ui';
import { ApiError } from '../../lib/api';
import { formatTimestamp } from '../../lib/format';
import { newRequestId } from '../../lib/request-id';
import { t } from '@pfm/shared';

const EMPTY = { titleAr: '', bodyAr: '', titleEn: '', bodyEn: '', category: 'feature' as AppUpdateCategory, version: '', publish: false };
const LANGS = ['Ar', 'En'] as const;
const ARABIC = /[\u0600-\u06FF]/;
type Confirm = { kind: 'publish' | 'unpublish' | 'delete'; update: AdminAppUpdate } | null;

/**
 * /admin/updates — the app's updates. Each production deployment publishes
 * its release notes automatically (marked «تلقائي»); here they can be
 * corrected or hidden, and an update can still be written by hand: drafts,
 * then publish (the publication time is the server's, at that moment). A published update can
 * be edited (it keeps its time and shows as edited) or taken back to draft;
 * only a draft can be deleted. Accounts see published updates only.
 *
 * Text in Arabic and English: each reader sees their app language, else the
 * other one. One language is enough; the Arabic one (else the English one)
 * is also the update's original title/description.
 */
export function AdminUpdatesPage() {
  const list = useAdminUpdates();
  const m = useAdminUpdateMutations();
  const toast = useToast();
  const [form, setForm] = useState(EMPTY);
  const [editing, setEditing] = useState<AdminAppUpdate | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<Confirm>(null);
  // One id per new form: a double-sent save creates one update.
  const [requestId, setRequestId] = useState(newRequestId);
  const set = <K extends keyof typeof EMPTY>(k: K, v: (typeof EMPTY)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const formRef = useRef<HTMLFormElement>(null);
  const guard = useFormGuard(formRef);
  const fail = (err: unknown) => toast.error(err instanceof ApiError ? err.message : t('تعذر تنفيذ العملية'));
  // After a save or a cancel the form starts clean.
  const reset = () => {
    guard.markSaved();
    setForm(EMPTY);
    setEditing(null);
    setErrors({});
    setRequestId(newRequestId());
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    // A language's title and description come together.
    const half = LANGS.flatMap((l) => (!form[`title${l}`].trim() !== !form[`body${l}`].trim() ? [form[`title${l}`].trim() ? `body${l}` : `title${l}`] : []));
    if (half.length) {
      setErrors(Object.fromEntries(half.map((k) => [k, t('اكتب العنوان والوصف معاً لكل لغة')])));
      return;
    }
    const main = form.titleAr.trim() || !form.titleEn.trim() ? 'Ar' : 'En';
    const input = {
      title: form[`title${main}`],
      body: form[`body${main}`],
      titleAr: form.titleAr,
      bodyAr: form.bodyAr,
      titleEn: form.titleEn,
      bodyEn: form.bodyEn,
      category: form.category,
      version: form.version,
    };
    const parsed = editing ? appUpdateEditSchema.safeParse(input) : appUpdateCreateSchema.safeParse({ ...input, publish: form.publish, requestId });
    if (!parsed.success) {
      // Errors on the original text belong to the language it was taken from.
      const field = (k: string) => (k === 'title' || k === 'body' ? `${k}${main}` : k);
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [field(String(i.path[0])), i.message])));
      return;
    }
    setErrors({});
    const done = (msg: string) => () => {
      reset();
      toast.success(msg);
    };
    if (editing) m.edit.mutateAsync({ id: editing.id, patch: parsed.data }).then(done(t('تم حفظ التحديث')), fail);
    else m.create.mutateAsync({ ...input, publish: form.publish, requestId }).then(done(form.publish ? t('تم نشر التحديث') : t('تم حفظ المسودة')), fail);
  };
  // Opening another update replaces what's in the form: ask first if it holds unsaved edits.
  const startEdit = (u: AdminAppUpdate) => guard.cancel(() => fill(u));
  const fill = (u: AdminAppUpdate) => {
    guard.markSaved();
    setEditing(u);
    setErrors({});
    // An update written before translations existed: its text goes in the language it is in.
    const legacy = !u.titleAr && !u.titleEn;
    const ar = legacy && ARABIC.test(u.title);
    setForm({
      titleAr: u.titleAr ?? (ar ? u.title : ''),
      bodyAr: u.bodyAr ?? (ar ? u.body : ''),
      titleEn: u.titleEn ?? (legacy && !ar ? u.title : ''),
      bodyEn: u.bodyEn ?? (legacy && !ar ? u.body : ''),
      category: u.category,
      version: u.version ?? '',
      publish: false,
    });
  };
  const run = () => {
    if (!confirm) return;
    const { kind, update } = confirm;
    const action = kind === 'publish' ? m.publish.mutateAsync(update.id) : kind === 'unpublish' ? m.unpublish.mutateAsync(update.id) : m.remove.mutateAsync(update.id);
    action.then(
      () => {
        setConfirm(null);
        if (editing?.id === update.id) reset();
        toast.success(kind === 'publish' ? t('تم نشر التحديث') : kind === 'unpublish' ? t('أُعيد التحديث إلى مسودة') : t('تم حذف المسودة'));
      },
      (err: unknown) => {
        setConfirm(null);
        fail(err);
      },
    );
  };
  const busy = m.create.isPending || m.edit.isPending;
  const confirmBusy = m.publish.isPending || m.unpublish.isPending || m.remove.isPending;

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <Card className="self-start">
        <CardHeader
          title={editing ? t('تعديل تحديث') : t('تحديث جديد')}
          subtitle={editing ? (editing.status === 'published' ? t('منشور — يبقى تاريخ نشره ويظهر «عُدّل»') : t('مسودة — لا يراها أحد')) : t('اختياري: كل نشر جديد للتطبيق يُضيف تحديثاته تلقائياً')}
          icon={<Megaphone className="size-4" />}
        />
        <form ref={formRef} noValidate onSubmit={onSubmit} className="flex flex-col gap-4 p-5">
          <SelectField label={t('التصنيف')} value={form.category} onChange={(e) => set('category', e.target.value as AppUpdateCategory)} error={errors.category}>
            {APP_UPDATE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {categoryLabel(c)}
              </option>
            ))}
          </SelectField>
          {LANGS.map((l) => (
            <fieldset key={l} className="flex flex-col gap-3" dir={l === 'Ar' ? 'rtl' : 'ltr'} lang={l === 'Ar' ? 'ar' : 'en'}>
              <TextField label={l === 'Ar' ? t('العنوان بالعربية') : t('العنوان بالإنجليزية')} maxLength={120} value={form[`title${l}`]} onChange={(e) => set(`title${l}`, e.target.value)} error={errors[`title${l}`]} />
              <TextAreaField
                label={l === 'Ar' ? t('الوصف بالعربية') : t('الوصف بالإنجليزية')}
                maxLength={1000}
                rows={3}
                value={form[`body${l}`]}
                onChange={(e) => set(`body${l}`, e.target.value)}
                error={errors[`body${l}`]}
                // Isolated left to right: "0 / 1000" in the Arabic fieldset too.
                hint={`⁦${count(form[`body${l}`].length)} / 1000⁩`}
              />
            </fieldset>
          ))}
          <p className="-mt-1 text-xs leading-5 text-slate-500">{t('يكفي لغة واحدة؛ يرى كل قارئ لغة التطبيق عنده، وإلا اللغة الأخرى.')}</p>
          <TextField label={t('رقم الإصدار (اختياري)')} dir="ltr" placeholder="2.4.0" maxLength={24} value={form.version} onChange={(e) => set('version', e.target.value)} error={errors.version} />
          {!editing && (
            <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700">
              <input type="checkbox" className="mt-0.5 size-4 accent-brand-600" checked={form.publish} onChange={(e) => set('publish', e.target.checked)} />
              <span>
                <span className="block font-semibold text-slate-800 dark:text-slate-100">{t('نشر الآن')}</span>
                <span className="block text-xs leading-5 text-slate-500">{t('يظهر فوراً لكل الحسابات بتاريخ ووقت النشر. بدونه يُحفظ مسودة.')}</span>
              </span>
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" loading={busy} icon={<Send className="size-4" />}>
              {editing ? t('حفظ التعديلات') : form.publish ? t('نشر') : t('حفظ كمسودة')}
            </Button>
            {editing && (
              <Button data-cancel variant="secondary" onClick={() => guard.cancel(reset)} disabled={busy}>
                {t('إلغاء')}
              </Button>
            )}
          </div>
        </form>
      </Card>

      <Card>
        <CardHeader title={t('التحديثات')} subtitle={t('المسودات أولاً، ثم المنشور من الأحدث')} />
        {list.isError ? (
          <ErrorState message={t('تعذر تحميل التحديثات')} onRetry={() => list.refetch()} />
        ) : list.isPending ? (
          <div className="flex flex-col gap-2 p-5">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-16" />
            ))}
          </div>
        ) : list.data.length === 0 ? (
          <EmptyState compact icon={<Megaphone />} title={t('لا توجد تحديثات بعد')} />
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {list.data.map((u) => {
              const text = localizeUpdate(u, currentLanguage());
              return (
              <li key={u.id} className="flex flex-col gap-1.5 px-5 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={u.status === 'published' ? 'success' : 'neutral'} dot={false}>
                    {u.status === 'published' ? t('منشور') : t('مسودة')}
                  </Badge>
                  {u.automatic && (
                    <Badge tone="info" dot={false}>
                      {t('تلقائي')}
                    </Badge>
                  )}
                  <Badge tone={CATEGORY_LOOK[u.category].tone} dot={false}>
                    {categoryLabel(u.category)}
                  </Badge>
                  <span className="min-w-0 flex-1 truncate font-semibold text-slate-900 dark:text-white" dir="auto" lang={text.lang ?? undefined}>
                    {text.title}
                  </span>
                  {u.version && (
                    <span className="num text-xs text-slate-500" dir="ltr">
                      v{u.version}
                    </span>
                  )}
                </div>
                <p className="line-clamp-2 text-slate-600 dark:text-slate-300" dir="auto" lang={text.lang ?? undefined}>
                  {text.body}
                </p>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-slate-500">
                    {u.publishedAt ? t('نُشر {0}', [formatTimestamp(u.publishedAt)]) : t('أُنشئ {0}', [formatTimestamp(u.createdAt)])}
                    {u.createdBy && (
                      <>
                        {t('{0}· بواسطة', [' '])}{' '}<span dir="ltr">{u.createdBy}</span>
                      </>
                    )}
                  </p>
                  <span className="flex gap-0.5">
                    <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} aria-label={t('تعديل {0}', [u.title])} title={t('تعديل')} onClick={() => startEdit(u)} />
                    {u.status === 'draft' ? (
                      <>
                        <Button size="sm" variant="ghost" icon={<Send className="size-4" />} aria-label={t('نشر {0}', [u.title])} title={t('نشر')} onClick={() => setConfirm({ kind: 'publish', update: u })} />
                        <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} aria-label={t('حذف {0}', [u.title])} title={t('حذف')} onClick={() => setConfirm({ kind: 'delete', update: u })} />
                      </>
                    ) : (
                      <Button size="sm" variant="ghost" icon={<Undo2 className="size-4" />} aria-label={t('إعادة {0} إلى مسودة', [u.title])} title={t('إعادة إلى مسودة')} onClick={() => setConfirm({ kind: 'unpublish', update: u })} />
                    )}
                  </span>
                </div>
              </li>
              );
            })}
          </ul>
        )}
      </Card>

      <ConfirmDialog
        open={confirm !== null}
        tone={confirm?.kind === 'delete' ? 'danger' : 'primary'}
        title={confirm?.kind === 'publish' ? t('نشر التحديث؟') : confirm?.kind === 'unpublish' ? t('إعادة التحديث إلى مسودة؟') : t('حذف المسودة؟')}
        message={
          !confirm
            ? ''
            : confirm.kind === 'publish'
              ? t('«{0}» سيظهر لكل الحسابات الآن بتاريخ ووقت النشر.', [confirm.update.title])
              : confirm.kind === 'unpublish'
                ? t('«{0}» يختفي من صفحة آخر التحديثات؛ إن نشرته لاحقاً يُسجَّل وقت النشر الجديد.', [confirm.update.title])
                : t('«{0}» سيُحذف نهائياً.', [confirm.update.title])
        }
        confirmLabel={confirm?.kind === 'publish' ? t('نشر') : confirm?.kind === 'unpublish' ? t('إعادة إلى مسودة') : t('حذف')}
        busy={confirmBusy}
        onCancel={() => setConfirm(null)}
        onConfirm={run}
      />
    </div>
  );
}
