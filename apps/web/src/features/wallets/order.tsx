/**
 * Wallet cards and their order on the wallets page.
 * - WalletCard: one compact card (type icon tinted with the wallet's colour,
 *   name, type, balance, opening balance when it isn't zero, and on the
 *   wallets page its 30-day mini trend).
 * - The order: the account's custom order (saved on the server, so it follows
 *   the user to every device and every wallet list) and how this page sorts
 *   (custom / name / balance). Choosing a sort never changes the custom order.
 * - Reorder mode: drag a card by its handle (mouse or touch) and drop it
 *   before or after any other card, or move it with the arrow buttons (or
 *   the arrow keys on the handle), then save.
 */
import { useInstruments } from '../instruments/hooks';
import { WalletInstrumentLine } from '../instruments/ui';
import { MoneyText } from '../../components/ui/Card';
import { MoneyCurrency } from '../../lib/currency';
import { CurrencyTag } from '../currency/ui';
import { type WalletListItem, type WalletOrder, type WalletTrend, type WalletSortMode, Money, WALLET_SORT_MODES, WALLET_TYPE_LABELS, dropWallet, isCardWallet, moveWallet, t } from '@pfm/shared';
import { CardOwed } from './cards';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote, ChevronDown, ChevronUp, CreditCard, GripVertical, Landmark, type LucideIcon, Smartphone, Wallet as WalletIcon } from 'lucide-react';
import { type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { StatusBadge } from '../settings/components';
import { MiniTrend } from './MiniTrend';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';

export const WALLET_ORDER_KEY = ['wallets', 'order'] as const;

export const useWalletOrder = () => useQuery({ queryKey: WALLET_ORDER_KEY, queryFn: () => api.get<WalletOrder>('/wallets/order') });

/** Saving refreshes every wallet list (pickers, settings, dashboard) — they all follow the custom order. */
export function useSaveWalletOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { mode: WalletSortMode; ids?: number[] }) => api.put<WalletOrder>('/wallets/order', body),
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: WALLET_ORDER_KEY });
      const previous = qc.getQueryData<WalletOrder>(WALLET_ORDER_KEY);
      if (previous) qc.setQueryData<WalletOrder>(WALLET_ORDER_KEY, { mode: body.mode, ids: body.ids ?? previous.ids });
      return { previous };
    },
    onError: (_e, _b, context) => {
      if (context?.previous) qc.setQueryData(WALLET_ORDER_KEY, context.previous);
    },
    onSuccess: (order) => {
      qc.setQueryData(WALLET_ORDER_KEY, order);
      void qc.invalidateQueries({ queryKey: ['wallets'], exact: true });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
}

/** The wallets in the saved custom order; any it doesn't name keep their place after it, in the order given. */
export function inSavedOrder<T extends { id: number }>(list: T[], ids: readonly number[] | undefined): T[] {
  if (!ids?.length) return list;
  const at = new Map(ids.map((id, i) => [id, i]));
  return list
    .map((w, i) => ({ w, key: at.get(w.id) ?? ids.length + i }))
    .sort((a, b) => a.key - b.key)
    .map((x) => x.w);
}

export const SORT_LABELS: Record<WalletSortMode, string> = {
  custom: t('الترتيب المخصص'),
  name: t('الاسم من أ إلى ي'),
  balance_desc: t('الرصيد من الأعلى للأقل'),
  balance_asc: t('الرصيد من الأقل للأعلى'),
};
export { WALLET_SORT_MODES };

export const TYPE_ICON: Record<WalletListItem['type'], LucideIcon> = { cash: Banknote, bank: Landmark, e_wallet: Smartphone, card: CreditCard, other: WalletIcon };

