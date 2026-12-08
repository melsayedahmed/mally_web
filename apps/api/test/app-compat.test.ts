/**
 * Installed phone apps from before P1 (P1·S12). A «Mally/1.0» build fails on any movement kind it doesn't know, so
 * the month's movements and a wallet's statement send it only the kinds it knows: a merge's adjustment and an
 * expense refund are left out, while every balance, running balance and total stays the server's own. The web and
 * newer app builds get every movement.
 */
import { randomUUID } from 'node:crypto';
import { today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KINDS_KNOWN_TO_APP_1_0, isApp1_0 } from '../src/lib/app-compat';
import { type TestContext, createTestContext, createWallet, idOf } from './helpers';

let ctx: TestContext;
const T = today();
const YEAR = Number(T.slice(0, 4));
const MONTH = Number(T.slice(5, 7));
const OLD_APP = 'Mally/1.0 (Android; Flutter)';
const NEW_APP = 'Mally/1.1 (Android; Flutter)';

async function ok<R = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<R> {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data as R;
}
async function as(ua: string | undefined, url: string) {
  const res = await ctx.inject({ method: 'GET', url, headers: ua ? { 'user-agent': ua } : {} });
  expect(res.statusCode, res.body).toBe(200);
  return JSON.parse(res.body).data;
}

let bank: number;
let card: number;

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'حساب البنك', '10000.00');
  card = await createWallet(ctx, 'كارت البنك القديم', '500.00');
  const food = await idOf(ctx, 'expense_categories', 'أكل');
  // This month: an expense, a refund of part of it, then the card merged into the bank with an adjustment.
  const e = await ok<any>(ctx.post('/api/expenses', { date: T, amount: '300.00', walletId: bank, categoryId: food }), 201);
  await ok(ctx.post(`/api/expenses/${e.id}/refunds`, { date: T, amount: '100.00' }), 201);
  const body = { sourceWalletId: card, targetWalletId: bank, date: T, adjustmentAmount: '500.00', instrument: { kind: 'debit_card' } };
  const p = await ok<any>(ctx.post('/api/wallets/consolidations/preview', body));
  expect(p.blockers).toEqual([]);
  await ok(ctx.post('/api/wallets/consolidations/confirm', { ...body, previewHash: p.previewHash, requestId: randomUUID() }), 201);
});
afterEach(async () => ctx.close());

describe('an installed app from before P1', () => {
  it('is recognised by its user agent only', () => {
    expect(isApp1_0({ headers: { 'user-agent': OLD_APP } })).toBe(true);
    expect(isApp1_0({ headers: { 'user-agent': NEW_APP } })).toBe(false);
    expect(isApp1_0({ headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0)' } })).toBe(false);
    expect(isApp1_0({ headers: {} })).toBe(false);
    // The kinds it knows never include P1's.
    for (const k of ['expense_refund', 'consolidation_adjustment_out', 'consolidation_adjustment_in']) expect(KINDS_KNOWN_TO_APP_1_0.has(k)).toBe(false);
  });

  it('the month’s movements: only the kinds it knows; the web and newer builds get every one', async () => {
    const url = `/api/ledger?year=${YEAR}&month=${MONTH}`;
    const web = (await as(undefined, url)) as { kind: string }[];
    expect(web.map((m) => m.kind).sort()).toEqual(['consolidation_adjustment_out', 'expense', 'expense_refund']);
    expect(await as(NEW_APP, url)).toEqual(web);
    const old = (await as(OLD_APP, url)) as { kind: string }[];
    expect(old).toEqual(web.filter((m) => m.kind === 'expense'));
  });

  it('a wallet statement: the lines it can read; every balance and total unchanged', async () => {
    const url = (id: number) => `/api/wallets/${id}/statement?year=${YEAR}&month=${MONTH}`;
    for (const id of [bank, card]) {
      const web = await as(undefined, url(id));
      const old = await as(OLD_APP, url(id));
      expect(old.statement.entries.every((e: { kind: string }) => KINDS_KNOWN_TO_APP_1_0.has(e.kind))).toBe(true);
      expect(old.statement.entries).toEqual(web.statement.entries.filter((e: { kind: string }) => KINDS_KNOWN_TO_APP_1_0.has(e.kind)));
      const { entries: _w, ...webRest } = web.statement;
      const { entries: _o, ...oldRest } = old.statement;
      expect(oldRest).toEqual(webRest);
      expect(old.wallet).toEqual(web.wallet);
    }
    // The bank's refund and the card's adjustment were the hidden lines.
    expect((await as(undefined, url(bank))).statement.entries.map((e: { kind: string }) => e.kind)).toContain('expense_refund');
    expect((await as(undefined, url(card))).statement.entries.map((e: { kind: string }) => e.kind)).toContain('consolidation_adjustment_out');
  });
});
