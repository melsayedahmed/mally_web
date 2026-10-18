/**
 * Certificate rate types through the API: fixed stays the default and
 * unchanged; declining years are terms (locked once a return is received);
 * variable and floating certificates record rate changes that re-price only
 * the returns not yet received; one user's certificates are out of another's
 * reach; existing certificates become fixed with nothing else changed.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { type TestContext, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let wallet: number;

beforeEach(async () => {
  ctx = await createTestContext();
  wallet = await createWallet(ctx, 'البنك', '500000.00', '2020-01-01');
});
afterEach(() => ctx.close());

// 100,000 for 2 years, quarterly, issued 2026-01-15, maturing 2028-01-15.
const create = (extra: Record<string, unknown> = {}) =>
  ctx.post('/api/certificates', {
    certificateNumber: 'R-1',
    principal: '100000',
    annualRatePercent: '24',
    maturityDate: '2028-01-15',
    durationYears: 2,
    payoutFrequency: 'quarterly',
    ...extra,
  });
const amounts = (data: { returns: { amount: string }[] }) => data.returns.map((r) => r.amount);
const receiveFirst = async (data: { id: number; returns: { id: number }[] }) =>
  ctx.post(`/api/certificates/${data.id}/returns/${data.returns[0]!.id}/receive`, { receivedDate: '2026-04-15', walletId: wallet });

describe('fixed rate', () => {
  it('is the default, with the same figures as before', async () => {
    const res = await create();
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ rateType: 'fixed', referenceRatePercent: null, rateMarginPercent: null, rateChanges: [], periodicReturn: '6000.00', totalReturn: '48000.00' });
  });

  it('does not accept rate changes', async () => {
    const { body } = await create();
    const res = await ctx.post(`/api/certificates/${body.data.id}/rate-changes`, { effectiveDate: '2026-07-15', ratePercent: '18' });
    expect(res.status).toBe(422);
    expect(res.body.error.rule).toBe('INVALID_STATE');
  });
});

describe('declining rate', () => {
  const declining = (extra: Record<string, unknown> = {}) =>
    create({ rateType: 'declining', annualRatePercent: '30', decliningRates: ['25', '20'], maturityDate: '2029-01-15', durationYears: 3, ...extra });

  it('stores a preset rate per year and pays each year at its rate', async () => {
    const res = await declining();
    expect(res.status).toBe(201);
    const d = res.body.data;
    expect(d).toMatchObject({ rateType: 'declining', annualRatePercent: '30.0000', totalReturn: '75000.00', averageRatePercent: '25' });
    expect(d.rateChanges.map((c: { effectiveDate: string; ratePercent: string }) => [c.effectiveDate, c.ratePercent])).toEqual([
      ['2027-01-15', '25.0000'],
      ['2028-01-15', '20.0000'],
    ]);
    expect(amounts(d)).toEqual([...Array(4).fill('7500.00'), ...Array(4).fill('6250.00'), ...Array(4).fill('5000.00')]);
  });

  it('rejects rates that do not decline, or a missing year', async () => {
    expect((await declining({ decliningRates: ['30', '20'] })).status).toBe(422);
    expect((await declining({ decliningRates: ['25'] })).body.error.fields).toHaveProperty('decliningRates');
    expect((await declining({ decliningRates: undefined })).status).toBe(400);
  });

  it('the years can be edited until a return is received, then they lock', async () => {
    const { body } = await declining();
    const edited = await ctx.patch(`/api/certificates/${body.data.id}`, { decliningRates: ['22', '18'] });
    expect(edited.status).toBe(200);
    expect(edited.body.data.totalReturn).toBe('70000.00');
    expect((await receiveFirst(edited.body.data)).status).toBe(200);
    const locked = await ctx.patch(`/api/certificates/${body.data.id}`, { decliningRates: ['25', '20'] });
    expect(locked.status).toBe(422);
    expect(locked.body.error.rule).toBe('INVALID_STATE');
    // Other edits still work, and an unchanged patch is not a change of terms.
    expect((await ctx.patch(`/api/certificates/${body.data.id}`, { bankName: 'البنك الأهلي', rateType: 'declining' })).status).toBe(200);
    // Recorded changes are only for variable and floating certificates.
    expect((await ctx.post(`/api/certificates/${body.data.id}/rate-changes`, { effectiveDate: '2027-06-15', ratePercent: '10' })).status).toBe(422);
  });

  it('changing the term re-dates the years', async () => {
    const { body } = await declining();
    const res = await ctx.patch(`/api/certificates/${body.data.id}`, { maturityDate: '2029-03-01' });
    expect(res.status).toBe(200);
    expect(res.body.data.rateChanges.map((c: { effectiveDate: string }) => c.effectiveDate)).toEqual(['2027-03-01', '2028-03-01']);
  });
});

describe('variable rate', () => {
  it('a recorded change re-prices the returns not yet received', async () => {
    const { body } = await create({ rateType: 'variable' });
    const id = body.data.id;
    expect((await receiveFirst(body.data)).status).toBe(200);

    const res = await ctx.post(`/api/certificates/${id}/rate-changes`, { effectiveDate: '2026-06-15', ratePercent: '18', notes: 'قرار البنك' });
    expect(res.status).toBe(200);
    const d = res.body.data;
    // Q1 received at 24%; Q2 blends 2 months at 24% and 1 at 18%; the rest at 18%.
    expect(amounts(d)).toEqual(['6000.00', '5500.00', ...Array(6).fill('4500.00')]);
    expect(d.returns[0]).toMatchObject({ status: 'received', amount: '6000.00', actualAmount: '6000.00' });
    expect(d).toMatchObject({ totalReturn: '38500.00', currentRatePercent: '18.0000' });
    expect(d.rateChanges).toMatchObject([{ effectiveDate: '2026-06-15', ratePercent: '18.0000', referenceRatePercent: null, notes: 'قرار البنك' }]);

    // Income already booked is untouched.
    const income = (await ctx.rawDb.query<{ amount: string }>('SELECT amount FROM income_transactions')).rows;
    expect(income).toEqual([{ amount: '6000.00' }]);

    // Removing the change restores the expected returns.
    const removed = await ctx.del(`/api/certificates/${id}/rate-changes/${d.rateChanges[0].id}`);
    expect(removed.status).toBe(200);
    expect(amounts(removed.body.data)).toEqual(Array(8).fill('6000.00'));
  });

  it('refuses a change that would alter a received return', async () => {
    const { body } = await create({ rateType: 'variable' });
    await receiveFirst(body.data);
    const res = await ctx.post(`/api/certificates/${body.data.id}/rate-changes`, { effectiveDate: '2026-02-01', ratePercent: '18' });
    expect(res.status).toBe(422);
    expect(res.body.error.fields).toHaveProperty('effectiveDate');
    expect(amounts((await ctx.get(`/api/certificates/${body.data.id}`)).body.data)).toEqual(Array(8).fill('6000.00'));
  });

  it('refuses a change outside the term or on a date already used', async () => {
    const { body } = await create({ rateType: 'variable' });
    const url = `/api/certificates/${body.data.id}/rate-changes`;
    expect((await ctx.post(url, { effectiveDate: '2028-02-01', ratePercent: '18' })).status).toBe(422);
    expect((await ctx.post(url, { effectiveDate: '2026-07-15', ratePercent: '18' })).status).toBe(200);
    expect((await ctx.post(url, { effectiveDate: '2026-07-15', ratePercent: '17' })).status).toBe(409);
    expect((await ctx.post(url, { effectiveDate: '2026-07-15' })).status).toBe(400);
  });

  it('switching to fixed before any receipt drops the changes', async () => {
    const { body } = await create({ rateType: 'variable' });
    await ctx.post(`/api/certificates/${body.data.id}/rate-changes`, { effectiveDate: '2026-07-15', ratePercent: '18' });
    const res = await ctx.patch(`/api/certificates/${body.data.id}`, { rateType: 'fixed' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ rateType: 'fixed', rateChanges: [], totalReturn: '48000.00' });
  });
});

describe('floating rate', () => {
  const floating = () => create({ rateType: 'floating', referenceRatePercent: '22', rateMarginPercent: '2', annualRatePercent: undefined });

  it('the rate is the reference rate plus the margin', async () => {
    const res = await floating();
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ rateType: 'floating', annualRatePercent: '24.0000', referenceRatePercent: '22.0000', rateMarginPercent: '2.0000', totalReturn: '48000.00' });
  });

  it('a change records the new reference rate; the margin is added', async () => {
    const { body } = await floating();
    const url = `/api/certificates/${body.data.id}/rate-changes`;
    expect((await ctx.post(url, { effectiveDate: '2026-07-15', ratePercent: '16' })).body.error.fields).toHaveProperty('referenceRatePercent');
    const res = await ctx.post(url, { effectiveDate: '2026-07-15', referenceRatePercent: '16' });
    expect(res.status).toBe(200);
    expect(res.body.data.rateChanges).toMatchObject([{ ratePercent: '18.0000', referenceRatePercent: '16.0000' }]);
    expect(amounts(res.body.data)).toEqual(['6000.00', '6000.00', ...Array(6).fill('4500.00')]);
  });

  it('a new margin before any receipt moves every rate', async () => {
    const { body } = await floating();
    await ctx.post(`/api/certificates/${body.data.id}/rate-changes`, { effectiveDate: '2026-07-15', referenceRatePercent: '16' });
    const res = await ctx.patch(`/api/certificates/${body.data.id}`, { rateMarginPercent: '-1' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ annualRatePercent: '21.0000', rateMarginPercent: '-1.0000' });
    expect(res.body.data.rateChanges).toMatchObject([{ ratePercent: '15.0000', referenceRatePercent: '16.0000' }]);
  });

  it('the database keeps the rate equal to reference + margin', async () => {
    const { body } = await floating();
    await expect(ctx.rawDb.query('UPDATE bank_certificates SET annual_rate_percent = 30 WHERE id = $1', [body.data.id])).rejects.toThrow(/chk_bank_certificates_floating/);
  });
});

describe('isolation', () => {
  it('another user can neither see nor change a certificate’s rate changes', async () => {
    const { body } = await create({ rateType: 'variable' });
    const id = body.data.id;
    const mine = await ctx.post(`/api/certificates/${id}/rate-changes`, { effectiveDate: '2026-07-15', ratePercent: '18' });
    const b = await ctx.registerUser('b.rates@example.com', testPhone());
    expect((await ctx.request('POST', `/api/certificates/${id}/rate-changes`, { effectiveDate: '2026-10-15', ratePercent: '1' }, b.cookie)).status).toBe(404);
    expect((await ctx.request('DELETE', `/api/certificates/${id}/rate-changes/${mine.body.data.rateChanges[0].id}`, undefined, b.cookie)).status).toBe(404);
    expect((await ctx.get(`/api/certificates/${id}`)).body.data.rateChanges).toHaveLength(1);
  });
});

describe('existing certificates', () => {
  it('the migration makes every existing certificate fixed and leaves amounts and returns as they were', async () => {
    const db = await openDatabase();
    try {
      await runMigrations(
        db,
        migrations.filter((m) => m.id < '0028'),
      );
      const user = (await db.query<{ id: number }>(`INSERT INTO users (email) VALUES ('legacy.rate@example.com') RETURNING id`)).rows[0]!.id;
      const cert = (
        await db.query<{ id: number }>(
          `INSERT INTO bank_certificates (user_id, certificate_number, principal, annual_rate_percent, maturity_date, duration_years, start_date)
           VALUES ($1, 'L-1', 10000, 20, '2027-03-01', 1, '2026-03-01') RETURNING id`,
          [user],
        )
      ).rows[0]!.id;
      await db.query(`INSERT INTO certificate_returns (user_id, certificate_id, sequence, due_date, amount) VALUES ($1, $2, 1, '2026-06-01', 500)`, [user, cert]);
      const before = (await db.query('SELECT * FROM certificate_returns ORDER BY id')).rows;
      await runMigrations(db);
      expect((await db.query('SELECT rate_type, reference_rate_percent, rate_margin_percent, annual_rate_percent FROM bank_certificates')).rows).toEqual([
        { rate_type: 'fixed', reference_rate_percent: null, rate_margin_percent: null, annual_rate_percent: '20.0000' },
      ]);
      // Later migrations may add columns (e.g. destination_wallet_id, receipt_method: NULL for existing returns); the data is unchanged.
      const after = (await db.query<Record<string, unknown>>('SELECT * FROM certificate_returns ORDER BY id')).rows;
      expect(after.map((r) => [r.destination_wallet_id ?? null, r.receipt_method ?? null])).toEqual(after.map(() => [null, null]));
      expect(after.map(({ destination_wallet_id: _, receipt_method: __, ...r }) => r)).toEqual(before);
      expect((await db.query('SELECT count(*)::int AS n FROM certificate_rate_changes')).rows[0]).toEqual({ n: 0 });
    } finally {
      await db.close();
    }
  });
});
