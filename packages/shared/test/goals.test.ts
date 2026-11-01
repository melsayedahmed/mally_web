import { describe, expect, it } from 'vitest';
import { type GoalEntryFacts, type GoalFacts, goalFigures } from '../src/goals';

const goal = (over: Partial<GoalFacts> = {}): GoalFacts => ({ targetAmount: '12000.00', targetDate: '2027-01-01', status: 'active', startDate: '2026-01-01', ...over });
const c = (amount: string, date: string): GoalEntryFacts => ({ kind: 'contribution', amount, date });
const w = (amount: string, date: string): GoalEntryFacts => ({ kind: 'withdrawal', amount, date });

describe('goal figures', () => {
  it('saved, remaining and progress, never below zero remaining; progress may pass 100%', () => {
    expect(goalFigures(goal(), [c('3000', '2026-02-01'), w('500', '2026-03-01')], '2026-07-01')).toMatchObject({ saved: '2500.00', remaining: '9500.00', percent: '20.83', reached: false });
    expect(goalFigures(goal(), [c('15000', '2026-02-01')], '2026-07-01')).toMatchObject({ saved: '15000.00', remaining: '0.00', percent: '125.00', reached: true, requiredDaily: null, projectedDate: null });
  });

  it('the pace to the date is rounded up; none without a date, once passed or when not active', () => {
    // 9000 left over 184 days (Jul 1 → Jan 1): 48.92 a day (48.913… up); 184 days ≈ 7 average months → 1285.72.
    const f = goalFigures(goal(), [c('3000', '2026-02-01')], '2026-07-01');
    expect(f.daysLeft).toBe(184);
    expect(f.requiredDaily).toBe('48.92');
    expect(f.requiredMonthly).toBe('1285.72');
    expect(goalFigures(goal({ targetDate: null }), [], '2026-07-01')).toMatchObject({ daysLeft: null, requiredDaily: null, requiredMonthly: null });
    expect(goalFigures(goal({ targetDate: '2026-06-01' }), [], '2026-07-01')).toMatchObject({ daysLeft: -30, requiredDaily: null });
    expect(goalFigures(goal({ status: 'paused' }), [], '2026-07-01').requiredDaily).toBeNull();
    // Due today: all of what is left, now.
    expect(goalFigures(goal({ targetDate: '2026-07-01' }), [], '2026-07-01').requiredDaily).toBe('12000.00');
  });

  it('projects from the average saving so far and says whether that is on track', () => {
    // 6000 saved over 181 days (Jan 1 → Jun 30 inclusive): 33.149…/day; 6000 left → 181 days → 2026-12-28, before the date.
    const f = goalFigures(goal(), [c('3000', '2026-02-01'), c('3000', '2026-05-01')], '2026-06-30');
    expect(f.projectedDate).toBe('2026-12-28');
    expect(f.onTrack).toBe(true);
    expect(f.averageMonthly).toBe('1008.98');
    // Too little history: no projection.
    expect(goalFigures(goal({ startDate: '2026-06-28' }), [c('100', '2026-06-28')], '2026-06-30')).toMatchObject({ projectedDate: null, onTrack: null, averageMonthly: null });
  });

  it('milestones remember when they were reached, and are lost again after a withdrawal', () => {
    const f = goalFigures(goal(), [c('3000', '2026-02-01'), c('3500', '2026-03-01'), w('1000', '2026-04-01')], '2026-07-01');
    expect(f.milestones.map((m) => [m.percent, m.amount, m.reached, m.reachedOn])).toEqual([
      [25, '3000.00', true, '2026-02-01'],
      [50, '6000.00', false, null],
      [75, '9000.00', false, null],
      [100, '12000.00', false, null],
    ]);
    expect(f.milestones[1]!.expectedOn).not.toBeNull();
  });
});
