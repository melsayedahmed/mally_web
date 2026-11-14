/**
 * The certificates page's figures across the lifecycle: active, matured with the principal not yet
 * received (an outstanding receivable), fully received (principal and returns back in a wallet), and
 * redeemed early. Once the principal is received the certificate is no longer a held asset, its remaining
 * returns and annual return leave the forward-looking figures, its received returns stay in the history,
 * and each amount reaches the wallets exactly once. A redeemed certificate still owes the returns due on
 * or before its redemption date; the ones after it never come — the same on the page, the dashboard and
 * the calendar. Dates are relative to the real today (the API reads it itself). Illustrative amounts.
 */
import { addDays, addMonths, annualReturn, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, count, createTestContext, createWallet } from './helpers';

const T = today();
let ctx: TestContext;
let bank: number;
let cash: number;

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '500000.00', '2020-01-01');
  cash = await createWallet(ctx, 'الكاش', '1000.00', '2020-01-01');
});
afterEach(() => ctx.close());

type Ret = { id: number; sequence: number; dueDate: string; status: string };
async function certificate(body: Record<string, unknown>) {
  const res = await ctx.post('/api/certificates', body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.data.id as number, returns: res.body.data.returns as Ret[] };
}
const ok = async (p: Promise<{ status: number; body: { data: unknown } }>) => {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data;
};
const receive = (id: number, returnId: number, walletId: number, receivedDate: string) => ok(ctx.post(`/api/certificates/${id}/returns/${returnId}/receive`, { receivedDate, walletId }));
const overview = async () => (await ctx.get('/api/certificates')).body.data;
const statusOf = async (id: number) => (await overview()).certificates.find((c: { id: number }) => c.id === id).status;

/** A — active: 100,000 at 24%, annual, 3 years, maturing in 1 year and 15 days. Returns of 24,000 due T−1y+15d (received), T+15d, T+1y+15d. */
const A = () => certificate({ certificateNumber: 'A', principal: '100000', annualRatePercent: '24', maturityDate: addDays(addMonths(T, 12), 15), durationYears: 3, payoutFrequency: 'annual' });
/** B — matured 10 days ago, nothing received: 50,000 at 20%, one return of 10,000 at maturity. */
const B = () => certificate({ certificateNumber: 'B', principal: '50000', annualRatePercent: '20', maturityDate: addDays(T, -10), durationYears: 1, payoutFrequency: 'at_maturity' });
/** C — bought from the bank wallet, matured 30 days ago: 40,000 at 25%, one return of 10,000 at maturity. */
const C = () => certificate({ certificateNumber: 'C', principal: '40000', annualRatePercent: '25', maturityDate: addDays(T, -30), durationYears: 1, payoutFrequency: 'at_maturity', walletId: bank });
/** D — 60,000 at 20%, quarterly, 1 year, maturing in 60 days: 3,000 due T−210d, T−120d, T−30d, T+60d. */
const D = () => certificate({ certificateNumber: 'D', principal: '60000', annualRatePercent: '20', maturityDate: addDays(T, 60), durationYears: 1, payoutFrequency: 'quarterly' });

