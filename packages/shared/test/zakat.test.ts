/**
 * Zakat engine: the arithmetic (values, bases, nisab, hawl, amounts) is tested
 * apart from the rule layer (conditions and status). Nothing here asserts a
 * religious ruling — only what the code computes from the chosen settings.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ZAKAT_SETTINGS,
  NO_CONFIRMATIONS,
  type ZakatCertificateInput,
  type ZakatConfirmations,
  type ZakatGoldPriceInput,
  type ZakatInput,
  type ZakatSettings,
  addHijriYears,
  calculateZakat,
  calculateZakatFigures,
  classifyZakat,
  evaluateZakatConditions,
  goldPriceOn,
  returnsPeriod,
  toHijri,
  zakatCalculationRequestSchema,
  zakatPreviewQuerySchema,
  zakatSettingsUpdateSchema,
} from '../src';

const DATE = '2026-10-18';
const ALL_CONFIRMED: ZakatConfirmations = { nisabMaintained: true, debtsAndNeedsConsidered: true, goldForSaving: true, certificateTermsReviewed: true, returnsStillOwned: true };
/** 21K at 4,000 sell / 4,100 buy per gram → nisab 85 g = 340,000.00 (sell). */
const PRICES: ZakatGoldPriceInput[] = [
  { date: '2026-10-15', karat: 21, buyPricePerGram: '4100.00', sellPricePerGram: '4000.00' },
  { date: '2026-10-15', karat: 24, buyPricePerGram: '4685.71', sellPricePerGram: '4571.43' },
];
const settings = (over: Partial<ZakatSettings> = {}): ZakatSettings => ({ ...DEFAULT_ZAKAT_SETTINGS, hawlStartDate: '2025-10-28', ...over });
const piece = (purchaseId: number, karat: 18 | 21 | 22 | 24, remainingGrams: string, date = '2025-06-01') => ({ purchaseId, date, karat, remainingGrams, description: null });
const input = (over: Partial<ZakatInput> = {}): ZakatInput => ({
  date: DATE,
  settings: settings(),
  gold: [],
  prices: PRICES,
  certificates: [],
  confirmations: NO_CONFIRMATIONS,
  nisabPrice: null,
  ...over,
});

const CERT: ZakatCertificateInput = {
  id: 7,
  certificateNumber: 'C-7',
  bankName: 'البنك الأهلي',
  principal: '100000.00',
  startDate: '2025-01-01',
  maturityDate: '2028-01-01',
  redeemedDate: null,
  returns: [
    { id: 1, dueDate: '2025-04-01', amount: '6000.00', actualAmount: '6000.00', status: 'received', receivedDate: '2025-04-01' }, // before the period
    { id: 2, dueDate: '2026-04-01', amount: '6000.00', actualAmount: '6000.50', status: 'received', receivedDate: '2026-04-02' }, // in the period
    { id: 3, dueDate: '2026-10-01', amount: '6000.00', actualAmount: null, status: 'expected', receivedDate: null }, // due, not confirmed
    { id: 4, dueDate: '2027-01-01', amount: '6000.00', actualAmount: null, status: 'expected', receivedDate: null }, // not yet due
  ],
};

// ---------------------------------------------------------------- Hijri

describe('Hijri dates (Umm al-Qura)', () => {
  it('converts and adds Hijri years', () => {
    expect(toHijri('2026-03-20')).toEqual({ year: 1447, month: 10, day: 1 });
    expect(toHijri('2025-10-28')).toEqual({ year: 1447, month: 5, day: 6 });
    // One Hijri year (354/355 days) after 6 Jumada I 1447 is 6 Jumada I 1448.
    expect(addHijriYears('2025-10-28', 1)).toBe('2026-10-17');
    expect(toHijri(addHijriYears('2025-10-28', 1))).toEqual({ year: 1448, month: 5, day: 6 });
    expect(addHijriYears('2026-10-17', -1)).toBe('2025-10-28');
  });

  it('the returns period is the Hijri year up to the date, or since a later hawl start', () => {
    expect(returnsPeriod(DATE, null)).toEqual({ from: '2025-10-30', to: DATE, basis: 'one_hijri_year' });
    expect(returnsPeriod(DATE, '2026-02-01')).toEqual({ from: '2026-02-01', to: DATE, basis: 'hawl_start' });
    expect(returnsPeriod(DATE, '2024-01-01')).toEqual({ from: '2025-10-30', to: DATE, basis: 'one_hijri_year' });
  });
});

