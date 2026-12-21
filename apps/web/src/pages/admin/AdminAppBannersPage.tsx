import { APP_BANNER_ACTIONS, type AppBanner, type AppBannerAction, fillRemaining, t, today } from '@pfm/shared';
import { ChevronLeft, Pencil, Plus, Save, TicketPercent, Trash2, X } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, Card, CardHeader } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { SelectField, TextField } from '../../components/ui/Field';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { useAppBannerMutations, useAppBanners } from '../../features/admin/app-banners';
import { ApiError } from '../../lib/api';

const ACTION_LABEL: Record<AppBannerAction, string> = {
  none: t('بدون زرار'),
  year_review: t('ملخص السنة'),
  route: t('صفحة في الأبلكيشن'),
  url: t('رابط خارجي'),
};

type Form = {
  title: string;
  body: string;
  ctaLabel: string;
  sideLabel: string;
  backgroundColor: string;
  textColor: string;
  accentColor: string;
  action: AppBannerAction;
  actionTarget: string;
  year: string;
  minTransactions: string;
  lockedBody: string;
  lockedCtaLabel: string;
  startsOn: string;
  endsOn: string;
  priority: string;
  active: boolean;
};

const blank = (): Form => ({
  title: '',
  body: '',
  ctaLabel: '',
  sideLabel: '',
  backgroundColor: '#dcf05a',
  textColor: '#111111',
  accentColor: '#6b8a00',
  action: 'none',
  actionTarget: '',
  year: String(new Date().getFullYear()),
  minTransactions: '30',
  lockedBody: '',
  lockedCtaLabel: '',
  startsOn: today(),
  endsOn: today(),
  priority: '100',
  active: true,
});

const fromBanner = (b: AppBanner): Form => ({
  title: b.title,
  body: b.body ?? '',
  ctaLabel: b.ctaLabel ?? '',
  sideLabel: b.sideLabel ?? '',
  backgroundColor: b.backgroundColor,
  textColor: b.textColor,
  accentColor: b.accentColor,
  action: b.action,
  actionTarget: b.actionTarget ?? '',
  year: b.year ? String(b.year) : String(new Date().getFullYear()),
  minTransactions: b.minTransactions === null ? '30' : String(b.minTransactions),
  lockedBody: b.lockedBody ?? '',
  lockedCtaLabel: b.lockedCtaLabel ?? '',
  startsOn: b.startsOn,
  endsOn: b.endsOn,
  priority: String(b.priority),
  active: b.active,
});

const toBody = (f: Form) => {
  const review = f.action === 'year_review';
  return {
    title: f.title,
    body: f.body || null,
    ctaLabel: f.ctaLabel || null,
    sideLabel: f.sideLabel || null,
    backgroundColor: f.backgroundColor,
    textColor: f.textColor,
    accentColor: f.accentColor,
    action: f.action,
    actionTarget: f.action === 'route' || f.action === 'url' ? f.actionTarget || null : null,
    year: review ? Number(f.year) || null : null,
    minTransactions: review ? Number(f.minTransactions) || 0 : null,
    lockedBody: review ? f.lockedBody || null : null,
    lockedCtaLabel: review ? f.lockedCtaLabel || null : null,
    startsOn: f.startsOn,
    endsOn: f.endsOn,
    priority: Number(f.priority) || 0,
    active: f.active,
  };
};

/** Where a banner stands today: showing, waiting for its first day, ended, or turned off. */
function status(b: Pick<AppBanner, 'active' | 'startsOn' | 'endsOn'>): { label: string; tone: 'success' | 'warning' | 'neutral' | 'danger' } {
  const d = today();
  if (!b.active) return { label: t('موقوف'), tone: 'neutral' };
  if (d < b.startsOn) return { label: t('يبدأ {0}', [b.startsOn]), tone: 'warning' };
  if (d > b.endsOn) return { label: t('انتهى'), tone: 'danger' };
  return { label: t('ظاهر دلوقتي'), tone: 'success' };
}

