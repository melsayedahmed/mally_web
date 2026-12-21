/** «السلسلة»: the run and what to do today, the goals reached and next, and the month's active days on the calendar. */
import { type StreakDetail, registerTranslations, setMoneyDisplayResolver, today } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { Goals, Hero, MonthCalendar } from '../src/pages/StreakPage';

const month = today().slice(0, 7);
const detail = (o: Partial<StreakDetail> = {}): StreakDetail => ({
  current: 8,
  best: 12,
  activeToday: false,
  lastDay: null,
  nextMilestone: 14,
  startedOn: null,
  goals: [3, 7, 14, 30, 60, 100].map((d, i) => ({ days: d, reached: d <= 8, xp: i === 0 ? null : d * 10 })),
  month,
  activeDays: [`${month}-01`, `${month}-02`],
  totalActiveDays: 40,
  firstActiveDay: `${month}-01`,
  ...o,
});
const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(MemoryRouter, null, el));

afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));

describe('streak page', () => {
  it('the run, and what to do today: continue, kept, or start again', () => {
    expect(html(createElement(Hero, { s: detail() }))).toContain('سجّل أي عملية مالية النهارده عشان توصل 9.');
    expect(html(createElement(Hero, { s: detail() }))).toContain('أيام متتالية');
    expect(html(createElement(Hero, { s: detail({ activeToday: true }) }))).toContain('السلسلة مكمّلة');
    const none = html(createElement(Hero, { s: detail({ current: 0 }) }));
    expect(none).toContain('تبدأ سلسلة جديدة');
    expect(none).toContain('يوماً متتالياً');
  });

  it('goals: reached ones marked, each milestone’s points, none for the first', () => {
    const g = html(createElement(Goals, { s: detail() }));
    expect(g).toContain('هدف 3 يوم — تحقق');
    expect(g).toContain('هدف 7 يوم — تحقق');
    expect(g).toContain('aria-label="هدف 14 يوم"');
    expect(g).toContain('+140');
    expect(g).not.toContain('+30<');
  });

  it('the calendar marks the active days; back stops at the first active month, forward at this month', () => {
    const c = html(createElement(MonthCalendar, { s: detail(), month, onMonth: () => {}, loading: false }));
    expect(c).toContain(`aria-label="${month}-01 — نشط"`);
    expect(c).toContain(`aria-label="${month}-02 — نشط"`);
    expect(c).not.toContain(`aria-label="${month}-03 — نشط"`);
    expect((c.match(/disabled=""/g) ?? []).length).toBe(2);
  });

  it('English', () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const h = html(createElement(Hero, { s: detail() }));
    expect(h).toContain('Record any money activity today to reach 9.');
    expect(h).toContain('days in a row');
    expect(html(createElement(Goals, { s: detail() }))).toContain('Your goals');
  });
});
