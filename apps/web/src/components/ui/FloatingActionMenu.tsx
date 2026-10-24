import { Plus } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { cn } from '../../lib/cn';
import { t } from '@pfm/shared';

export interface FloatingAction {
  key: string;
  label: string;
  /** One short line under the label. */
  hint?: string;
  icon: ReactNode;
  /** Icon tile colours (background + foreground), from the theme palette. */
  tone: string;
  onSelect: () => void;
}

/** Menu keyboard navigation: the item index a key moves focus to (wrapping), or null when the key doesn't move it. */
export function menuKeyTarget(key: string, index: number, count: number): number | null {
  const last = count - 1;
  if (key === 'ArrowDown') return index === last ? 0 : index + 1;
  if (key === 'ArrowUp') return index === 0 ? last : index - 1;
  if (key === 'Home') return 0;
  if (key === 'End') return last;
  return null;
}

/**
 * A floating "+" button fixed near the bottom-left corner that opens a compact
 * menu of actions above it. Presentation only: what an action does is up to
 * the caller. Keyboard: Enter/Space/↑/↓ open it, ↑/↓/Home/End move, Escape or
 * Tab closes (Escape returns focus to the button); a click outside closes it.
 */
export function FloatingActionMenu({ label, actions, hidden }: { label: string; actions: FloatingAction[]; hidden?: boolean }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const itemsRef = useRef<(HTMLButtonElement | null)[]>([]);
  const menuId = useId();

  // Hidden (e.g. a dialog opened) closes the menu too.
  useEffect(() => {
    if (hidden) setOpen(false);
  }, [hidden]);

  useEffect(() => {
    if (!open) return;
    itemsRef.current[0]?.focus({ preventScroll: true });
    const onPointer = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const move = (e: KeyboardEvent, index: number) => {
    const to = menuKeyTarget(e.key, index, actions.length);
    if (to !== null) {
      e.preventDefault();
      itemsRef.current[to]?.focus();
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  if (hidden) return null;

  return (
    <div
      ref={rootRef}
      className="fixed bottom-[max(1.25rem,calc(env(safe-area-inset-bottom)+0.75rem))] end-4 z-40 sm:end-6 lg:bottom-7 lg:end-8 print:hidden"
    >
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={label}
          className="absolute bottom-[calc(100%+0.75rem)] end-0 w-[min(17rem,calc(100vw-2rem))] origin-bottom-left rtl:origin-bottom-left ltr:origin-bottom-right animate-pop-in overflow-hidden rounded-2xl border border-slate-200/80 bg-white/95 p-1.5 shadow-pop backdrop-blur-md dark:border-slate-700/70 dark:bg-slate-900/95"
        >
          <p className="px-3 pb-1.5 pt-2 text-[11px] font-semibold tracking-wide text-slate-400 dark:text-slate-500">{label}</p>
          {actions.map((a, i) => (
            <button
              key={a.key}
              ref={(el) => {
                itemsRef.current[i] = el;
              }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              onKeyDown={(e) => move(e, i)}
              onClick={() => {
                setOpen(false);
                a.onSelect();
              }}
              style={{ animationDelay: `${i * 25}ms` }}
              className="group flex min-h-12 w-full animate-fade-up items-center gap-3 rounded-xl px-2.5 py-2 text-start outline-none transition-colors [animation-fill-mode:backwards] hover:bg-slate-100 focus-visible:bg-slate-100 focus-visible:ring-2 focus-visible:ring-brand-500/50 dark:hover:bg-slate-800 dark:focus-visible:bg-slate-800"
            >
              <span className={cn('grid size-9 shrink-0 place-items-center rounded-xl ring-1 ring-inset ring-black/5 transition-transform group-hover:scale-105 dark:ring-white/10', a.tone)}>{a.icon}</span>
              <span className="min-w-0">
                <span className="block text-[13.5px] font-semibold leading-5 text-slate-800 dark:text-slate-100">{a.label}</span>
                {a.hint && <span className="block truncate text-[11px] leading-4 text-slate-500 dark:text-slate-400">{a.hint}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
      <button
        ref={buttonRef}
        type="button"
        aria-label={open ? t('إغلاق {0}', [label]) : label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={cn(
          'relative grid size-14 place-items-center rounded-full bg-gradient-to-br from-brand-500 to-brand-700 text-white shadow-raised ring-1 ring-inset ring-white/20 transition-[transform,box-shadow,filter] duration-200 ease-[var(--ease-out-soft)]',
          'hover:-translate-y-0.5 hover:shadow-pop hover:brightness-110 active:translate-y-0 active:scale-95',
          'outline-none focus-visible:ring-4 focus-visible:ring-brand-400/45 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-50 dark:focus-visible:ring-offset-slate-950',
          open && 'brightness-105',
        )}
      >
        <Plus className={cn('size-6 transition-transform duration-200 ease-[var(--ease-out-soft)]', open && 'rotate-45')} strokeWidth={2.4} aria-hidden />
      </button>
    </div>
  );
}
