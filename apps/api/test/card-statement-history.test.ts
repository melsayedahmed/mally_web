/**
 * A closed credit-card statement is history in every module: any record paid
 * from a card's wallet and billed on a closed statement can't be edited or
 * deleted where it was recorded (association installments, gold purchases,
 * loans given, debt repayments, certificate purchases), exactly as expenses
 * and transfers already can't. Records not billed yet stay editable.
 */
import { todayIn } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let bank: number;
let card: { id: number; walletId: number };
const TODAY = () => todayIn('Africa/Cairo');
const LATER = '2027-06-01';

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '100000.00', '2025-01-01');
  card = (
    await ctx.post('/api/credit-cards', { name: 'بطاقة السجل', creditLimit: '90000', repaymentMode: 'statement', statementClosingDay: 20, dueRule: 'days_after_close', paymentDueDays: 15, openingDate: '2025-01-01' })
  ).body.data;
});
afterEach(() => ctx.close());

/** Read the card on a later date: every cycle up to then closes (statements written once). */
const closeStatements = async () => {
  const c = (await ctx.get(`/api/credit-cards/${card.id}?date=${LATER}`)).body.data;
  expect(c.statements.length).toBeGreaterThan(0);
  return c;
};
const ok = (res: { status: number; body: unknown }, status = 201) => {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return (res.body as { data: Record<string, unknown> & { id: number } }).data;
};

describe('records billed on a closed card statement', () => {
  it('association installment paid by card', async () => {
    const a = ok(await ctx.post('/api/associations', { name: 'جمعية', startDate: TODAY(), installmentsCount: 10, shareAmount: '1000' }));
    const after = ok(await ctx.post(`/api/associations/${a.id}/payments`, { date: TODAY(), walletId: card.walletId }));
    const paymentId = (after.payments as { id: number }[])[0]!.id;
    const before = await closeStatements();
    expect((await ctx.del(`/api/associations/${a.id}/payments/${paymentId}`)).status).toBe(422);
    expect((await ctx.patch(`/api/associations/${a.id}/payments/${paymentId}`, { walletId: bank })).status).toBe(422);
    expect((await ctx.del(`/api/associations/${a.id}`)).status).toBe(422);
    expect((await closeStatements()).figures.outstanding).toBe(before.figures.outstanding);
  });

  it('gold bought by card', async () => {
    const g = ok(await ctx.post('/api/gold', { date: TODAY(), karat: 21, weightGrams: '5', purchasePrice: '20000', walletId: card.walletId }));
    const before = await closeStatements();
    expect((await ctx.del(`/api/gold/${g.id}`)).status).toBe(422);
    expect((await ctx.patch(`/api/gold/${g.id}`, { purchasePrice: '1' })).status).toBe(422);
    expect((await closeStatements()).figures.outstanding).toBe(before.figures.outstanding);
  });

  it('loan given and debt repaid from the card', async () => {
    const loan = ok(await ctx.post('/api/loans', { date: TODAY(), principal: '3000', walletId: card.walletId, borrowerName: 'أحمد' }));
    const debt = ok(await ctx.post('/api/debts', { date: TODAY(), principal: '5000', walletId: bank, lenderName: 'سعيد' }));
    const repaid = ok(await ctx.post(`/api/debts/${debt.id}/repayments`, { date: TODAY(), amount: '1000', walletId: card.walletId }));
    const repaymentId = (repaid.repayments as { id: number }[])[0]!.id;
    const before = await closeStatements();
    expect((await ctx.del(`/api/loans/${loan.id}`)).status).toBe(422);
    expect((await ctx.patch(`/api/loans/${loan.id}`, { principal: '1' })).status).toBe(422);
    expect((await ctx.del(`/api/debts/${debt.id}/repayments/${repaymentId}`)).status).toBe(422);
    expect((await ctx.patch(`/api/debts/${debt.id}/repayments/${repaymentId}`, { amount: '1' })).status).toBe(422);
    expect((await closeStatements()).figures.outstanding).toBe(before.figures.outstanding);
  });

  it('certificate bought by card', async () => {
    const c = ok(await ctx.post('/api/certificates', { certificateNumber: 'C-1', principal: '10000', annualRatePercent: '20', maturityDate: '2029-01-01', durationYears: 3, walletId: card.walletId, startDate: TODAY() }));
    const before = await closeStatements();
    expect((await ctx.del(`/api/certificates/${c.id}`)).status).toBe(422);
    expect((await closeStatements()).figures.outstanding).toBe(before.figures.outstanding);
  });
});

describe('records not billed yet stay editable', () => {
  it('a gold purchase by card can be deleted before its statement closes', async () => {
    const g = ok(await ctx.post('/api/gold', { date: TODAY(), karat: 21, weightGrams: '5', purchasePrice: '20000', walletId: card.walletId }));
    expect((await ctx.del(`/api/gold/${g.id}`)).status).toBeLessThan(300);
    expect((await ctx.get(`/api/credit-cards/${card.id}`)).body.data.figures.outstanding).toBe('0.00');
  });
});
