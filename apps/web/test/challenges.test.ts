/**
 * Challenge cards: category, difficulty, reward, progress (accessible),
 * remaining time and period dates; completed state. The center itself is
 * checked in a real browser at 390px / 1366px, RTL, light and dark.
 */
import type { ChallengeState } from '@pfm/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChallengeCard } from '../src/features/gamification/challenges';

const base: ChallengeState = {
  key: 'track_week',
  kind: 'weekly',
  title: 'تابع أسبوعك',
  description: 'سجّل مصروفاتك في 7 أيام مختلفة هذا الأسبوع.',
  category: 'spending',
  difficulty: 'hard',
  startsOn: '2026-10-10',
  progress: 3,
  target: 7,
  unit: 'يوم',
  xp: 150,
  periodKey: '2026-10-10',
  endsOn: '2026-10-16',
  daysLeft: 4,
  completed: false,
  completedAt: null,
  settlesAfterPeriod: false,
};
const render = (c: ChallengeState) => renderToStaticMarkup(createElement(ChallengeCard, { c }));

describe('challenge card', () => {
  it('shows category, difficulty, reward, progress and the time left', () => {
    const html = render(base);
    expect(html).toContain('المصروفات');
    expect(html).toContain('صعب');
    expect(html).toContain('+150');
    expect(html).toContain('3 / 7 يوم · 42%');
    expect(html).toContain('متبقٍ 4 أيام');
    expect(html).toMatch(/role="progressbar"[^>]*aria-valuenow="42"|aria-valuenow="42"[^>]*role="progressbar"/);
    expect(html).toContain('aria-label="تابع أسبوعك"');
  });

  it('completed: marked done, no time left; month-settled challenges explain when they are judged', () => {
    const done = render({ ...base, progress: 7, completed: true, completedAt: '2020-01-01T10:00:00.000Z' });
    expect(done).toContain('مكتمل');
    expect(done).not.toContain('متبقٍ');
    expect(done).not.toContain('animate-pop-in'); // celebration only right after completion
    const settles = render({ ...base, key: 'monthly_saver', kind: 'monthly', settlesAfterPeriod: true });
    expect(settles).toContain('يُحتسب عند نهاية الشهر');
  });
});