function CardBody({ w, footer }: { w: WalletListItem; footer?: ReactNode }) {
  const Icon = TYPE_ICON[w.type] ?? WalletIcon;
  const opening = !Money.of(w.openingBalance).isZero();
  // Every amount of the wallet is in its currency.
  return (
    <MoneyCurrency currency={w.currency}>
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl ring-1 ring-inset ring-black/5 dark:ring-white/10" style={{ backgroundColor: `${w.color}26`, color: w.color }} aria-hidden>
          <Icon className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold leading-6 text-slate-900 dark:text-slate-50" title={w.name}>
            {w.name}
          </p>
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <span className="truncate">{WALLET_TYPE_LABELS[w.type]}</span>
            <CurrencyTag currency={w.currency} />
            {w.status !== 'active' && <StatusBadge domain="master" value={w.status} />}
          </p>
        </div>
      </div>
      <div className="mt-3 min-w-0">
        {isCardWallet(w) ? (
          <CardOwed balance={w.balance.balance} />
        ) : (
          <MoneyText value={w.balance.balance} colored className="block truncate text-2xl font-bold leading-8 tracking-tight text-slate-900 tabular-nums dark:text-white" />
        )}
        <p className="mt-0.5 h-4 truncate text-xs text-slate-400">
          {opening && (
            <>
              {t('افتتاحي')}{' '}<MoneyText value={w.openingBalance} />
            </>
          )}
        </p>
      </div>
      {footer}
    </MoneyCurrency>
  );
}

const CARD =
  'relative min-w-0 overflow-hidden rounded-2xl border bg-white p-4 text-start shadow-card transition-[border-color,box-shadow,transform] duration-150 dark:bg-slate-900';

/** A wallet card you can select (shows its details below). */
/** `trend`: the wallet's mini trend (the wallets page passes it; loading while the trends load). */
export function WalletCard({ w, active, onSelect, trend }: { w: WalletListItem; active: boolean; onSelect: () => void; trend?: { data: WalletTrend | undefined; loading: boolean } }) {
  // Its payment methods (one shared list, fetched once for the page).
  const instruments = useInstruments();
  return (
    <button
      type="button"
      onClick={onSelect}
      data-wallet-id={w.id}
      aria-pressed={active}
      className={cn(
        CARD,
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50',
        active ? 'border-brand-500 ring-2 ring-brand-500/20 dark:border-brand-400' : 'border-slate-200/80 hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-raised dark:border-slate-800 dark:hover:border-slate-700',
        w.status === 'archived' && 'opacity-60',
      )}
    >
      <span className="absolute inset-x-0 top-0 h-0.5" style={{ backgroundColor: w.color }} aria-hidden />
      <CardBody w={w} footer={trend && <MiniTrend trend={trend.data} loading={trend.loading} />} />
      <WalletInstrumentLine walletId={w.id} instruments={instruments.data} className="mt-2" />
    </button>
  );
}

/** The grid every view of the cards uses: equal columns that fill each row, whatever the names or amounts. */
export const WALLET_GRID = 'grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,15.5rem),1fr))]';

type DropSide = 'before' | 'after';

/** Where a dragged card would land: in a grid of several columns, the side of the card under the pointer (start = before, in either direction); in one column, its top or bottom half. */
function dropSideAt(grid: HTMLElement, card: HTMLElement, x: number, y: number): DropSide {
  const r = card.getBoundingClientRect();
  const style = getComputedStyle(grid);
  const columns = style.gridTemplateColumns.split(' ').filter(Boolean).length;
  if (columns <= 1) return y < r.top + r.height / 2 ? 'before' : 'after';
  const startHalf = style.direction === 'rtl' ? x > r.left + r.width / 2 : x < r.left + r.width / 2;
  return startHalf ? 'before' : 'after';
}

interface Drag {
  id: number;
  /** Pointer position and where on the card it was grabbed, for the floating copy. */
  x: number;
  y: number;
  dx: number;
  dy: number;
  width: number;
}

/**
 * Reorder mode: the cards in the draft order, each with a drag handle and
 * move buttons. Dragging (mouse, touch or pen, from the handle) shows a
 * floating copy of the card and a bar on the side of the card it will land
 * next to; Escape cancels. `onChange` receives the new order of ids.
 */