/** The ticket as the phone draws it: the words on one side, a dashed cut with two notches, the side text on the other. */
export function BannerTicket({ f, locked = false }: { f: Pick<Form, 'title' | 'body' | 'ctaLabel' | 'sideLabel' | 'backgroundColor' | 'textColor' | 'accentColor' | 'action' | 'lockedBody' | 'lockedCtaLabel'>; locked?: boolean }) {
  const review = f.action === 'year_review';
  const body = review && locked ? fillRemaining(f.lockedBody || t('فاضل {0} معاملة ونجهزهولك.'), 12) : f.body;
  const cta = review && locked ? f.lockedCtaLabel || t('أضف معاملة') : f.ctaLabel;
  return (
    <div className="relative flex min-h-36 overflow-hidden rounded-[22px] shadow-sm" style={{ background: f.backgroundColor, color: f.textColor }} dir="rtl">
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-1.5 px-5 py-4">
        <p className="text-lg font-extrabold leading-7">{f.title || t('عنوان الإعلان')}</p>
        {body && <p className="text-sm leading-6 opacity-80">{body}</p>}
        {cta && f.action !== 'none' && (
          <p className="mt-1 flex items-center gap-1 text-sm font-extrabold">
            {cta}
            <ChevronLeft className="size-4" />
          </p>
        )}
      </div>
      {f.sideLabel && (
        <>
          <div className="relative w-0 border-s-2 border-dashed" style={{ borderColor: f.accentColor }}>
            <span className="absolute -top-3 -start-3 size-6 rounded-full bg-white dark:bg-slate-900" />
            <span className="absolute -bottom-3 -start-3 size-6 rounded-full bg-white dark:bg-slate-900" />
          </div>
          <div className="flex w-20 shrink-0 items-center justify-center">
            <span className="text-3xl font-black tracking-tight [writing-mode:vertical-rl] rotate-180">{f.sideLabel}</span>
          </div>
        </>
      )}
      <X className="absolute top-3 end-3 size-4 opacity-70" />
    </div>
  );
}

function ColorField({ label, value, onChange, error }: { label: string; value: string; onChange: (v: string) => void; error?: string }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm font-semibold text-slate-700 dark:text-slate-200">
      {label}
      <span className="flex items-center gap-2">
        <input type="color" value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#000000'} onChange={(e) => onChange(e.target.value)} className="h-10 w-12 cursor-pointer rounded-lg border border-slate-200 bg-transparent p-1 dark:border-slate-700" />
        <input
          dir="ltr"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-10 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm dark:border-slate-700 dark:bg-slate-900"
        />
      </span>
      {error && <span className="text-xs font-normal text-rose-600">{error}</span>}
    </label>
  );
}

/**
 * /admin/app-banners — the ticket on the phone app's home, above «أحدث العمليات» (never on the web). Its words,
 * colours, days, priority and button; one shows at a time (the highest priority active one within its days). A
 * «ملخص السنة» banner opens the year's story once the account has enough records, and says how many are left before.
 */
