/**
 * Deleting a freelance client: a preview of what goes (changes nothing), then one transaction that removes the
 * client, its projects and everything under them, and the income of its wallet collections (the wallet goes down
 * by that amount). Other clients, other accounts and unrelated income are untouched; the audit log keeps copies.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let bank: number;
let cash: number;
let source: number;
const T = '2026-10-15';

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '10000.00', '2025-01-01');
  cash = await createWallet(ctx, 'الكاش', '500.00', '2025-01-01');
  source = (await ctx.get('/api/income-sources')).body.data.find((s: { type: string }) => s.type === 'freelance').id;
});
afterEach(() => ctx.close());

const at = (url: string) => `${url}${url.includes('?') ? '&' : '?'}date=${T}`;
const post = (url: string, body: unknown = {}) => ctx.post(at(url), body);
const del = (url: string, cookie: string = ctx.user.cookie) => ctx.request('DELETE', at(url), undefined, cookie);
const n = async (sql: string, params: unknown[] = []) => (await ctx.rawDb.query<{ n: number }>(sql, params)).rows[0]!.n;

async function client(name = 'شركة النور') {
  const res = await post('/api/freelance/clients', { name });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as number;
}
async function project(clientId: number, name = 'موقع الشركة') {
  const res = await post('/api/freelance/projects', { clientId, name, agreedAmount: '20000', startDate: '2026-09-01' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as number;
}
async function obligation(projectId: number, amount = '10000') {
  const res = await post(`/api/freelance/projects/${projectId}/obligations`, { description: 'دفعة', amount, dueDate: '2026-10-20' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.obligations.at(-1).id as number;
}
async function receive(projectId: number, body: Record<string, unknown>) {
  const res = await post(`/api/freelance/projects/${projectId}/receipts`, { date: '2026-10-10', ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.receipts[0].id as number;
}

/** A client with two projects: stages, obligations, wallet collections (bank 4,000 + 1,000; cash 300), one off-wallet and one reversed. */
async function busyClient() {
  const c = await client();
  const p1 = await project(c);
  const p2 = await project(c, 'تطبيق');
  expect((await post(`/api/freelance/projects/${p1}/stages`, { name: 'التصميم' })).status).toBe(201);
  const o1 = await obligation(p1);
  const o2 = await obligation(p2, '5000');
  await receive(p1, { obligationId: o1, amount: '4000', method: 'wallet', walletId: bank, incomeSourceId: source });
  await receive(p2, { obligationId: o2, amount: '1000', method: 'wallet', walletId: bank, incomeSourceId: source });
  await receive(p2, { amount: '300', method: 'wallet', walletId: cash, incomeSourceId: source });
  await receive(p1, { amount: '700', method: 'no_wallet' });
  const wrong = await receive(p1, { amount: '50', method: 'wallet', walletId: cash, incomeSourceId: source });
  expect((await post(`/api/freelance/receipts/${wrong}/reverse`, { reason: 'خطأ' })).status).toBe(200);
  return { c, p1, p2 };
}

