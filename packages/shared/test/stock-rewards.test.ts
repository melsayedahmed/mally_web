import { describe, expect, it } from 'vitest';
import { ANALYSIS_INTERACTIONS, REVIEW_INTERACTIONS, STOCK_ACHIEVEMENTS, STOCK_CHALLENGES, STOCK_INTERACTIONS, STOCK_REWARD_IDS, STOCK_TASKS } from '../src/investments/stock-rewards';

describe('stock rewards catalog', () => {
  it('every id is unique and prefixed by its kind (the database ties award keys to rules by prefix)', () => {
    expect(new Set(STOCK_REWARD_IDS).size).toBe(STOCK_REWARD_IDS.length);
    for (const t of STOCK_TASKS) expect(t.id).toMatch(/^t_[a-z0-9_]+$/);
    for (const c of STOCK_CHALLENGES) expect(c.id).toMatch(/^c_[a-z0-9_]+$/);
    for (const a of STOCK_ACHIEVEMENTS) expect(a.id).toMatch(/^a_[a-z0-9_]+$/);
  });

  it('tasks name only known interactions, and each interaction backs at most one task', () => {
    const used = STOCK_TASKS.flatMap((t) => (t.evidence.kind === 'interaction' ? [t.evidence.interaction] : []));
    for (const i of used) expect(STOCK_INTERACTIONS).toContain(i);
    expect(new Set(used).size).toBe(used.length);
    for (const i of [...ANALYSIS_INTERACTIONS, ...REVIEW_INTERACTIONS]) expect(STOCK_INTERACTIONS).toContain(i);
    for (const t of STOCK_TASKS) expect(t.href.startsWith('/')).toBe(true);
  });
});
