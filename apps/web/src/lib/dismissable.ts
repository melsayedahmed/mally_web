/**
 * Dropdowns and popovers that close by themselves: a press (mouse, touch or
 * pen) outside them, or Escape. One shared pair of listeners serves every
 * open popover, kept as a stack (the last opened is on top):
 *
 * - A press inside a popover — or inside one opened from it (a nested menu,
 *   even one portalled elsewhere in the page) — keeps it open; a press outside
 *   closes the popovers from the top down to the one that contains it, so a
 *   nested child closes and its parent stays.
 * - Escape closes only the top popover, and doesn't reach a dialog under it
 *   (the dialog stays open).
 * - A dialog opened above a popover (a confirmation, a date picker in a modal)
 *   keeps its own rules: presses and Escape inside it are left to it.
 *
 * Elements are the popover's parts (its panel and its trigger button, so the
 * trigger toggles rather than closing and reopening). Closing on selection is
 * up to each component: a single choice closes, a multi-select stays open.
 */
import { type RefObject, useEffect, useRef } from 'react';

export type DismissReason = 'outside' | 'escape';

/** Minimal element shape (lets the stack logic be tested without a DOM). */
export interface NodeLike {
  contains(other: NodeLike | null): boolean;
}

export interface Layer {
  parts: () => (NodeLike | null | undefined)[];
  dismiss: (reason: DismissReason) => void;
}

const stack: Layer[] = [];

const inside = (layer: Layer, target: NodeLike | null) => !!target && layer.parts().some((p) => !!p && p.contains(target));

/**
 * The layers a press on `target` closes: from the top, every layer that
 * doesn't contain it, stopping at the first that does (it and those below stay).
 */
export function layersToDismiss(layers: readonly Layer[], target: NodeLike | null): Layer[] {
  const out: Layer[] = [];
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i]!;
    if (inside(layer, target)) break;
    out.push(layer);
  }
  return out;
}

/** A modal dialog opened above the layer (after it in the page, not containing it): its own rules apply. */
function dialogAbove(layer: Layer): Element | null {
  if (typeof document === 'undefined') return null;
  const first = layer.parts().find((p): p is NodeLike => !!p) as unknown as Node | undefined;
  if (!first) return null;
  const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
  for (let i = dialogs.length - 1; i >= 0; i--) {
    const d = dialogs[i]!;
    if (d.contains(first)) return null;
    if (first.compareDocumentPosition(d) & Node.DOCUMENT_POSITION_FOLLOWING) return d;
  }
  return null;
}

const onPointerDown = (e: PointerEvent) => {
  const top = stack[stack.length - 1];
  if (!top) return;
  const target = e.target as Node | null;
  const dialog = dialogAbove(top);
  if (dialog?.contains(target)) return;
  for (const layer of layersToDismiss(stack, target as unknown as NodeLike)) layer.dismiss('outside');
};

const onKeyDown = (e: KeyboardEvent) => {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  const top = stack[stack.length - 1];
  if (!top || dialogAbove(top)) return;
  // Window, capture phase: before a dialog's own Escape (which would close the dialog too).
  e.stopPropagation();
  top.dismiss('escape');
};

function push(layer: Layer) {
  if (!stack.length && typeof window !== 'undefined') {
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
  }
  stack.push(layer);
}

function pop(layer: Layer) {
  const i = stack.indexOf(layer);
  if (i >= 0) stack.splice(i, 1);
  if (!stack.length && typeof window !== 'undefined') {
    window.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('keydown', onKeyDown, true);
  }
}

/** For tests: the open layers, bottom first. */
export const openLayers = (): readonly Layer[] => stack;

/**
 * Close a popover on a press outside `parts` or on Escape while `open`.
 * `onDismiss` gets the reason (on Escape, return focus to the trigger).
 */
export function useDismissable(open: boolean, onDismiss: (reason: DismissReason) => void, ...parts: RefObject<Element | null>[]) {
  const latest = useRef({ onDismiss, parts });
  useEffect(() => {
    latest.current = { onDismiss, parts };
  });
  useEffect(() => {
    if (!open) return;
    const layer: Layer = {
      parts: () => latest.current.parts.map((r) => r.current as NodeLike | null),
      dismiss: (reason) => latest.current.onDismiss(reason),
    };
    push(layer);
    return () => pop(layer);
  }, [open]);
}
