import { describe, expect, it } from 'vitest';
import { ACHIEVEMENTS, CHALLENGES, JOURNEY_STAGES, LEVEL_THRESHOLDS, MAX_LEVEL, levelInfo, stageForLevel, xpActionLabel, xpForLevel } from '../src';

describe('levels', () => {
  it('thresholds follow the progressive curve (+100, +150, +200 … per level)', () => {
    expect([1, 2, 3, 4, 5, 6].map(xpForLevel)).toEqual([0, 100, 250, 450, 700, 1000]);
    expect(LEVEL_THRESHOLDS).toHaveLength(MAX_LEVEL);
    for (let i = 2; i < LEVEL_THRESHOLDS.length; i++) {
      expect(LEVEL_THRESHOLDS[i]! - LEVEL_THRESHOLDS[i - 1]!).toBeGreaterThan(LEVEL_THRESHOLDS[i - 1]! - LEVEL_THRESHOLDS[i - 2]!);
    }
  });

  it('level, XP to next level and progress at the boundaries', () => {
    expect(levelInfo(0)).toMatchObject({ level: 1, title: 'مبتدئ', xpToNext: 100, progressPercent: 0 });
    expect(levelInfo(99)).toMatchObject({ level: 1, xpToNext: 1, progressPercent: 99 });
    expect(levelInfo(100)).toMatchObject({ level: 2, title: 'متتبّع الأموال', levelStartXp: 100, nextLevelXp: 250, xpToNext: 150, progressPercent: 0 });
    expect(levelInfo(xpForLevel(12) + 1)).toMatchObject({ level: 12, title: 'واضع الأهداف' });
    expect(levelInfo(xpForLevel(17))).toMatchObject({ level: 17, title: 'المخطّط المالي' });
    expect(levelInfo(10_000_000)).toMatchObject({ level: MAX_LEVEL, title: 'الخبير المالي', nextLevelXp: null, xpToNext: 0, progressPercent: 100 });
    expect(levelInfo(-5).level).toBe(1);
  });

  it('every level has a journey stage title; stages are ordered', () => {
    for (let l = 1; l <= MAX_LEVEL; l++) expect(stageForLevel(l).title).toBeTruthy();
    expect(JOURNEY_STAGES.map((s) => s.fromLevel)).toEqual([...JOURNEY_STAGES.map((s) => s.fromLevel)].sort((a, b) => a - b));
  });
});

describe('catalog', () => {
  it('keys are unique and valid rule names; labels exist for challenge and achievement rewards', () => {
    for (const list of [ACHIEVEMENTS.map((a) => a.key), CHALLENGES.map((c) => c.key)]) {
      expect(new Set(list).size).toBe(list.length);
      for (const k of list) expect(k).toMatch(/^[a-z0-9_]+$/);
    }
    expect(xpActionLabel('challenge_track_week')).toBe('تحدٍّ: تابع أسبوعك');
    expect(xpActionLabel('achievement_gold_collector')).toBe('إنجاز: جامع الذهب');
    expect(xpActionLabel('gold_created')).toBe('إضافة ذهب أو فضة');
  });

  it('no achievement or challenge is based on an amount of money', () => {
    const metrics = [...ACHIEVEMENTS.map((a) => a.metric), ...CHALLENGES.map((c) => c.metric)];
    for (const m of metrics) expect(m).not.toMatch(/balance|netWorth|wealth|amount|value/i);
  });
});