export function AdminAppBannersPage() {
  const list = useAppBanners();
  const m = useAppBannerMutations();
  const toast = useToast();
  const [editing, setEditing] = useState<number | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [lockedPreview, setLockedPreview] = useState(false);
  const [removing, setRemoving] = useState<AppBanner | null>(null);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    setErrors((e) => ({ ...e, [k]: '' }));
  };
  const fail = (e: unknown) => {
    if (e instanceof ApiError && Object.keys(e.fields).length) setErrors(e.fields);
    else toast.error(e instanceof Error ? e.message : t('حدث خطأ غير متوقع'));
  };
  const reset = () => {
    setEditing(null);
    setForm(blank());
    setErrors({});
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const body = toBody(form);
    const ok = (b: AppBanner) => {
      toast.success(editing ? t('اتحفظ «{0}»', [b.title]) : t('اتضاف «{0}»', [b.title]));
      reset();
    };
    if (editing) m.update.mutate({ id: editing, ...body }, { onSuccess: ok, onError: fail });
    else m.create.mutate(body, { onSuccess: ok, onError: fail });
  };
  const review = form.action === 'year_review';

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Card className="self-start">
        <CardHeader
          title={editing ? t('تعديل الإعلان') : t('إعلان جديد')}
          subtitle={t('بيظهر في رئيسية الأبلكيشن فوق «أحدث العمليات» — واحد بس في نفس الوقت، الأعلى أولوية')}
          icon={<TicketPercent className="size-4" />}
          actions={
            editing ? (
              <Button size="sm" variant="ghost" onClick={reset}>
                {t('إلغاء التعديل')}
              </Button>
            ) : undefined
          }
        />
        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4 p-5">
          <div className="flex flex-col gap-2 rounded-2xl bg-slate-100 p-4 dark:bg-slate-800/60">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
              <span>{t('معاينة على الموبايل')}</span>
              {review && (
                <span className="flex gap-1">
                  <Button type="button" size="sm" variant={lockedPreview ? 'ghost' : 'secondary'} onClick={() => setLockedPreview(false)}>
                    {t('جاهز')}
                  </Button>
                  <Button type="button" size="sm" variant={lockedPreview ? 'secondary' : 'ghost'} onClick={() => setLockedPreview(true)}>
                    {t('لسه مقفول')}
                  </Button>
                </span>
              )}
            </div>
            <div className="mx-auto w-full max-w-sm">
              <BannerTicket f={form} locked={review && lockedPreview} />
            </div>
          </div>

          <TextField label={t('العنوان')} required value={form.title} onChange={(e) => set('title', e.target.value)} error={errors.title} maxLength={80} />
          <TextField label={t('الوصف')} value={form.body} onChange={(e) => set('body', e.target.value)} error={errors.body} maxLength={200} />
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label={t('نص الزرار')} value={form.ctaLabel} onChange={(e) => set('ctaLabel', e.target.value)} error={errors.ctaLabel} maxLength={30} />
            <TextField label={t('النص الجانبي')} value={form.sideLabel} onChange={(e) => set('sideLabel', e.target.value)} error={errors.sideLabel} maxLength={12} hint={t('زي «2026» — فاضي = من غير الجزء المقطوع')} />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <ColorField label={t('لون الخلفية')} value={form.backgroundColor} onChange={(v) => set('backgroundColor', v)} error={errors.backgroundColor} />
            <ColorField label={t('لون الكلام')} value={form.textColor} onChange={(v) => set('textColor', v)} error={errors.textColor} />
            <ColorField label={t('لون الخط المتقطع')} value={form.accentColor} onChange={(v) => set('accentColor', v)} error={errors.accentColor} />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField label={t('الزرار بيودي فين')} value={form.action} onChange={(e) => set('action', e.target.value as AppBannerAction)}>
              {APP_BANNER_ACTIONS.map((a) => (
                <option key={a} value={a}>
                  {ACTION_LABEL[a]}
                </option>
              ))}
            </SelectField>
            {(form.action === 'route' || form.action === 'url') && (
              <TextField
                dir="ltr"
                label={form.action === 'route' ? t('مسار الصفحة') : t('الرابط')}
                value={form.actionTarget}
                onChange={(e) => set('actionTarget', e.target.value)}
                error={errors.actionTarget}
                placeholder={form.action === 'route' ? '/budget' : 'https://'}
              />
            )}
            {review && <TextField label={t('السنة')} inputMode="numeric" value={form.year} onChange={(e) => set('year', e.target.value)} error={errors.year} />}
          </div>

          {review && (
            <div className="flex flex-col gap-4 rounded-2xl border border-dashed border-slate-200 p-4 dark:border-slate-700">
              <p className="text-xs leading-5 text-slate-500">{t('الملخص بيتفتح لما الحساب يسجّل العدد ده من المعاملات (دخل + مصروف) في السنة. قبلها البانر بيعرض الكلام ده، و{0} بيتبدل بعدد المعاملات الفاضلة.', ['{0}'])}</p>
              <div className="grid gap-4 sm:grid-cols-3">
                <TextField label={t('أقل عدد معاملات')} inputMode="numeric" value={form.minTransactions} onChange={(e) => set('minTransactions', e.target.value)} error={errors.minTransactions} />
                <TextField label={t('الوصف وهو مقفول')} value={form.lockedBody} onChange={(e) => set('lockedBody', e.target.value)} error={errors.lockedBody} placeholder={t('فاضل {0} معاملة ونجهزهولك.')} />
                <TextField label={t('الزرار وهو مقفول')} value={form.lockedCtaLabel} onChange={(e) => set('lockedCtaLabel', e.target.value)} error={errors.lockedCtaLabel} placeholder={t('أضف معاملة')} />
              </div>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-3">
            <TextField type="date" label={t('يظهر من')} required value={form.startsOn} onChange={(e) => set('startsOn', e.target.value)} error={errors.startsOn} />
            <TextField type="date" label={t('لحد')} required value={form.endsOn} onChange={(e) => set('endsOn', e.target.value)} error={errors.endsOn} />
            <TextField label={t('الأولوية')} inputMode="numeric" value={form.priority} onChange={(e) => set('priority', e.target.value)} error={errors.priority} hint={t('الأعلى بيظهر الأول')} />
          </div>
          <label className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
            <input type="checkbox" className="size-4 accent-brand-600" checked={form.active} onChange={(e) => set('active', e.target.checked)} />
            {t('شغال (شيل العلامة عشان تخفيه)')}
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" loading={m.create.isPending || m.update.isPending} icon={editing ? <Save className="size-4" /> : <Plus className="size-4" />}>
              {editing ? t('حفظ التعديل') : t('إضافة الإعلان')}
            </Button>
          </div>
        </form>
      </Card>

      <Card className="self-start">
        <CardHeader title={t('الإعلانات')} subtitle={t('اللي عليه «ظاهر دلوقتي» وأولويته الأعلى هو اللي المستخدمين شايفينه')} />
        {list.isPending ? (
          <div className="flex flex-col gap-3 p-5">
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
          </div>
        ) : list.isError ? (
          <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
        ) : list.data.length === 0 ? (
          <EmptyState icon={<TicketPercent className="size-6" />} title={t('مفيش إعلانات')} description={t('ضيف أول إعلان من الفورم.')} />
        ) : (
          <ul className="flex flex-col divide-y divide-slate-100 dark:divide-slate-800">
            {list.data.map((b) => {
              const s = status(b);
              return (
                <li key={b.id} className="flex flex-col gap-3 px-5 py-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={s.tone}>{s.label}</Badge>
                    <Badge tone="neutral">{ACTION_LABEL[b.action]}</Badge>
                    <span className="text-xs text-slate-500" dir="ltr">
                      {b.startsOn} → {b.endsOn}
                    </span>
                    <span className="text-xs text-slate-500">{t('أولوية {0}', [b.priority])}</span>
                    <span className="ms-auto flex gap-1">
                      <Button size="sm" variant="ghost" loading={m.update.isPending && m.update.variables?.id === b.id && editing !== b.id} onClick={() => m.update.mutate({ id: b.id, active: !b.active }, { onError: fail })}>
                        {b.active ? t('إخفاء') : t('إظهار')}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Pencil className="size-4" />}
                        aria-label={t('تعديل {0}', [b.title])}
                        title={t('تعديل')}
                        onClick={() => {
                          setEditing(b.id);
                          setForm(fromBanner(b));
                          setErrors({});
                        }}
                      />
                      <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} aria-label={t('حذف {0}', [b.title])} title={t('حذف')} onClick={() => setRemoving(b)} />
                    </span>
                  </div>
                  <BannerTicket f={fromBanner(b)} />
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <ConfirmDialog
        open={removing !== null}
        tone="danger"
        title={t('حذف الإعلان؟')}
        message={removing ? t('«{0}» هيختفي من الأبلكيشن عند كل المستخدمين. لو عايز توقفه بس، استخدم «إخفاء».', [removing.title]) : ''}
        confirmLabel={t('حذف')}
        busy={m.remove.isPending}
        onCancel={() => setRemoving(null)}
        onConfirm={() =>
          removing &&
          m.remove.mutate(removing.id, {
            onSuccess: () => {
              if (editing === removing.id) reset();
              setRemoving(null);
            },
            onError: fail,
          })
        }
      />
    </div>
  );
}
