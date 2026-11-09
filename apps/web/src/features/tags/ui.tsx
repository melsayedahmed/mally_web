/**
 * Transaction colour tags in the web app: the palette's badge styles (soft,
 * readable in light and dark), the hooks, a compact badge and badge list
 * (a few, then "+N"), a searchable picker (checkboxes, with "create" for a new
 * name), and the tags filter of the transaction lists. Tags only organise:
 * nothing here touches an amount, category or balance.
 */
import { MAX_TAGS_PER_TRANSACTION, TAG_COLORS, type TagColor, type TagRef, type TaggableKind, type TransactionTag, type TransactionTagInput, currentLanguage, t } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Plus, Search, Tag as TagIcon, X } from 'lucide-react';
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';

// ---------------------------------------------------------------- palette

/** Each colour as a badge: tinted background, readable text, a ring; and its dot. Literal classes (Tailwind sees them). */
export const TAG_STYLE: Record<TagColor, { badge: string; dot: string }> = {
  slate: { badge: 'bg-slate-100 text-slate-700 ring-slate-200 dark:bg-slate-500/15 dark:text-slate-200 dark:ring-slate-500/30', dot: 'bg-slate-500' },
  red: { badge: 'bg-red-50 text-red-700 ring-red-200 dark:bg-red-500/15 dark:text-red-200 dark:ring-red-500/30', dot: 'bg-red-500' },
  orange: { badge: 'bg-orange-50 text-orange-700 ring-orange-200 dark:bg-orange-500/15 dark:text-orange-200 dark:ring-orange-500/30', dot: 'bg-orange-500' },
  amber: { badge: 'bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-500/15 dark:text-amber-200 dark:ring-amber-500/30', dot: 'bg-amber-500' },
  green: { badge: 'bg-green-50 text-green-700 ring-green-200 dark:bg-green-500/15 dark:text-green-200 dark:ring-green-500/30', dot: 'bg-green-500' },
  teal: { badge: 'bg-teal-50 text-teal-700 ring-teal-200 dark:bg-teal-500/15 dark:text-teal-200 dark:ring-teal-500/30', dot: 'bg-teal-500' },
  blue: { badge: 'bg-blue-50 text-blue-700 ring-blue-200 dark:bg-blue-500/15 dark:text-blue-200 dark:ring-blue-500/30', dot: 'bg-blue-500' },
  violet: { badge: 'bg-violet-50 text-violet-700 ring-violet-200 dark:bg-violet-500/15 dark:text-violet-200 dark:ring-violet-500/30', dot: 'bg-violet-500' },
  pink: { badge: 'bg-pink-50 text-pink-700 ring-pink-200 dark:bg-pink-500/15 dark:text-pink-200 dark:ring-pink-500/30', dot: 'bg-pink-500' },
};

export const TAG_COLOR_LABELS: Record<TagColor, () => string> = {
  slate: () => t('رمادي'),
  red: () => t('أحمر'),
  orange: () => t('برتقالي'),
  amber: () => t('كهرماني'),
  green: () => t('أخضر'),
  teal: () => t('أخضر مزرق'),
  blue: () => t('أزرق'),
  violet: () => t('بنفسجي'),
  pink: () => t('وردي'),
};

const styleOf = (color: string) => TAG_STYLE[(TAG_COLORS as readonly string[]).includes(color) ? (color as TagColor) : 'slate'];

// ---------------------------------------------------------------- data

export const TAGS_KEY = ['transaction-tags'] as const;
const LIST_KEYS = [['income'], ['expenses'], ['current-month']] as const;

export const useTransactionTags = () => useQuery({ queryKey: TAGS_KEY, queryFn: () => api.get<TransactionTag[]>('/transaction-tags'), staleTime: 30_000 });

/** Tag edits answer with the whole list; renames and recolours show in the transaction lists too. */
export function useTagMutations() {
  const qc = useQueryClient();
  const done = (list: TransactionTag[]) => {
    qc.setQueryData(TAGS_KEY, list);
    for (const key of LIST_KEYS) void qc.invalidateQueries({ queryKey: key });
  };
  return {
    create: useMutation({ mutationFn: (body: TransactionTagInput) => api.post<TransactionTag[]>('/transaction-tags', body), onSuccess: done }),
    update: useMutation({ mutationFn: ({ id, ...body }: TransactionTagInput & { id: number }) => api.put<TransactionTag[]>(`/transaction-tags/${id}`, body), onSuccess: done }),
    remove: useMutation({ mutationFn: (id: number) => api.delete<TransactionTag[]>(`/transaction-tags/${id}`), onSuccess: done }),
    // Named in the page's language (the names are the user's own text afterwards).
    suggested: useMutation({ mutationFn: () => api.post<TransactionTag[]>('/transaction-tags/suggested', { language: currentLanguage() }), onSuccess: done }),
  };
}

