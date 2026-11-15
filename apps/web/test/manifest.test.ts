/** The web app manifest: installable, in scope, RTL Arabic, and every icon file real with the declared size. */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** A public file by its URL path (a ?v= cache-busting query is not part of the file name). */
const pub = (p: string) => fileURLToPath(new URL(`../public${p.split('?')[0]}`, import.meta.url));
const manifest = JSON.parse(readFileSync(pub('/manifest.webmanifest'), 'utf8'));
const app = readFileSync(fileURLToPath(new URL('../src/App.tsx', import.meta.url)), 'utf8');
const html = readFileSync(fileURLToPath(new URL('../index.html', import.meta.url)), 'utf8');

/** PNG width × height from the IHDR chunk. */
function pngSize(path: string): string {
  const b = readFileSync(path);
  expect(b.subarray(1, 4).toString()).toBe('PNG');
  return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
}

describe('web app manifest', () => {
  it('has what browsers need to install the app', () => {
    expect(manifest).toMatchObject({ id: '/', start_url: '/app', scope: '/', display: 'standalone', lang: 'ar', dir: 'rtl', short_name: 'مالي', prefer_related_applications: false });
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
    const purposes = manifest.icons.map((i: { sizes: string; purpose: string }) => `${i.sizes}:${i.purpose}`);
    expect(purposes).toEqual(expect.arrayContaining(['192x192:any', '512x512:any', '192x192:maskable', '512x512:maskable']));
  });

  it('every icon exists with the declared size', () => {
    const icons = [...manifest.icons, ...manifest.shortcuts.flatMap((s: { icons: unknown[] }) => s.icons)] as { src: string; sizes: string }[];
    for (const icon of icons) {
      expect(existsSync(pub(icon.src)), icon.src).toBe(true);
      expect(pngSize(pub(icon.src)), icon.src).toBe(icon.sizes);
    }
    expect(pngSize(pub('/icons/apple-touch-icon.png'))).toBe('180x180');
  });

  it('shortcuts open real screens inside the app’s scope', () => {
    expect(manifest.shortcuts.length).toBeGreaterThanOrEqual(3);
    for (const s of manifest.shortcuts as { url: string; name: string }[]) {
      expect(s.url.startsWith('/')).toBe(true);
      expect(s.name.length).toBeGreaterThan(0);
      if (s.url !== '/') expect(app, s.url).toContain(`path="${s.url.slice(1)}"`);
    }
  });

  it('index.html links the manifest, iOS meta tags, and has no inline scripts (CSP)', () => {
    expect(html).toContain('rel="manifest" href="/manifest.webmanifest"');
    expect(html).toContain('apple-touch-icon');
    expect(html).toContain('name="theme-color"');
    const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].filter((m) => m[1]!.trim());
    expect(inline).toHaveLength(0);
  });
});
