/**
 * Zakat API: real gold and certificate records in, transparent figures out;
 * saved calculations are immutable snapshots; payments are tracking only.
 * The central safety property: nothing in the zakat section changes a
 * wallet, an expense, an income, a gold record or a certificate.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let bank: number;
beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '500000.00', '2024-01-01');
});
afterEach(() => ctx.close());

const DATE = '2026-10-15';
const HAWL = '2025-09-01'; // one Hijri year later is 2026-08-21

const ok = async <T = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<T> => {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body?.data as T;
};
const price = (date: string, karat: number, sell: string, buy = sell) => ok(ctx.put('/api/gold/prices', { date, karat, buyPricePerGram: buy, sellPricePerGram: sell }));
const buy = (date: string, karat: number, weightGrams: string, purchasePrice: string) => ok<{ id: number }>(ctx.post('/api/gold', { date, karat, weightGrams, purchasePrice }), 201);
const preview = (qs = '') => ok<any>(ctx.get(`/api/zakat/preview?date=${DATE}${qs}`));
const settings = (body: Record<string, unknown>) => ok<any>(ctx.put('/api/zakat/settings', body));

/** Every financial table, row for row: identical before and after = no side effect. */
async function fingerprint() {
  const tables = ['wallets', 'expense_transactions', 'income_transactions', 'wallet_transfers', 'gold_transactions', 'gold_pricing', 'bank_certificates', 'certificate_returns'];
  const out: Record<string, string | null> = {};
  for (const t of tables) {
    const { rows } = await ctx.rawDb.query<{ h: string | null }>(`SELECT md5(string_agg(x::text, '|' ORDER BY x.id)) AS h FROM ${t} x`);
    out[t] = rows[0]!.h;
  }
  const wallets = (await ctx.get('/api/wallets')).body.data.map((w: { id: number; balance: { balance: string } }) => [w.id, w.balance.balance]);
  return { tables: out, wallets };
}

/** 100,000 at 24% paid quarterly, issued 2025-01-15; the return due 2026-04-15 received (6,000.00 into the bank). */
async function certificateWithReturns() {
  const cert = await ok<{ id: number; returns: { id: number; dueDate: string }[] }>(
    ctx.post('/api/certificates', { certificateNumber: 'Z-1', bankName: 'بنك مصر', principal: '100000', annualRatePercent: '24', maturityDate: '2028-01-15', durationYears: 3, payoutFrequency: 'quarterly' }),
    201,
  );
  const r = cert.returns.find((x) => x.dueDate === '2026-04-15')!;
  await ok(ctx.post(`/api/certificates/${cert.id}/returns/${r.id}/receive`, { receivedDate: '2026-04-15', walletId: bank }));
  return cert;
}

// ---------------------------------------------------------------- gold

describe('gold: real holdings, karats and prices on or before the date', () => {
  it('uses what remains after sales, per karat and fractional weight, at the latest price on or before the date', async () => {
    const p21 = await buy('2025-06-01', 21, '10.500', '35000');
    await buy('2025-07-01', 18, '3.125', '9000');
    await ok(ctx.post('/api/gold/sales', { date: '2026-02-01', sourcePurchaseId: p21.id, weightGrams: '2.500', grossProceeds: '9000' }), 201);
    await price('2026-10-14', 21, '4000.00', '4100.00');
    await price('2026-10-14', 24, '4571.43', '4685.71');
    await price('2026-10-16', 21, '9999.00'); // after the date: never used

    const r = await preview();
    expect(r.gold.lines).toEqual([
      expect.objectContaining({ purchaseId: p21.id, karat: 21, grossGrams: '8.000', pureGrams: '7.000', value: '32000.00', price: expect.objectContaining({ date: '2026-10-14', pricePerGram: '4000.00', method: 'recorded', side: 'sell' }) }),
      expect.objectContaining({ karat: 18, grossGrams: '3.125', pureGrams: '2.344', value: '10714.29', price: expect.objectContaining({ method: 'derived_from_24', pricePerGram: '3428.5725' }) }),
    ]);
    expect(r.gold.totals).toMatchObject({ grossGrams: '11.125', pureGrams: '9.344', valuedTotal: '42714.29', missingPriceCount: 0 });
    expect(r.nisab).toMatchObject({ grams: '85.000', karat: 21, value: '340000.00' });

    // Before the sale, the whole piece was held.
    const before = await ok<any>(ctx.get('/api/zakat/preview?date=2026-01-31'));
    expect(before.gold.lines[0]).toMatchObject({ grossGrams: '10.500', price: null, value: null }); // no price recorded by then
    expect(before.gold.totals.missingPriceCount).toBe(2);
    expect(before.status).toBe('needs_review');
  });

  it('a missing price is reported, never invented; a stale one is flagged', async () => {
    await buy('2025-06-01', 22, '20', '60000');
    const missing = await preview();
    expect(missing.gold.lines[0]).toMatchObject({ price: null, value: null });
    expect(missing.nisab.value).toBeNull();
    expect(missing.warnings.join()).toContain('لا يوجد سعر');
    expect(missing.status).toBe('needs_review');

    await price('2026-09-01', 22, '3800.00');
    await price('2026-09-01', 21, '3600.00');
    const stale = await preview();
    expect(stale.gold.lines[0].price).toMatchObject({ date: '2026-09-01', ageDays: 44, stale: true });
    expect(stale.conditions.find((c: { key: string }) => c.key === 'prices').state).toBe('unverified');
  });

  it('a sale recorded without its piece is disclosed as needing review', async () => {
    await buy('2025-06-01', 21, '100', '300000');
    await price('2026-10-14', 21, '4000.00');
    await settings({ hawlStartDate: HAWL });
    await ctx.rawDb.query(`INSERT INTO gold_transactions (user_id, date, type, karat, weight_grams, purchase_price) VALUES ($1, '2026-01-10', 'sell', 21, 5, 20000)`, [ctx.user.id]);
    const r = await preview('&nisabMaintained=1&debtsAndNeedsConsidered=1&goldForSaving=1');
    expect(r.gold.unallocatedSales).toEqual({ count: 1, grams: '5.000' });
    expect(r.conditions.find((c: { key: string }) => c.key === 'gold_records').state).toBe('unverified');
    expect(r.status).toBe('needs_review');
  });
});

