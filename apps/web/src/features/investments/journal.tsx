/**
 * Decision journal: optional notes on why you bought, held or sold — thesis,
 * your own price target and horizon, risks and assumptions, follow-up,
 * outcome and lessons — linked to a stock and / or a transaction. Your
 * assumptions are shown as yours, never as forecasts or advice.
 */
import {
  INVESTMENT_TX_LABELS,
  JOURNAL_HORIZONS,
  JOURNAL_HORIZON_LABELS,
  JOURNAL_KINDS,
  JOURNAL_KIND_LABELS,
  type InvestmentJournalEntry,
  type InvestmentPortfolioDetail,
  type InvestmentTxType,
  type JournalHorizon,
  type JournalKind,
  investmentJournalSchema,
  today,
} from '@pfm/shared';
import { BookOpenText, CalendarClock, ChevronDown, Link2, Pencil, Plus, Tag, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { SearchBox, filterControl } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { Pager, usePaged } from '../../components/ui/Pager';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { useEntityForm } from '../settings/useEntityForm';
import { useInvestmentMutations, useJournal } from './hooks';
import { ActionsMenu, formatPrice, formatQty } from './ui';
import { t as tl } from '@pfm/shared';

const KIND_TONE: Record<JournalKind, 'success' | 'danger' | 'info' | 'neutral' | 'brand' | 'warning'> = { buy: 'success', sell: 'danger', hold: 'info', watch: 'neutral', review: 'brand', other: 'neutral' };

/** Short label of a transaction for pickers and chips. */
export function txLabel(t: { type: string; tradeDate: string; quantity: string | null; unitPrice: string | null }, asset?: string | null) {
  const qty = t.quantity && t.unitPrice ? ` ${formatQty(t.quantity)} × ${formatPrice(t.unitPrice)}` : '';
  return `${INVESTMENT_TX_LABELS[t.type as InvestmentTxType] ?? t.type}${asset ? ` ${asset}` : ''}${qty} — ${formatShortDate(t.tradeDate)}`;
}

type Filters = { text: string; asset: string; kind: string; tag: string; tx: string; from: string; to: string };
const NO_FILTERS: Filters = { text: '', asset: 'all', kind: 'all', tag: 'all', tx: 'all', from: '', to: '' };

export function JournalPanel({
  detail,
  onOpenStock,
  onOpenTransaction,
  initial,
}: {
  detail: InvestmentPortfolioDetail;
  onOpenStock: (assetId: number) => void;
  onOpenTransaction: (assetId: number | null) => void;
  /** Open with a new entry for this transaction / stock (from the history or a stock). */
  initial?: { transactionId?: number; assetId?: number; filterAsset?: number } | null;
}) {
  const q = useJournal(detail.portfolio.id);
  const { removeJournal } = useInvestmentMutations();
  const toast = useToast();
  const [f, setF] = useState<Filters>({ ...NO_FILTERS, asset: initial?.filterAsset ? String(initial.filterAsset) : 'all' });
  const [editing, setEditing] = useState<InvestmentJournalEntry | 'new' | null>(initial?.transactionId || initial?.assetId ? 'new' : null);
  const [deleting, setDeleting] = useState<InvestmentJournalEntry | null>(null);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const entries = useMemo(() => q.data ?? [], [q.data]);
  const tags = useMemo(() => [...new Set(entries.flatMap((e) => e.tags))].sort((a, b) => a.localeCompare(b, 'ar')), [entries]);
  const linkedTxs = useMemo(() => entries.filter((e) => e.transaction).map((e) => ({ id: e.transaction!.id, label: txLabel(e.transaction!, e.assetName) })), [entries]);
  const set = (k: keyof Filters, v: string) => setF((x) => ({ ...x, [k]: v }));
  const needle = f.text.trim().toLowerCase();
  const rows = entries.filter(
    (e) =>
      (f.asset === 'all' || String(e.assetId) === f.asset) &&
      (f.kind === 'all' || e.kind === f.kind) &&
      (f.tag === 'all' || e.tags.includes(f.tag)) &&
      (f.tx === 'all' || String(e.transactionId) === f.tx) &&
      (!f.from || e.entryDate >= f.from) &&
      (!f.to || e.entryDate <= f.to) &&
      (!needle || [e.title, e.thesis, e.risks, e.assumptions, e.followUp, e.outcome, e.lessons, e.assetName, e.symbol].some((x) => x?.toLowerCase().includes(needle))),
  );
  const { visible, pager } = usePaged(rows, { resetKey: JSON.stringify(f) });

  if (q.isPending)
    return (
      <div className="flex flex-col gap-3 p-4 sm:p-5" aria-busy="true">
        <Skeleton className="h-10" />
        <Skeleton className="h-28" />
      </div>
    );
  if (q.isError) return <ErrorState message={q.error instanceof ApiError ? q.error.message : tl('تعذر تحميل السجل')} onRetry={() => q.refetch()} />;

  const dueReview = entries.filter((e) => e.reviewDate && e.reviewDate <= today() && !e.outcome).length;
  const filtered = JSON.stringify(f) !== JSON.stringify(NO_FILTERS);
  const toggle = (id: number) => setOpen((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));

  return (
    <div className="flex flex-col gap-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-xs leading-5 text-slate-500">
          {tl('سجلّ اختياري لأسباب قراراتك وافتراضاتك ونتائجها لتراجعها لاحقاً. ما تكتبه هنا رأيك وتقديرك الشخصي، وليس توقعاً مضموناً أو نصيحة استثمارية، ولا يؤثر على أي رقم.')}
        </p>
        <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
          {tl('ملاحظة جديدة')}
        </Button>
      </div>
      {dueReview > 0 && (
        <p className="flex items-center gap-1.5 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
          <CalendarClock className="size-4" aria-hidden />{' '}{tl('{0} ملاحظة حلّ موعد مراجعتها ولم تُسجَّل نتيجتها بعد.', [dueReview])}
        </p>
      )}

      {entries.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-48 flex-1">
            <SearchBox value={f.text} onChange={(v) => set('text', v)} placeholder={tl('ابحث في العنوان والأسباب والدروس')} />
          </div>
          <select aria-label={tl('السهم')} className={cn(filterControl, 'w-auto')} value={f.asset} onChange={(e) => set('asset', e.target.value)}>
            <option value="all">{tl('كل الأسهم')}</option>
            {detail.assets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <select aria-label={tl('النوع')} className={cn(filterControl, 'w-auto')} value={f.kind} onChange={(e) => set('kind', e.target.value)}>
            <option value="all">{tl('كل الأنواع')}</option>
            {JOURNAL_KINDS.map((k) => (
              <option key={k} value={k}>
                {JOURNAL_KIND_LABELS[k]}
              </option>
            ))}
          </select>
          {tags.length > 0 && (
            <select aria-label={tl('الوسم')} className={cn(filterControl, 'w-auto')} value={f.tag} onChange={(e) => set('tag', e.target.value)}>
              <option value="all">{tl('كل الوسوم')}</option>
              {tags.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          )}
          {linkedTxs.length > 0 && (
            <select aria-label={tl('العملية')} className={cn(filterControl, 'w-auto max-w-56')} value={f.tx} onChange={(e) => set('tx', e.target.value)}>
              <option value="all">{tl('كل العمليات')}</option>
              {linkedTxs.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          )}
          <input type="date" aria-label={tl('من تاريخ')} className={cn(filterControl, 'w-auto')} value={f.from} onChange={(e) => set('from', e.target.value)} />
          <input type="date" aria-label={tl('إلى تاريخ')} className={cn(filterControl, 'w-auto')} value={f.to} onChange={(e) => set('to', e.target.value)} />
          {filtered && (
            <Button size="sm" variant="ghost" onClick={() => setF(NO_FILTERS)}>
              {tl('مسح التصفية')}
            </Button>
          )}
        </div>
      )}

      {rows.length === 0 ? (
        <EmptyState
          compact
          icon={<BookOpenText />}
          title={entries.length ? tl('لا توجد ملاحظات مطابقة') : tl('لا توجد ملاحظات بعد')}
          description={entries.length ? undefined : tl('اكتب سبب قرار شراء أو بيع، وما تتوقعه، والمخاطر التي تراقبها — ثم سجّل النتيجة والدرس عند المراجعة.')}
        />
      ) : (
        <ul className="flex flex-col gap-2.5">
          {visible.map((e) => {
            const expanded = open.has(e.id);
            const h = e.assetId ? detail.holdings.find((x) => x.asset.id === e.assetId) : undefined;
            const due = e.reviewDate && e.reviewDate <= today() && !e.outcome;
            return (
              <li key={e.id} className="rounded-xl ring-1 ring-slate-200/70 dark:ring-slate-800">
                <div className="flex items-start gap-3 px-3.5 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                      <span>{formatShortDate(e.entryDate)}</span>
                      <Badge tone={KIND_TONE[e.kind]} dot={false}>
                        {JOURNAL_KIND_LABELS[e.kind]}
                      </Badge>
                      {due && <Badge tone="warning">{tl('حان موعد المراجعة')}</Badge>}
                    </div>
                    <h4 className="mt-1 font-bold text-slate-900 dark:text-white">{e.title}</h4>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                      {e.assetId && (
                        <button type="button" onClick={() => onOpenStock(e.assetId!)} className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700">
                          {e.assetName}
                          {e.symbol && (
                            <span className="num text-slate-500" dir="ltr">
                              {e.symbol}
                            </span>
                          )}
                        </button>
                      )}
                      {e.transaction && (
                        <button
                          type="button"
                          onClick={() => onOpenTransaction(e.assetId)}
                          className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                        >
                          <Link2 className="size-3" aria-hidden />
                          {txLabel(e.transaction)}
                          {e.transaction.reversed && tl(' (محذوفة)')}
                        </button>
                      )}
                      {e.tags.map((t) => (
                        <button key={t} type="button" onClick={() => set('tag', t)} className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-brand-700 hover:bg-brand-50 dark:text-brand-300 dark:hover:bg-brand-500/10">
                          <Tag className="size-3" aria-hidden />
                          {t}
                        </button>
                      ))}
                    </div>
                    {(e.priceTarget || e.horizon || e.reviewDate) && (
                      <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300">
                        {e.priceTarget && (
                          <>
                            {tl('هدفك السعري')}{' '}<span className="num font-semibold">{formatPrice(e.priceTarget)}</span>{' '}{tl('ج.م')}
                            {h?.price && (
                              <span className="text-slate-500">
                                {tl('{0}(السعر المسجل الآن', [' '])}{' '}<span className="num">{formatPrice(h.price.price)}</span>{' '}{tl('في {0})', [formatShortDate(h.price.date)])}
                              </span>
                            )}
                            {' · '}
                          </>
                        )}
                        {e.horizon && <>{tl('المدة {0} ·', [JOURNAL_HORIZON_LABELS[e.horizon]])}{' '}</>}
                        {e.reviewDate && <>{tl('المراجعة {0}', [formatShortDate(e.reviewDate)])}</>}
                      </p>
                    )}
                  </div>
                  <ActionsMenu
                    label={tl('إجراءات {0}', [e.title])}
                    actions={[
                      { key: 'edit', label: tl('تعديل / تسجيل النتيجة'), icon: <Pencil />, onSelect: () => setEditing(e) },
                      { key: 'delete', label: tl('حذف'), icon: <Trash2 />, onSelect: () => setDeleting(e), danger: true },
                    ]}
                  />
                </div>
                {[e.thesis, e.risks, e.assumptions, e.followUp, e.outcome, e.lessons].some(Boolean) && (
                  <>
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => toggle(e.id)}
                      className="flex w-full items-center gap-1 border-t border-slate-100 px-3.5 py-1.5 text-xs font-semibold text-slate-500 hover:text-slate-700 dark:border-slate-800 dark:hover:text-slate-200"
                    >
                      <ChevronDown className={cn('size-3.5 transition-transform', expanded && 'rotate-180')} aria-hidden />
                      {expanded ? tl('إخفاء التفاصيل') : tl('التفاصيل')}
                    </button>
                    {expanded && (
                      <dl className="grid gap-3 px-3.5 pb-3.5 text-sm sm:grid-cols-2">
                        {(
                          [
                            [tl('الفكرة والسبب'), e.thesis],
                            [tl('المخاطر'), e.risks],
                            [tl('الافتراضات'), e.assumptions],
                            [tl('متابعة'), e.followUp],
                            [tl('النتيجة الفعلية'), e.outcome],
                            [tl('الدروس المستفادة'), e.lessons],
                          ] as const
                        )
                          .filter(([, v]) => v)
                          .map(([k, v]) => (
                            <div key={k}>
                              <dt className="text-xs font-semibold text-slate-500">{k}</dt>
                              <dd className="mt-0.5 whitespace-pre-line text-slate-700 dark:text-slate-200">{v}</dd>
                            </div>
                          ))}
                      </dl>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <Pager {...pager} className="rounded-xl border-0 px-0" />

      {editing && <JournalModal detail={detail} entry={editing === 'new' ? undefined : editing} initial={editing === 'new' ? initial : null} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={deleting !== null}
        title={tl('حذف الملاحظة؟')}
        message={tl('تُحذف الملاحظة نهائياً. لا يتأثر أي رقم أو عملية.')}
        confirmLabel={tl('حذف')}
        busy={removeJournal.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() =>
          deleting &&
          removeJournal.mutateAsync(deleting.id).then(
            () => (setDeleting(null), toast.success(tl('تم حذف الملاحظة'))),
            (err: unknown) => (setDeleting(null), toast.error(err instanceof ApiError ? err.message : tl('تعذر الحذف'))),
          )
        }
      />
    </div>
  );
}

function JournalModal({ detail, entry, initial, onClose }: { detail: InvestmentPortfolioDetail; entry?: InvestmentJournalEntry; initial?: { transactionId?: number; assetId?: number } | null; onClose: () => void }) {
  const { createJournal, updateJournal } = useInvestmentMutations();
  const tx = initial?.transactionId ? detail.transactions.find((t) => t.id === initial.transactionId) : undefined;
  const { form, set, errors, submit } = useEntityForm({
    entryDate: entry?.entryDate ?? tx?.tradeDate ?? today(),
    kind: (entry?.kind ?? (tx?.type === 'sell' ? 'sell' : tx?.type === 'buy' ? 'buy' : 'buy')) as JournalKind,
    title: entry?.title ?? '',
    assetId: String(entry?.assetId ?? tx?.assetId ?? initial?.assetId ?? ''),
    transactionId: String(entry?.transactionId ?? tx?.id ?? ''),
    thesis: entry?.thesis ?? '',
    priceTarget: entry?.priceTarget ? Number(entry.priceTarget).toString() : '',
    horizon: (entry?.horizon ?? '') as JournalHorizon | '',
    reviewDate: entry?.reviewDate ?? '',
    risks: entry?.risks ?? '',
    assumptions: entry?.assumptions ?? '',
    followUp: entry?.followUp ?? '',
    outcome: entry?.outcome ?? '',
    lessons: entry?.lessons ?? '',
    tags: (entry?.tags ?? []).join(tl('، ')),
  });
  const trades = detail.transactions.filter((t) => !t.reversedAt && t.assetId && (!form.assetId || String(t.assetId) === form.assetId));
  const prepare = (f: typeof form) => ({
    ...f,
    assetId: f.assetId ? Number(f.assetId) : null,
    transactionId: f.transactionId ? Number(f.transactionId) : null,
    reviewDate: f.reviewDate || null,
    tags: f.tags
      .split(/[,،]/)
      .map((t) => t.trim())
      .filter(Boolean),
  });
  const busy = createJournal.isPending || updateJournal.isPending;
  const onSubmit = submit(
    investmentJournalSchema,
    (data) => (entry ? updateJournal.mutateAsync({ id: entry.id, body: data }) : createJournal.mutateAsync({ portfolioId: detail.portfolio.id, body: data })),
    tl('تم حفظ الملاحظة'),
    onClose,
    prepare,
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="lg"
      title={entry ? tl('تعديل الملاحظة') : tl('ملاحظة قرار جديدة')}
      description={tl('كل الحقول اختيارية عدا العنوان. تقديراتك هنا افتراضات شخصية وليست توقعات.')}
      footer={
        <div className="flex justify-end gap-2">
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {tl('إلغاء')}
          </Button>
          <Button type="submit" form="journal-form" loading={busy}>
            {tl('حفظ')}
          </Button>
        </div>
      }
    >
      <form id="journal-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label={tl('العنوان')} required maxLength={120} value={form.title} onChange={(e) => set('title', e.target.value)} error={errors.title} />
          <SelectField label={tl('النوع')} required value={form.kind} onChange={(e) => set('kind', e.target.value as JournalKind)} error={errors.kind}>
            {JOURNAL_KINDS.map((k) => (
              <option key={k} value={k}>
                {JOURNAL_KIND_LABELS[k]}
              </option>
            ))}
          </SelectField>
          <TextField label={tl('التاريخ')} type="date" required value={form.entryDate} onChange={(e) => set('entryDate', e.target.value)} error={errors.entryDate} />
          <SelectField label={tl('السهم (اختياري)')} value={form.assetId} onChange={(e) => (set('assetId', e.target.value), set('transactionId', ''))} error={errors.assetId}>
            <option value="">{tl('بدون')}</option>
            {detail.assets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </SelectField>
          <SelectField label={tl('العملية المرتبطة (اختياري)')} value={form.transactionId} onChange={(e) => set('transactionId', e.target.value)} error={errors.transactionId}>
            <option value="">{tl('بدون')}</option>
            {trades.map((t) => (
              <option key={t.id} value={t.id}>
                {txLabel(t, form.assetId ? null : t.assetName)}
              </option>
            ))}
          </SelectField>
          <TextField money label={tl('هدفك السعري (اختياري، ج.م)')} inputMode="decimal" dir="ltr" value={form.priceTarget} onChange={(e) => set('priceTarget', e.target.value)} error={errors.priceTarget} />
          <SelectField label={tl('المدة المتوقعة للاحتفاظ')} value={form.horizon} onChange={(e) => set('horizon', e.target.value as JournalHorizon | '')} error={errors.horizon}>
            <option value="">{tl('غير محددة')}</option>
            {JOURNAL_HORIZONS.map((h) => (
              <option key={h} value={h}>
                {JOURNAL_HORIZON_LABELS[h]}
              </option>
            ))}
          </SelectField>
          <TextField label={tl('موعد المراجعة (اختياري)')} type="date" value={form.reviewDate} onChange={(e) => set('reviewDate', e.target.value)} error={errors.reviewDate} />
        </div>
        <TextAreaField label={tl('الفكرة وسبب القرار')} rows={3} maxLength={4000} value={form.thesis} onChange={(e) => set('thesis', e.target.value)} error={errors.thesis} />
        <div className="grid gap-3 sm:grid-cols-2">
          <TextAreaField label={tl('المخاطر الرئيسية')} rows={2} maxLength={4000} value={form.risks} onChange={(e) => set('risks', e.target.value)} error={errors.risks} />
          <TextAreaField label={tl('الافتراضات')} rows={2} maxLength={4000} value={form.assumptions} onChange={(e) => set('assumptions', e.target.value)} error={errors.assumptions} />
          <TextAreaField label={tl('ملاحظات المتابعة')} rows={2} maxLength={4000} value={form.followUp} onChange={(e) => set('followUp', e.target.value)} error={errors.followUp} />
          <TextAreaField label={tl('النتيجة الفعلية')} rows={2} maxLength={4000} value={form.outcome} onChange={(e) => set('outcome', e.target.value)} error={errors.outcome} />
        </div>
        <TextAreaField label={tl('الدروس المستفادة')} rows={2} maxLength={4000} value={form.lessons} onChange={(e) => set('lessons', e.target.value)} error={errors.lessons} />
        <TextField label={tl('وسوم (اختياري، افصل بفاصلة)')} value={form.tags} onChange={(e) => set('tags', e.target.value)} error={errors.tags} placeholder={tl('نمو، بنوك، توزيعات')} />
      </form>
    </Modal>
  );
}
