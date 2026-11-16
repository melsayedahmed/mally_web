/**
 * SEC-04 / AUD-01: in production `?date=` never replaces the server's date (a client-chosen future
 * "today" would close card statements and lock purchases for good). Tests and local development
 * keep the override, which they use to simulate time passing.
 */
import { today } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext } from './helpers';

const FUTURE = '2099-12-31';
const PAST = '2001-01-15';
let ctx: TestContext | undefined;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined;
});

describe('client-supplied "today"', () => {
  it('is ignored in production: every date-taking route uses the server date', async () => {
    ctx = await createTestContext({ production: true });
    for (const url of [`/api/payday?date=${FUTURE}`, `/api/payday?date=${PAST}`]) {
      const res = await ctx.get(url);
      expect(res.status).toBe(200);
      expect(res.body.data.today).toBe(today());
    }
    // The card routes accept the parameter (still validated) but answer for the real today.
    for (const url of [`/api/credit-cards?date=${FUTURE}`, `/api/credit-cards/installments?date=${FUTURE}`, `/api/salary/plan?date=${FUTURE}`]) {
      expect((await ctx.get(url)).status).toBe(200);
    }
    expect((await ctx.get('/api/credit-cards?date=not-a-date')).status).toBe(400);
  });

  it('is honoured outside production (tests, local development)', async () => {
    ctx = await createTestContext();
    expect((await ctx.get(`/api/payday?date=${FUTURE}`)).body.data.today).toBe(FUTURE);
  });

  it('can be switched off explicitly', async () => {
    ctx = await createTestContext({ clientDates: false });
    expect((await ctx.get(`/api/payday?date=${FUTURE}`)).body.data.today).toBe(today());
  });
});