// ---------------------------------------------------------------- certificates

describe('certificates: principal and returns, kept apart', () => {
  it('principal, return received in the period, returns due but not confirmed, and future returns', async () => {
    await certificateWithReturns();
    const r = await preview();
    expect(r.certificates.scenario).toBe('principal_and_period_returns');
    expect(r.certificates.lines[0]).toMatchObject({
      certificateNumber: 'Z-1',
      held: true,
      restricted: true,
      principalHeld: '100000.00',
      returnsReceivedInPeriod: '6000.00',
      returnsDueUnconfirmed: '36000.00', // six quarterly returns due by 2026-10-15 and not recorded as received
      includedPrincipal: '100000.00',
      includedReturns: '6000.00',
    });
    expect(r.certificates.lines[0].returnsReceivedBeforePeriod).toBe('0.00');
    expect(r.certificates.base).toBe('106000.00');
    expect(r.certificates.amount).toBe('2650.00');
    expect(r.scenario).toMatchObject({ illustrative: true });
    expect(r.warnings.join()).toContain('لم يُسجل استلامها');
  });

  it('each scenario is explicit and switchable in the settings', async () => {
    await certificateWithReturns();
    await settings({ certificateScenario: 'principal_only' });
    expect((await preview()).certificates).toMatchObject({ base: '100000.00', amount: '2500.00' });
    await settings({ certificateScenario: 'returns_tenth' });
    const t = await preview();
    expect(t.certificates.tenth).toMatchObject({ base: '6000.00', ratePercent: '10', amount: '600.00' });
    expect(t.estimatedZakat).toBe('600.00');
    await settings({ includeCertificates: false });
    expect((await preview()).certificates).toMatchObject({ included: false, base: '0.00' });
  });

  it('a redeemed certificate no longer counts its principal', async () => {
    const cert = await certificateWithReturns();
    await ok(ctx.post(`/api/certificates/${cert.id}/redeem`, { date: '2026-06-01', walletId: bank }));
    const r = await preview();
    expect(r.certificates.lines[0]).toMatchObject({ held: false, principalHeld: '0.00', returnsReceivedInPeriod: '6000.00' });
  });
});

// ---------------------------------------------------------------- settings, nisab, hawl, status