const PATH: Record<TaggableKind, string> = { income: 'income', expense: 'expenses' };

/** Replace one record's tags (organising only; the record itself is not written). */
export function useSetTransactionTags(kind: TaggableKind) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, tagIds }: { id: number; tagIds: number[] }) => api.put<TagRef[]>(`/${PATH[kind]}/${id}/tags`, { tagIds }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: TAGS_KEY });
      for (const key of LIST_KEYS) void qc.invalidateQueries({ queryKey: key });
    },
  });
}

// ---------------------------------------------------------------- badges

export function TagBadge({ tag, className }: { tag: Pick<TagRef, 'name' | 'color'>; className?: string }) {
  return (
    <span data-tag className={cn('inline-flex max-w-[9rem] items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium leading-4 ring-1 ring-inset', styleOf(tag.color).badge, className)}>
      <span className={cn('size-1.5 shrink-0 rounded-full', styleOf(tag.color).dot)} aria-hidden />
      <span className="truncate">{tag.name}</span>
    </span>
  );
}

/** A record's tags: the first `max`, then "+N" (its title and the screen-reader text name the rest). */
export function TagList({ tags, max = 2, className }: { tags: readonly TagRef[]; max?: number; className?: string }) {
  if (!tags.length) return null;
  const shown = tags.slice(0, max);
  const rest = tags.slice(max);
  return (
    <span className={cn('inline-flex min-w-0 flex-wrap items-center gap-1', className)} aria-label={t('الوسوم: {0}', [tags.map((x) => x.name).join('، ')])} role="list">
      {shown.map((tag) => (
        <span key={tag.id} role="listitem" className="min-w-0">
          <TagBadge tag={tag} />
        </span>
      ))}
      {rest.length > 0 && (
        <span role="listitem" dir="ltr" className="rounded-full px-1.5 py-0.5 text-[11px] font-medium text-slate-500 ring-1 ring-inset ring-slate-200 dark:text-slate-400 dark:ring-slate-700" title={rest.map((x) => x.name).join('، ')}>
          +{rest.length}
        </span>
      )}
    </span>
  );
}

// ---------------------------------------------------------------- picker

/**
 * The account's tags as a searchable checklist. `selected` are tag ids;
 * `onCreate` (optional) offers to create a tag named like the search when
 * none matches. At most `limit` can be chosen.
 */