export function ReorderGrid({ wallets, onChange }: { wallets: WalletListItem[]; onChange: (ids: number[]) => void }) {
  const ids = wallets.map((w) => w.id);
  const grid = useRef<HTMLOListElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [drop, setDrop] = useState<{ target: number; side: DropSide } | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const placed = (id: number, next: number[], focus: boolean) => {
    onChange(next);
    const w = wallets.find((x) => x.id === id)!;
    setAnnouncement(t('{0}: الموضع {1} من {2}', [w.name, next.indexOf(id) + 1, next.length]));
    if (focus) requestAnimationFrame(() => document.getElementById(`wallet-handle-${id}`)?.focus());
  };
  const move = (id: number, to: number, focus = false) => {
    if (to < 0 || to >= ids.length) return;
    placed(id, moveWallet(ids, id, to), focus);
  };
  const endDrag = () => {
    setDrag(null);
    setDrop(null);
  };
  const onHandleKey = (e: KeyboardEvent, id: number) => {
    if (e.key === 'Escape' && drag) {
      e.preventDefault();
      endDrag();
      return;
    }
    const i = ids.indexOf(id);
    // In RTL the grid flows right-to-left: ArrowRight moves earlier, ArrowLeft later.
    const rtl = document.documentElement.dir === 'rtl';
    const delta = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: rtl ? 1 : -1, ArrowRight: rtl ? -1 : 1 }[e.key];
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? ids.length - 1 : delta !== undefined ? i + delta : null;
    if (to === null) return;
    e.preventDefault();
    move(id, to, true);
  };
  const onPointerDown = (e: PointerEvent<HTMLButtonElement>, id: number) => {
    if (e.button !== 0 || !grid.current) return;
    e.preventDefault();
    e.currentTarget.focus();
    e.currentTarget.setPointerCapture(e.pointerId);
    const card = e.currentTarget.closest('li')!.getBoundingClientRect();
    pointer.current = { x: e.clientX, y: e.clientY };
    setDrag({ id, x: e.clientX, y: e.clientY, dx: e.clientX - card.left, dy: e.clientY - card.top, width: card.width });
  };
  /** The drop position under the pointer. Over the gap between cards, keep the last one; over the dragged card itself, there is nowhere to drop. */
  const aim = (id: number, x: number, y: number) => {
    const card = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-wallet-id]');
    if (!grid.current || !card || !grid.current.contains(card)) return;
    const target = Number(card.dataset.walletId);
    if (target === id) setDrop(null);
    else setDrop({ target, side: dropSideAt(grid.current, card, x, y) });
  };
  // The page can scroll under a pointer that stays still (scrolling near the edge, a mouse wheel): aim again.
  const aimRef = useRef(aim);
  aimRef.current = aim;
  const pointer = useRef({ x: 0, y: 0 });
  const dragId = drag?.id;
  useEffect(() => {
    if (dragId === undefined) return;
    const onScroll = () => aimRef.current(dragId, pointer.current.x, pointer.current.y);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [dragId]);
  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (!drag) return;
    pointer.current = { x: e.clientX, y: e.clientY };
    setDrag({ ...drag, x: e.clientX, y: e.clientY });
    // Near the top or bottom of the screen, scroll so every card can be reached (a phone shows one or two at a time).
    const edge = 56;
    if (e.clientY < edge) window.scrollBy(0, -12);
    else if (e.clientY > window.innerHeight - edge) window.scrollBy(0, 12);
    aim(drag.id, e.clientX, e.clientY);
  };
  const onPointerUp = () => {
    if (drag && drop) {
      const next = dropWallet(ids, drag.id, drop.target, drop.side);
      if (next.some((id, i) => id !== ids[i])) placed(drag.id, next, true);
    }
    endDrag();
  };
  const dragged = drag ? wallets.find((w) => w.id === drag.id) : undefined;
  const columns = grid.current ? getComputedStyle(grid.current).gridTemplateColumns.split(' ').filter(Boolean).length : 2;
  return (
    <>
      <ol ref={grid} data-reorder className={cn(WALLET_GRID, drag && 'cursor-grabbing select-none')} aria-label={t('ترتيب المحافظ')}>
        {wallets.map((w, i) => {
          const side = drop?.target === w.id ? drop.side : undefined;
          return (
            <li
              key={w.id}
              data-wallet-id={w.id}
              data-drop={side}
              className={cn(
                CARD,
                'border-dashed border-slate-300 dark:border-slate-700',
                drag?.id === w.id && 'opacity-40',
                side && 'border-brand-500 dark:border-brand-400',
              )}
            >
              <span className="absolute inset-x-0 top-0 h-0.5" style={{ backgroundColor: w.color }} aria-hidden />
              {side && (
                // The drop position: a bar on the side the card will land (start/end follow the page direction).
                <span
                  aria-hidden
                  className={cn(
                    'pointer-events-none absolute z-10 rounded-full bg-brand-500 ring-4 ring-brand-500/25 dark:bg-brand-400',
                    columns > 1 ? 'inset-y-2 w-1' : 'inset-x-2 h-1',
                    columns > 1 ? (side === 'before' ? 'start-1' : 'end-1') : side === 'before' ? 'top-1.5' : 'bottom-1',
                  )}
                />
              )}
              <CardBody
                w={w}
                footer={
                  <span className="-mx-1 -mb-1 mt-2 flex items-center justify-between gap-1 border-t border-slate-100 pt-2 dark:border-slate-800">
                    <button
                      type="button"
                      id={`wallet-handle-${w.id}`}
                      className="grid size-8 cursor-grab touch-none place-items-center rounded-lg text-slate-500 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50 active:cursor-grabbing dark:hover:bg-slate-800"
                      onKeyDown={(e) => onHandleKey(e, w.id)}
                      onPointerDown={(e) => onPointerDown(e, w.id)}
                      onPointerMove={onPointerMove}
                      onPointerUp={onPointerUp}
                      onPointerCancel={endDrag}
                      aria-label={t('اسحب {0} أو استخدم الأسهم لتغيير موضعه (الموضع {1} من {2})', [w.name, i + 1, wallets.length])}
                    >
                      <GripVertical className="size-4" aria-hidden />
                    </button>
                    <span className="flex items-center gap-0.5">
                      <button
                        type="button"
                        className="grid size-8 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                        onClick={() => move(w.id, i - 1)}
                        disabled={i === 0}
                        aria-label={t('نقل {0} للأمام', [w.name])}
                      >
                        <ChevronUp className="size-4" aria-hidden />
                      </button>
                      <button
                        type="button"
                        className="grid size-8 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                        onClick={() => move(w.id, i + 1)}
                        disabled={i === wallets.length - 1}
                        aria-label={t('نقل {0} للخلف', [w.name])}
                      >
                        <ChevronDown className="size-4" aria-hidden />
                      </button>
                    </span>
                  </span>
                }
              />
            </li>
          );
        })}
      </ol>
      {drag &&
        dragged &&
        // The card under the pointer while it is dragged; in <body>, so an animated ancestor can't offset its fixed position.
        createPortal(
          <div
            aria-hidden
            data-drag-preview
            className={cn(CARD, 'pointer-events-none fixed! z-50 rotate-1 border-brand-500 opacity-95 shadow-raised dark:border-brand-400')}
            style={{ left: drag.x - drag.dx, top: drag.y - drag.dy, width: drag.width }}
          >
            <span className="absolute inset-x-0 top-0 h-0.5" style={{ backgroundColor: dragged.color }} />
            <CardBody
              w={dragged}
              footer={
                // The same row of controls, for show: the copy is the card's exact size, the handle under the pointer.
                <span className="-mx-1 -mb-1 mt-2 flex items-center justify-between gap-1 border-t border-slate-100 pt-2 text-slate-400 dark:border-slate-800">
                  <span className="grid size-8 place-items-center text-slate-500">
                    <GripVertical className="size-4" />
                  </span>
                  <span className="flex items-center gap-0.5">
                    <span className="grid size-8 place-items-center">
                      <ChevronUp className="size-4" />
                    </span>
                    <span className="grid size-8 place-items-center">
                      <ChevronDown className="size-4" />
                    </span>
                  </span>
                </span>
              }
            />
          </div>,
          document.body,
        )}
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </>
  );
}
