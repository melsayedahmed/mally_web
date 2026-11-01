/**
 * Global search: one box for the account's records (the server searches only
 * the signed-in account's rows, matching Arabic loosely). Results come
 * grouped by kind, newest first, each opening where it lives in the app.
 * Opened from the header, the menu, or Ctrl/⌘ + K anywhere in the app.
 */
import { SEARCH_MIN_LENGTH, SEARCH_TYPES, SEARCH_TYPE_LABELS, type SearchResponse, type SearchResult, type SearchType, t } from '@pfm/shared';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeftRight,
  Briefcase,
  CalendarClock,
  Coins,
  CreditCard,
  Gem,
  HandCoins,
  Landmark,
  LineChart,
  type LucideIcon,
  Package,
  Repeat,
  Search,
  TrendingDown,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { MoneyText } from '../../components/ui/Card';
import { segment, segmented, useDebounced } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { EmptyState, ErrorState, Spinner } from '../../components/ui/States';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatDate } from '../../lib/format';

const ICONS: Record<SearchType, LucideIcon> = {
  income: TrendingUp,
  expense: TrendingDown,
  transfer: ArrowLeftRight,
  wallet: Wallet,
  certificate: Landmark,
  installment: CalendarClock,
  association: Users,
  loan: HandCoins,
  debt: Coins,
  gold: Gem,
  card: CreditCard,
  recurring: Repeat,
  asset: Package,
  portfolio: LineChart,
  freelance: Briefcase,
};

/** The kinds offered as quick filters (the rest stay reachable through "All"). */
const QUICK: SearchType[] = ['income', 'expense', 'transfer', 'wallet', 'certificate', 'installment', 'association', 'loan', 'debt'];

export function useGlobalSearch(q: string, types: SearchType[]) {
  const query = q.trim();
  return useQuery({
    queryKey: ['search', query, types],
    queryFn: () => api.get<SearchResponse>('/search', { q: query, types: types.length ? types.join(',') : undefined }),
    enabled: query.length >= SEARCH_MIN_LENGTH,
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });
}

export function SearchDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [type, setType] = useState<SearchType | ''>('');
  const [active, setActive] = useState(0);
  const query = useDebounced(text, 250);
  const search = useGlobalSearch(query, type ? [type] : []);
  const results = useMemo(() => (query.trim().length >= SEARCH_MIN_LENGTH ? (search.data?.results ?? []) : []), [query, search.data]);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => setActive(0), [results]);
  useEffect(() => {
    if (open) requestAnimationFrame(() => input.current?.focus());
  }, [open]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const go = (r: SearchResult) => {
    onClose();
    navigate(r.url);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!results.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => (i + 1) % results.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (i - 1 + results.length) % results.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      go(results[active]!);
    }
  };

  const short = text.trim().length < SEARCH_MIN_LENGTH;
  let index = -1;
  const groups = SEARCH_TYPES.map((k) => ({ type: k, items: results.filter((r) => r.type === k) })).filter((g) => g.items.length);

  return (
    <Modal open={open} onClose={onClose} title={t('البحث في حسابك')} size="lg">
      <div className="flex flex-col gap-3" onKeyDown={onKey}>
        <label className="relative block">
          <span className="sr-only">{t('ابحث')}</span>
          <Search className="pointer-events-none absolute start-3 top-1/2 size-5 -translate-y-1/2 text-slate-400" aria-hidden />
          <input
            ref={input}
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('ابحث عن عملية أو محفظة أو شهادة أو جمعية أو مبلغ…')}
            aria-controls="global-search-results"
            aria-activedescendant={results.length ? `global-search-${active}` : undefined}
            className="h-12 w-full rounded-xl border border-slate-200 bg-white ps-11 pe-3 text-base text-slate-900 shadow-xs placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-4 focus:ring-brand-500/15 dark:border-slate-700 dark:bg-slate-950/60 dark:text-white"
          />
        </label>
        <div className="-mx-1 overflow-x-auto px-1">
          <div className={cn(segmented, 'w-max')} role="radiogroup" aria-label={t('نوع السجل')}>
            <button type="button" role="radio" aria-checked={type === ''} className={segment(type === '')} onClick={() => setType('')}>
              {t('الكل')}
            </button>
            {QUICK.map((k) => (
              <button key={k} type="button" role="radio" aria-checked={type === k} className={segment(type === k)} onClick={() => setType(k)}>
                {SEARCH_TYPE_LABELS[k]()}
              </button>
            ))}
          </div>
        </div>

        <div id="global-search-results" ref={list} role="listbox" aria-label={t('نتائج البحث')} className="max-h-[min(28rem,60dvh)] overflow-y-auto">
          {short ? (
            <EmptyState compact icon={<Search />} title={t('ابحث في كل سجلاتك')} description={t('بالاسم أو الوصف أو الملاحظات أو المبلغ — بالعربية أو الإنجليزية. استخدم الأسهم وEnter للتنقل.')} />
          ) : search.isError ? (
            <ErrorState message={t('تعذر البحث الآن')} onRetry={() => search.refetch()} />
          ) : search.isPending ? (
            <div className="grid place-items-center py-10">
              <Spinner />
            </div>
          ) : results.length === 0 ? (
            <EmptyState compact icon={<Search />} title={t('لا توجد نتائج')} description={t('لا شيء يطابق «{0}». جرّب كلمة أخرى أو اختر «الكل».', [query.trim()])} />
          ) : (
            groups.map((g) => (
              <section key={g.type} aria-label={SEARCH_TYPE_LABELS[g.type]()} className="pb-2">
                <h3 className="px-2 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wide text-slate-400">{SEARCH_TYPE_LABELS[g.type]()}</h3>
                {g.items.map((r) => {
                  index++;
                  const i = index;
                  const Icon = ICONS[r.type];
                  return (
                    <button
                      key={`${r.type}:${r.id}`}
                      id={`global-search-${i}`}
                      data-index={i}
                      type="button"
                      role="option"
                      aria-selected={i === active}
                      onMouseEnter={() => setActive(i)}
                      onClick={() => go(r)}
                      className={cn(
                        'flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-start transition-colors',
                        i === active ? 'bg-brand-50 dark:bg-brand-500/10' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50',
                      )}
                    >
                      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-300">
                        <Icon className="size-4" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{r.title || SEARCH_TYPE_LABELS[r.type]()}</span>
                        <span className="block truncate text-xs text-slate-500">
                          {[r.subtitle, r.date ? formatDate(r.date) : null].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      {r.amount !== null && <MoneyText value={r.amount} currency={r.currency} className="shrink-0 text-sm font-semibold" />}
                    </button>
                  );
                })}
              </section>
            ))
          )}
        </div>
      </div>
    </Modal>
  );
}
