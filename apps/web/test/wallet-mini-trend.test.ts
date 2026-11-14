/**
 * Wallet card mini trend (static markup): the line follows the balances, the
 * percentage with its sign and arrow (never colour alone), the neutral and
 * unavailable states with no invented figure, a shorter history labelled
 * "since", one screen-reader sentence, the same row height in every state,
 * privacy mode, Arabic RTL and English LTR. Illustrative data only.
 */
import { type WalletTrend, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { MiniTrend, sparklinePaths, trendPercentText, trendSentence } from '../src/features/wallets/MiniTrend';
import { bindPrivacyAccount, setAmountsHidden } from '../src/lib/privacy';

const days = (n: number, from = 1000, step = 10) => Array.from({ length: n }, (_, i) => ({ date: `2026-10-${String(10 + i).padStart(2, '0')}`, balance: (from + i * step).toFixed(2) }));
const trend = (over: Partial<WalletTrend> = {}): WalletTrend => ({
  walletId: 1,
  currency: 'EGP',
  days: 30,
  start: '2026-10-10',
  end: '2026-11-09',
  coverage: 'full',
  points: days(5),
  startBalance: '1000.00',
  endBalance: '1040.00',
  change: '40.00',
  direction: 'up',
  percent: '4.00',
  ...over,
});
const html = (t: WalletTrend | undefined, loading = false) => renderToStaticMarkup(createElement(MiniTrend, { trend: t, loading }));
const plain = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/[‎‏]/g, '').replace(/\s+/g, ' ');
const lang = (l: 'ar' | 'en') => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: l }));
afterEach(() => {
  lang('ar');
  setAmountsHidden(false);
});

describe('the line', () => {
  it('rising values go up (smaller y), scaled to the series, ending at the right edge', () => {
    const p = sparklinePaths([1, 2, 3])!;
    expect(p.line).toBe('M0.00,26.00 L50.00,14.00 L100.00,2.00');
    expect(p.area.endsWith('L100,28 L0,28 Z')).toBe(true);
  });
  it('a flat series sits in the middle; negative balances scale the same way', () => {
    expect(sparklinePaths([5, 5, 5])!.line).toBe('M0.00,14.00 L50.00,14.00 L100.00,14.00');
    expect(sparklinePaths([-300, -100])!.line).toBe('M0.00,26.00 L100.00,2.00');
  });
  it('no line from fewer than two points or a broken value', () => {
    expect(sparklinePaths([1])).toBeNull();
    expect(sparklinePaths([1, Number.NaN])).toBeNull();
  });
});

describe('the percentage', () => {
  it('signed, with two decimals; tiny changes are not shown as zero; none when not meaningful', () => {
    expect(trendPercentText({ percent: '6.25', direction: 'up' })).toBe('+6.25%');
    expect(trendPercentText({ percent: '-6.25', direction: 'down' })).toBe('−6.25%');
    expect(trendPercentText({ percent: '0.00', direction: 'flat' })).toBe('0.00%');
    expect(trendPercentText({ percent: '0.00', direction: 'up' })).toBe('+<0.01%');
    expect(trendPercentText({ percent: '1234567.50', direction: 'up' })).toBe('+1,234,567.50%');
    expect(trendPercentText({ percent: null, direction: 'up' })).toBeNull();
  });
});