describe('deleting a client', () => {
  it('the preview lists everything that goes and the income per wallet, and changes nothing', async () => {
    const { c } = await busyClient();
    const before = [await balanceOf(ctx, bank), await balanceOf(ctx, cash)];
    const res = await ctx.get(at(`/api/freelance/clients/${c}/deletion`));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ clientId: c, name: 'شركة النور', projects: 2, stages: 1, obligations: 2, receipts: 5 });
    expect(res.body.data.walletIncome.map((w: { walletName: string; amount: string; count: number }) => [w.walletName, w.amount, w.count])).toEqual([
      ['البنك', '5000.00', 2],
      ['الكاش', '300.00', 1],
    ]);
    expect([await balanceOf(ctx, bank), await balanceOf(ctx, cash)]).toEqual(before);
    expect(await n('SELECT count(*)::int AS n FROM freelance_receipts')).toBe(5);
  });

  it('removes the client, its projects and everything under them; wallets go down by the collected income only', async () => {
    const { c, p1, p2 } = await busyClient();
    const other = await client('عميل آخر');
    const op = await project(other);
    await receive(op, { amount: '900', method: 'wallet', walletId: bank, incomeSourceId: source });
    // Unrelated income in the same wallet stays.
    const plain = await post('/api/income', { date: '2026-10-05', amount: '250', walletId: bank, incomeSourceId: source, description: 'دخل آخر' });
    expect(plain.status, JSON.stringify(plain.body)).toBe(201);
    const bankBefore = Number(await balanceOf(ctx, bank));
    const cashBefore = Number(await balanceOf(ctx, cash));
    const incomeBefore = await n('SELECT count(*)::int AS n FROM income_transactions');

    const res = await del(`/api/freelance/clients/${c}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ projects: 2, receipts: 5 });

    expect(Number(await balanceOf(ctx, bank))).toBe(bankBefore - 5000);
    expect(Number(await balanceOf(ctx, cash))).toBe(cashBefore - 300);
    expect(await n('SELECT count(*)::int AS n FROM income_transactions')).toBe(incomeBefore - 3);
    for (const table of ['freelance_receipts', 'freelance_obligations', 'freelance_stages', 'freelance_events', 'freelance_project_tags']) {
      expect(await n(`SELECT count(*)::int AS n FROM ${table} WHERE project_id = ANY($1::int[])`, [[p1, p2]]), table).toBe(0);
    }
    expect(await n('SELECT count(*)::int AS n FROM freelance_projects WHERE client_id = $1', [c])).toBe(0);
    expect(await n('SELECT count(*)::int AS n FROM freelance_clients WHERE id = $1', [c])).toBe(0);
    expect((await ctx.get(at(`/api/freelance/clients/${c}`))).status).toBe(404);

    // The other client is untouched, with its collection and income.
    const kept = (await ctx.get(at(`/api/freelance/clients/${other}`))).body.data;
    expect(kept).toMatchObject({ projectCount: 1 });
    expect(kept.figures.collected).toBe('900.00');
    // The audit log keeps a copy of what was deleted.
    expect(await n(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'freelance_clients' AND action = 'DELETE'`)).toBe(1);
    expect(await n(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'freelance_receipts' AND action = 'DELETE'`)).toBe(5);
  });

  it('a client with nothing under it, and one with tags', async () => {
    const tag = (await post('/api/freelance/tags', { name: 'شركات', color: '#0d9488' })).body.data[0].id;
    const c = await client();
    expect((await ctx.put(at(`/api/freelance/clients/${c}`), { name: 'شركة النور', tagIds: [tag] })).status).toBe(200);
    expect((await ctx.get(at(`/api/freelance/clients/${c}/deletion`))).body.data).toMatchObject({ projects: 0, receipts: 0, walletIncome: [] });
    expect((await del(`/api/freelance/clients/${c}`)).status).toBe(200);
    expect(await n('SELECT count(*)::int AS n FROM freelance_client_tags')).toBe(0);
    // The tag itself stays.
    expect((await ctx.get('/api/freelance/tags')).body.data.map((t: { id: number }) => t.id)).toContain(tag);
  });

  it('an archived client can be deleted too; a deleted one is 404', async () => {
    const c = await client();
    await project(c);
    expect((await post(`/api/freelance/clients/${c}/archive`)).status).toBe(200);
    expect((await del(`/api/freelance/clients/${c}`)).status).toBe(200);
    expect((await del(`/api/freelance/clients/${c}`)).status).toBe(404);
    expect((await ctx.get(at(`/api/freelance/clients/${c}/deletion`))).status).toBe(404);
  });

  it('another account can neither preview nor delete it, and nothing changes', async () => {
    const { c } = await busyClient();
    const other = await ctx.registerUser('free.del@example.com', '01055500020');
    expect((await ctx.request('GET', at(`/api/freelance/clients/${c}/deletion`), undefined, other.cookie)).status).toBe(404);
    expect((await del(`/api/freelance/clients/${c}`, other.cookie)).status).toBe(404);
    expect(await n('SELECT count(*)::int AS n FROM freelance_clients WHERE id = $1', [c])).toBe(1);
    expect(await n('SELECT count(*)::int AS n FROM freelance_receipts')).toBe(5);
  });
});
