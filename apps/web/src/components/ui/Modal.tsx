import { X } from 'lucide-react';
import { type MouseEvent, type ReactNode, createContext, useContext, useEffect, useId, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../../lib/cn';
import { t } from '@pfm/shared';
import { FIRST_INPUT_EVENTS, confirmDiscard, createChangeTracker, readFields, registerGuard, serializeFields } from '../../lib/unsaved-changes';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  /** `dialog` = centred modal (bottom sheet on phones), `drawer` = side panel from the inline-end side. */
  variant?: 'dialog' | 'drawer';
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** Prevent closing while a mutation is in flight. */
  busy?: boolean;
  /**
   * Ask before closing when the dialog's form has unsaved changes (default
   * true; only fields inside a <form> count, so dialogs without a form never
   * ask). The X, Escape, the backdrop and footer buttons marked `data-cancel`
   * ask; closing it from code (after a successful save) never does.
   */
  guard?: boolean;
}

/** Inside a guarded dialog: `markSaved()` after a save that keeps the dialog open makes its form clean again. */
const ModalGuardContext = createContext<{ markSaved: () => void }>({ markSaved: () => undefined });
export const useModalGuard = () => useContext(ModalGuardContext);

const widths = { sm: 'sm:max-w-sm', md: 'sm:max-w-lg', lg: 'sm:max-w-2xl', xl: 'sm:max-w-4xl' };

export function Modal({ open, onClose, title, description, children, footer, variant = 'dialog', size = 'md', busy, guard = true }: ModalProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const tracker = useMemo(() => createChangeTracker(() => (panelRef.current ? serializeFields(readFields(panelRef.current, true)) : null)), []);
  const guardContext = useMemo(() => ({ markSaved: tracker.reset }), [tracker]);
  // Latest callbacks in refs so the effect below runs only when `open` changes
  // (re-running it would steal focus from the field being typed in).
  const onCloseRef = useRef(onClose);
  const busyRef = useRef(busy);
  useEffect(() => {
    onCloseRef.current = onClose;
    busyRef.current = busy;
  });

  /** A close the user asked for: asks first when the form has unsaved changes. */
  const requestCloseRef = useRef(() => {
    if (busyRef.current) return;
    if (!tracker.isDirty()) return onCloseRef.current();
    void confirmDiscard().then((discard) => {
      if (!discard) return;
      tracker.reset();
      onCloseRef.current();
    });
  });
  const requestClose = () => requestCloseRef.current();

  // Unsaved changes: snapshot the form on the user's first input, register while open.
  useEffect(() => {
    const panel = panelRef.current;
    if (!open || !guard || !panel) return;
    const arm = () => tracker.arm();
    for (const ev of FIRST_INPUT_EVENTS) panel.addEventListener(ev, arm, true);
    const off = registerGuard({ isDirty: tracker.isDirty, container: () => panelRef.current, discard: () => (tracker.reset(), onCloseRef.current()) });
    return () => {
      for (const ev of FIRST_INPUT_EVENTS) panel.removeEventListener(ev, arm, true);
      off();
      tracker.reset();
    };
  }, [open, guard, tracker]);

  /** Footer "Cancel" buttons (marked data-cancel) close through the same question. */
  const onFooterClick = (e: MouseEvent) => {
    if (!(e.target as Element).closest('[data-cancel]') || !tracker.isDirty()) return;
    e.preventDefault();
    e.stopPropagation();
    requestClose();
  };

  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      // With stacked dialogs only the top-most one reacts to the keyboard.
      const dialogs = document.querySelectorAll('[role="dialog"]');
      if (dialogs[dialogs.length - 1] !== panelRef.current) return;
      if (e.key === 'Escape' && !busyRef.current) requestCloseRef.current();
      if (e.key === 'Tab' && panelRef.current) {
        const focusables = panelRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (!first || !last) return;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTarget = panelRef.current?.querySelector<HTMLElement>('input, select, textarea, button[data-autofocus]');
    (focusTarget ?? panelRef.current)?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      previouslyFocused?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  const isDrawer = variant === 'drawer';
  return createPortal(
    <div className={cn('fixed inset-0 z-50 flex', isDrawer ? 'items-end justify-end sm:items-stretch' : 'items-end justify-center sm:items-center sm:p-4')}>
      <div className="absolute inset-0 animate-fade-in bg-slate-950/55 backdrop-blur-[3px]" onClick={requestClose} aria-hidden />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cn(
          'relative flex w-full flex-col bg-white shadow-pop outline-none dark:bg-slate-900 dark:ring-1 dark:ring-slate-800',
          // Phones: every dialog is a bottom sheet that fits the viewport (safe-area aware).
          'max-h-[92dvh] animate-sheet-in rounded-t-2xl pb-[env(safe-area-inset-bottom)]',
          isDrawer
            ? cn('sm:h-full sm:max-h-none sm:animate-slide-in sm:rounded-none sm:pb-0', size === 'lg' || size === 'xl' ? 'sm:max-w-2xl' : 'sm:max-w-md')
            : cn('sm:max-h-[88dvh] sm:animate-pop-in sm:rounded-2xl sm:pb-0', widths[size]),
        )}
      >
        <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-slate-200 sm:hidden dark:bg-slate-700" aria-hidden />
        <header className="flex items-start justify-between gap-4 border-b border-slate-100 px-5 pb-3.5 pt-3 sm:py-4 dark:border-slate-800">
          <div className="min-w-0">
            <h2 id={titleId} className="text-base font-bold text-slate-900 dark:text-white">
              {title}
            </h2>
            {description && <p className="mt-0.5 text-[13px] leading-6 text-slate-500">{description}</p>}
          </div>
          <button
            type="button"
            onClick={requestClose}
            disabled={busy}
            className="-m-1 grid size-9 shrink-0 place-items-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            aria-label={t('إغلاق')}
          >
            <X className="size-5" />
          </button>
        </header>
        <ModalGuardContext.Provider value={guardContext}>
          <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4">{children}</div>
          {footer && (
            <footer
              onClickCapture={onFooterClick}
              className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/60 px-5 py-3 dark:border-slate-800 dark:bg-slate-950/30 sm:rounded-b-2xl [&>*]:flex-1 sm:[&>*]:flex-none">
              {footer}
            </footer>
          )}
        </ModalGuardContext.Provider>
      </div>
    </div>,
    document.body,
  );
}