describe('settings and status', () => {
  it('defaults are explicit; changing a rule withdraws an earlier review', async () => {
    const overview = await ok<any>(ctx.get('/api/zakat'));
    expect(overview.settings).toMatchObject({ nisabGrams: '85.000', nisabKarat: 21, ratePercent: '2.5', certificateScenario: 'principal_and_period_returns', hawlStartDate: null, rulesReviewedAt: null, updatedAt: null });
    expect(overview.references.map((r: { fatwaNumber: string }) => r.fatwaNumber)).toEqual(['6203', '6743', '5025', '2276', '3396', '8343']);

    const reviewed = await settings({ hawlStartDate: HAWL, rulesReviewed: true, rulesReviewNote: 'راجعتها مع أمين الفتوى' });
    expect(reviewed.rulesReviewedAt).not.toBeNull();
    expect((await settings({ stalePriceDays: 3 })).rulesReviewedAt).not.toBeNull(); // not a rule
    expect((await settings({ ratePercent: '2.5' })).rulesReviewedAt).not.toBeNull(); // same value
    const changed = await settings({ nisabKarat: 24 });
    expect(changed).toMatchObject({ nisabKarat: 24, rulesReviewedAt: null });
    const bad = await ctx.put('/api/zakat/settings', { hawlStartDate: '2099-01-01' });
    expect(bad.status).toBe(422);
    expect((await ctx.put('/api/zakat/settings', { nisabKarat: 20 })).status).toBe(400);
  });

  it('nisab below / at / above, hawl unknown / not completed / completed', async () => {
    await price('2026-10-14', 21, '4000.00');
    const p = await buy('2025-06-01', 21, '84.999', '250000');
    const all = '&nisabMaintained=1&debtsAndNeedsConsidered=1&goldForSaving=1';
    await settings({ hawlStartDate: HAWL });
    expect(await preview(all)).toMatchObject({ status: 'not_due', combinedBase: '339996.00', estimatedZakat: '0.00' });
    await ok(ctx.patch(`/api/gold/${p.id}`, { weightGrams: '85' }));
    expect(await preview(all)).toMatchObject({ status: 'estimate', combinedBase: '340000.00', estimatedZakat: '8500.00', statusLabel: 'تقدير حسابي' });
    await settings({ rulesReviewed: true });
    expect(await preview(all)).toMatchObject({ status: 'conditions_met', statusLabel: 'الشروط مكتملة حسب الإعدادات المختارة' });
    expect((await preview()).status).toBe('needs_review'); // nothing confirmed

    await settings({ hawlStartDate: null });
    const unknown = await preview(all);
    expect(unknown).toMatchObject({ status: 'needs_review', hawl: { state: 'unknown' } });
    await settings({ hawlStartDate: '2026-03-01' });
    expect(await preview(all)).toMatchObject({ status: 'not_due', hawl: { state: 'not_completed' }, estimatedZakat: '0.00', calculatedAmount: '8500.00' });
  });

  it('a manual nisab price for the calculation, and dates are checked', async () => {
    await buy('2025-06-01', 21, '90', '250000');
    const r = await preview('&nisabPricePerGram=4200&nisabPriceDate=2026-10-15&nisabPriceSource=الشعبة%20العامة');
    expect(r.nisab).toMatchObject({ value: '357000.00', price: { method: 'manual', source: 'الشعبة العامة' } });
    expect((await ctx.get('/api/zakat/preview?date=2099-01-01')).status).toBe(422);
    expect((await ctx.get('/api/zakat/preview?date=2026-10-15&nisabPricePerGram=4200&nisabPriceDate=2026-10-16')).status).toBe(400);
  });

  it('an empty account: nothing to calculate, still a clear answer', async () => {
    const r = await preview();
    expect(r).toMatchObject({ status: 'not_due', combinedBase: '0.00', estimatedZakat: '0.00', gold: { lines: [] }, certificates: { lines: [] } });
    expect(r.warnings.join()).toContain('لا يوجد ذهب ولا شهادات');
  });
});

// ---------------------------------------------------------------- snapshots

