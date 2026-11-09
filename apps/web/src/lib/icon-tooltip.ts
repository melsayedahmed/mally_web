/**
 * Tooltips for icon-only buttons: which controls get one, what it says, and
 * where it goes. The rules are kept free of the DOM so they can be tested;
 * components/ui/IconTooltips.tsx applies them to the page.
 *
 * A control gets a tooltip when it shows no text of its own (only an icon, or
 * an icon with a count badge) and has a name — its aria-label, else its
 * title. A button with a visible label never gets one (it would repeat the
 * label), nor does anything without a name, nor a control that opts out with
 * data-no-tooltip. Decorative icons aren't controls, so they never do.
 */

/** The controls the tooltip layer looks at. */
export const TOOLTIP_TARGETS = 'button, a[href], [role="button"], [role="tab"], [role="menuitem"]';

/** What a control's tooltip says, or null when it shouldn't have one. */
export function tooltipText({ visibleText, ariaLabel, title }: { visibleText: string; ariaLabel?: string | null; title?: string | null }): string | null {
  // A count badge ("3", "99+") on an icon isn't a label.
  if (visibleText.replace(/[\d٠-٩+\s]/g, '') !== '') return null;
  const name = (ariaLabel ?? '').trim() || (title ?? '').trim();
  return name || null;
}

export interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

const GAP = 8;
const MARGIN = 8;

/**
 * Where the tooltip goes: centred above the control, or below it when there
 * isn't room above; kept inside the viewport on both sides (RTL and LTR alike).
 */
export function placeTooltip(control: Box, tip: { width: number; height: number }, viewport: { width: number; height: number }): { top: number; left: number; side: 'top' | 'bottom' } {
  const above = control.top - GAP - tip.height;
  const side = above >= MARGIN ? 'top' : 'bottom';
  const top = side === 'top' ? above : Math.min(control.top + control.height + GAP, viewport.height - tip.height - MARGIN);
  const centred = control.left + control.width / 2 - tip.width / 2;
  const left = Math.max(MARGIN, Math.min(centred, viewport.width - tip.width - MARGIN));
  return { top, left, side };
}

/** Delays: hover waits a moment (passing over a toolbar shows nothing); keyboard focus and a touch long-press are quicker. */
export const HOVER_DELAY_MS = 450;
export const FOCUS_DELAY_MS = 150;
export const LONG_PRESS_MS = 500;
/** How long a long-press tooltip stays after the finger lifts. */
export const TOUCH_LINGER_MS = 1500;