// ---------------------------------------------------------------- arithmetic: gold

describe('gold: what is held, valued at a price on or before the date', () => {
  it('karats and fractional weights: pure equivalent, own price or derived from 24K', () => {
    const f = calculateZakatFigures(input({ gold: [piece(1, 21, '10.5'), piece(2, 18, '3.125')] }));
    const [g21, g18] = f.gold.lines;
    expect(g21).toMatchObject({ karat: 21, grossGrams: '10.500', pureGrams: '9.188', value: '42000.00' });
    expect(g21!.price).toMatchObject({ method: 'recorded', pricePerGram: '4000.00', date: '2026-10-15', ageDays: 3, stale: false, side: 'sell' });
    // 18K has no price of its own: 4,571.43 × 18 ÷ 24 = 3,428.5725 per gram; 3.125 g → 10,714.2890625 → 10,714.29.
    expect(g18).toMatchObject({ karat: 18, grossGrams: '3.125', pureGrams: '2.344', value: '10714.29' });
    expect(g18!.price).toMatchObject({ method: 'derived_from_24', pricePerGram: '3428.5725' });
    expect(f.gold.totals).toEqual({
      grossGrams: '13.625',
      pureGrams: '11.532',
      nisabKaratGrams: '13.179', // 11.532 × 24 ÷ 21
      valuedTotal: '52714.29',
      unvaluedGrams: '0.000',
      missingPriceCount: 0,
      stalePriceCount: 0,
    });
    expect(f.warnings.join()).toContain('عيار 24 × العيار ÷ 24');
  });

  it('only what remains is held: sold-out pieces and pieces bought after the date are left out', () => {
    const f = calculateZakatFigures(input({ gold: [piece(1, 21, '0.000'), piece(2, 21, '5', '2026-10-19'), piece(3, 21, '2.5')] }));
    expect(f.gold.lines.map((l) => l.purchaseId)).toEqual([3]);
    expect(f.gold.base).toBe('10000.00');
  });

  it('a price recorded after the date is never used; an old one is marked stale', () => {
    const prices: ZakatGoldPriceInput[] = [
      { date: '2026-10-05', karat: 21, buyPricePerGram: '3900.00', sellPricePerGram: '3800.00' },
      { date: '2026-10-19', karat: 21, buyPricePerGram: '9999.00', sellPricePerGram: '9999.00' },
    ];
    expect(goldPriceOn(prices, 21, DATE, 'sell', 7)).toMatchObject({ date: '2026-10-05', pricePerGram: '3800.00', ageDays: 13, stale: true });
    expect(goldPriceOn(prices, 21, '2026-10-04', 'sell', 7)).toBeNull();
    const f = calculateZakatFigures(input({ prices, gold: [piece(1, 21, '1')] }));
    expect(f.gold.totals.stalePriceCount).toBe(1);
    expect(f.warnings.join()).toContain('أقدم من 7 أيام');
  });

  it('missing price: the piece has no value, is counted as unvalued and is never given an invented price', () => {
    const f = calculateZakatFigures(input({ prices: [], gold: [piece(1, 22, '4')] }));
    expect(f.gold.lines[0]).toMatchObject({ price: null, value: null });
    expect(f.gold.totals).toMatchObject({ valuedTotal: '0.00', unvaluedGrams: '4.000', missingPriceCount: 1 });
    expect(f.nisab).toMatchObject({ price: null, value: null });
    expect(f.gold.nisab).toBe('unknown');
    expect(f.gold.due).toBe('unknown');
  });

  it('sales recorded without their piece are disclosed (not guessed), and lines are in purchase order', () => {
    const r = calculateZakat(input({ gold: [piece(2, 21, '1', '2025-07-01'), piece(1, 21, '1', '2025-06-01')], unallocatedGoldSales: { count: 2, grams: '3.5' } }));
    expect(r.gold.lines.map((l) => l.purchaseId)).toEqual([1, 2]);
    expect(r.gold.unallocatedSales).toEqual({ count: 2, grams: '3.500' });
    expect(r.conditions.find((c) => c.key === 'gold_records')).toMatchObject({ state: 'unverified', basis: 'calculation' });
    expect(r.warnings.join()).toContain('بدون القطعة المباعة منها');
  });

  it('the buy side can be chosen instead of the sell side', () => {
    const f = calculateZakatFigures(input({ settings: settings({ priceSide: 'buy' }), gold: [piece(1, 21, '1')] }));
    expect(f.gold.lines[0]!.value).toBe('4100.00');
    expect(f.nisab.value).toBe('348500.00'); // 85 × 4,100
  });
});

