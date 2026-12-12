/**
 * Bank certificates → upcoming returns: every return shows its full due date
 * (day, month and year) in the interface language; overdue ones come first,
 * as the server orders them, and say "overdue" in words as well as colour.
 * Layout on phones and desktops is checked against the running app.
 */
import { type UpcomingCertificateReturn, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { UpcomingReturnsList } from '../src/features/certificates/UpcomingReturns';

registerTranslations('en', en);

const ret = (returnId: number, dueDate: string, overdue: boolean, sequence = returnId): UpcomingCertificateReturn => ({
  certificateId: 1,
  certificateNumber: 'C-7',
  returnId,
  sequence,
  dueDate,
  expectedAmount: '718.75',
  destinationWalletId: null,
  destinationWalletName: null,
  overdue,
});
// The server's order: overdue first (oldest first), then the nearest upcoming ones — across a year boundary.
const RETURNS = [ret(1, '2026-09-12', true), ret(2, '2026-10-12', true), ret(3, '2026-12-12', false), ret(4, '2027-01-12', false)];

function render(lang: 'ar' | 'en') {
  setMoneyDisplayResolver(() => ({ currency: 'EGP', lang }));
  return renderToStaticMarkup(createElement(UpcomingReturnsList, { returns: RETURNS, onReceive: () => {} }));
}
const rows = (html: string) => html.split('<li').slice(1);
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));

describe('upcoming certificate returns', () => {
  it('English: the full date with its year, day before month', () => {
    const r = rows(render('en')).map(text);
    expect(r[0]).toContain('12 September 2026');
    expect(r[1]).toContain('12 October 2026');
    expect(r[2]).toContain('12 December 2026');
    expect(r[3]).toContain('12 January 2027');
  });

  it('Arabic: the full date with its year, in Latin digits', () => {
    const r = rows(render('ar')).map(text);
    expect(r[0]).toContain('12 سبتمبر 2026');
    expect(r[3]).toContain('12 يناير 2027');
    // Written in the page's direction: a left-to-right date would read "12 2026 سبتمبر" in Arabic.
    expect(render('ar')).not.toMatch(/<time[^>]*class="[^"]*\bnum\b/);
  });

  it('keeps the order it is given: overdue first, then the nearest', () => {
    const dates = [...render('en').matchAll(/<time dateTime="([^"]+)"/g)].map((m) => m[1]);
    expect(dates).toEqual(['2026-09-12', '2026-10-12', '2026-12-12', '2027-01-12']);
  });

  it('an overdue return says so — in words, not colour alone — and only an overdue one', () => {
    for (const [lang, word] of [
      ['en', 'Overdue'],
      ['ar', 'متأخر'],
    ] as const) {
      const r = rows(render(lang));
      expect(r.slice(0, 2).every((row) => text(row).includes(word) && row.includes('data-overdue="true"') && row.includes('text-rose-700'))).toBe(true);
      expect(r.slice(2).some((row) => text(row).includes(word) || row.includes('data-overdue'))).toBe(false);
    }
  });

  it('stays compact: the date and the badge wrap under the name, the amount and button never shrink', () => {
    const row = rows(render('en'))[0]!;
    expect(row).toMatch(/flex-wrap/);
    expect(row).toMatch(/min-w-0 flex-1/);
    expect((row.match(/shrink-0/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });
});

describe('«استلام» only once a return is due', () => {
  it('a return due today or overdue can be received; one not due yet cannot', async () => {
    const { isReturnDue } = await import('../src/features/certificates/display');
    expect(isReturnDue('2026-12-12', '2026-12-12')).toBe(true);
    expect(isReturnDue('2026-11-01', '2026-12-12')).toBe(true);
    expect(isReturnDue('2026-12-13', '2026-12-12')).toBe(false);
  });

  it('the list shows the button on due returns only', () => {
    const tomorrow = new Date(Date.now() + 86_400_000 * 40).toISOString().slice(0, 10);
    const html = renderToStaticMarkup(createElement(UpcomingReturnsList, { returns: [ret(1, '2026-01-12', true), ret(2, tomorrow, false)], onReceive: () => {} }));
    const [due, later] = rows(html).map(text);
    expect(due).toContain('استلام');
    expect(later).not.toContain('استلام');
  });
});
