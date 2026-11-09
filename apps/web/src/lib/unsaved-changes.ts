/**
 * Unsaved changes: knowing when a form holds edits that leaving would lose,
 * and asking once before they are lost.
 *
 * A form is "changed" when the values of its fields differ from what they were
 * just before the user first touched it (a snapshot taken on the first key,
 * pointer, paste or drop inside it). So:
 * - opening and closing a form without touching it never asks;
 * - typing and then restoring the original value is not a change;
 * - values a form fills in by itself before the user starts (an edit form's
 *   record, a default wallet loaded a moment later) are not changes;
 * - added or removed rows (dynamic fields) are changes until put back.
 * Numbers compare by value ("1,000.50" = "1000.5"), so formatting isn't a change.
 * After a successful save the form forgets its snapshot (markSaved) and is
 * clean again; a failed save keeps both the entered data and the warning.
 *
 * Every mounted guard registers here. The app-wide <UnsavedChangesGuard>
 * (components/ui/UnsavedChanges.tsx) asks before a link, a tab switch, Back /
 * Forward, a refresh or closing the tab would discard a changed form, and
 * dialogs ask before closing (components/ui/Modal.tsx). Only one question is
 * ever on screen: asking again while it is open returns the same answer.
 */

/** A form (or dialog) that may hold unsaved changes. */
export interface LeaveGuard {
  isDirty: () => boolean;
  /** The element holding the form: clicks inside it never count as leaving it. */
  container?: () => Element | null;
  /** Called when the user chose "Discard changes" to leave (e.g. a dialog closes itself). */
  discard?: () => void;
}

const guards = new Set<LeaveGuard>();

export function registerGuard(guard: LeaveGuard): () => void {
  guards.add(guard);
  return () => {
    guards.delete(guard);
  };
}

export const dirtyGuards = (): LeaveGuard[] => [...guards].filter((g) => g.isDirty());
export const hasUnsavedChanges = (): boolean => dirtyGuards().length > 0;

// ---------------------------------------------------------------- the one question

type Asker = () => Promise<boolean>;
let asker: Asker | null = null;
let pending: Promise<boolean> | null = null;

/** The app-wide dialog that asks "Stay / Discard changes" (set by <UnsavedChangesGuard>). */
export function setDiscardAsker(next: Asker | null): void {
  asker = next;
}

/**
 * Ask whether to discard the unsaved changes: true = discard, false = stay.
 * While the question is open, asking again returns the same answer (never two dialogs).
 */
export function confirmDiscard(): Promise<boolean> {
  if (pending) return pending;
  const ask = asker ?? (() => Promise.resolve(typeof window !== 'undefined' && window.confirm('Discard unsaved changes?')));
  pending = ask().finally(() => {
    pending = null;
  });
  return pending;
}

/**
 * Leave only if nothing would be lost, or the user chose to discard: true = go ahead.
 * On discard, every changed form is told (dialogs close themselves).
 */
export async function confirmLeave(): Promise<boolean> {
  const dirty = dirtyGuards();
  if (!dirty.length) return true;
  if (!(await confirmDiscard())) return false;
  for (const g of dirty) g.discard?.();
  return true;
}

// ---------------------------------------------------------------- field snapshots

/** One field's identity and value, as read from the page. */
export interface FieldState {
  key: string;
  value: string;
}

const ARABIC_DIGITS = /[٠-٩]/g;

/** A field value for comparing: trimmed, and numbers by value (separators, Arabic digits and trailing zeros ignored). */
export function normalizeValue(raw: string): string {
  const v = raw.trim().replace(ARABIC_DIGITS, (d) => String(d.charCodeAt(0) - 0x660));
  const plain = v.replace(/[,٬\s]/g, '').replace('٫', '.');
  return /^-?\d+(\.\d+)?$/.test(plain) ? String(Number(plain)) : v;
}

export const serializeFields = (fields: FieldState[]): string => JSON.stringify(fields.map((f) => [f.key, f.value]));

/** What counts as a field: native inputs plus custom checkboxes, radios, switches and toggle buttons. */
const FIELD_SELECTOR = 'input, select, textarea, [role="checkbox"], [role="radio"], [role="switch"], [aria-pressed]';
const SKIPPED_INPUT_TYPES = new Set(['hidden', 'search', 'submit', 'button', 'reset', 'image']);

/** Read the fields under `root` (only those inside a <form> when `formsOnly`). */
export function readFields(root: Element, formsOnly: boolean): FieldState[] {
  const out: FieldState[] = [];
  root.querySelectorAll<HTMLElement>(FIELD_SELECTOR).forEach((el, i) => {
    if (formsOnly && !el.closest('form')) return;
    // Not user input: helper fields (pickers' search boxes), and fields the user can't change.
    if (el.closest('[data-guard-ignore]')) return;
    if (el instanceof HTMLInputElement && SKIPPED_INPUT_TYPES.has(el.type)) return;
    if ((el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) && el.disabled) return;
    if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.readOnly) return;
    const name = el.getAttribute('name') ?? el.id ?? '';
    // Not the input type: showing a password turns it from "password" to "text" without changing it.
    const key = `${i}:${el.tagName}:${name}`;
    let value: string;
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) value = String(el.checked);
    else if (el instanceof HTMLInputElement && el.type === 'file') value = [...(el.files ?? [])].map((f) => `${f.name}:${f.size}`).join('|');
    else if (el instanceof HTMLSelectElement && el.multiple) value = [...el.selectedOptions].map((o) => o.value).join('|');
    else if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) value = normalizeValue(el.value);
    else value = el.getAttribute('aria-checked') ?? el.getAttribute('aria-pressed') ?? '';
    out.push({ key, value });
  });
  return out;
}

/**
 * Tracks one form's changes: `arm()` takes the snapshot (once) just before the
 * user's first input, `isDirty()` compares the fields with it, `reset()`
 * forgets it (after a save, or a discard).
 */
export function createChangeTracker(read: () => string | null) {
  let baseline: string | null = null;
  return {
    arm() {
      if (baseline === null) baseline = read();
    },
    isDirty() {
      if (baseline === null) return false;
      const now = read();
      return now !== null && now !== baseline;
    },
    reset() {
      baseline = null;
    },
  };
}

/** The events that come just before a field changes (the snapshot is taken on the first of them). */
export const FIRST_INPUT_EVENTS = ['pointerdown', 'keydown', 'beforeinput', 'paste', 'drop'] as const;
