/**
 * Life events: the figures and simulations every screen shows (pure — nothing
 * is saved or moved by any of them).
 */
import { describe, expect, it } from 'vitest';
import {
  type LifeEventFacts,
  type LifePlanFacts,
  addDays,
  addMonths,
  applyWhatIf,
  eventCapacity,
  inflationFactor,
  lifeEventFigures,
  lifeEventCreateSchema,
  lifeEntrySchema,
  lifePlanSchema,
  monthsUntil,
  overlappingEvents,
  simulatePlan,
  simulationContext,
  sourceInEventCurrency,
  whatIfSource,
} from '../src';

const today = '2026-11-01';
const facts = (over: Partial<LifeEventFacts> = {}): LifeEventFacts => ({
  mode: 'simple',
  targetAmount: '120000.00',
  targetDate: addDays(today, 304),
  initialAmount: '20000.00',
  inflationRate: '0.00',
  status: 'active',
  startDate: today,
  ...over,
});
const plan = (over: Partial<LifePlanFacts> = {}): LifePlanFacts => ({ id: 1, name: 'p', strategy: 'cash', postponeMonths: null, downPayment: '0.00', installmentMonths: null, financingRate: '0.00', sources: [], ...over });
const monthly = (amount: string, currency = 'EGP', rate: string | null = null) => ({ kind: 'monthly_income' as const, label: null, amount, currency, rate, frequency: 'monthly' as const, startDate: addDays(today, 1), months: null });

describe('life event figures', () => {
  it('counts months left with a part month as one', () => {
    expect(monthsUntil(today, addDays(today, 304))).toBe(10);
    expect(monthsUntil(today, addDays(today, 305))).toBe(11);
    expect(monthsUntil(today, today)).toBe(1);
    expect(monthsUntil(today, addDays(today, -1))).toBe(0);
  });

  it('inflates only what is still to pay, compounding by the year', () => {
    expect(inflationFactor('10', today, addDays(today, 730)).toNumber()).toBeCloseTo(1.21, 2);
    expect(inflationFactor('10', today, addDays(today, -30)).toNumber()).toBe(1);
    const f = lifeEventFigures(facts({ inflationRate: '10', targetDate: addDays(today, 365) }), [], [{ kind: 'payment', amount: '20000.00', date: today, itemId: null, fromSavings: false }], today);
    // 100,000 unpaid × ~1.1 — the 20,000 already paid is not inflated.
    expect(Number(f.projectedCost)).toBeCloseTo(20000 + 100000 * 1.1, -2);
    expect(f.paid).toBe('20000.00');
  });

  it('keeps set aside, on hand, covered and remaining apart — nothing counted twice', () => {
    const f = lifeEventFigures(
      facts(),
      [],
      [
        { kind: 'contribution', amount: '10000.00', date: today, itemId: null, fromSavings: true },
        { kind: 'withdrawal', amount: '2000.00', date: today, itemId: null, fromSavings: true },
        { kind: 'payment', amount: '5000.00', date: today, itemId: null, fromSavings: true },
        { kind: 'payment', amount: '3000.00', date: today, itemId: null, fromSavings: false },
      ],
      today,
    );
    expect(f).toMatchObject({ setAside: '28000.00', onHand: '23000.00', paid: '8000.00', covered: '31000.00', remaining: '89000.00', requiredMonthly: '8900.00' });
    expect(f.milestones.map((m) => m.reached)).toEqual([true, false, false, false]);
  });

  it('allocates the money on hand to essential items first, then by date', () => {
    const f = lifeEventFigures(
      facts({ mode: 'advanced', initialAmount: '25000.00', targetAmount: '50000.00' }),
      [
        { id: 1, name: 'optional early', plannedAmount: '10000.00', priority: 'optional', dueDate: addDays(today, 10) },
        { id: 2, name: 'essential late', plannedAmount: '20000.00', priority: 'essential', dueDate: addDays(today, 200) },
        { id: 3, name: 'important', plannedAmount: '30000.00', priority: 'important', dueDate: addDays(today, 100) },
      ],
      [],
      today,
    );
    expect(f.items.map((i) => [i.id, i.allocated])).toEqual([
      [1, '0.00'],
      [2, '20000.00'],
      [3, '5000.00'],
    ]);
    expect(f.overBudget).toBe('10000.00');
    expect(f.items[0]!.state).toBe('upcoming');
  });

  it('marks an unpaid item whose date passed as overdue', () => {
    const f = lifeEventFigures(facts({ mode: 'advanced', initialAmount: '0.00' }), [{ id: 1, name: 'x', plannedAmount: '100.00', priority: 'essential', dueDate: addDays(today, -1) }], [], today);
    expect(f.items[0]!.state).toBe('overdue');
    expect(f.overdue).toBe(true);
  });
});

