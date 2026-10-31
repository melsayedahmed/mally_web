/**
 * The web app loads `@pfm/shared/core` first, registers the interface
 * language, and only then loads everything else — because many modules build
 * their labels (wallet types, statuses…) with t() when they load. So nothing
 * the core entry reaches may do that: otherwise those labels are built before
 * the English dictionary exists and stay Arabic in the English interface.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '../src');

/** Every module of the package reached from `entry` by its (non type-only) relative imports. */
function reached(entry: string): Map<string, string> {
  const seen = new Map<string, string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    const code = readFileSync(file, 'utf8');
    seen.set(file, code);
    for (const m of code.matchAll(/^(?:import|export)\s+(?!type\s)[^;]*?from\s+'(\.[^']+)'/gms)) {
      const base = join(dirname(file), m[1]!);
      const candidates = [`${base}.ts`, join(base, 'index.ts')];
      const found = candidates.find((c) => {
        try {
          readFileSync(c);
          return true;
        } catch {
          return false;
        }
      });
      if (found) visit(found);
    }
  };
  visit(join(SRC, entry));
  return seen;
}

describe('the core entry (loaded before the interface language)', () => {
  it('reaches no module that builds translated labels when it loads', () => {
    const modules = reached('core.ts');
    // A label map or list prepared at load: `export const X_LABELS = … t('…')`, or any top-level const set with t()/tl().
    const builtAtLoad = [...modules]
      .filter(([, code]) => /^export const \w+\s*(?::[^=]+)?=\s*[{[]?[^;]*?\bt?l?\(\s*'[^']*[؀-ۿ]/m.test(code) || /^export const \w+_LABELS\b/m.test(code))
      .map(([file]) => relative(SRC, file).replaceAll('\\', '/'));
    expect(builtAtLoad).toEqual([]);
    expect([...modules.keys()].map((f) => relative(SRC, f).replaceAll('\\', '/'))).not.toContain('enums.ts');
  });
});
