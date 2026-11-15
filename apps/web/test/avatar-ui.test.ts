/**
 * Profile photo rendering (regression: the phone «المزيد» card showed a generic icon instead of the
 * uploaded photo). Every place that shows the signed-in account draws the same Avatar from the shared
 * profile: the «المزيد» card, Settings → Account and the desktop sidebar. With a photo: the image at
 * /api/account/avatar?v=<version>, circular and cropped (object-cover), over the initials; without:
 * the initials only — never a broken image and never the generic icon.
 */
import type { AccountProfile } from '@pfm/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactElement, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { SidebarContent } from '../src/components/layout/Sidebar';
import { MorePanel } from '../src/components/layout/mobile/MorePanel';
import { ToastProvider } from '../src/components/ui/Toast';
import { AccountSection } from '../src/features/settings/AccountSection';
import { Avatar, avatarUrl } from '../src/features/settings/avatar';
import { AuthContext } from '../src/state/auth';

const USER: AccountProfile = {
  id: 7,
  email: 'sara@example.com',
  role: 'user',
  phone: '+201000000001',
  createdAt: '2026-01-01T00:00:00.000Z',
  passwordChangedAt: null,
  fullName: 'سارة محمود',
  displayName: 'سارة',
  onboarding: { completed: true, step: 5 },
  emailVerified: true,
  currencyCode: 'EGP',
  language: 'ar',
  avatarVersion: '1794723142732',
};
const NO_PHOTO: AccountProfile = { ...USER, avatarVersion: null };
const PHOTO_SRC = '/api/account/avatar?v=1794723142732';

function render(element: ReactElement, user: AccountProfile, path = '/app') {
  const qc = new QueryClient();
  const auth = { user, logout: () => undefined, updateUser: () => undefined, loggingOut: false } as never;
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client: qc }, createElement(AuthContext.Provider, { value: auth }, createElement(ToastProvider, null, createElement(MemoryRouter, { initialEntries: [path] }, element)))),
  );
}
const imgs = (html: string) => [...html.matchAll(/<img [^>]*src="([^"]+)"[^>]*>/g)].map((m) => ({ tag: m[0], src: m[1]! }));
const avatars = (html: string) => [...html.matchAll(/data-avatar="([a-z]+)"/g)].map((m) => m[1]);

describe('Avatar', () => {
  it('with a photo: the versioned image, cropped in a circle, over the initials (no layout shift)', () => {
    const html = renderToStaticMarkup(createElement(Avatar, { user: USER, className: 'size-11' }));
    const [img] = imgs(html);
    expect(img?.src).toBe(PHOTO_SRC);
    expect(img?.tag).toMatch(/object-cover/);
    expect(img?.tag).toMatch(/rounded-full/);
    expect(img?.tag).toMatch(/absolute inset-0 size-full/);
    expect(html).toContain('size-11'); // the circle keeps its size whatever the image does
    expect(html).toContain('>سا<'); // initials underneath while it loads or if it fails
    expect(avatars(html)).toEqual(['loading']);
  });

  it('without a photo: the initials only, no image request', () => {
    const html = renderToStaticMarkup(createElement(Avatar, { user: NO_PHOTO }));
    expect(imgs(html)).toEqual([]);
    expect(avatars(html)).toEqual(['none']);
    expect(renderToStaticMarkup(createElement(Avatar, { user: { ...NO_PHOTO, displayName: null, fullName: 'Sara Mahmoud' } }))).toContain('>SM<');
    expect(renderToStaticMarkup(createElement(Avatar, { user: { ...NO_PHOTO, displayName: null, fullName: null } }))).toContain('>SA<');
  });

  it('the URL changes with every upload (no stale photo) and is null without one', () => {
    expect(avatarUrl('1')).toBe('/api/account/avatar?v=1');
    expect(avatarUrl('2')).not.toBe(avatarUrl('1'));
    expect(avatarUrl(null)).toBeNull();
    expect(avatarUrl(undefined)).toBeNull();
  });
});

describe('every place that shows the account uses the photo', () => {
  const more = (user: AccountProfile) => render(createElement(MorePanel, { onClose: () => undefined, onSearch: () => undefined, theme: { dark: true, set: () => undefined } }), user);

  it('the phone «المزيد» card shows the uploaded photo, not the generic icon (regression)', () => {
    const html = more(USER);
    expect(imgs(html).map((i) => i.src)).toContain(PHOTO_SRC);
    expect(html).toContain('سارة');
    expect(html).not.toContain('lucide-user-round"');
  });

  it('the «المزيد» card without a photo shows the initials', () => {
    const html = more(NO_PHOTO);
    expect(imgs(html).map((i) => i.src)).not.toContain(PHOTO_SRC);
    expect(avatars(html)).toContain('none');
  });

  it('Settings → Account and the desktop sidebar show the same photo', () => {
    expect(imgs(render(createElement(AccountSection), USER, '/settings/account')).map((i) => i.src)).toContain(PHOTO_SRC);
    const sidebar = render(createElement(SidebarContent), USER);
    expect(imgs(sidebar).map((i) => i.src)).toContain(PHOTO_SRC);
    expect(sidebar).toContain('href="/settings/account"');
  });
});