describe('plans and scenarios', () => {
  const ctx = () => simulationContext({ ...facts({ targetAmount: '300000.00', initialAmount: '60000.00' }), currency: 'EGP' }, lifeEventFigures(facts({ targetAmount: '300000.00', initialAmount: '60000.00' }), [], [], today));

  it('finds when a cash plan is funded, and how much more a month it needs to be on time', () => {
    const s = simulatePlan(ctx(), plan({ sources: [monthly('10000.00')] }), today);
    expect(s).toMatchObject({ fundsByTarget: '160000.00', shortfall: '140000.00', extraMonthlyNeeded: '14000.00', feasible: false });
    // A monthly source with no end keeps only to the target date: never funded later on its own.
    expect(s.completionDate).toBeNull();
    const enough = simulatePlan(ctx(), plan({ sources: [monthly('24000.00')] }), today);
    expect(enough).toMatchObject({ feasible: true, shortfall: '0.00', surplus: '0.00' });
    expect(enough.completionDate).toBe(addMonths(today, 10));
  });

  it('compares cash with installments: less cash by the date, more in total', () => {
    const cash = simulatePlan(ctx(), plan({ sources: [monthly('10000.00')] }), today);
    const inst = simulatePlan(ctx(), plan({ strategy: 'installment', downPayment: '100000.00', installmentMonths: 24, financingRate: '10.00', sources: [monthly('10000.00')] }), today);
    expect(Number(inst.cashNeeded)).toBeLessThan(Number(cash.cashNeeded));
    expect(Number(inst.totalCost)).toBeGreaterThan(Number(cash.totalCost));
    expect(inst).toMatchObject({ financingCost: '40000.00', monthlyAfterTarget: '10000.00', feasible: true });
  });

  it('postponing gives more months of saving, at later (inflated) prices', () => {
    const inflating = simulationContext({ ...facts({ targetAmount: '300000.00', initialAmount: '60000.00', inflationRate: '20.00' }), currency: 'EGP' }, lifeEventFigures(facts({ targetAmount: '300000.00', initialAmount: '60000.00', inflationRate: '20.00' }), [], [], today));
    const now = simulatePlan(inflating, plan({ sources: [monthly('10000.00')] }), today);
    const later = simulatePlan(inflating, plan({ strategy: 'postpone', postponeMonths: 12, sources: [monthly('10000.00')] }), today);
    expect(Number(later.costAtTarget)).toBeGreaterThan(Number(now.costAtTarget));
    expect(Number(later.fundsByTarget)).toBe(Number(now.fundsByTarget) + 120000);
    expect(later.targetDate).toBe(addMonths(addDays(today, 304), 12));
  });

  it('converts a source in another currency only at the rate the user gave — or leaves it out and says so', () => {
    expect(sourceInEventCurrency({ amount: '100.00', currency: 'USD', rate: '48.5' }, 'EGP')?.toString()).toBe('4850.00');
    expect(sourceInEventCurrency({ amount: '100.00', currency: 'USD', rate: null }, 'EGP')).toBeNull();
    const s = simulatePlan(ctx(), plan({ sources: [monthly('100.00', 'USD')] }), today);
    expect(s.missingRates).toHaveLength(1);
    expect(s.feasible).toBe(false);
    expect(s.fundsByTarget).toBe('60000.00');
  });

  it('tries changes without saving: another date, cost, inflation or monthly saving', () => {
    const base = ctx();
    const dearer = simulatePlan(applyWhatIf(base, { costChangePercent: '10' }), plan(), today);
    expect(dearer.costAtTarget).toBe('330000.00'); // the unpaid 300,000 — money on hand pays it, it doesn't lower it
    const moved = applyWhatIf(base, { targetDate: addDays(today, 608) });
    expect(moved.unpaid[0]!.date).toBe(addDays(today, 608));
    const extra = simulatePlan(base, plan({ sources: whatIfSource({ extraMonthly: '5000' }, 'EGP', today) }), today);
    expect(Number(extra.fundsByTarget)).toBeGreaterThan(60000);
    expect(base.unpaid[0]!.amount).toBe('300000.00');
  });
});

describe('several events', () => {
  const ev = (id: number, priority: 'high' | 'medium' | 'low', required: string, targetDate = addDays(today, 304)) => ({ id, name: `e${id}`, currency: 'EGP', priority, targetDate, status: 'active' as const, requiredMonthly: required, remaining: String(Number(required) * 10), monthsLeft: 10 });

  it('shares the capacity by priority and suggests a postponement for the one left short', () => {
    const [c] = eventCapacity([ev(2, 'low', '3000.00'), ev(1, 'high', '6000.00')], [{ currency: 'EGP', averageIncome: '20000.00', averageExpenses: '12000.00', months: 3 }]);
    expect(c).toMatchObject({ monthlyCapacity: '8000.00', requiredTotal: '9000.00', conflict: true });
    expect(c!.allocations.map((a) => [a.eventId, a.allocated, a.gap, a.postponeMonthsSuggested])).toEqual([
      [1, '6000.00', '0.00', null],
      [2, '2000.00', '1000.00', 5],
    ]);
  });

  it('never invents a capacity without history, and finds events close in time', () => {
    const [c] = eventCapacity([ev(1, 'high', '6000.00')], []);
    expect(c).toMatchObject({ monthlyCapacity: null, conflict: false, freeAfterEvents: null });
    expect(overlappingEvents([ev(1, 'high', '1'), ev(2, 'low', '1', addDays(today, 334)), ev(3, 'low', '1', addDays(today, 700))])).toEqual([{ a: 1, b: 2, days: 30 }]);
  });
});

describe('input', () => {
  it('requires a confirmation and a wallet for a real transaction, and a rate for another currency in a plan', () => {
    const base = { kind: 'payment', amount: '100', date: today, requestId: crypto.randomUUID() };
    expect(lifeEntrySchema.safeParse(base).success).toBe(true);
    expect(lifeEntrySchema.safeParse({ ...base, createTransaction: true, walletId: 1, categoryId: 2 }).success).toBe(false);
    expect(lifeEntrySchema.safeParse({ ...base, createTransaction: true, confirm: true, walletId: 1 }).success).toBe(false);
    expect(lifeEntrySchema.safeParse({ ...base, createTransaction: true, confirm: true, walletId: 1, categoryId: 2 }).success).toBe(true);
    expect(lifePlanSchema.safeParse({ name: 'x', strategy: 'postpone' }).success).toBe(false);
    expect(lifeEventCreateSchema.parse({ name: 'x', template: 'travel', targetAmount: '10', currency: 'usd', targetDate: today })).toMatchObject({ currency: 'USD', initialAmount: '0.00', inflationRate: '0.00', mode: 'simple', items: [] });
  });
});