describe('saved calculations are snapshots', () => {
  it('stay exactly as saved after assets, prices and settings change', async () => {
    await price('2026-10-14', 21, '4000.00');
    await buy('2025-06-01', 21, '100', '300000');
    await certificateWithReturns();
    await settings({ hawlStartDate: HAWL });
    const saved = await ok<any>(ctx.post('/api/zakat/calculations', { date: DATE, label: 'زكاة 1448', confirmations: { goldForSaving: true } }), 201);
    expect(saved).toMatchObject({ date: DATE, label: 'زكاة 1448', base: '506000.00', estimatedZakat: '12650.00', paid: '0.00', remaining: '12650.00' });
    expect(saved.result.gold.lines[0]).toMatchObject({ purchaseId: expect.any(Number), price: { date: '2026-10-14', pricePerGram: '4000.00' } });
    expect(saved.result.certificates.lines[0].returnIdsInPeriod).toHaveLength(1);
    expect(saved.result.settings.hawlStartDate).toBe(HAWL);

    // Later: more gold, a new price on the same date, other settings.
    await buy('2026-03-01', 21, '50', '150000');
    await price('2026-10-14', 21, '5000.00');
    await settings({ certificateScenario: 'principal_only', ratePercent: '3' });
    const again = await ok<any>(ctx.get(`/api/zakat/calculations/${saved.id}`));
    expect(again.result).toEqual(saved.result);
    expect(again.estimatedZakat).toBe('12650.00');
    expect((await preview()).combinedBase).not.toBe(saved.result.combinedBase);

    // The app role cannot rewrite a snapshot.
    const grants = await ctx.rawDb.query<{ p: string }>(`SELECT privilege_type AS p FROM information_schema.role_table_grants WHERE grantee = 'pfm_app' AND table_name = 'zakat_calculations' ORDER BY 1`);
    expect(grants.rows.map((g) => g.p)).toEqual(['DELETE', 'INSERT', 'SELECT']);
  });

  it('a calculation with payments cannot be deleted; without, it can (and the deletion is audited)', async () => {
    const calc = await ok<any>(ctx.post('/api/zakat/calculations', { date: DATE }), 201);
    const pay = await ok<any>(ctx.post('/api/zakat/payments', { date: DATE, amount: '10', calculationId: calc.id }), 201);
    expect((await ctx.del(`/api/zakat/calculations/${calc.id}`)).status).toBe(422);
    await ok(ctx.del(`/api/zakat/payments/${pay.id}`), 204);
    await ok(ctx.del(`/api/zakat/calculations/${calc.id}`), 204);
    expect((await ctx.get(`/api/zakat/calculations/${calc.id}`)).status).toBe(404);
    const audit = await ctx.rawDb.query<{ table_name: string; action: string }>(`SELECT table_name, action FROM audit_log WHERE table_name LIKE 'zakat_%' ORDER BY id`);
    expect(audit.rows).toEqual([
      { table_name: 'zakat_payments', action: 'DELETE' },
      { table_name: 'zakat_calculations', action: 'DELETE' },
    ]);
  });
});

// ---------------------------------------------------------------- payments and side effects

describe('payments are tracking only', () => {
  it('estimated, paid and remaining; no wallet, expense or other record changes anywhere in the zakat section', async () => {
    await price('2026-10-14', 21, '4000.00');
    await buy('2025-06-01', 21, '100', '300000');
    await certificateWithReturns();
    const before = await fingerprint();

    await preview();
    await settings({ hawlStartDate: HAWL, rulesReviewed: true });
    const calc = await ok<any>(ctx.post('/api/zakat/calculations', { date: DATE }), 201);
    const p1 = await ok<any>(ctx.post('/api/zakat/payments', { date: '2026-10-15', amount: '5000.50', calculationId: calc.id, notes: 'جمعية خيرية' }), 201);
    await ok(ctx.post('/api/zakat/payments', { date: '2026-10-15', amount: '1000' }), 201);
    await ok(ctx.patch(`/api/zakat/payments/${p1.id}`, { amount: '6000.25' }));

    const overview = await ok<any>(ctx.get('/api/zakat'));
    expect(overview.calculations[0]).toMatchObject({ id: calc.id, estimatedZakat: '12650.00', paid: '6000.25', remaining: '6649.75' });
    expect(overview.totals).toEqual({ paid: '7000.25', unlinkedPaid: '1000.00', latest: { calculationId: calc.id, date: DATE, estimatedZakat: '12650.00', paid: '6000.25', remaining: '6649.75' } });
    await ok(ctx.del(`/api/zakat/payments/${p1.id}`), 204);
    await ok(ctx.del(`/api/zakat/calculations/${calc.id}`), 204);

    expect(await fingerprint()).toEqual(before);
  });

  it('linking an existing expense: once only, deleting either side never touches the other', async () => {
    const zakatCategory = (await ctx.get('/api/categories')).body.data[0].id;
    const expense = await ok<any>(ctx.post('/api/expenses', { date: '2026-10-10', amount: '2500', walletId: bank, categoryId: zakatCategory, description: 'زكاة' }), 201);
    const balance = async () => (await ctx.get(`/api/wallets/${bank}`)).body.data.balance.balance;
    const walletAfterExpense = await balance();

    const pay = await ok<any>(ctx.post('/api/zakat/payments', { date: '2026-10-10', amount: '2500', expenseTransactionId: expense.id }), 201);
    expect(pay.expense).toMatchObject({ date: '2026-10-10', amount: '2500.00', description: 'زكاة' });
    const dup = await ctx.post('/api/zakat/payments', { date: '2026-10-10', amount: '2500', expenseTransactionId: expense.id });
    expect(dup.status).toBe(409);
    expect(dup.body.error.message).toContain('لا يُحتسب المبلغ مرتين');
    expect(await balance()).toBe(walletAfterExpense);

    // Deleting the zakat payment leaves the expense.
    const pay2 = await ok<any>(ctx.post('/api/zakat/payments', { date: '2026-10-11', amount: '100' }), 201);
    await ok(ctx.del(`/api/zakat/payments/${pay.id}`), 204);
    expect((await ctx.get(`/api/expenses/${expense.id}`)).status).toBe(200);
    // Deleting the expense keeps the zakat payment and clears the link.
    await ok(ctx.patch(`/api/zakat/payments/${pay2.id}`, { expenseTransactionId: expense.id }));
    await ok(ctx.del(`/api/expenses/${expense.id}`), 204);
    const left = (await ok<any>(ctx.get('/api/zakat'))).payments;
    expect(left).toEqual([expect.objectContaining({ id: pay2.id, amount: '100.00', expenseTransactionId: null, expense: null })]);
  });

  it('validates amount, dates and references', async () => {
    expect((await ctx.post('/api/zakat/payments', { date: DATE, amount: '0' })).status).toBe(400);
    expect((await ctx.post('/api/zakat/payments', { date: DATE, amount: '1.005' })).status).toBe(400);
    expect((await ctx.post('/api/zakat/payments', { date: '2099-01-01', amount: '1' })).status).toBe(422);
    expect((await ctx.post('/api/zakat/payments', { date: DATE, amount: '1', calculationId: 999 })).status).toBe(422);
    expect((await ctx.post('/api/zakat/payments', { date: DATE, amount: '1', expenseTransactionId: 999 })).status).toBe(422);
  });
});