export function TagPicker({
  tags,
  selected,
  onChange,
  onCreate,
  limit = MAX_TAGS_PER_TRANSACTION,
  busy = false,
  label = t('الوسوم'),
}: {
  tags: readonly TransactionTag[] | readonly TagRef[];
  selected: readonly number[];
  onChange: (ids: number[]) => void;
  onCreate?: (name: string) => void;
  limit?: number;
  busy?: boolean;
  label?: string;
}) {
  const [query, setQuery] = useState('');
  const searchId = useId();
  const q = query.trim().toLocaleLowerCase();
  const matches = tags.filter((tag) => !q || tag.name.toLocaleLowerCase().includes(q));
  const exact = tags.some((tag) => tag.name.trim().toLocaleLowerCase() === q);
  const full = selected.length >= limit;
  const toggle = (id: number) => onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <fieldset className="flex flex-col gap-2" aria-busy={busy || undefined}>
      <legend className="sr-only">{label}</legend>
      {(onCreate || tags.length > 6) && (
        <label htmlFor={searchId} className="relative block">
          <span className="sr-only">{t('ابحث في الوسوم')}</span>
          <Search className="pointer-events-none absolute inset-y-0 start-2.5 my-auto size-4 text-slate-400" aria-hidden />
          <input
            id={searchId}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={onCreate ? t('ابحث أو اكتب اسم وسم جديد…') : t('ابحث في الوسوم…')}
            maxLength={30}
            className="h-9 w-full rounded-lg border border-slate-200 bg-white pe-3 ps-8 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-700 dark:bg-slate-900"
          />
        </label>
      )}
      {tags.length === 0 && !onCreate && <p className="text-xs text-slate-500">{t('لا توجد وسوم بعد. أنشئها من الإعدادات ← وسوم العمليات.')}</p>}
      <div className="flex flex-wrap gap-1.5">
        {matches.map((tag) => {
          const on = selected.includes(tag.id);
          return (
            <button
              key={tag.id}
              type="button"
              role="checkbox"
              aria-checked={on}
              disabled={busy || (!on && full)}
              onClick={() => toggle(tag.id)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-not-allowed disabled:opacity-50',
                on ? styleOf(tag.color).badge : 'text-slate-600 ring-slate-200 hover:bg-slate-50 dark:text-slate-300 dark:ring-slate-700 dark:hover:bg-slate-800',
              )}
            >
              {on ? <Check className="size-3.5" aria-hidden /> : <span className={cn('size-2 rounded-full', styleOf(tag.color).dot)} aria-hidden />}
              {tag.name}
            </button>
          );
        })}
        {onCreate && q && !exact && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              onCreate(query.trim());
              setQuery('');
            }}
            className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-brand-700 ring-1 ring-inset ring-dashed ring-brand-300 hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 dark:text-brand-300 dark:ring-brand-500/40 dark:hover:bg-brand-500/10"
          >
            <Plus className="size-3.5" aria-hidden />
            {t('إنشاء وسم «{0}»', [query.trim()])}
          </button>
        )}
      </div>
      {q && matches.length === 0 && !onCreate && <p className="text-xs text-slate-500">{t('لا يوجد وسم بهذا الاسم.')}</p>}
      {full && <p className="text-xs text-slate-500">{t('يمكن وضع {0} أوسمة على الأكثر للعملية', [limit])}</p>}
    </fieldset>
  );
}

// ---------------------------------------------------------------- filter

/**
 * The tags filter of a transaction list: a button showing how many tags are
 * chosen, opening a small panel with the searchable list. Records carrying
 * any of the chosen tags are shown.
 */
export function TagFilter({ value, onChange }: { value: number[]; onChange: (ids: number[]) => void }) {
  const tags = useTransactionTags();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const panelId = useId();
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      setOpen(false);
      box.current?.querySelector<HTMLButtonElement>('button')?.focus();
    }
  };
  const chosen = (tags.data ?? []).filter((x) => value.includes(x.id));
  return (
    <div ref={box} className="relative" onKeyDown={onKeyDown}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          'inline-flex h-9 w-full items-center justify-between gap-2 rounded-lg border bg-white px-3 text-sm dark:bg-slate-900 sm:w-auto',
          value.length ? 'border-brand-400 text-brand-800 dark:border-brand-500/60 dark:text-brand-200' : 'border-slate-200 text-slate-700 dark:border-slate-700 dark:text-slate-200',
        )}
      >
        <span className="inline-flex items-center gap-1.5">
          <TagIcon className="size-4 text-slate-400" aria-hidden />
          {value.length ? t('الوسوم ({0})', [value.length]) : t('كل الوسوم')}
        </span>
      </button>
      {open && (
        <div id={panelId} role="dialog" aria-label={t('تصفية بالوسوم')} className="absolute end-0 z-30 mt-1 w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-slate-200 bg-white p-3 shadow-raised dark:border-slate-700 dark:bg-slate-900">
          {tags.isPending ? (
            <p className="py-2 text-xs text-slate-500">{t('جارٍ التحميل…')}</p>
          ) : tags.isError ? (
            <div className="flex items-center justify-between gap-2 text-xs text-rose-600 dark:text-rose-400">
              {t('تعذر تحميل الوسوم')}
              <Button size="sm" variant="ghost" onClick={() => void tags.refetch()}>
                {t('إعادة المحاولة')}
              </Button>
            </div>
          ) : (
            <TagPicker tags={tags.data} selected={value} onChange={onChange} limit={tags.data.length || 1} label={t('تصفية بالوسوم')} />
          )}
          <p className="mt-2 text-[11px] text-slate-400">{t('تظهر العمليات التي تحمل أيّاً من الوسوم المختارة.')}</p>
          {value.length > 0 && (
            <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-100 pt-2 dark:border-slate-800">
              <span className="flex min-w-0 flex-wrap gap-1">
                {chosen.map((x) => (
                  <TagBadge key={x.id} tag={x} />
                ))}
              </span>
              <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={() => onChange([])}>
                {t('مسح')}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