// ---------------------------------------------------------------- arithmetic: nisab and hawl

describe('nisab and hawl', () => {
  const at = (grams: string, over: Partial<ZakatSettings> = {}) => calculateZakatFigures(input({ settings: settings(over), gold: [piece(1, 21, grams)] }));

  it('just below, exactly at and above the configured nisab', () => {
    expect(at('84.999')).toMatchObject({ combinedBase: '339996.00', gold: { nisab: 'not_met', due: 'no' } });
    expect(at('85')).toMatchObject({ combinedBase: '340000.00', gold: { nisab: 'met', due: 'yes' } });
    expect(at('85.001')).toMatchObject({ combinedBase: '340004.00', gold: { nisab: 'met', due: 'yes' } });
    expect(at('85').nisab).toMatchObject({ grams: '85.000', karat: 21, value: '340000.00' });
  });

  it('the nisab weight and karat are configurable (e.g. 85 g of 24K)', () => {
    const f = at('85', { nisabKarat: 24 });
    expect(f.nisab).toMatchObject({ karat: 24, value: '388571.55' }); // 85 × 4,571.43
    expect(f.gold.nisab).toBe('not_met'); // 85 g of 21K is worth less
    expect(f.gold.totals.nisabKaratGrams).toBe('74.375'); // 74.375 g of 24K
  });

  it('a manual nisab price is used with its own date and source', () => {
    const f = calculateZakatFigures(input({ gold: [piece(1, 21, '85')], nisabPrice: { pricePerGram: '5000', date: '2026-10-18', source: 'الشعبة العامة للذهب' } }));
    expect(f.nisab.price).toMatchObject({ method: 'manual', pricePerGram: '5000.00', source: 'الشعبة العامة للذهب', stale: false });
    expect(f.nisab.value).toBe('425000.00');
    expect(f.gold.nisab).toBe('not_met');
  });

  it('hawl: completed, not completed and unknown — never inferred from the nisab', () => {
    expect(at('100').hawl).toMatchObject({ startDate: '2025-10-28', completesOn: '2026-10-17', state: 'completed', calendar: 'umm_al_qura' });
    const early = calculateZakatFigures(input({ date: '2026-10-16', gold: [piece(1, 21, '100')], prices: PRICES.map((p) => ({ ...p, date: '2026-10-16' })) }));
    expect(early.hawl.state).toBe('not_completed');
    expect(early.gold.due).toBe('no');
    expect(early.estimatedZakat).toBe('0.00');
    expect(early.calculatedAmount).toBe('10000.00'); // the arithmetic is still shown: 400,000 × 2.5%
    const unknown = at('100', { hawlStartDate: null });
    expect(unknown.hawl.state).toBe('unknown');
    expect(unknown.gold.due).toBe('unknown');
  });

  it('a date within a day of the hawl end is flagged (the announced Hijri date may differ)', () => {
    expect(at('100').hawl.nearBoundary).toBe(true); // completes 2026-10-17, calculated 2026-10-18
    expect(at('100').warnings.join()).toContain('أم القرى');
  });
});

