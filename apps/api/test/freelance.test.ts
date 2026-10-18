/**
 * Freelance management: clients, projects with their own stages, payment
 * obligations and receipts. Obligations and contract value never touch a
 * wallet; a receipt is recorded either without any wallet (counted only
 * here) or into a wallet (one income transaction, counted once by the income
 * reports); partial receipts, no overpayment, retries recorded once,
 * failures roll back, reversals keep history; accounts kept apart.
 * Illustrative amounts.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let bank: number;
let cash: number;
let freelanceSource: number;
const T = '2026-10-15';

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '10000.00', '2025-01-01');
  cash = await createWallet(ctx, 'الكاش', '500.00', '2025-01-01');
  freelanceSource = (await ctx.get('/api/income-sources')).body.data.find((s: { type: string }) => s.type === 'freelance').id;
});
afterEach(() => ctx.close());

const q = `?date=${T}`;
/** Every call at "today" = T (due / overdue). */
const at = (url: string) => `${url}${url.includes('?') ? '&' : '?'}date=${T}`;
const post = (url: string, body: unknown = {}) => ctx.post(at(url), body);
const put = (url: string, body: unknown) => ctx.put(at(url), body);
const get = async (url: string) => (await ctx.get(at(url))).body.data;
const n = async (sql: string) => (await ctx.rawDb.query<{ n: number }>(sql)).rows[0]!.n;

