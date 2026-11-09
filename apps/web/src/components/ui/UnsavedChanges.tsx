/**
 * The app-wide side of "unsaved changes" (see lib/unsaved-changes): one
 * "Stay / Discard changes" dialog, and the ways of leaving a changed form —
 * - a link (in-app navigation) or a tab outside the form: held, then followed
 *   again if the user discards;
 * - Back / Forward: the URL is put back while asking, then the move repeated;
 * - refresh, closing the tab or leaving the site: the browser's own warning
 *   (browsers show their own text and buttons for it).
 * Dialogs ask before they close (Modal), and page forms use useFormGuard.
 */
import { t } from '@pfm/shared';
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { FIRST_INPUT_EVENTS, confirmDiscard, confirmLeave, createChangeTracker, dirtyGuards, hasUnsavedChanges, readFields, registerGuard, serializeFields, setDiscardAsker } from '../../lib/unsaved-changes';
import { ConfirmDialog } from './ConfirmDialog';

/** History entries made by React Router carry their position ("idx"), which tells how far Back / Forward went. */
const historyIndex = (state: unknown): number | undefined => {
  const idx = (state as { idx?: unknown } | null)?.idx;
  return typeof idx === 'number' ? idx : undefined;
};

/** A click that would leave the current page or view: an in-app link to another address, or a tab outside every changed form. */
function leavingTarget(e: MouseEvent): HTMLElement | null {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  const el = (e.target as Element | null)?.closest?.<HTMLElement>('a[href], [role="tab"]');
  if (!el) return null;
  if (el instanceof HTMLAnchorElement) {
    if ((el.target && el.target !== '_self') || el.hasAttribute('download')) return null;
    const to = new URL(el.href, window.location.href);
    if (to.origin !== window.location.origin) return null; // leaving the site: the browser's own warning covers it
    if (to.pathname === window.location.pathname && to.search === window.location.search) return null; // same page (or only #section)
    return el;
  }
  // A tab inside the changed form is part of it (e.g. a form's own sections).
  return dirtyGuards().some((g) => g.container?.()?.contains(el)) ? null : el;
}

// ---------------------------------------------------------------- Back / Forward
// Installed when this module loads, so it runs before the router's own
// popstate listener (added later, when the router mounts) and can hold the move.

/** The history position of the page on screen (kept by <UnsavedChangesGuard>). */
let currentIndex: number | undefined;
let passPop = false;
let swallowPop = false;

function onPopState(e: PopStateEvent) {
  if (swallowPop) {
    // The URL being put back while asking: not a navigation.
    swallowPop = false;
    e.stopImmediatePropagation();
    return;
  }
  if (passPop) {
    passPop = false;
    return;
  }
  if (!hasUnsavedChanges()) return;
  const from = currentIndex;
  const to = historyIndex(e.state);
  if (from === undefined || to === undefined || from === to) return;
  e.stopImmediatePropagation(); // the router doesn't move
  swallowPop = true;
  window.history.go(from - to);
  void confirmLeave().then((go) => {
    if (!go) return;
    passPop = true;
    window.history.go(to - from);
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', onPopState);
  import.meta.hot?.dispose(() => window.removeEventListener('popstate', onPopState));
}

export function UnsavedChangesGuard() {
  const [asking, setAsking] = useState<((discard: boolean) => void) | null>(null);
  const { key } = useLocation();
  useEffect(() => {
    currentIndex = historyIndex(window.history.state);
  }, [key]);

  useEffect(() => {
    setDiscardAsker(() => new Promise<boolean>((resolve) => setAsking(() => resolve)));
    let passLink = false;

    const onClick = (e: MouseEvent) => {
      if (passLink || !hasUnsavedChanges()) return;
      const el = leavingTarget(e);
      if (!el) return;
      e.preventDefault();
      e.stopPropagation();
      const dirty = dirtyGuards();
      void confirmDiscard().then((discard) => {
        if (!discard) return;
        // Follow the link first (a link inside a dialog must still be on the page), then let the forms go.
        passLink = true;
        try {
          el.click();
        } finally {
          passLink = false;
        }
        for (const g of dirty) g.discard?.();
      });
    };

    const onUnload = (e: BeforeUnloadEvent) => {
      if (!hasUnsavedChanges()) return;
      e.preventDefault();
      e.returnValue = '';
    };

    document.addEventListener('click', onClick, true);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      setDiscardAsker(null);
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, []);

  const answer = (discard: boolean) => {
    asking?.(discard);
    setAsking(null);
  };
  return (
    <ConfirmDialog
      open={asking !== null}
      title={t('تغييرات غير محفوظة')}
      message={t('لديك تغييرات لم تُحفظ بعد، وستضيع إذا غادرت الآن.')}
      confirmLabel={t('تجاهل التغييرات')}
      cancelLabel={t('البقاء')}
      focusCancel
      onConfirm={() => answer(true)}
      onCancel={() => answer(false)}
    />
  );
}

/**
 * Guard a form that lives on a page (not in a dialog): leaving while it is
 * changed asks first. Call `markSaved()` after a successful save (not before,
 * and not after a failure); wrap a Cancel button's action in `cancel()`.
 * `formsOnly` reads only fields inside <form>s.
 */
export function useFormGuard(ref: RefObject<HTMLElement | null>, { enabled = true, formsOnly = false, onDiscard }: { enabled?: boolean; formsOnly?: boolean; onDiscard?: () => void } = {}) {
  const tracker = useMemo(() => createChangeTracker(() => (ref.current ? serializeFields(readFields(ref.current, formsOnly)) : null)), [ref, formsOnly]);
  const discardRef = useRef(onDiscard);
  useEffect(() => {
    discardRef.current = onDiscard;
  });
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el) return;
    const arm = () => tracker.arm();
    for (const ev of FIRST_INPUT_EVENTS) el.addEventListener(ev, arm, true);
    const off = registerGuard({
      isDirty: tracker.isDirty,
      container: () => ref.current,
      discard: () => {
        tracker.reset();
        discardRef.current?.();
      },
    });
    return () => {
      for (const ev of FIRST_INPUT_EVENTS) el.removeEventListener(ev, arm, true);
      off();
      tracker.reset();
    };
  }, [enabled, ref, tracker]);
  const markSaved = useCallback(() => tracker.reset(), [tracker]);
  /** A Cancel button: runs `action` at once when nothing changed, else only after "Discard changes". */
  const cancel = useCallback(
    (action: () => void) => {
      if (!tracker.isDirty()) return action();
      void confirmDiscard().then((discard) => {
        if (!discard) return;
        tracker.reset();
        action();
      });
    },
    [tracker],
  );
  return { markSaved, cancel, isDirty: tracker.isDirty };
}
