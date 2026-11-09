/**
 * Unsaved changes and self-closing popovers: when a form counts as changed
 * (values against the snapshot taken at the first input: restoring a value,
 * formatting and untouched forms are not changes; added rows are), the single
 * "Stay / Discard changes" question (never two at once), leaving (discarded
 * forms are told), and which open popovers a press closes (nested ones).
 * Real clicks, keys, touch and the browser's own warnings are checked in a
 * browser; these are the rules underneath.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Layer, type NodeLike, layersToDismiss } from '../src/lib/dismissable';
import { confirmDiscard, confirmLeave, createChangeTracker, hasUnsavedChanges, normalizeValue, registerGuard, serializeFields, setDiscardAsker } from '../src/lib/unsaved-changes';

afterEach(() => setDiscardAsker(null));

describe('when a form counts as changed', () => {
  // A form's fields as the page would read them.
  const fields = (values: string[]) => serializeFields(values.map((value, i) => ({ key: `${i}:INPUT:text:f${i}`, value: normalizeValue(value) })));

  it('numbers compare by value, text by its trimmed content', () => {
    expect(normalizeValue('1,000.50')).toBe(normalizeValue('1000.5'));
    expect(normalizeValue('١٢٣')).toBe('123');
    expect(normalizeValue(' 350 ')).toBe('350');
    expect(normalizeValue(' شاي ')).toBe('شاي');
    expect(normalizeValue('a,b')).toBe('a,b');
  });

  it('untouched: never changed, even when the form fills itself in later', () => {
    let page = fields(['', '']);
    const tracker = createChangeTracker(() => page);
    page = fields(['350', 'كاش']); // an edit form's record arrives
    expect(tracker.isDirty()).toBe(false);
  });

  it('typed: changed; put back as it was: not changed', () => {
    let page = fields(['350', 'غداء']);
    const tracker = createChangeTracker(() => page);
    tracker.arm(); // the first key press
    expect(tracker.isDirty()).toBe(false);
    page = fields(['400', 'غداء']);
    expect(tracker.isDirty()).toBe(true);
    page = fields(['350', 'غداء']);
    expect(tracker.isDirty()).toBe(false);
    page = fields(['350.00', 'غداء ']); // formatting only
    expect(tracker.isDirty()).toBe(false);
  });

  it('the snapshot is taken once (the first input), so later keys compare with the original', () => {
    let page = fields(['a']);
    const tracker = createChangeTracker(() => page);
    tracker.arm();
    page = fields(['ab']);
    tracker.arm();
    expect(tracker.isDirty()).toBe(true);
  });

  it('dynamic fields: an added row is a change until removed again', () => {
    let page = fields(['rsi']);
    const tracker = createChangeTracker(() => page);
    tracker.arm();
    page = fields(['rsi', 'sma']);
    expect(tracker.isDirty()).toBe(true);
    page = fields(['rsi']);
    expect(tracker.isDirty()).toBe(false);
  });

  it('saved (or discarded): clean again; the next input starts a new snapshot', () => {
    let page = fields(['a']);
    const tracker = createChangeTracker(() => page);
    tracker.arm();
    page = fields(['b']);
    tracker.reset(); // markSaved after the save succeeded
    expect(tracker.isDirty()).toBe(false);
    tracker.arm();
    page = fields(['c']);
    expect(tracker.isDirty()).toBe(true);
  });

  it('a form no longer on the page is not changed', () => {
    let page: string | null = fields(['a']);
    const tracker = createChangeTracker(() => page);
    tracker.arm();
    page = null;
    expect(tracker.isDirty()).toBe(false);
  });
});

describe('the one question', () => {
  const deferred = () => {
    let answer!: (discard: boolean) => void;
    const asker = vi.fn(() => new Promise<boolean>((r) => (answer = r)));
    setDiscardAsker(asker);
    return { asker, answer: (d: boolean) => answer(d) };
  };

  it('asked twice while open: one dialog, one answer', async () => {
    const { asker, answer } = deferred();
    const a = confirmDiscard();
    const b = confirmDiscard();
    expect(asker).toHaveBeenCalledTimes(1);
    answer(false);
    expect(await a).toBe(false);
    expect(await b).toBe(false);
    // Answered: the next leave asks again.
    const c = confirmDiscard();
    expect(asker).toHaveBeenCalledTimes(2);
    answer(true);
    expect(await c).toBe(true);
  });

  it('leaving: nothing changed goes at once; Stay keeps the form; Discard tells the changed forms', async () => {
    const { asker, answer } = deferred();
    let dirty = false;
    const discard = vi.fn();
    const off = registerGuard({ isDirty: () => dirty, discard });
    const clean = registerGuard({ isDirty: () => false, discard: vi.fn() });
    try {
      expect(await confirmLeave()).toBe(true);
      expect(asker).not.toHaveBeenCalled();

      dirty = true;
      expect(hasUnsavedChanges()).toBe(true);
      const stay = confirmLeave();
      answer(false);
      expect(await stay).toBe(false);
      expect(discard).not.toHaveBeenCalled();

      const leave = confirmLeave();
      answer(true);
      expect(await leave).toBe(true);
      expect(discard).toHaveBeenCalledTimes(1);
    } finally {
      off();
      clean();
    }
    expect(hasUnsavedChanges()).toBe(false);
  });
});

describe('popovers: which a press closes', () => {
  // Elements as nested boxes: a node contains itself and its descendants.
  const node = (parent?: NodeLike & { up?: NodeLike }): NodeLike & { up?: NodeLike } => {
    const self: NodeLike & { up?: NodeLike } = {
      up: parent,
      contains(other) {
        for (let n = other as (NodeLike & { up?: NodeLike }) | null | undefined; n; n = n.up) if (n === self) return true;
        return false;
      },
    };
    return self;
  };
  const layer = (...parts: NodeLike[]): Layer => ({ parts: () => parts, dismiss: vi.fn() });

  const page = node();
  const filterPanel = node(page);
  const filterChip = node(filterPanel);
  const menuButton = node(filterPanel); // a menu opened from inside the panel…
  const menuList = node(); // …whose list is portalled elsewhere
  const menuItem = node(menuList);
  const parent = layer(filterPanel);
  const child = layer(menuList, menuButton);

  it('inside the top popover: nothing closes', () => {
    expect(layersToDismiss([parent, child], menuItem)).toEqual([]);
  });
  it('inside the parent but outside the nested one: only the nested one closes', () => {
    expect(layersToDismiss([parent, child], filterChip)).toEqual([child]);
  });
  it('outside everything: all close, top first', () => {
    expect(layersToDismiss([parent, child], node(page))).toEqual([child, parent]);
    expect(layersToDismiss([parent], null)).toEqual([parent]);
  });
});

describe('every Cancel that closes a form asks first', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : f.endsWith('.tsx') ? [join(dir, f)] : []));
  it('closing Cancel buttons are marked data-cancel', () => {
    const unmarked: string[] = [];
    const cancel = /<Button((?:(?!<Button)[^>])*?)onClick=\{(onClose|onDone|\(\) => set\w+\((?:false|null)\))\}[^>]*>\s*\{tl?\('إلغاء'\)\}/g;
    for (const f of files(join(__dirname, '../src'))) {
      if (f.endsWith('ConfirmDialog.tsx')) continue;
      for (const m of readFileSync(f, 'utf8').matchAll(cancel)) if (!m[0].includes('data-cancel')) unmarked.push(`${f}: ${m[0].slice(0, 80)}`);
    }
    expect(unmarked).toEqual([]);
  });
});