describe('a certificate from matured to fully received', () => {
  it('matured and unreceived is an outstanding receivable; once principal and return are received it leaves every forward-looking figure, kept in the history', async () => {
    const c = await C();
    expect(await balanceOf(ctx, bank)).toBe('460000.00'); // bought from the wallet

    // Before: matured, the principal still held, the return still owed (overdue).
    let o = await overview();
    expect(o.certificates[0]).toMatchObject({ status: 'matured', outstandingCount: 1, outstandingTotal: '10000.00', nextReturn: { sequence: 1, expectedAmount: '10000.00' } });
    expect(o.summary).toMatchObject({
      count: 1, openCount: 1, heldPrincipal: '40000.00', remainingReturns: '10000.00', remainingValue: '50000.00',
      totalAnnualReturn: '0.00', totalReceivedReturns: '0.00', activeCount: 0, nearMaturityCount: 0, maturedCount: 1, redeemedCount: 0,
    });
    expect(o.upcomingReturns).toEqual([expect.objectContaining({ certificateNumber: 'C', expectedAmount: '10000.00', overdue: true })]);

    // Receive the principal and the final return into the bank, in one step.
    await ok(ctx.post(`/api/certificates/${c.id}/redeem`, { date: addDays(T, -30), walletId: bank, finalReturn: { walletId: bank } }));

    // After: fully received. A fresh read (as after a refresh) shows the same.
    o = await overview();
    expect(o.certificates[0]).toMatchObject({ status: 'redeemed', redeemedDate: addDays(T, -30), receivedCount: 1, receivedTotal: '10000.00', outstandingCount: 0, outstandingTotal: '0.00', nextReturn: null });
    expect(o.summary).toMatchObject({
      count: 1, openCount: 0, heldPrincipal: '0.00', remainingReturns: '0.00', remainingValue: '0.00',
      totalAnnualReturn: '0.00', totalReceivedReturns: '10000.00', activeCount: 0, nearMaturityCount: 0, maturedCount: 0, redeemedCount: 1,
      // The history is kept.
      totalPrincipal: '40000.00', totalExpectedReturns: '10000.00', totalMaturityValue: '50000.00',
    });
    expect(o.upcomingReturns).toEqual([]);
    expect(o.upcomingTotal).toBe('0.00');
    // The wallet: −40,000 at purchase, +40,000 principal, +10,000 return — each once.
    expect(await balanceOf(ctx, bank)).toBe('510000.00');
    expect(await count(ctx, 'income_transactions')).toBe(1);

    // Received once: neither the return nor the principal can be received again.
    const again = await ctx.post(`/api/certificates/${c.id}/returns/${c.returns[0]!.id}/receive`, { receivedDate: T, walletId: bank });
    expect(again.status).toBe(422);
    expect((await ctx.post(`/api/certificates/${c.id}/redeem`, { date: T, walletId: bank })).status).toBe(422);
    expect(await balanceOf(ctx, bank)).toBe('510000.00');

    // Undoing the redemption brings it back to an outstanding principal (the final return stays received).
    await ok(ctx.del(`/api/certificates/${c.id}/redeem`));
    o = await overview();
    expect(o.summary).toMatchObject({ openCount: 1, heldPrincipal: '40000.00', remainingReturns: '0.00', maturedCount: 1, redeemedCount: 0, totalReceivedReturns: '10000.00' });
    expect(await balanceOf(ctx, bank)).toBe('470000.00');
  });
});

