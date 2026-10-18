/**
 * Certificate payout frequencies through the API: the chosen frequency is
 * stored and drives the schedule, the figures and the reminders; it locks
 * once a return is received; older certificates stay quarterly; one user's
 * certificates are out of another's reach.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { generateReminders } from '../src/services/reminders.service';
import { type TestContext, balanceOf, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let wallet: number;

beforeEach(async () => {
  ctx = await createTestContext();
  wallet = await createWallet(ctx, 'البنك', '500000.00', '2020-01-01');
});
afterEach(() => ctx.close());

// 100,000 at 24% for 2 years: 2,000 a month, 6,000 a quarter, … 48,000 in all.
const create = (extra: Record<string, unknown> = {}) =>
  ctx.post('/api/certificates', {
    certificateNumber: 'F-1',
    principal: '100000',
    annualRatePercent: '24',
    maturityDate: '2028-01-15',
    durationYears: 2,
    ...extra,
  });

describe('choosing the payout frequency', () => {
  it.each([
    ['monthly', 24, '2000.00', '2026-02-15'],
    ['quarterly', 8, '6000.00', '2026-04-15'],
    ['semi_annual', 4, '12000.00', '2026-07-15'],
    ['annual', 2, '24000.00', '2027-01-15'],
    ['at_maturity', 1, '48000.00', '2028-01-15'],
  ])('%s: %i returns of %s, the first on %s', async (payoutFrequency, count, amount, first) => {
    const res = await create({ payoutFrequency });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ payoutFrequency, payoutsCount: count, periodicReturn: amount, totalReturn: '48000.00', returnsCount: count });
    expect(res.body.data.returns[0]).toMatchObject({ sequence: 1, dueDate: first, amount });
    expect(res.body.data.returns.at(-1).dueDate).toBe('2028-01-15');
  });

  it('without a frequency a certificate is quarterly', async () => {
    const res = await create();
    expect(res.body.data).toMatchObject({ payoutFrequency: 'quarterly', periodicReturn: '6000.00', returnsCount: 8, returnMonths: [1, 4, 7, 10] });
  });

  it('rejects an unknown frequency', async () => {
    const res = await create({ payoutFrequency: 'weekly' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body.error)).toContain('payoutFrequency');
  });

  it('the overview totals one-year returns across frequencies', async () => {
    await create({ certificateNumber: 'M', payoutFrequency: 'monthly' });
    await create({ certificateNumber: 'E', payoutFrequency: 'at_maturity' });
    const s = (await ctx.get('/api/certificates')).body.data.summary;
    expect(s).toMatchObject({ count: 2, totalAnnualReturn: '48000.00', totalExpectedReturns: '96000.00' });
  });
});

describe('changing the frequency', () => {
  it('before any return is received it regenerates the schedule', async () => {
    const { body } = await create({ payoutFrequency: 'quarterly' });
    const res = await ctx.patch(`/api/certificates/${body.data.id}`, { payoutFrequency: 'monthly' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ payoutFrequency: 'monthly', returnsCount: 24, periodicReturn: '2000.00' });
  });

  it('after a return is received it is locked, other edits still work', async () => {
    const { body } = await create({ payoutFrequency: 'monthly' });
    const id = body.data.id;
    const r = await ctx.post(`/api/certificates/${id}/returns/${body.data.returns[0].id}/receive`, { receivedDate: '2026-02-15', walletId: wallet });
    expect(r.status).toBe(200);
    const locked = await ctx.patch(`/api/certificates/${id}`, { payoutFrequency: 'annual' });
    expect(locked.status).toBe(422);
    expect(locked.body.error.rule).toBe('INVALID_STATE');
    expect((await ctx.patch(`/api/certificates/${id}`, { bankName: 'بنك مصر', payoutFrequency: 'monthly' })).status).toBe(200);
    expect((await ctx.get(`/api/certificates/${id}`)).body.data).toMatchObject({ payoutFrequency: 'monthly', returnsCount: 24, receivedCount: 1 });
  });

  it('receiving a monthly return adds exactly that month’s return as income', async () => {
    const { body } = await create({ payoutFrequency: 'monthly' });
    const before = await balanceOf(ctx, wallet);
    await ctx.post(`/api/certificates/${body.data.id}/returns/${body.data.returns[0].id}/receive`, { receivedDate: '2026-02-15', walletId: wallet });
    expect(Number(await balanceOf(ctx, wallet)) - Number(before)).toBe(2000);
    const income = (await ctx.rawDb.query<{ amount: string }>(`SELECT amount FROM income_transactions`)).rows;
    expect(income).toEqual([{ amount: '2000.00' }]);
  });
});

describe('reminders name the frequency', () => {
  it('monthly and at-maturity returns', async () => {
    await create({ certificateNumber: 'M', payoutFrequency: 'monthly' });
    await create({ certificateNumber: 'E', payoutFrequency: 'at_maturity', maturityDate: '2026-02-15', durationYears: 1 });
    await generateReminders(ctx.rawDb, '2026-02-15' as never, ctx.user.id);
    const titles = (await ctx.rawDb.query<{ title: string }>(`SELECT title FROM notifications WHERE type = 'return_due' ORDER BY id`)).rows.map((r) => r.title);
    expect(titles).toContain('العائد الشهري مستحق اليوم');
    expect(titles).toContain('العائد في نهاية المدة مستحق اليوم');
    expect(titles.some((t) => t.includes('ربع سنوي'))).toBe(false);
  });
});

describe('isolation', () => {
  it('another user can neither see nor change a certificate’s frequency', async () => {
    const { body } = await create({ payoutFrequency: 'monthly' });
    const b = await ctx.registerUser('b.certs@example.com', testPhone());
    expect((await ctx.request('GET', `/api/certificates/${body.data.id}`, undefined, b.cookie)).status).toBe(404);
    expect((await ctx.request('PATCH', `/api/certificates/${body.data.id}`, { payoutFrequency: 'annual' }, b.cookie)).status).toBe(404);
    expect((await ctx.request('GET', '/api/certificates', undefined, b.cookie)).body.data.certificates).toEqual([]);
    expect((await ctx.get(`/api/certificates/${body.data.id}`)).body.data.payoutFrequency).toBe('monthly');
  });
});

describe('existing certificates', () => {
  it('the migration keeps every existing certificate quarterly and leaves amounts and returns as they were', async () => {
    const db = await openDatabase();
    try {
      await runMigrations(
        db,
        migrations.filter((m) => m.id < '0027'),
      );
      const user = (await db.query<{ id: number }>(`INSERT INTO users (email) VALUES ('legacy.cert@example.com') RETURNING id`)).rows[0]!.id;
      // A row whose unused column held another value; its figures were quarterly all along.
      const cert = (
        await db.query<{ id: number }>(
          `INSERT INTO bank_certificates (user_id, certificate_number, principal, annual_rate_percent, maturity_date, duration_years, start_date, payout_frequency)
           VALUES ($1, 'L-1', 10000, 20, '2027-03-01', 1, '2026-03-01', 'monthly') RETURNING id`,
          [user],
        )
      ).rows[0]!.id;
      await db.query(`INSERT INTO certificate_returns (user_id, certificate_id, sequence, due_date, amount) VALUES ($1, $2, 1, '2026-06-01', 500)`, [user, cert]);
      const returnsBefore = (await db.query('SELECT * FROM certificate_returns ORDER BY id')).rows;
      const { principal, annual_rate_percent } = (await db.query('SELECT principal, annual_rate_percent FROM bank_certificates')).rows[0]!;
      await runMigrations(db);
      expect((await db.query('SELECT payout_frequency, principal, annual_rate_percent FROM bank_certificates')).rows).toEqual([
        { payout_frequency: 'quarterly', principal, annual_rate_percent },
      ]);
      // Later migrations may add columns (e.g. destination_wallet_id, receipt_method: NULL for existing returns); the data is unchanged.
      const after = (await db.query<Record<string, unknown>>('SELECT * FROM certificate_returns ORDER BY id')).rows;
      expect(after.map((r) => [r.destination_wallet_id ?? null, r.receipt_method ?? null])).toEqual(after.map(() => [null, null]));
      expect(after.map(({ destination_wallet_id: _, receipt_method: __, ...r }) => r)).toEqual(returnsBefore);
    } finally {
      await db.close();
    }
  });
});