async function client(name = 'شركة النور') {
  const res = await post('/api/freelance/clients', { name });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as number;
}
async function project(clientId: number, extra: Record<string, unknown> = {}) {
  const res = await post('/api/freelance/projects', { clientId, name: 'موقع الشركة', agreedAmount: '20000', startDate: '2026-09-01', deadline: '2026-10-25', ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
}
async function obligation(projectId: number, extra: Record<string, unknown> = {}) {
  const res = await post(`/api/freelance/projects/${projectId}/obligations`, { description: 'الدفعة الأولى', amount: '10000', dueDate: '2026-10-20', ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.obligations.at(-1).id as number;
}
const receive = (projectId: number, body: Record<string, unknown>) => post(`/api/freelance/projects/${projectId}/receipts`, { date: '2026-10-10', ...body });
const wallets = async () => [await balanceOf(ctx, bank), await balanceOf(ctx, cash)];
const incomeTotal = async (month = 10) => (await ctx.get(`/api/reports/monthly?year=2026&month=${month}`)).body.data.summary.totalIncome;

describe('clients and projects', () => {
  it('a client needs only a name; edit, tag, archive and restore it', async () => {
    const tag = (await post('/api/freelance/tags', { name: 'شركات', color: '#0d9488' })).body.data[0].id;
    const id = await client();
    const up = await put(`/api/freelance/clients/${id}`, { name: 'شركة النور للبرمجيات', company: 'النور', email: 'Info@Nour.example', phone: '0100', tagIds: [tag] });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.data).toMatchObject({ name: 'شركة النور للبرمجيات', email: 'info@nour.example', tags: [{ id: tag, name: 'شركات' }] });
    expect((await post(`/api/freelance/clients/${id}/archive`)).body.data.archivedAt).not.toBeNull();
    // An archived client takes no new project.
    expect((await post('/api/freelance/projects', { clientId: id, name: 'x', agreedAmount: '1' })).status).toBe(422);
    expect((await post(`/api/freelance/clients/${id}/restore`)).body.data.archivedAt).toBeNull();
    expect((await post('/api/freelance/projects', { clientId: 999999, name: 'x', agreedAmount: '1' })).status).toBe(422);
    expect((await post('/api/freelance/tags', { name: 'شركات' })).status).toBe(409);
  });

  it('each project has its own stages: added, renamed, reordered, completed — never a payment', async () => {
    const c = await client();
    const site = await project(c, { stages: ['تصميم', 'برمجة', 'تسليم'] });
    const app = await project(c, { name: 'تطبيق', stages: ['متطلبات', 'تطوير'] });
    expect(site.stagesList.map((s: { name: string }) => s.name)).toEqual(['تصميم', 'برمجة', 'تسليم']);
    expect(app.stagesList.map((s: { name: string }) => s.name)).toEqual(['متطلبات', 'تطوير']);
    const before = await wallets();
    const [design, code, deliver] = site.stagesList;
    let d = (await put(`/api/freelance/stages/${design.id}`, { name: 'تصميم الواجهات', status: 'done' })).body.data;
    expect(d.stagesList[0]).toMatchObject({ name: 'تصميم الواجهات', status: 'done', completedAt: T });
    d = (await put(`/api/freelance/projects/${site.id}/stages/order`, { stageIds: [code.id, design.id, deliver.id] })).body.data;
    expect(d.stagesList.map((s: { id: number; position: number }) => [s.id, s.position])).toEqual([
      [code.id, 1],
      [design.id, 2],
      [deliver.id, 3],
    ]);
    expect((await put(`/api/freelance/projects/${site.id}/stages/order`, { stageIds: [code.id, design.id] })).status).toBe(422);
    // A stage of another project can't be moved here.
    expect((await put(`/api/freelance/projects/${site.id}/stages/order`, { stageIds: [code.id, design.id, app.stagesList[0].id] })).status).toBe(422);
    d = (await put(`/api/freelance/stages/${deliver.id}`, { name: 'تسليم', status: 'cancelled' })).body.data;
    expect(d.progress).toBe(50);
    expect(d.events.map((e: { kind: string }) => e.kind)).toEqual(expect.arrayContaining(['created', 'stage_status', 'stage_edited', 'stages_reordered']));
    expect(await wallets()).toEqual(before);
    expect(await n('SELECT count(*)::int AS n FROM freelance_receipts')).toBe(0);
  });

  it('cancelling or archiving a project keeps its obligations, receipts and income', async () => {
    const p = await project(await client());
    const o = await obligation(p.id);
    await receive(p.id, { obligationId: o, amount: '4000', method: 'wallet', walletId: bank, incomeSourceId: freelanceSource });
    await put(`/api/freelance/projects/${p.id}`, { clientId: p.clientId, name: p.name, agreedAmount: '20000', status: 'cancelled' });
    await post(`/api/freelance/projects/${p.id}/archive`);
    const d = await get(`/api/freelance/projects/${p.id}`);
    expect(d).toMatchObject({ status: 'cancelled', figures: { collected: '4000.00', collectedToWallet: '4000.00' } });
    expect(await balanceOf(ctx, bank)).toBe('14000.00');
    expect(await n('SELECT count(*)::int AS n FROM income_transactions')).toBe(1);
    // History: status change, archive.
    expect(d.events.map((e: { kind: string }) => e.kind)).toEqual(expect.arrayContaining(['status_changed', 'archived', 'receipt_recorded']));
  });
});

describe('obligations and receipts', () => {
  it('an obligation moves no money; a no-wallet receipt pays it without any wallet or income', async () => {
    const p = await project(await client());
    const before = await wallets();
    const o = await obligation(p.id);
    expect(await wallets()).toEqual(before);
    expect((await get(`/api/freelance/obligations/${o}`)).status).toBe('due');
    const res = await receive(p.id, { obligationId: o, amount: '4000', method: 'no_wallet', notes: 'كاش في يدي' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await wallets()).toEqual(before);
    expect(await n('SELECT count(*)::int AS n FROM income_transactions')).toBe(0);
    expect(await incomeTotal()).toBe('0.00');
    const ob = await get(`/api/freelance/obligations/${o}`);
    expect(ob).toMatchObject({ collected: '4000.00', remaining: '6000.00', status: 'partially_paid', receipts: [{ method: 'no_wallet', walletId: null, incomeTransactionId: null, amount: '4000.00' }] });
    expect((await get(`/api/freelance/projects/${p.id}`)).figures).toMatchObject({ collected: '4000.00', collectedOffWallet: '4000.00', collectedToWallet: '0.00', outstanding: '6000.00' });
  });

  it('a wallet receipt credits the chosen wallet once, as one income — counted once by the income report', async () => {
    const p = await project(await client());
    const o = await obligation(p.id);
    const res = await receive(p.id, { obligationId: o, amount: '4000', method: 'wallet', walletId: bank, incomeSourceId: freelanceSource });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await wallets()).toEqual(['14000.00', '500.00']);
    const receipt = res.body.data.receipts[0];
    expect(receipt).toMatchObject({ method: 'wallet', walletId: bank, walletName: 'البنك', incomeTransactionId: expect.any(Number) });
    const income = (await ctx.get(`/api/income/${receipt.incomeTransactionId}`)).body.data;
    expect(income).toMatchObject({ amount: '4000.00', walletId: bank, incomeSourceId: freelanceSource, linkedTo: 'freelance' });
    expect(await incomeTotal()).toBe('4000.00');
    // The income is the receipt's: not editable or deletable on its own.
    expect((await ctx.del(`/api/income/${receipt.incomeTransactionId}`)).status).toBe(422);
    expect((await ctx.patch(`/api/income/${receipt.incomeTransactionId}`, { amount: '1' })).status).toBe(422);
  });

  it('partial receipts then settlement: 10,000 = 4,000 (no wallet) + 6,000 (wallet); no overpayment; settled refuses more', async () => {
    const p = await project(await client());
    const o = await obligation(p.id);
    await receive(p.id, { obligationId: o, amount: '4000', method: 'no_wallet' });
    expect((await receive(p.id, { obligationId: o, amount: '6000.01', method: 'no_wallet' })).status).toBe(422);
    const last = await receive(p.id, { obligationId: o, amount: '6000', method: 'wallet', walletId: cash, incomeSourceId: freelanceSource, date: '2026-10-12' });
    expect(last.status).toBe(201);
    expect(await get(`/api/freelance/obligations/${o}`)).toMatchObject({ collected: '10000.00', remaining: '0.00', status: 'paid' });
    expect(await wallets()).toEqual(['10000.00', '6500.00']);
    const more = await receive(p.id, { obligationId: o, amount: '1', method: 'no_wallet' });
    expect(more.status).toBe(409);
    expect((await get(`/api/freelance/projects/${p.id}`)).figures).toMatchObject({
      contractValue: '20000.00',
      scheduled: '10000.00',
      collected: '10000.00',
      collectedToWallet: '6000.00',
      collectedOffWallet: '4000.00',
      outstanding: '0.00',
      unscheduled: '10000.00',
      paymentStatus: 'paid',
    });
  });

  it('invalid receipts are refused and change nothing', async () => {
    const p = await project(await client());
    const o = await obligation(p.id);
    const before = await wallets();
    for (const [body, status] of [
      [{ obligationId: o, amount: '0', method: 'no_wallet' }, 400],
      [{ obligationId: o, amount: '-5', method: 'no_wallet' }, 400],
      [{ obligationId: o, amount: '100', method: 'wallet', incomeSourceId: freelanceSource }, 400],
      [{ obligationId: o, amount: '100', method: 'no_wallet', walletId: bank }, 400],
      [{ obligationId: o, amount: '100' }, 400],
      [{ obligationId: o, amount: '100', method: 'no_wallet', date: '2026-10-16' }, 422],
      [{ obligationId: o, amount: '100', method: 'wallet', walletId: 999999, incomeSourceId: freelanceSource }, 422],
      [{ obligationId: o, amount: '100', method: 'wallet', walletId: bank, incomeSourceId: 999999 }, 422],
      [{ obligationId: 999999, amount: '100', method: 'no_wallet' }, 422],
    ] as const) {
      expect((await receive(p.id, body)).status, JSON.stringify(body)).toBe(status);
    }
    expect(await wallets()).toEqual(before);
    expect(await n('SELECT count(*)::int AS n FROM freelance_receipts')).toBe(0);
    expect(await n('SELECT count(*)::int AS n FROM income_transactions')).toBe(0);
  });

  it('due and overdue follow "today"; cancelled obligations take no receipt until reopened', async () => {
    const p = await project(await client());
    const o1 = await obligation(p.id, { dueDate: '2026-10-14' });
    const o2 = await obligation(p.id, { description: 'الثانية', dueDate: '2026-12-01' });
    expect(await get(`/api/freelance/obligations/${o1}`)).toMatchObject({ status: 'overdue', daysOverdue: 1 });
    expect(await get(`/api/freelance/obligations/${o2}`)).toMatchObject({ status: 'scheduled' });
    expect((await ctx.get(`/api/freelance/obligations/${o1}?date=2026-10-14`)).body.data.status).toBe('due');
    expect((await get('/api/freelance/obligations?status=overdue')).map((x: { id: number }) => x.id)).toEqual([o1]);
    expect((await post(`/api/freelance/obligations/${o2}/cancel`, { reason: 'ألغى العميل المرحلة' })).status).toBe(200);
    expect((await receive(p.id, { obligationId: o2, amount: '10', method: 'no_wallet' })).status).toBe(422);
    expect((await post(`/api/freelance/obligations/${o2}/cancel`, { reason: 'x' })).status).toBe(409);
    expect((await post(`/api/freelance/obligations/${o2}/reopen`)).status).toBe(200);
    expect((await receive(p.id, { obligationId: o2, amount: '10', method: 'no_wallet' })).status).toBe(201);
    // With receipts it can't be cancelled; nor reduced below what was collected.
    expect((await post(`/api/freelance/obligations/${o2}/cancel`, { reason: 'x' })).status).toBe(422);
    expect((await put(`/api/freelance/obligations/${o2}`, { description: 'الثانية', amount: '9.99', dueDate: '2026-12-01' })).status).toBe(422);
    expect((await put(`/api/freelance/obligations/${o2}`, { description: 'الثانية', amount: '10', dueDate: '2026-12-01' })).body.data.obligations.find((x: { id: number }) => x.id === o2).status).toBe('paid');
  });

  it('different methods on one project; an advance without an obligation belongs to the project', async () => {
    const p = await project(await client());
    const o = await obligation(p.id);
    await receive(p.id, { obligationId: o, amount: '1000', method: 'no_wallet' });
    await receive(p.id, { obligationId: o, amount: '2000', method: 'wallet', walletId: bank, incomeSourceId: freelanceSource });
    const adv = await receive(p.id, { amount: '500', method: 'wallet', walletId: cash, incomeSourceId: freelanceSource });
    expect(adv.status).toBe(201);
    const f = (await get(`/api/freelance/projects/${p.id}`)).figures;
    expect(f).toMatchObject({ collected: '3500.00', collectedToWallet: '2500.00', collectedOffWallet: '1000.00', outstanding: '7000.00', unscheduled: '9500.00' });
    expect(await incomeTotal()).toBe('2500.00');
  });

  it('a retried or concurrent request records once; two different receipts never overpay', async () => {
    const p = await project(await client());
    const o = await obligation(p.id);
    const requestId = randomUUID();
    const body = { obligationId: o, amount: '4000', method: 'wallet', walletId: bank, incomeSourceId: freelanceSource, requestId };
    const [a, b] = await Promise.all([receive(p.id, body), receive(p.id, body)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect((await receive(p.id, body)).status).toBe(201);
    expect(await n('SELECT count(*)::int AS n FROM freelance_receipts')).toBe(1);
    expect(await n('SELECT count(*)::int AS n FROM income_transactions')).toBe(1);
    expect(await balanceOf(ctx, bank)).toBe('14000.00');
    const [c, d] = await Promise.all([receive(p.id, { obligationId: o, amount: '6000', method: 'no_wallet' }), receive(p.id, { obligationId: o, amount: '6000', method: 'no_wallet' })]);
    expect([c.status, d.status].sort()).toEqual([201, 409]);
    expect(await get(`/api/freelance/obligations/${o}`)).toMatchObject({ collected: '10000.00', remaining: '0.00' });
  });

  it('a failed wallet income rolls the whole receipt back', async () => {
    const p = await project(await client());
    const o = await obligation(p.id);
    // The wallet opened after the receipt date: the income service refuses it.
    const late = await createWallet(ctx, 'محفظة جديدة', '0', '2026-10-12');
    const res = await receive(p.id, { obligationId: o, amount: '1000', method: 'wallet', walletId: late, incomeSourceId: freelanceSource, date: '2026-10-10' });
    expect(res.status).toBe(422);
    expect(await n('SELECT count(*)::int AS n FROM freelance_receipts')).toBe(0);
    expect(await n('SELECT count(*)::int AS n FROM income_transactions')).toBe(0);
    expect(await get(`/api/freelance/obligations/${o}`)).toMatchObject({ collected: '0.00', remaining: '10000.00' });
    // A failure after the income was written (the receipt insert refused) rolls the income back too.
    await ctx.rawDb.query(`CREATE FUNCTION qa_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused for the test'; END $$`);
    await ctx.rawDb.query('CREATE TRIGGER qa_refuse BEFORE INSERT ON freelance_receipts FOR EACH ROW EXECUTE FUNCTION qa_refuse()');
    expect((await receive(p.id, { obligationId: o, amount: '1000', method: 'wallet', walletId: bank, incomeSourceId: freelanceSource })).status).toBeGreaterThanOrEqual(400);
    await ctx.rawDb.query('DROP TRIGGER qa_refuse ON freelance_receipts');
    expect(await n('SELECT count(*)::int AS n FROM income_transactions')).toBe(0);
    expect(await balanceOf(ctx, bank)).toBe('10000.00');
  });

  it('reversal: kept with the reason, the wallet gives the money back once, no longer counted; a no-wallet reversal touches no wallet', async () => {
    const p = await project(await client());
    const o = await obligation(p.id);
    const w = (await receive(p.id, { obligationId: o, amount: '4000', method: 'wallet', walletId: bank, incomeSourceId: freelanceSource })).body.data.receipts[0];
    const nw = (await receive(p.id, { obligationId: o, amount: '1000', method: 'no_wallet' })).body.data.receipts[0];
    expect(await balanceOf(ctx, bank)).toBe('14000.00');
    const r1 = await post(`/api/freelance/receipts/${w.id}/reverse`, { reason: 'سُجل بالخطأ' });
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expect(await balanceOf(ctx, bank)).toBe('10000.00');
    expect(await n('SELECT count(*)::int AS n FROM income_transactions')).toBe(0);
    expect(await incomeTotal()).toBe('0.00');
    expect((await post(`/api/freelance/receipts/${w.id}/reverse`, { reason: 'x' })).status).toBe(409);
    const before = await wallets();
    expect((await post(`/api/freelance/receipts/${nw.id}/reverse`, { reason: 'مكرر' })).status).toBe(200);
    expect(await wallets()).toEqual(before);
    const ob = await get(`/api/freelance/obligations/${o}`);
    expect(ob).toMatchObject({ collected: '0.00', remaining: '10000.00', status: 'due' });
    expect(ob.receipts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: w.id, reversedAt: expect.any(String), reversalReason: 'سُجل بالخطأ', incomeTransactionId: null }),
        expect.objectContaining({ id: nw.id, reversedAt: expect.any(String), reversalReason: 'مكرر' }),
      ]),
    );
    // The database keeps it: a reversed receipt can't be changed, a receipt can't be edited.
    await expect(ctx.rawDb.query('UPDATE freelance_receipts SET reversed_at = NULL, reversal_reason = NULL WHERE id = $1', [nw.id])).rejects.toThrow();
  });
});

describe('reporting and isolation', () => {
  it('contract value and outstanding are not cash or income; unrelated money stays as it was', async () => {
    const src = (await ctx.get('/api/income-sources')).body.data[0].id;
    await ctx.post('/api/income', { date: '2026-10-05', amount: '3000', walletId: cash, incomeSourceId: src });
    const before = { wallets: await wallets(), income: await incomeTotal() };
    const p = await project(await client(), { agreedAmount: '50000' });
    await obligation(p.id, { amount: '25000' });
    expect({ wallets: await wallets(), income: await incomeTotal() }).toEqual(before);
    const ov = await get('/api/freelance/overview');
    expect(ov.kpis).toMatchObject({ contractValue: '50000.00', collected: '0.00', outstanding: '25000.00', unscheduled: '25000.00', activeProjects: 1 });
    expect(ov.deadlines.map((x: { id: number }) => x.id)).toEqual([p.id]);
    expect(ov.upcoming.length).toBe(1);
    await receive(p.id, { obligationId: ov.upcoming[0].id, amount: '5000', method: 'no_wallet' });
    const after = await get('/api/freelance/overview');
    expect(after.kpis).toMatchObject({ collected: '5000.00', collectedOffWallet: '5000.00', outstanding: '20000.00' });
    expect(after.monthly.at(-1)).toEqual({ month: '2026-10', collected: '5000.00', toWallet: '0.00', offWallet: '5000.00' });
    expect({ wallets: await wallets(), income: await incomeTotal() }).toEqual(before);
  });

  it('another account sees and changes nothing of it', async () => {
    const c = await client();
    const p = await project(c);
    const o = await obligation(p.id);
    const other = await ctx.registerUser('free.b@example.com', '01055500010');
    const as = (method: Parameters<typeof ctx.request>[0], url: string, body?: unknown) => ctx.request(method, `${url}${q}`, body, other.cookie);
    expect((await as('GET', `/api/freelance/projects/${p.id}`)).status).toBe(404);
    expect((await as('GET', `/api/freelance/clients/${c}`)).status).toBe(404);
    expect((await as('POST', `/api/freelance/projects/${p.id}/receipts`, { obligationId: o, amount: '1', date: '2026-10-10', method: 'no_wallet' })).status).toBe(404);
    expect((await as('PUT', `/api/freelance/obligations/${o}`, { description: 'x', amount: '1', dueDate: '2026-10-20' })).status).toBe(404);
    expect((await as('POST', '/api/freelance/projects', { clientId: c, name: 'x', agreedAmount: '1' })).status).toBe(422);
    expect((await as('GET', '/api/freelance/overview')).body.data.kpis.contractValue).toBe('0.00');
    expect((await get(`/api/freelance/obligations/${o}`)).collected).toBe('0.00');
  });
});
