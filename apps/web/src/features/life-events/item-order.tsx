/**
 * Reordering an event's items, the way wallets are reordered: drag a row by its
 * handle (mouse, touch or pen) and drop it above or below another row, or move
 * it with the arrow keys on the handle; Escape cancels a drag. A bar shows
 * where it will land. `onReorder` receives the new order of ids (saved by the
 * caller); a drop that changes nothing calls nothing.
 */
import { dropWallet, moveWallet, t } from '@pfm/shared';
import { GripVertical } from 'lucide-react';
import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from 'react';
import { cn } from '../../lib/cn';

type Side = 'before' | 'after';

/** The nearest ancestor that scrolls (the details window on a phone or desktop), else the page. */
function scroller(el: HTMLElement | null): HTMLElement | Window {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if ((y === 'auto' || y === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return window;
}

export function useItemReorder(ids: number[], name: (id: number) => string, onReorder: (ids: number[]) => void) {
  const list = useRef<HTMLUListElement>(null);
  const [dragId, setDragId] = useState<number | null>(null);
  const [drop, setDrop] = useState<{ target: number; side: Side } | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const pointer = useRef({ x: 0, y: 0 });
  const area = useRef<HTMLElement | Window>(window);

  const placed = (id: number, next: number[], focus: boolean) => {
    if (next.every((x, i) => x === ids[i])) return;
    onReorder(next);
    setAnnouncement(t('{0}: الموضع {1} من {2}', [name(id), next.indexOf(id) + 1, next.length]));
    if (focus) requestAnimationFrame(() => document.getElementById(`life-item-handle-${id}`)?.focus());
  };
  const end = () => {
    setDragId(null);
    setDrop(null);
  };
  /** The row under the pointer and its half; over the dragged row itself (or a gap) there is nowhere new to drop. */
  const aim = (id: number, x: number, y: number) => {
    const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-item-id]');
    if (!list.current || !row || !list.current.contains(row)) return;
    const target = Number(row.dataset.itemId);
    if (target === id) return setDrop(null);
    const r = row.getBoundingClientRect();
    setDrop({ target, side: y < r.top + r.height / 2 ? 'before' : 'after' });
  };
  const aimRef = useRef(aim);
  aimRef.current = aim;
  // The list can scroll under a pointer that stays still: aim again.
  useEffect(() => {
    if (dragId === null) return;
    const target = area.current;
    const onScroll = () => aimRef.current(dragId, pointer.current.x, pointer.current.y);
    target.addEventListener('scroll', onScroll, { passive: true });
    return () => target.removeEventListener('scroll', onScroll);
  }, [dragId]);

  const handle = (id: number, index: number) => ({
    id: `life-item-handle-${id}`,
    type: 'button' as const,
    'aria-label': t('اسحب {0} أو استخدم الأسهم لتغيير موضعه (الموضع {1} من {2})', [name(id), index + 1, ids.length]),
    title: t('اسحب لتغيير الترتيب'),
    className:
      'grid size-8 shrink-0 cursor-grab touch-none place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50 active:cursor-grabbing dark:hover:bg-slate-800 dark:hover:text-slate-300',
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.focus();
      e.currentTarget.setPointerCapture(e.pointerId);
      area.current = scroller(list.current);
      pointer.current = { x: e.clientX, y: e.clientY };
      setDragId(id);
    },
    onPointerMove: (e: PointerEvent<HTMLButtonElement>) => {
      if (dragId !== id) return;
      pointer.current = { x: e.clientX, y: e.clientY };
      // Near the edge of the visible area, scroll so every row can be reached.
      const a = area.current;
      const [top, bottom] = a instanceof Window ? [0, window.innerHeight] : [a.getBoundingClientRect().top, a.getBoundingClientRect().bottom];
      if (e.clientY < top + 48) a.scrollBy(0, -12);
      else if (e.clientY > bottom - 48) a.scrollBy(0, 12);
      aim(id, e.clientX, e.clientY);
    },
    onPointerUp: () => {
      if (dragId === id && drop) placed(id, dropWallet(ids, id, drop.target, drop.side), true);
      end();
    },
    onPointerCancel: end,
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === 'Escape' && dragId !== null) {
        e.preventDefault();
        return end();
      }
      const to = e.key === 'ArrowUp' ? index - 1 : e.key === 'ArrowDown' ? index + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? ids.length - 1 : null;
      if (to === null || to < 0 || to >= ids.length) return;
      e.preventDefault();
      placed(id, moveWallet(ids, id, to), true);
    },
  });

  return { list, dragId, dropSide: (id: number) => (drop?.target === id ? drop.side : undefined), handle, announcement };
}

/** The handle's icon (⠿). */
export const Grip = () => <GripVertical className="size-4" aria-hidden />;

/** Where the dragged row will land: a bar above or below this row. */
export function DropBar({ side }: { side: Side | undefined }) {
  if (!side) return null;
  return (
    <span
      aria-hidden
      data-drop={side}
      className={cn('pointer-events-none absolute inset-x-2 z-10 h-1 rounded-full bg-brand-500 ring-4 ring-brand-500/25 dark:bg-brand-400', side === 'before' ? '-top-0.5' : '-bottom-0.5')}
    />
  );
}