describe('every figure with active, matured-unreceived, fully received and early-redeemed certificates', () => {
  it('counts each certificate in the right state and each amount once', async () => {
    const a = await A();
    const b = await B();
    const c = await C();
    const d = await D();
    expect(a.returns.map((r) => r.dueDate)).toEqual([addDays(addMonths(T, -12), 15), addDays(T, 15), addDays(addMonths(T, 12), 15)]);
    expect(d.returns.map((r) => r.dueDate)).toEqual([addMonths(addDays(T, 60), -9), addMonths(addDays(T, 60), -6), addMonths(addDays(T, 60), -3), addDays(T, 60)]);

    await receive(a.id, a.returns[0]!.id, bank, a.returns[0]!.dueDate); // A: first return into the bank
    await ok(ctx.post(`/api/certificates/${c.id}/redeem`, { date: addDays(T, -30), walletId: bank, finalReturn: { walletId: bank } })); // C: fully received
    await receive(d.id, d.returns[0]!.id, cash, d.returns[0]!.dueDate); // D: two returns into the cash wallet…
    await receive(d.id, d.returns[1]!.id, cash, d.returns[1]!.dueDate);
    await ok(ctx.post(`/api/certificates/${d.id}/redeem`, { date: addDays(T, -20), walletId: cash })); // …then redeemed early, the third return not received yet

    const o = await overview();
    const by = Object.fromEntries(o.certificates.map((x: { certificateNumber: string }) => [x.certificateNumber, x]));
    expect(by.A).toMatchObject({ status: 'active', outstandingCount: 2, outstandingTotal: '48000.00', receivedTotal: '24000.00', nextReturn: { sequence: 2 } });
    expect(by.B).toMatchObject({ status: 'matured', outstandingCount: 1, outstandingTotal: '10000.00', receivedTotal: '0.00' });
    expect(by.C).toMatchObject({ status: 'redeemed', outstandingCount: 0, outstandingTotal: '0.00', receivedTotal: '10000.00' });
    // D: return 3 (due before the redemption) is still owed; return 4 (after it) never comes.
    expect(by.D).toMatchObject({ status: 'redeemed', outstandingCount: 1, outstandingTotal: '3000.00', receivedTotal: '6000.00', nextReturn: { sequence: 3 } });

    expect(o.summary).toEqual({
      count: 4,
      openCount: 2, // A, B
      totalPrincipal: '250000.00',
      totalExpectedReturns: '104000.00', // A 72,000 + B 10,000 + C 10,000 + D 12,000: whole terms, history
      totalMaturityValue: '354000.00',
      heldPrincipal: '150000.00', // A + B
      remainingReturns: '61000.00', // A 48,000 + B 10,000 + D's third 3,000
      remainingValue: '211000.00',
      totalAnnualReturn: annualReturn('100000', '24'), // A only: B has matured, C and D are redeemed
      totalReceivedReturns: '40000.00', // A 24,000 + C 10,000 + D 6,000
      activeCount: 1,
      nearMaturityCount: 0,
      maturedCount: 1,
      redeemedCount: 2,
    });
    // Overdue first (D's third, then B's), then A's next; D's fourth is not expected.
    expect(o.upcomingReturns.map((r: { certificateNumber: string; sequence: number; overdue: boolean }) => [r.certificateNumber, r.sequence, r.overdue])).toEqual([
      ['D', 3, true],
      ['B', 1, true],
      ['A', 2, false],
      ['A', 3, false],
    ]);
    expect(o.upcomingTotal).toBe('24000.00'); // A's return in 15 days; D's in 60 days never comes

    // Wallets: each amount once. Bank: −40,000 (C bought) +40,000 (C principal) +10,000 (C return) +24,000 (A return). Cash: +60,000 (D principal) +6,000 (D returns).
    expect(await balanceOf(ctx, bank)).toBe('534000.00');
    expect(await balanceOf(ctx, cash)).toBe('67000.00');
    expect(await count(ctx, 'income_transactions')).toBe(4);

    // The home dashboard reads the same summary.
    const dash = (await ctx.get(`/api/dashboard/overview?year=${Number(T.slice(0, 4))}&month=${Number(T.slice(5, 7))}`)).body.data;
    expect(dash.investments.certificates).toMatchObject({ openCount: 2, heldPrincipal: '150000.00', remainingReturns: '61000.00', maturedCount: 1, redeemedCount: 2, overdueReturns: 2 });
    expect(dash.investments.certificates.nextReturn).toMatchObject({ certificateNumber: 'A', expectedAmount: '24000.00' });

    // The calendar: D's third return is still listed, its fourth is not.
    const returnsIn = async (from: string, to: string) => {
      const res = await ctx.get(`/api/calendar?from=${from}&to=${to}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return [...res.body.data.events, ...res.body.data.overdueBefore].filter((e: { source: string }) => e.source === 'certificate_return').map((e: { key: string }) => Number(e.key.split(':')[1])); // key: source:record:date
    };
    const past = await returnsIn(addDays(T, -40), T);
    expect(past).toContain(d.returns[2]!.id);
    expect(past).toContain(b.returns[0]!.id);
    const ahead = await returnsIn(addDays(T, 50), addDays(T, 70));
    expect(ahead).not.toContain(d.returns[3]!.id);

    // The same after a fresh read.
    expect((await overview()).summary).toEqual(o.summary);
    expect(await statusOf(b.id)).toBe('matured');
  });

  it('receiving the owed return of a redeemed certificate moves it from remaining to received, once', async () => {
    const d = await D();
    await ok(ctx.post(`/api/certificates/${d.id}/redeem`, { date: addDays(T, -20), walletId: cash }));
    let s = (await overview()).summary;
    // Returns 1–3 are due before the redemption: still owed. Return 4 is not.
    expect(s).toMatchObject({ remainingReturns: '9000.00', heldPrincipal: '0.00', redeemedCount: 1, totalReceivedReturns: '0.00' });
    await receive(d.id, d.returns[2]!.id, cash, addDays(T, -5));
    s = (await overview()).summary;
    expect(s).toMatchObject({ remainingReturns: '6000.00', totalReceivedReturns: '3000.00' });
    expect(await balanceOf(ctx, cash)).toBe('64000.00'); // 1,000 + 60,000 principal + 3,000 return
  });
});
