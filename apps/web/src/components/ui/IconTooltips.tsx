/**
 * One tooltip for every icon-only button and link in the app (rules in
 * lib/icon-tooltip): it says what the control does, using the control's own
 * accessible name, so there is nothing to add per button.
 *
 * - Mouse / pen: after a short hover; gone when the pointer leaves or presses.
 * - Keyboard: on focus (keyboard focus only, not a click); gone on blur or Escape.
 * - Touch: a long press shows it for a moment; a tap still just presses.
 * - Drawn in one fixed layer above everything (dialogs included), so tables,
 *   dialogs and scrolling containers never clip it; hidden on scroll.
 * - Screen readers already hear the control's name, so the tooltip is visual
 *   only (aria-hidden). While it shows, the browser's own title tooltip is held
 *   back so the label never appears twice (the name stays the same).
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FOCUS_DELAY_MS, HOVER_DELAY_MS, LONG_PRESS_MS, TOOLTIP_TARGETS, TOUCH_LINGER_MS, placeTooltip, tooltipText } from '../../lib/icon-tooltip';

interface Tip {
  text: string;
  el: HTMLElement;
}

/** The icon-only control at an event target, with its tooltip text. */
function controlAt(target: EventTarget | null): Tip | null {
  const el = target instanceof Element ? target.closest<HTMLElement>(TOOLTIP_TARGETS) : null;
  if (!el || el.closest('[data-no-tooltip]')) return null;
  const text = tooltipText({ visibleText: el.innerText ?? '', ariaLabel: el.getAttribute('aria-label'), title: el.getAttribute('title') ?? el.dataset.tipTitle });
  return text ? { text, el } : null;
}

/** Hold back the browser's own title tooltip while ours shows; the accessible name is kept. */
function holdTitle(el: HTMLElement) {
  const title = el.getAttribute('title');
  if (title === null) return;
  el.dataset.tipTitle = title;
  if (!el.hasAttribute('aria-label')) {
    el.setAttribute('aria-label', title);
    el.dataset.tipAddedLabel = '';
  }
  el.removeAttribute('title');
}
function restoreTitle(el: HTMLElement) {
  const title = el.dataset.tipTitle;
  if (title === undefined) return;
  el.setAttribute('title', title);
  delete el.dataset.tipTitle;
  if (el.dataset.tipAddedLabel !== undefined) {
    el.removeAttribute('aria-label');
    delete el.dataset.tipAddedLabel;
  }
}

export function IconTooltips() {
  const [tip, setTip] = useState<Tip | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer: number | undefined;
    let current: Tip | null = null; // the control being hovered / focused (shown or about to be)
    const clear = () => window.clearTimeout(timer);
    const hide = () => {
      clear();
      if (current) restoreTitle(current.el);
      current = null;
      setTip(null);
    };
    const showLater = (next: Tip, delay: number) => {
      if (current?.el !== next.el) hide();
      current = next;
      holdTitle(next.el);
      clear();
      timer = window.setTimeout(() => current?.el.isConnected && setTip(current), delay);
    };

    const onOver = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const next = controlAt(e.target);
      if (next) {
        if (current?.el !== next.el) showLater(next, HOVER_DELAY_MS);
      } else if (current && !current.el.contains(e.target as Node)) hide();
    };
    const onOut = (e: PointerEvent) => {
      if (current && !current.el.contains(e.relatedTarget as Node | null)) hide();
    };
    const onFocus = (e: FocusEvent) => {
      const next = controlAt(e.target);
      if (next && next.el.matches(':focus-visible')) showLater(next, FOCUS_DELAY_MS);
    };
    const onBlur = (e: FocusEvent) => {
      if (current && current.el === e.target) hide();
    };
    const onDown = (e: PointerEvent) => {
      hide();
      if (e.pointerType !== 'touch') return;
      const next = controlAt(e.target);
      if (next) showLater(next, LONG_PRESS_MS);
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' || !current) return;
      clear(); // a quick tap: no tooltip; a long press: leave it up for a moment
      timer = window.setTimeout(hide, TOUCH_LINGER_MS);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && hide();

    document.addEventListener('pointerover', onOver);
    document.addEventListener('pointerout', onOut);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onBlur);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', hide, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      hide();
      document.removeEventListener('pointerover', onOver);
      document.removeEventListener('pointerout', onOut);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', onBlur);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', hide, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, []);

  // Place it once its size is known (above the control, or below when there's no room).
  useLayoutEffect(() => {
    if (!tip || !box.current) return setPos(null);
    const r = tip.el.getBoundingClientRect();
    const b = box.current.getBoundingClientRect();
    setPos(placeTooltip({ top: r.top, left: r.left, width: r.width, height: r.height }, { width: b.width, height: b.height }, { width: window.innerWidth, height: window.innerHeight }));
  }, [tip]);

  if (!tip) return null;
  return (
    <div
      ref={box}
      role="tooltip"
      aria-hidden
      data-icon-tooltip
      style={{ position: 'fixed', top: pos?.top ?? -9999, left: pos?.left ?? -9999, visibility: pos ? 'visible' : 'hidden' }}
      className="pointer-events-none z-[70] max-w-[16rem] animate-fade-in rounded-md bg-slate-900 px-2 py-1 text-xs font-medium leading-5 text-white shadow-lg ring-1 ring-black/5 dark:bg-slate-700 dark:text-slate-50 dark:ring-white/10 print:hidden"
    >
      {tip.text}
    </div>
  );
}
