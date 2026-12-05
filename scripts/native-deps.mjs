/**
 * Native npm packages can't be bundled by esbuild (they load a compiled binary). The bundles mark them external,
 * and this copies each one with every package it needs — as `npm ci` installed them for THIS machine (in the
 * Docker build: Linux x64 glibc, so sharp's @img/sharp-linux-x64 and @img/sharp-libvips-linux-x64) — into
 * <dest>/node_modules, where the bundled index.mjs finds them. Optional dependencies that weren't installed (other
 * platforms' binaries) are skipped; a required one that is missing fails the build.
 */
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Packages left out of the bundles and shipped beside them. */
export const NATIVE_PACKAGES = ['sharp'];

export function copyNativeDeps(root, dest, packages = NATIVE_PACKAGES) {
  const seen = new Set();
  const visit = (name, optional) => {
    if (seen.has(name)) return;
    const dir = join(root, 'node_modules', name);
    if (!existsSync(join(dir, 'package.json'))) {
      if (optional) return;
      throw new Error(`native dependency ${name} is not installed (run npm ci)`);
    }
    seen.add(name);
    cpSync(dir, join(dest, 'node_modules', name), { recursive: true, dereference: true });
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    for (const dep of Object.keys(pkg.dependencies ?? {})) visit(dep, false);
    for (const dep of Object.keys(pkg.optionalDependencies ?? {})) visit(dep, true);
  };
  for (const p of packages) visit(p, false);
  return [...seen].sort();
}