// ---------------------------------------------------------------- arithmetic: certificates

describe('certificates: principal and returns by status and date', () => {
  const cert = (scenario: ZakatSettings['certificateScenario'], certificates = [CERT]) =>
    calculateZakatFigures(input({ settings: settings({ certificateScenario: scenario }), certificates }));

  it('separates principal, returns received in / before the period, due-unconfirmed and not-yet-due', () => {
    const f = cert('principal_and_period_returns');
    expect(f.certificates.period).toEqual({ from: '2025-10-30', to: DATE, basis: 'one_hijri_year' });
    expect(f.certificates.lines[0]).toMatchObject({
      held: true,
      restricted: true,
      principalHeld: '100000.00',
      returnsReceivedInPeriod: '6000.50',
      returnsReceivedBeforePeriod: '6000.00',
      returnsDueUnconfirmed: '6000.00',
      returnsNotYetDue: '6000.00',
      includedPrincipal: '100000.00',
      includedReturns: '6000.50',
      returnIdsInPeriod: [2],
    });
    expect(f.certificates.base).toBe('106000.50');
    expect(f.certificates.amount).toBe('2650.01'); // 106,000.50 × 2.5% = 2,650.0125
    expect(f.warnings.join()).toContain('لم يُسجل استلامها');
  });

  it('scenarios: principal only, and a tenth of the returns (outside the nisab and hawl)', () => {
    const p = cert('principal_only');
    expect(p.certificates).toMatchObject({ base: '100000.00', amount: '2500.00', tenth: null });
    const t = cert('returns_tenth');
    expect(t.certificates).toMatchObject({ base: '0.00', amount: '0.00', nisab: 'not_applicable', due: 'no' });
    expect(t.certificates.tenth).toMatchObject({ base: '6000.50', ratePercent: '10', amount: '600.05', due: 'yes' });
    expect(t.estimatedZakat).toBe('600.05');
  });

  it('a return received after the date counts as due-unconfirmed on that date; redeemed and future certificates', () => {
    const late = { ...CERT, returns: [{ id: 9, dueDate: '2026-10-10', amount: '500.00', actualAmount: '500.00', status: 'received' as const, receivedDate: '2026-10-20' }] };
    const redeemed = { ...CERT, id: 8, certificateNumber: 'C-8', redeemedDate: '2026-01-01', returns: [] };
    const future = { ...CERT, id: 9, certificateNumber: 'C-9', startDate: '2026-11-01', returns: [] };
    const f = cert('principal_and_period_returns', [late, redeemed, future]);
    expect(f.certificates.lines.map((l) => l.certificateNumber)).toEqual(['C-7']);
    expect(f.certificates.lines[0]).toMatchObject({ returnsReceivedInPeriod: '0.00', returnsDueUnconfirmed: '500.00' });
  });

  it('excluded by the settings: listed for information, nothing included', () => {
    const f = calculateZakatFigures(input({ settings: settings({ includeCertificates: false }), certificates: [CERT] }));
    expect(f.certificates).toMatchObject({ included: false, base: '0.00', amount: '0.00', due: 'no' });
    expect(f.certificates.lines).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- arithmetic: totals and precision

describe('totals and rounding', () => {
  it('combined nisab: gold + certificates together; the total is the sum of the parts, each rounded half up', () => {
    const f = calculateZakatFigures(input({ settings: settings({ certificateScenario: 'principal_only' }), gold: [piece(1, 21, '60.05')], certificates: [CERT] }));
    expect(f.gold.base).toBe('240200.00');
    expect(f.combinedBase).toBe('340200.00'); // ≥ 340,000 only together
    expect(f.gold).toMatchObject({ nisab: 'met', due: 'yes', amount: '6005.00' });
    expect(f.estimatedZakat).toBe('8505.00');
    const separate = calculateZakatFigures(input({ settings: settings({ certificateScenario: 'principal_only', nisabMode: 'separate' }), gold: [piece(1, 21, '60.05')], certificates: [CERT] }));
    expect(separate.gold).toMatchObject({ nisab: 'not_met', due: 'no' });
    expect(separate.certificates).toMatchObject({ nisab: 'not_met', due: 'no' });
    expect(separate.estimatedZakat).toBe('0.00');
  });

  it('half-up to the piaster (100.20 × 2.5% = 2.505 → 2.51) and a custom rate', () => {
    const one = { ...CERT, principal: '100.20', returns: [] };
    expect(calculateZakatFigures(input({ settings: settings({ certificateScenario: 'principal_only' }), certificates: [one] })).certificates.amount).toBe('2.51');
    expect(calculateZakatFigures(input({ settings: settings({ certificateScenario: 'principal_only', ratePercent: '2.5775' }), certificates: [CERT] })).certificates.amount).toBe('2577.50');
  });

  it('no assets: zero bases and a warning', () => {
    const f = calculateZakatFigures(input());
    expect(f).toMatchObject({ combinedBase: '0.00', calculatedAmount: '0.00', estimatedZakat: '0.00' });
    expect(f.warnings.join()).toContain('لا يوجد ذهب ولا شهادات');
  });
});

// ---------------------------------------------------------------- rules: conditions and status

describe('conditions and status (rule layer)', () => {
  const run = (over: Partial<ZakatInput>) => calculateZakat(input(over));
  const reviewed = (over: Partial<ZakatSettings> = {}) => settings({ rulesReviewedAt: '2026-10-01T10:00:00Z', ...over });

  it('nothing confirmed: the conditions the records cannot show stay unverified → needs review', () => {
    const r = run({ gold: [piece(1, 21, '100')] });
    expect(r.status).toBe('needs_review');
    expect(r.statusLabel).toBe('يحتاج مراجعة');
    const byKey = Object.fromEntries(r.conditions.map((c) => [c.key, c.state]));
    expect(byKey).toMatchObject({ nisab: 'met', hawl: 'met', prices: 'met', nisab_maintained: 'unverified', debts_and_needs: 'unverified', gold_for_saving: 'unverified', rules_reviewed: 'unverified' });
    expect(r.conditions.find((c) => c.key === 'nisab_maintained')!.basis).toBe('user_confirmation');
  });

  it('confirmed but settings not reviewed → تقدير حسابي; reviewed → الشروط مكتملة حسب الإعدادات المختارة', () => {
    expect(run({ gold: [piece(1, 21, '100')], confirmations: ALL_CONFIRMED }).status).toBe('estimate');
    const r = run({ gold: [piece(1, 21, '100')], confirmations: ALL_CONFIRMED, settings: reviewed() });
    expect(r.status).toBe('conditions_met');
    expect(r.statusLabel).toBe('الشروط مكتملة حسب الإعدادات المختارة');
    expect(r.estimatedZakat).toBe('10000.00');
  });

  it('the illustrative certificate scenario never reaches "conditions met", even when everything is confirmed and reviewed', () => {
    const r = run({ certificates: [CERT], gold: [piece(1, 21, '100')], confirmations: ALL_CONFIRMED, settings: reviewed() });
    expect(r.scenario).toMatchObject({ key: 'principal_and_period_returns', illustrative: true });
    expect(r.status).toBe('estimate');
    expect(r.conditions.map((c) => c.key)).toContain('returns_still_owned');
    expect(run({ certificates: [{ ...CERT, principal: '400000.00' }], confirmations: ALL_CONFIRMED, settings: reviewed({ certificateScenario: 'principal_only' }) }).status).toBe('conditions_met');
  });

  it('hawl not completed, or below the nisab → غير مستحق حسب الإعدادات المختارة', () => {
    const r = run({ gold: [piece(1, 21, '100')], settings: settings({ hawlStartDate: '2026-05-01' }), confirmations: ALL_CONFIRMED });
    expect(r).toMatchObject({ status: 'not_due', statusLabel: 'غير مستحق حسب الإعدادات المختارة', estimatedZakat: '0.00' });
    expect(r.statusReason).toContain('الحول لم يكتمل');
    expect(run({ gold: [piece(1, 21, '10')], confirmations: ALL_CONFIRMED }).statusReason).toContain('أقل من النصاب');
  });

  it('unknown hawl, missing or stale prices → needs review whatever is confirmed', () => {
    expect(run({ gold: [piece(1, 21, '100')], confirmations: ALL_CONFIRMED, settings: reviewed({ hawlStartDate: null }) }).status).toBe('needs_review');
    expect(run({ gold: [piece(1, 21, '100'), piece(2, 22, '1')], prices: PRICES.filter((p) => p.karat === 21), confirmations: ALL_CONFIRMED, settings: reviewed() }).status).toBe('needs_review');
    const stale = PRICES.map((p) => ({ ...p, date: '2026-09-01' }));
    const r = run({ gold: [piece(1, 21, '100')], prices: stale, confirmations: ALL_CONFIRMED, settings: reviewed() });
    expect(r.status).toBe('needs_review');
    expect(r.conditions.find((c) => c.key === 'prices')!.state).toBe('unverified');
  });

  it('classification is a function of the figures and conditions only', () => {
    const f = calculateZakatFigures(input({ gold: [piece(1, 21, '100')] }));
    const met = evaluateZakatConditions(f, settings({ rulesReviewedAt: '2026-01-01T00:00:00Z' }), ALL_CONFIRMED);
    expect(classifyZakat(f, met, false).status).toBe('conditions_met');
    expect(classifyZakat(f, met, true).status).toBe('estimate');
  });

  it('references: always the nisab source, plus the gold and scenario sources in use', () => {
    expect(run({}).references).toEqual(['dar-alifta-6203', 'dar-alifta-8343', 'dar-alifta-5025', 'dar-alifta-6743']);
    expect(run({ settings: settings({ includeGold: false, certificateScenario: 'returns_tenth' }) }).references).toEqual(['dar-alifta-6203', 'dar-alifta-2276', 'dar-alifta-3396']);
  });
});

// ---------------------------------------------------------------- validation

describe('request validation', () => {
  it('settings: karats, rates and days are checked; the review flag is explicit', () => {
    expect(zakatSettingsUpdateSchema.safeParse({ nisabKarat: 20 }).success).toBe(false);
    expect(zakatSettingsUpdateSchema.safeParse({ ratePercent: '101' }).success).toBe(false);
    expect(zakatSettingsUpdateSchema.safeParse({ stalePriceDays: 400 }).success).toBe(false);
    expect(zakatSettingsUpdateSchema.parse({ nisabKarat: '24', nisabGrams: '85', rulesReviewed: true })).toEqual({ nisabKarat: 24, nisabGrams: '85', rulesReviewed: true });
  });

  it('calculation requests: confirmations default to false; a manual nisab price may not be dated after the calculation', () => {
    expect(zakatCalculationRequestSchema.parse({}).confirmations).toEqual(NO_CONFIRMATIONS);
    expect(zakatCalculationRequestSchema.safeParse({ date: '2026-10-01', nisabPrice: { pricePerGram: '4000', date: '2026-10-02' } }).success).toBe(false);
    const q = zakatPreviewQuerySchema.parse({ date: '2026-10-18', goldForSaving: 'true', nisabMaintained: '0', nisabPricePerGram: '4000', nisabPriceDate: '2026-10-18' });
    expect(q).toEqual({ date: '2026-10-18', confirmations: { ...NO_CONFIRMATIONS, goldForSaving: true }, nisabPrice: { pricePerGram: '4000.00', date: '2026-10-18', source: null } });
    expect(zakatPreviewQuerySchema.safeParse({ nisabPricePerGram: '4000' }).success).toBe(false);
  });
});
