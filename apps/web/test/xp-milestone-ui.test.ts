/** The progress header shows the next XP milestone, its bonus and what is left, in Arabic and English; nothing when none is configured. */
import { type GamificationSummary, levelInfo, registerTranslations, setMoneyDisplayResolver, tIn, xpActionLabel } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { ProfileHeader } from '../src/features/gamification/sections';

const summary = (milestone: GamificationSummary['milestone']) =>
  ({
    level: levelInfo(1750),
    milestone,
    streak: { current: 0, best: 0, activeToday: false, lastDay: null, nextMilestone: 3 },
    league: { league: 'bronze', label: 'برونزي', period: '2026-10', periodLabel: 'أكتوبر 2026', periodXp: 0, rank: null, members: 0, endsOn: '2026-10-31' },
    achievements: [],
  }) as unknown as GamificationSummary;

const render = (s: GamificationSummary) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(ProfileHeader, { s })));

afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));

describe('XP milestone progress', () => {
  it('Arabic: next milestone, bonus, remaining and a progress bar', () => {
    const html = render(summary({ previous: 1000, next: 2500, bonus: 200, progressPercent: 50 }));
    expect(html).toContain('data-xp-milestone');
    expect(html).toMatch(/المرحلة التالية 2,500 نقطة · مكافأة 200 نقطة · باقي 750/);
    // The card keeps streak, league and achievements; the month's points tile is gone.
    expect(html).toContain('السلسلة');
    expect(html).toContain('الدوري');
    expect(html).toContain('الإنجازات');
    expect(html).not.toContain('نقاط الشهر');
    expect(xpActionLabel('daily_gold_prices')).toBe('تحديث أسعار الذهب');
  });

  it('English, and nothing when there is no milestone', () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const html = render(summary({ previous: 1000, next: 2500, bonus: 200, progressPercent: 50 }));
    expect(html).toContain('Next milestone 2,500 XP · bonus 200 XP · 750 to go');
    expect(html).not.toMatch(/نقاط الشهر|The month's points/);
    expect(render(summary(null))).not.toContain('data-xp-milestone');
    for (const a of ['daily_stock_prices', 'daily_gold_prices', 'xp_milestone']) expect(tIn('en', xpActionLabel(a))).not.toMatch(/[؀-ۿ]/);
  });
});
