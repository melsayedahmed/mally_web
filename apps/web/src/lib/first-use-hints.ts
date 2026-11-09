/**
 * First-use hints: when one may appear, and the single on-screen slot.
 *
 * Which hints an account has been shown lives on the account (its
 * onboarding data, next to the feature tour's "seen"; see
 * GET/PATCH /api/getting-started → hintsSeen / hintSeen), so it follows the
 * account to every device, can't leak to another account signed in on the
 * same browser, and isn't lost on sign-out or an app update. A hint counts
 * as seen as soon as it is shown once, so it never comes back on a refresh
 * or a return visit; "Got it" hides it right away.
 */
import type { FirstUseHintId, GettingStartedState } from '@pfm/shared';
import { useEffect, useState } from 'react';

/**
 * Whether the hint may appear: the account's state is known, the feature
 * tour isn't due or being replayed (the tour comes first, hints after it),
 * and this hint hasn't been shown to the account before.
 */
export function shouldShowHint(id: FirstUseHintId, state: GettingStartedState | undefined, tourRequested: boolean): boolean {
  return !!state && !state.showTour && !tourRequested && !state.hintsSeen.includes(id);
}

let active: FirstUseHintId | null = null;

/** Take the single on-screen slot; false when another hint already holds it. */
export function claimHintSlot(id: FirstUseHintId): boolean {
  if (active !== null && active !== id) return false;
  active = id;
  return true;
}

/** "Got it", or the page closed: free the slot. */
export function releaseHintSlot(id: FirstUseHintId): void {
  if (active === id) active = null;
}

export const modalOpen = (): boolean => typeof document !== 'undefined' && document.querySelector('[aria-modal="true"]') !== null;

/**
 * Whether a dialog is open (the tour, a level-up, a form). A waiting hint
 * holds back until it closes, so it is never shown, and counted as seen,
 * behind a dialog. Watches the page only while `watching`.
 */
export function useModalOpen(watching: boolean): boolean {
  const [open, setOpen] = useState(modalOpen);
  useEffect(() => {
    if (!watching || typeof MutationObserver === 'undefined') return;
    const update = () => setOpen(modalOpen());
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [watching]);
  return open;
}
