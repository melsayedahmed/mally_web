/**
 * User management & support, on an account's admin page: diagnostics, the
 * account's records by category (no amounts), the repair actions (preview →
 * reason → confirm, and the administrator's password to delete) and the
 * admin audit for the account. Every rule is enforced by the server; this
 * page only shows what it says.
 */
import {
  SUPPORT_ACTIONS,
  SUPPORT_REASON_MIN,
  SUPPORT_SECTION_LABELS,
  SUPPORT_SECTIONS,
  type SupportAction,
  type SupportField,
  type SupportRecord,
  type SupportSection,
  t,
  translateText as tx,
} from '@pfm/shared';
import { ClipboardList, Database, ShieldAlert, Stethoscope } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, Card, CardHeader } from '../../components/ui/Card';
import { PasswordField, TextAreaField, TextField } from '../../components/ui/Field';
import { segment, segmented, useDebounced } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatDate, formatTimestamp } from '../../lib/format';
import { FormAlert } from '../auth/components';
import { useSupportAudit, useSupportDiagnostics, useSupportExecute, useSupportPreview, useSupportSection } from './support-hooks';

type Pending = { action: SupportAction; entityId: number; title: string | null };

export function SupportPanel({ userId }: { userId: number }) {
  const [pending, setPending] = useState<Pending | null>(null);
  return (
    <div className="flex flex-col gap-6" data-support-panel>
      <Diagnostics userId={userId} onAction={setPending} />
      <Records userId={userId} onAction={setPending} />
      <AuditTrail userId={userId} />
      {pending && <ActionDialog userId={userId} pending={pending} onClose={() => setPending(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------- records

function fieldValue(f: SupportField): string {
  if (f.value === null || f.value === '') return '—';
  if (f.kind === 'flag') return f.value ? t('نعم') : t('لا');
  if (f.kind === 'id') return `#${f.value}`;
  if (f.kind === 'date') {
    const v = String(f.value);
    return /^\d{4}-\d{2}-\d{2}$/.test(v) ? formatDate(v) : formatTimestamp(v);
  }
  if (f.kind === 'label') return tx(String(f.value));
  return String(f.value);
}

function RecordItem({ r, onAction }: { r: SupportRecord; onAction: (p: Pending) => void }) {
  return (
    <li className="rounded-xl border border-slate-200/80 p-3.5 dark:border-slate-800" data-support-record={r.id}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs text-slate-500">
            {tx(r.kind)} · <span className="num">#{r.id}</span>
          </p>
          <p className="truncate font-semibold text-slate-900 dark:text-white">{r.title ?? `${tx(r.kind)} #${r.id}`}</p>
        </div>
        <Badge tone={r.status.tone}>{tx(r.status.label)}</Badge>
      </div>
      <dl className="mt-2.5 grid grid-cols-1 gap-x-6 gap-y-1 text-xs sm:grid-cols-2 lg:grid-cols-3">
        {r.fields.map((f) => (
          <div key={f.label} className="flex items-center justify-between gap-3 border-b border-slate-100 py-1 last:border-0 dark:border-slate-800/70">
            <dt className="text-slate-500">{tx(f.label)}</dt>
            <dd className={cn('min-w-0 truncate font-medium text-slate-800 dark:text-slate-200', (f.kind === 'count' || f.kind === 'id') && 'num')}>{fieldValue(f)}</dd>
          </div>
        ))}
      </dl>
      {r.actions.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {r.actions.map((a) => (
            <Button key={a} size="sm" variant={SUPPORT_ACTIONS[a].primaryOnly ? 'danger' : 'secondary'} className={SUPPORT_ACTIONS[a].sensitive && !SUPPORT_ACTIONS[a].primaryOnly ? 'text-rose-700 dark:text-rose-300' : undefined} onClick={() => onAction({ action: a, entityId: r.id, title: r.title })}>
              {t(SUPPORT_ACTIONS[a].label)}
            </Button>
          ))}
        </div>
      )}
    </li>
  );
}

function Records({ userId, onAction }: { userId: number; onAction: (p: Pending) => void }) {
  const [section, setSection] = useState<SupportSection>('wallets');
  const [page, setPage] = useState(1);
  const q = useSupportSection(userId, section, page);
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.pageSize)) : 1;
  return (
    <Card>
      <CardHeader title={t('بيانات المستخدم')} subtitle={t('السجلات وحالاتها وتواريخها وارتباطاتها — بدون أي مبالغ أو أرصدة أو أوصاف')} icon={<Database className="size-4" />} />
      <div className="px-5 pb-5">
        <div className={cn(segmented, 'w-full max-w-full flex-wrap')} role="tablist" aria-label={t('بيانات المستخدم')}>
          {SUPPORT_SECTIONS.map((s) => (
            <button
              key={s}
              type="button"
              role="tab"
              aria-selected={section === s}
              onClick={() => {
                setSection(s);
                setPage(1);
              }}
              className={cn(segment(section === s), 'whitespace-nowrap')}
            >
              {t(SUPPORT_SECTION_LABELS[s])}
            </button>
          ))}
        </div>
        <div className="mt-4" role="tabpanel">
          {q.isError ? (
            <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر التحميل')} onRetry={() => q.refetch()} />
          ) : q.isPending ? (
            <Skeleton className="h-48" />
          ) : q.data.records.length === 0 ? (
            <EmptyState compact title={t('لا توجد سجلات في هذا القسم')} />
          ) : (
            <>
              <ul className={cn('flex flex-col gap-2.5', q.isPlaceholderData && 'opacity-60')}>
                {q.data.records.map((r) => (
                  <RecordItem key={`${r.kind}-${r.id}`} r={r} onAction={onAction} />
                ))}
              </ul>
              {pages > 1 && (
                <div className="mt-4 flex items-center justify-between gap-3 text-sm">
                  <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                    {t('السابق')}
                  </Button>
                  <span className="num text-slate-500">{t('صفحة {0} من {1}', [page, pages])}</span>
                  <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                    {t('التالي')}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- diagnostics

function Diagnostics({ userId, onAction }: { userId: number; onAction: (p: Pending) => void }) {
  const q = useSupportDiagnostics(userId);
  return (
    <Card data-support-diagnostics>
      <CardHeader title={t('التشخيص')} subtitle={t('فحص للقراءة فقط: لا يُصلَح ولا يُحذف شيء تلقائياً، والتنبيه ليس دليلاً على أن البيانات خاطئة.')} icon={<Stethoscope className="size-4" />} />
      <div className="px-5 pb-5">
        {q.isError ? (
          <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر التحميل')} onRetry={() => q.refetch()} />
        ) : q.isPending ? (
          <Skeleton className="h-20" />
        ) : q.data.length === 0 ? (
          <EmptyState compact title={t('لم تُكتشف مشكلات في الفحوص المتاحة')} />
        ) : (
          <ul className="flex flex-col gap-2.5">
            {q.data.map((i) => (
              <li key={`${i.code}-${i.record.id}`} className="rounded-xl border border-slate-200/80 p-3.5 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={i.severity === 'warning' ? 'warning' : 'info'}>{i.severity === 'warning' ? t('تحذير') : t('ملاحظة')}</Badge>
                  <p className="font-semibold text-slate-900 dark:text-white">{tx(i.title)}</p>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  {i.record.title ?? ''} <span className="num">#{i.record.id}</span>
                </p>
                <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-300">{tx(i.detail)}</p>
                {i.action && (
                  <Button size="sm" variant="secondary" className="mt-2.5" onClick={() => onAction({ action: i.action!, entityId: i.record.id, title: i.record.title })}>
                    {t(SUPPORT_ACTIONS[i.action].label)}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- audit

function AuditTrail({ userId }: { userId: number }) {
  const q = useSupportAudit(userId);
  return (
    <Card data-support-audit>
      <CardHeader title={t('سجل إجراءات الدعم')} subtitle={t('كل محاولة على هذا الحساب — ناجحة أو مرفوضة — مع سببها. لا يمكن تعديله أو حذفه.')} icon={<ClipboardList className="size-4" />} />
      <div className="px-5 pb-5">
        {q.isError ? (
          <ErrorState message={t('تعذر التحميل')} onRetry={() => q.refetch()} />
        ) : q.isPending ? (
          <Skeleton className="h-20" />
        ) : q.data.length === 0 ? (
          <EmptyState compact title={t('لا توجد إجراءات دعم على هذا الحساب')} />
        ) : (
          <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
            {q.data.map((e) => (
              <li key={e.id} className="flex flex-col gap-1 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={e.outcome === 'succeeded' ? 'success' : 'danger'}>{e.outcome === 'succeeded' ? t('نُفّذ') : t('لم يُنفَّذ')}</Badge>
                  <span className="font-semibold text-slate-900 dark:text-white">{t(SUPPORT_ACTIONS[e.action as SupportAction]?.label ?? e.action)}</span>
                  <span className="num text-xs text-slate-500">#{e.entityId}</span>
                  {e.errorCode && <span className="text-xs text-rose-600 dark:text-rose-400">{e.errorCode}</span>}
                </div>
                <p className="text-slate-600 dark:text-slate-300">{e.reason}</p>
                <p className="text-xs text-slate-500">
                  <span dir="ltr">{e.admin.email ?? `#${e.admin.id}`}</span> · {formatTimestamp(e.createdAt)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- preview & confirm

function ActionDialog({ userId, pending, onClose }: { userId: number; pending: Pending; onClose: () => void }) {
  const def = SUPPORT_ACTIONS[pending.action];
  const rename = pending.action === 'wallet.rename';
  const [name, setName] = useState(pending.title ?? '');
  const debouncedName = useDebounced(name.trim(), 400);
  const input = rename ? (debouncedName ? { action: pending.action, entityId: pending.entityId, name: debouncedName } : null) : { action: pending.action, entityId: pending.entityId };
  const preview = useSupportPreview(userId, input);
  const execute = useSupportExecute(userId);
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const [password, setPassword] = useState('');
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<ApiError | null>(null);

  const p = preview.data;
  const typedOk = !p?.confirmText || typed.trim() === p.confirmText.trim();
  const ready = !!p && p.allowed && reason.trim().length >= SUPPORT_REASON_MIN && reviewed && (!p.sensitive || password.length > 0) && typedOk && !preview.isFetching;
  const submit = () => {
    if (!p || !input) return;
    setError(null);
    execute.mutateAsync({ ...input, reason: reason.trim(), confirm: true, fingerprint: p.fingerprint, ...(p.sensitive ? { password } : {}), ...(p.confirmText ? { confirmText: typed } : {}) }).then(
      (r) => {
        toast.success(tx(r.message));
        onClose();
      },
      (err: unknown) => {
        const e = err instanceof ApiError ? err : new ApiError(t('تعذر تنفيذ الإجراء'), 0, 'UNKNOWN');
        setError(e);
        // The record changed since the preview: show the new one before anything can be confirmed again.
        if (e.status === 409) {
          setReviewed(false);
          void preview.refetch();
        }
      },
    );
  };

  return (
    <Modal
      open
      onClose={onClose}
      busy={execute.isPending}
      size="lg"
      title={t(def.label)}
      description={t('معاينة من قواعد التطبيق نفسها قبل التنفيذ. لا يُنفَّذ شيء قبل التأكيد.')}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button data-cancel variant="secondary" onClick={onClose} disabled={execute.isPending}>
            {t('إلغاء')}
          </Button>
          <Button variant={def.sensitive ? 'danger' : 'primary'} disabled={!ready || execute.isPending} onClick={submit} data-support-confirm>
            {execute.isPending ? t('جارٍ التنفيذ…') : t('تأكيد التنفيذ')}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4 text-sm" data-support-preview>
        {rename && <TextField label={t('الاسم الجديد')} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />}
        {preview.isError ? (
          <ErrorState message={preview.error instanceof ApiError ? preview.error.message : t('تعذرت المعاينة')} onRetry={() => preview.refetch()} />
        ) : !p ? (
          input ? <Skeleton className="h-40" /> : null
        ) : (
          <>
            <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">{t('الحساب')}</dt>
                <dd className="min-w-0 truncate font-semibold" dir="ltr">
                  {p.target.email} · #{p.target.userId}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">{t('السجل المحدد')}</dt>
                <dd className="min-w-0 truncate font-semibold">
                  {p.record.title} · <span className="num">#{p.record.id}</span>
                </dd>
              </div>
            </dl>
            {def.primaryOnly && (
              <div className="rounded-xl bg-rose-50 p-3 text-rose-800 ring-1 ring-inset ring-rose-200 dark:bg-rose-950/40 dark:text-rose-200 dark:ring-rose-900" data-support-irreversible>
                <p className="flex items-center gap-1.5 font-semibold">
                  <ShieldAlert className="size-4" aria-hidden />
                  {t('حذف نهائي لا يمكن التراجع عنه')}
                </p>
                <p className="mt-1">{t('لا تبقى البطاقة ولا سجلاتها في التطبيق، ولا يمكن استعادتها. يُنفَّذ كله أو لا يُنفَّذ شيء.')}</p>
              </div>
            )}
            {p.allowed ? (
              <FormAlert tone="success">{t('قواعد التطبيق تسمح بهذا الإجراء.')}</FormAlert>
            ) : (
              <div className="rounded-xl bg-rose-50 p-3 text-rose-800 ring-1 ring-inset ring-rose-200 dark:bg-rose-950/40 dark:text-rose-200 dark:ring-rose-900" data-support-blocked>
                <p className="flex items-center gap-1.5 font-semibold">
                  <ShieldAlert className="size-4" aria-hidden />
                  {t('لا يمكن تنفيذ هذا الإجراء')}
                </p>
                <ul className="mt-1 list-disc ps-5">
                  {p.blockers.map((b) => (
                    <li key={b}>{tx(b)}</li>
                  ))}
                </ul>
              </div>
            )}
            <section>
              <h3 className="font-semibold text-slate-900 dark:text-white">{t('ما سيحدث')}</h3>
              <ul className="mt-1 list-disc space-y-0.5 ps-5 text-slate-600 dark:text-slate-300">
                {p.effects.map((e) => (
                  <li key={e}>{tx(e)}</li>
                ))}
              </ul>
            </section>
            {p.related.length > 0 && (
              <section>
                <h3 className="font-semibold text-slate-900 dark:text-white">{t('السجلات المرتبطة')}</h3>
                <ul className="mt-1 grid gap-x-6 sm:grid-cols-2">
                  {p.related.map((r) => (
                    <li key={r.label} className="flex justify-between gap-3 text-slate-600 dark:text-slate-300">
                      <span>{tx(r.label)}</span>
                      <span className="num font-semibold">{r.count}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <dl className="grid gap-x-6 gap-y-1 rounded-xl bg-slate-50 p-3 sm:grid-cols-3 dark:bg-slate-900/60">
              {[
                [t('يغيّر السجل المالي أو التقارير'), p.changesHistory ? t('نعم') : t('لا')],
                [t('يغيّر الأرصدة'), p.changesBalances ? t('نعم') : t('لا')],
                [t('قابل للتراجع'), p.reversible ? t('نعم') : t('لا')],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-2">
                  <dt className="text-slate-500">{k}</dt>
                  <dd className="font-semibold">{v}</dd>
                </div>
              ))}
              {p.reversal && <p className="text-xs text-slate-500 sm:col-span-3">{t('للتراجع: {0}', [tx(p.reversal)])}</p>}
            </dl>
            {p.allowed && (
              <>
                <TextAreaField
                  label={t('سبب الإجراء')}
                  hint={t('إلزامي — يُحفظ في سجل الإدارة (مثل رقم طلب الدعم وما طلبه المستخدم).')}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={500}
                  rows={3}
                  required
                  error={reason.length > 0 && reason.trim().length < SUPPORT_REASON_MIN ? t('اكتب سبب الإجراء (10 أحرف على الأقل)') : undefined}
                />
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-0.5 size-4 accent-brand-600" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />
                  <span>{t('راجعت أثر الإجراء على هذا الحساب وأؤكد تنفيذه')}</span>
                </label>
                {p.confirmText && (
                  <TextField
                    label={t('اكتب اسم البطاقة كما هو للتأكيد')}
                    hint={p.confirmText}
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    maxLength={200}
                    autoComplete="off"
                    required
                    error={typed.length > 0 && !typedOk ? t('الاسم غير مطابق') : undefined}
                    data-support-confirm-text
                  />
                )}
                {p.sensitive && (
                  <PasswordField label={t('كلمة مرورك (تأكيد إضافي للحذف)')} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
                )}
              </>
            )}
            {error && <FormAlert>{error.message}</FormAlert>}
          </>
        )}
      </div>
    </Modal>
  );
}
