/**
 * Settings → عن المنصة: static creator attribution. It must render the
 * creator's public profile, open every link safely in a new tab, and point
 * only at the creator's own public pages.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AboutSection, CREATOR } from '../src/features/settings/AboutSection';

// Rendered inside a router, as in the app (the privacy card links to /privacy).
const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AboutSection)));
const links = [...html.matchAll(/<a\b[^>]*>/g)].map((m) => m[0]);
/** The creator's external pages; the privacy card adds one in-app link. */
const anchors = links.filter((a) => /href="https?:/.test(a));
const internal = links.filter((a) => !/href="https?:/.test(a));

describe('About the creator', () => {
  it('shows the creator, role, attribution and portfolio button', () => {
    for (const text of [
      'مهاب محمد',
      'Mohab Mohammed',
      'مدير المشاريع والمنتجات',
      'Project &amp; Product Manager',
      'مطوّر واجهات أمامية ومدرّب Frontend',
      'صُمّمت هذه المنصة وطُوّرت بواسطة',
      'زيارة معرض أعمالي',
    ])
      expect(html).toContain(text);
    for (const s of CREATOR.stats) expect(html).toContain(s.value);
  });

  it('links only to the creator’s public pages, each opening safely in a new tab', () => {
    const hrefs = anchors.map((a) => /href="([^"]+)"/.exec(a)![1]);
    expect(hrefs.sort()).toEqual(
      ['https://github.com/melsayedahmed', 'https://mohab-mohamed.vercel.app', 'https://www.linkedin.com/in/mohab-mohammed-pm/'].sort(),
    );
    for (const a of anchors) {
      expect(a).toContain('target="_blank"');
      expect(a).toContain('rel="noopener noreferrer"');
    }
  });

  it('the only in-app link is the privacy policy, opened in the same tab', () => {
    expect(internal).toHaveLength(1);
    expect(internal[0]).toContain('href="/privacy"');
    expect(internal[0]).not.toContain('target=');
  });

  it('uses a bundled photo (no remote image, so the CSP stays img-src self)', () => {
    const src = /<img\b[^>]*src="([^"]+)"/.exec(html)![1]!;
    expect(src.startsWith('http')).toBe(false);
    expect(html).toContain('alt="صورة مهاب محمد"');
  });
});
