/**
 * Floating quick-action menu: accessible closed state, nothing rendered while
 * hidden (a dialog or the drawer is open), keyboard navigation that wraps, and
 * that it is mounted only inside the signed-in app shell (never on the
 * sign-in, registration, reset or onboarding screens). Interaction in a real
 * browser (open/close, Escape, outside click, each action opening its form,
 * 390px/1366px, RTL, both themes) is checked against the running app.
 */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FloatingActionMenu, menuKeyTarget } from '../src/components/ui/FloatingActionMenu';

const actions = ['income', 'expense', 'transfer'].map((key) => ({ key, label: key, icon: null, tone: '', onSelect: () => {} }));
const render = (hidden?: boolean) => renderToStaticMarkup(createElement(FloatingActionMenu, { label: 'إضافة سريعة', actions, hidden }));

describe('floating action button', () => {
  it('is a labelled, closed menu button fixed at the bottom-left above the content', () => {
    const html = render();
    const button = /<button[^>]*>/.exec(html)![0];
    expect(button).toContain('aria-label="إضافة سريعة"');
    expect(button).toContain('aria-haspopup="menu"');
    expect(button).toContain('aria-expanded="false"');
    expect(button).toContain('type="button"');
    // Touch-friendly 56px target, a visible keyboard focus ring.
    expect(button).toMatch(/size-14/);
    expect(button).toMatch(/focus-visible:ring-4/);
    // The inline end (bottom-left in Arabic, mirrored in English), above the page (z-40) and under dialogs (z-50), clear of the notch.
    const root = /<div[^>]*>/.exec(html)![0];
    expect(root).toMatch(/\bfixed\b/);
    expect(root).toMatch(/\bend-4\b/);
    expect(root).toMatch(/\bz-40\b/);
    expect(root).toContain('safe-area-inset-bottom');
    expect(root).toContain('print:hidden');
    // Closed: no menu in the page.
    expect(html).not.toContain('role="menu"');
  });

  it('renders nothing while hidden', () => {
    expect(render(true)).toBe('');
  });
});

describe('menu keyboard navigation', () => {
  it.each([
    ['ArrowDown', 0, 1],
    ['ArrowDown', 2, 0],
    ['ArrowUp', 0, 2],
    ['ArrowUp', 2, 1],
    ['Home', 2, 0],
    ['End', 0, 2],
    ['a', 1, null],
    ['Tab', 1, null],
  ] as const)('%s from %i → %s', (key, from, to) => {
    expect(menuKeyTarget(key, from, 3)).toBe(to);
  });
});

describe('where it appears', () => {
  const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');

  it('only the signed-in app shell mounts it', () => {
    expect(src('components/layout/AppShell.tsx')).toContain('<QuickActions');
    for (const page of ['pages/auth/LoginPage.tsx', 'pages/auth/RegisterPage.tsx', 'pages/auth/ForgotPasswordPage.tsx', 'pages/auth/ResetPasswordPage.tsx', 'pages/OnboardingPage.tsx']) {
      expect(src(page), page).not.toMatch(/QuickActions|AppShell/);
    }
    // Public routes and onboarding sit outside the shell (PrivateApp).
    const app = src('App.tsx');
    const shell = app.indexOf('<Route element={<PrivateApp />}>');
    for (const path of ['login', 'register', 'forgot-password', 'reset-password', 'verify-email', 'onboarding']) {
      expect(app.indexOf(`path="${path}"`), path).toBeLessThan(shell);
    }
  });

  it('opens the existing forms (no duplicated transaction logic)', () => {
    const qa = src('features/quick-actions/QuickActions.tsx');
    for (const form of ['TransactionFormModal', 'TransferFormModal', 'SettlementFormModal']) expect(qa).toContain(`import { ${form} }`);
    expect(qa).not.toMatch(/api\.(post|patch|put)|useMutation/);
  });
});