// ---------------------------------------------------------------- isolation

describe('user isolation', () => {
  it("another user's records are invisible and cannot be referenced", async () => {
    await price('2026-10-14', 21, '4000.00');
    await buy('2025-06-01', 21, '100', '300000');
    const calc = await ok<any>(ctx.post('/api/zakat/calculations', { date: DATE }), 201);
    const pay = await ok<any>(ctx.post('/api/zakat/payments', { date: DATE, amount: '50', calculationId: calc.id }), 201);
    const expense = await ok<any>(ctx.post('/api/expenses', { date: '2026-10-10', amount: '25', walletId: bank, categoryId: (await ctx.get('/api/categories')).body.data[0].id }), 201);

    const b = await ctx.registerUser('zakat.b@example.com', testPhone());
    const asB = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', url: string, body?: unknown) => ctx.request(method, url, body, b.cookie);
    const mine = (await asB('GET', '/api/zakat')).body.data;
    expect(mine).toMatchObject({ calculations: [], payments: [], totals: { paid: '0.00', latest: null } });
    expect(mine.settings.updatedAt).toBeNull();
    const bPreview = (await asB('GET', `/api/zakat/preview?date=${DATE}`)).body.data;
    expect(bPreview.gold.lines).toEqual([]);
    expect(bPreview.nisab.value).toBeNull(); // A's prices are A's
    expect((await asB('GET', `/api/zakat/calculations/${calc.id}`)).status).toBe(404);
    expect((await asB('DELETE', `/api/zakat/calculations/${calc.id}`)).status).toBe(404);
    expect((await asB('PATCH', `/api/zakat/payments/${pay.id}`, { amount: '1' })).status).toBe(404);
    expect((await asB('DELETE', `/api/zakat/payments/${pay.id}`)).status).toBe(404);
    expect((await asB('POST', '/api/zakat/payments', { date: DATE, amount: '1', calculationId: calc.id })).status).toBe(422);
    expect((await asB('POST', '/api/zakat/payments', { date: DATE, amount: '1', expenseTransactionId: expense.id })).status).toBe(422);
    await asB('PUT', '/api/zakat/settings', { nisabKarat: 24 });
    expect((await ok<any>(ctx.get('/api/zakat'))).settings.nisabKarat).toBe(21);
    expect((await ok<any>(ctx.get(`/api/zakat/calculations/${calc.id}`))).paid).toBe('50.00');
  });

  it('signed-out requests are refused', async () => {
    for (const [method, url] of [
      ['GET', '/api/zakat'],
      ['GET', '/api/zakat/preview'],
      ['PUT', '/api/zakat/settings'],
      ['POST', '/api/zakat/calculations'],
      ['POST', '/api/zakat/payments'],
    ] as const) {
      expect((await ctx.request(method, url, method === 'GET' ? undefined : {})).status, url).toBe(401);
    }
  });
});