describe('the card row', () => {
  it('rising: green line, up arrow, "+" and the period; one sentence for screen readers', () => {
    const out = html(trend());
    expect(out).toContain('data-trend="up"');
    expect(out).toContain('text-emerald-600');
    expect(out).toContain('lucide-arrow-up-right');
    expect(plain(out)).toContain('+4.00%');
    expect(plain(out)).toContain('آخر 30 يومًا');
    expect(out).toContain('<span class="sr-only">ارتفع الرصيد بنسبة +4.00% في آخر 30 يومًا.</span>');
    expect(out).toMatch(/<svg[^>]*aria-hidden="true"/);
    expect(out).not.toMatch(/<animate|transition/); // nothing animates
  });

  it('falling: red, down arrow, "−"', () => {
    const out = html(trend({ direction: 'down', percent: '-12.50', change: '-125.00', points: days(5, 1000, -25) }));
    expect(out).toContain('text-rose-600');
    expect(out).toContain('lucide-arrow-down-right');
    expect(plain(out)).toContain('−12.50%');
    expect(out).toContain('انخفض الرصيد بنسبة −12.50% في آخر 30 يومًا.');
  });

  it('unchanged: neutral, a dash icon, 0.00%', () => {
    const out = html(trend({ direction: 'flat', percent: '0.00', change: '0.00', points: days(5, 500, 0) }));
    expect(out).toContain('text-slate-400');
    expect(out).toContain('lucide-minus');
    expect(plain(out)).toContain('0.00%');
    expect(out).toContain('الرصيد بلا تغيير في آخر 30 يومًا.');
  });

  it('zero start: the direction, with "—" instead of a percentage', () => {
    const out = html(trend({ startBalance: '0.00', percent: null, points: days(5, 0, 50) }));
    expect(plain(out)).toContain('—');
    expect(plain(out)).not.toMatch(/Infinity|NaN|%/);
    expect(out).toContain('ارتفع الرصيد في آخر 30 يومًا.');
  });

  it('unchanged at zero all along: "no change" in words, no dash or percentage', () => {
    const out = html(trend({ direction: 'flat', percent: null, startBalance: '0.00', change: '0.00', points: days(5, 0, 0) }));
    expect(plain(out)).toContain('بدون تغيير');
    expect(plain(out)).not.toMatch(/—|%/);
  });

  it('opened during the period: "since" its opening date, no percentage', () => {
    const out = html(trend({ coverage: 'partial', percent: null, points: days(3) }));
    expect(plain(out)).toContain('منذ 10 أكتوبر');
    expect(out).toContain('ارتفع الرصيد منذ فتحها في 10 أكتوبر.');
  });

  it('no history, or the trends could not load: a quiet label, no line, no figure', () => {
    for (const t of [trend({ coverage: 'unavailable', points: [], direction: null, percent: null }), undefined]) {
      const out = html(t);
      expect(out).toContain('data-trend="unavailable"');
      expect(out).not.toContain('<svg viewBox');
      expect(plain(out)).toContain('لا يتوفر سجل كافٍ للاتجاه');
      expect(plain(out)).not.toMatch(/%/);
    }
  });

  it('every state keeps the same row height (no jump when the trends arrive)', () => {
    for (const out of [html(undefined, true), html(trend()), html(undefined)]) expect(out).toMatch(/^<span class="mt-2 flex h-7 items-center gap-2/);
  });

  it('privacy mode: the line blurred, the percentage masked, the sentence says it is hidden', () => {
    bindPrivacyAccount(1);
    setAmountsHidden(true);
    const out = html(trend());
    expect(out).toContain('blur-[3px]');
    expect(plain(out)).not.toContain('4.00');
    expect(out).toContain('اتجاه الرصيد مخفي لأن المبالغ مخفية.');
  });

  it('English: the same row in English; the chart and figures keep left-to-right order, the rest follows the page direction', () => {
    registerTranslations('en', en);
    lang('en');
    const out = html(trend());
    expect(plain(out)).toContain('Last 30 days');
    expect(out).toContain('Balance up +4.00% in the last 30 days.');
    expect(out).toContain('<span dir="ltr">+4.00%</span>');
    expect(out).toContain('ms-auto'); // logical side: the figure sits at the end in Arabic and English
    expect(out).not.toMatch(/\b(ml|mr|pl|pr|left|right)-/);
    expect(trendSentence(trend({ coverage: 'partial', percent: null }), false)).toBe('Balance up since it opened on 10 Oct.');
    expect(plain(html(undefined))).toContain('Not enough history for a trend');
  });
});

describe('the wide line (the «اتجاه الرصيد» card on phones)', () => {
  const wide = (t: WalletTrend | undefined, loading = false) => renderToStaticMarkup(createElement(MiniTrend, { trend: t, loading, wide: true }));
  it('fills the width with the same line, figure and period; the default stays the small card sparkline', () => {
    const a = wide(trend());
    const b = html(trend());
    expect(a).toMatch(/<svg[^>]*class="[^"]*flex-1/);
    expect(a).not.toContain('w-24');
    expect(b).toContain('h-7 w-24 shrink-0');
    // Same paths, same words: only the size differs.
    expect(a.match(/ d="[^"]+"/g)).toEqual(b.match(/ d="[^"]+"/g));
    expect(plain(a)).toBe(plain(b));
  });
  it('keeps the loading and not-enough-history states', () => {
    expect(wide(undefined, true)).toContain('flex-1');
    expect(plain(wide(undefined))).toBe(plain(html(undefined)));
  });
});
