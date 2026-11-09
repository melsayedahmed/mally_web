/**
 * First-use hints (web side): when a hint may appear (account state known,
 * not seen before, the feature tour not due or replayed), one at a time,
 * remembered once (at once in the cache, then on the account), nothing
 * rendered before that decision; the texts in both languages and the
 * inline, accessible markup. Persistence per account is tested in the API
 * (workspace.test.ts); the full flow in a real browser.
 */
import { FIRST_USE_HINTS, type GettingStartedState, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FirstUseHint, HINT_TEXTS, HintCard } from '../src/features/hints/FirstUseHint';
import { useRememberHint } from '../src/features/getting-started/GettingStarted';
import { claimHintSlot, releaseHintSlot, shouldShowHint } from '../src/lib/first-use-hints';

// The spy only records calls; the answer comes from a plain function (a rejecting spy fails the test even when the code catches it).
const patch = vi.fn();
let answer: () => Promise<unknown> = () => Promise.resolve(null);
vi.mock('../src/lib/api', async (original) => ({
  ...((await original()) as object),
  api: {
    get: vi.fn(),
    patch: (...a: unknown[]) => {
      patch(...a);
      return answer();
    },
  },
}));

const KEY = ['getting-started'];
const gs = (over: Partial<GettingStartedState> = {}): GettingStartedState => ({
  steps: { wallet: true, income: true, expense: true, budget: false, record: false },
  done: 3,
  total: 5,
  complete: false,
  dismissed: false,
  showChecklist: true,
  showTour: false,
  tourSeen: true,
  hintsSeen: [],
  ...over,
});

beforeEach(() => patch.mockReset());
afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));

describe('when a hint may appear', () => {
  it('the first visit: yes; once shown before: never again', () => {
    expect(shouldShowHint('wallets', gs(), false)).toBe(true);
    expect(shouldShowHint('wallets', gs({ hintsSeen: ['wallets'] }), false)).toBe(false);
    expect(shouldShowHint('budgets', gs({ hintsSeen: ['wallets'] }), false)).toBe(true); // only that hint
  });

  it('not before the account’s state is known, and not while the feature tour is due or replayed', () => {
    expect(shouldShowHint('wallets', undefined, false)).toBe(false);
    expect(shouldShowHint('wallets', gs({ showTour: true }), false)).toBe(false);
    expect(shouldShowHint('wallets', gs(), true)).toBe(false);
  });

  it('one hint on screen at a time', () => {
    expect(claimHintSlot('investments')).toBe(true);
    expect(claimHintSlot('investments')).toBe(true); // the same hint re-rendering
    expect(claimHintSlot('intelligence')).toBe(false);
    releaseHintSlot('intelligence'); // not the holder: nothing changes
    expect(claimHintSlot('intelligence')).toBe(false);
    releaseHintSlot('investments');
    expect(claimHintSlot('intelligence')).toBe(true);
    releaseHintSlot('intelligence');
  });

  it('nothing is rendered before the decision (no flash on loading, error or a visit already seen)', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
    qc.setQueryData(KEY, gs());
    const render = (ready: boolean) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(FirstUseHint, { id: 'wallets', ready }))));
    expect(render(false)).toBe('');
    expect(render(true)).toBe(''); // decided in an effect after the content is on screen
    expect(patch).not.toHaveBeenCalled();
  });
});

describe('remembering a hint', () => {
  function withRemember(qc: QueryClient) {
    let remember!: ReturnType<typeof useRememberHint>;
    function Probe() {
      remember = useRememberHint();
      return null;
    }
    renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(Probe)));
    return remember;
  }

  it('at once in the cache (a quick return doesn’t show it again), then on the account, only once', async () => {
    const qc = new QueryClient();
    qc.setQueryData(KEY, gs({ hintsSeen: ['reports'] }));
    answer = () => Promise.resolve(gs({ hintsSeen: ['reports', 'wallets'], dismissed: true }));
    const remember = withRemember(qc);
    remember('wallets');
    expect(qc.getQueryData<GettingStartedState>(KEY)!.hintsSeen).toEqual(['reports', 'wallets']);
    remember('wallets'); // shown again in the same session (another mount): no second request
    expect(patch).toHaveBeenCalledOnce();
    expect(patch).toHaveBeenCalledWith('/getting-started', { hintSeen: 'wallets' }); // the id only
    await vi.waitFor(() => expect(qc.getQueryData<GettingStartedState>(KEY)!.dismissed).toBe(true)); // the server’s state wins
  });

  it('a failed save keeps it hidden for this session, without an error', async () => {
    const qc = new QueryClient();
    qc.setQueryData(KEY, gs());
    answer = () => Promise.reject(new Error('offline'));
    withRemember(qc)('loans');
    await new Promise((r) => setTimeout(r, 0));
    expect(qc.getQueryData<GettingStartedState>(KEY)!.hintsSeen).toEqual(['loans']);
  });

  it('another account (a fresh session cache) has its own state', () => {
    const a = new QueryClient();
    a.setQueryData(KEY, gs({ hintsSeen: ['wallets'] }));
    const b = new QueryClient();
    b.setQueryData(KEY, gs());
    expect(shouldShowHint('wallets', a.getQueryData(KEY), false)).toBe(false);
    expect(shouldShowHint('wallets', b.getQueryData(KEY), false)).toBe(true);
  });
});

describe('texts and markup', () => {
  it('every hint has a short Arabic text and an English one', () => {
    registerTranslations('en', en);
    for (const id of FIRST_USE_HINTS) {
      setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' }));
      const ar = HINT_TEXTS[id]();
      setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
      const english = HINT_TEXTS[id]();
      expect(ar).toMatch(/[؀-ۿ]/);
      expect(english).not.toMatch(/[؀-ۿ]/);
      expect(ar.split(/[.!؟]\s/).length).toBeLessThanOrEqual(2); // one or two sentences
      expect(english.split(/[.!?]\s/).length).toBeLessThanOrEqual(2);
    }
    expect(HINT_TEXTS['strategy-lab']()).toContain('do not guarantee');
  });

  it('an inline, labelled note with a real "Got it" button; no dialog, no overlay, logical spacing, themed', () => {
    const ar = renderToStaticMarkup(createElement(HintCard, { text: 'نص', onDismiss: () => undefined }));
    expect(ar).toMatch(/^<aside aria-labelledby="[^"]+" data-hint="/);
    expect(ar).toContain('<button type="button"');
    expect(ar).toContain('فهمت');
    expect(ar).toContain('class="sr-only">تلميح');
    expect(ar).not.toMatch(/role="dialog"|aria-modal|fixed|absolute|tabindex/);
    expect(ar).not.toMatch(/\b(ml|mr|pl|pr|left|right)-/);
    expect(ar).toContain('dark:');
    expect(ar).toContain('animate-fade-in'); // the app's short fade, stilled by the global reduced-motion rule

    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const english = renderToStaticMarkup(createElement(HintCard, { text: 'Text', onDismiss: () => undefined }));
    expect(english).toContain('Got it');
    expect(english).toContain('Tip');
  });
});
