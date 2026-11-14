/**
 * Remote MCP server (Pro), end to end with the official SDK client over
 * Streamable HTTP against a listening app:
 * - discovery (RFC 9728 / RFC 8414) and the 401 challenge;
 * - Pro only: a Free account can't create a token or connect, and a lapsed
 *   plan stops a working connection;
 * - personal tokens and OAuth (registration, consent, PKCE, single-use codes,
 *   rotating refresh tokens, revocation);
 * - revoked, expired and other accounts' credentials are refused, and so is
 *   every connection after a password change;
 * - read tools answer from the caller's own data only;
 * - writes: only for a connection allowed to write, prepared (nothing saved),
 *   then confirmed once through the app's services and rules — or cancelled,
 *   expired, or refused for another connection;
 * - rate limits and a security log without amounts or tokens.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { DEFAULT_RATE_LIMITS } from '../src/lib/rate-limit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let base: string;
let bank: number;

const pro = (userId: number) => ctx.rawDb.query(`INSERT INTO user_plans (user_id, source, starts_at, ends_at) VALUES ($1, 'admin', now() - interval '1 day', now() + interval '30 days')`, [userId]);

async function start(options: Parameters<typeof createTestContext>[0] = {}) {
  ctx = await createTestContext(options);
  await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(ctx.app.server.address() as AddressInfo).port}`;
  bank = await createWallet(ctx, 'البنك', '10000.00', '2026-01-01');
}
afterEach(() => ctx.close());

const created = async (res: Promise<{ status: number; body: any }>) => {
  const r = await res;
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data;
};
const token = async (canWrite = false, cookie?: string) => {
  const res = cookie ? await ctx.request('POST', '/api/account/mcp/tokens', { name: 'Claude Code', canWrite, days: 30 }, cookie) : await ctx.post('/api/account/mcp/tokens', { name: 'Claude Code', canWrite, days: 30 });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data as { token: string; connection: { id: number } };
};

async function connect(accessToken: string) {
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${accessToken}` } } }));
  return client;
}
type ToolResult = { isError?: boolean; content: { type: string; text?: string }[]; structuredContent?: any };
const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as ToolResult;
const data = (r: ToolResult) => {
  expect(r.isError, r.content[0]?.text).toBeFalsy();
  return r.structuredContent ?? JSON.parse(r.content[0]!.text!);
};
const raw = (accessToken: string | null, body: unknown = { jsonrpc: '2.0', id: 1, method: 'tools/list' }) =>
  fetch(`${base}/api/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
    body: JSON.stringify(body),
  });

// ======================================================================= discovery and access

describe('discovery and access', () => {
  beforeEach(() => start());

  it('publishes the protected-resource and authorization-server metadata; without a token: 401 with the metadata URL', async () => {
    const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource/api/mcp`)).json().then((v): any => v);
    expect(prm).toMatchObject({ resource: 'http://localhost:5173/api/mcp', authorization_servers: ['http://localhost:5173'], bearer_methods_supported: ['header'] });
    const as = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json().then((v): any => v);
    expect(as).toMatchObject({ issuer: 'http://localhost:5173', code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], registration_endpoint: 'http://localhost:5173/api/oauth/register' });

    const res = await raw(null);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('resource_metadata="http://localhost:5173/.well-known/oauth-protected-resource/api/mcp"');
    expect((await raw('pfmm_' + 'x'.repeat(43))).status).toBe(401);
    expect((await raw('not-a-token')).status).toBe(401);
    expect((await fetch(`${base}/api/mcp`)).status).toBe(405);
    // A session cookie is never accepted as MCP credentials.
    expect((await fetch(`${base}/api/mcp`, { method: 'POST', headers: { cookie: ctx.user.cookie, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' })).status).toBe(401);
  });

  it('Pro only: a Free account can create no token; a lapsed plan stops a working connection', async () => {
    const res = await ctx.post('/api/account/mcp/tokens', { name: 'x', canWrite: false, days: 30 });
    expect(res.status).toBe(422);
    expect(res.body.error.rule).toBe('PLAN_LIMIT');
    expect((await ctx.get('/api/account/mcp')).body.data).toMatchObject({ pro: false, endpoint: 'http://localhost:5173/api/mcp', connections: [] });

    await pro(ctx.user.id);
    const t = await token();
    expect((await raw(t.token)).status).toBe(200);
    await ctx.rawDb.query(`UPDATE user_plans SET starts_at = now() - interval '60 days', ends_at = now() - interval '30 days' WHERE user_id = $1`, [ctx.user.id]);
    const lapsed = await raw(t.token);
    expect(lapsed.status).toBe(403);
    expect((await lapsed.json().then((v): any => v)).error.message).toMatch(/Pro/);
  });

  it('a revoked, expired or password-reset connection is refused at once', async () => {
    await pro(ctx.user.id);
    const a = await token();
    const b = await token();
    expect((await ctx.get('/api/account/mcp')).body.data.connections).toHaveLength(2);
    expect((await ctx.del(`/api/account/mcp/connections/${a.connection.id}`)).status).toBe(204);
    expect((await raw(a.token)).status).toBe(401);
    expect((await raw(b.token)).status).toBe(200);

    await ctx.rawDb.query(`UPDATE mcp_connections SET access_expires_at = now() - interval '1 second' WHERE id = $1`, [b.connection.id]);
    expect((await raw(b.token)).status).toBe(401);

    const c = await token();
    expect((await ctx.post('/api/account/change-password', { currentPassword: 'test-password-1', password: 'another-password-2', confirmPassword: 'another-password-2' })).status).toBeLessThan(300);
    expect((await raw(c.token)).status).toBe(401);
    expect((await ctx.get('/api/account/mcp')).body.data.connections).toEqual([]);
    // Only failures with a token are logged — never the token itself.
    const log = (await ctx.rawDb.query<{ detail: unknown }>(`SELECT detail FROM security_events WHERE kind = 'mcp_auth_failed'`)).rows;
    expect(log.length).toBeGreaterThan(0);
    expect(JSON.stringify(log)).not.toContain('pfmm_');
  });

  it('another account’s connections are neither listed nor revocable', async () => {
    await pro(ctx.user.id);
    const a = await token();
    const b = await ctx.registerUser('mcp.b@example.com', testPhone());
    expect((await ctx.request('GET', '/api/account/mcp', undefined, b.cookie)).body.data.connections).toEqual([]);
    expect((await ctx.request('DELETE', `/api/account/mcp/connections/${a.connection.id}`, undefined, b.cookie)).status).toBe(404);
    expect((await ctx.request('PATCH', `/api/account/mcp/connections/${a.connection.id}`, { canWrite: true }, b.cookie)).status).toBe(404);
    expect((await raw(a.token)).status).toBe(200);
  });
});

// ======================================================================= tools

describe('read tools: the caller’s own data only', () => {
  beforeEach(async () => {
    await start();
    await pro(ctx.user.id);
  });

  it('list_wallets: a credit card is known by its linked card record, never by the wallet type', async () => {
    // A wallet of type "card" without a credit card (kept as "card" for its negative opening balance) is an ordinary wallet.
    await created(ctx.post('/api/wallets', { name: 'Fawry', type: 'card', openingBalance: '151.00', openingDate: '2026-01-01' }));
    const card = await created(ctx.post('/api/credit-cards', { name: 'Cleaver', creditLimit: '20000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2026-01-01' }));
    const food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
    await created(ctx.post(`/api/credit-cards/${card.id}/purchases?date=2026-10-15`, { date: '2026-10-01', amount: '4928.05', categoryId: food, description: 'مشتريات' }));
    const client = await connect((await token()).token);
    const r = data(await call(client, 'list_wallets'));
    expect(r.wallets.find((w: { name: string }) => w.name === 'Fawry')).toMatchObject({ type: 'card', creditCard: false, balance: '151.00' });
    expect(r.wallets.find((w: { name: string }) => w.name === 'Cleaver')).toMatchObject({ creditCard: true, balance: '-4928.05' });
    // 10,000 + 151: Fawry counted, the credit card's debt left out of the total.
    expect(r.totalsByCurrency).toEqual([{ currency: 'EGP', total: '10151.00' }]);
    await client.close();
  });

  it('a read-only connection lists the read tools only, and each answers', async () => {
    await created(ctx.post('/api/expenses', { date: '2026-10-05', amount: '250', walletId: bank, categoryId: (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id, description: 'غداء' }));
    const client = await connect((await token()).token);
    const names = (await client.listTools()).tools.map((x) => x.name).sort();
    expect(names).toEqual(['get_assets', 'get_budgets', 'get_financial_report', 'get_investments', 'get_market_intelligence', 'get_portfolio', 'get_spending_summary', 'get_stock_report', 'list_obligations', 'list_wallets', 'search_transactions']);
    expect((await client.listTools()).tools.every((x) => x.annotations?.readOnlyHint === true)).toBe(true);

    expect(data(await call(client, 'list_wallets')).wallets).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'البنك', currency: 'EGP', balance: '9750.00' })]));
    const found = data(await call(client, 'search_transactions', { type: 'expense', from: '2026-10-01', to: '2026-10-31', category: 'أكل' }));
    expect(found).toMatchObject({ total: 1, items: [expect.objectContaining({ amount: '250.00', category: 'أكل', wallet: 'البنك', description: 'غداء' })] });
    expect(data(await call(client, 'search_transactions', { type: 'income', from: '2026-10-01', to: '2026-10-31' })).total).toBe(0);
    expect(data(await call(client, 'get_spending_summary', { period: 'month', year: 2026, month: 10 }))).toMatchObject({ period: 'month', year: 2026, month: 10 });
    expect(data(await call(client, 'get_spending_summary', { period: 'year', year: 2026 }))).toMatchObject({ period: 'year' });
    expect(data(await call(client, 'get_budgets', { year: 2026, month: 10 }))).toHaveProperty('lines');
    expect(data(await call(client, 'get_financial_report', { year: 2026, month: 10 }))).toHaveProperty('headline');
    expect(data(await call(client, 'list_obligations', { days: 30 }))).toHaveProperty('installmentPlans');
    expect(data(await call(client, 'get_investments'))).toBeTypeOf('object');
    expect(data(await call(client, 'get_assets'))).toBeTypeOf('object');
    // An unknown name is an error listing the account's own choices, never a crash.
    const unknown = await call(client, 'search_transactions', { type: 'expense', wallet: 'محفظة غير موجودة' });
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0]!.text).toContain('البنك');
    // Writing is not even offered.
    await expect(client.callTool({ name: 'prepare_expense', arguments: { amount: '10' } })).resolves.toMatchObject({ isError: true });
    await expect(client.callTool({ name: 'prepare_stock_trade', arguments: { side: 'buy', stock: 'COMI', quantity: 1, price: 1 } })).resolves.toMatchObject({ isError: true });
    await client.close();
  });

  it('another account sees only its own data, whatever the tool is asked', async () => {
    const b = await ctx.registerUser('mcp.b@example.com', testPhone());
    await pro(b.id);
    await ctx.request('POST', '/api/wallets', { name: 'محفظة ب', type: 'cash', openingBalance: '5', openingDate: '2026-01-01' }, b.cookie);
    const client = await connect((await token(false, b.cookie)).token);
    const wallets = data(await call(client, 'list_wallets')).wallets.map((w: { name: string }) => w.name);
    expect(wallets).toContain('محفظة ب');
    expect(wallets).not.toContain('البنك');
    // Naming the other account's wallet finds nothing; extra arguments such as a user id are ignored.
    expect((await call(client, 'search_transactions', { type: 'expense', wallet: 'البنك' })).isError).toBe(true);
    expect(data(await call(client, 'list_wallets', { user_id: ctx.user.id } as Record<string, unknown>)).wallets.map((w: { name: string }) => w.name)).not.toContain('البنك');
    await client.close();
  });
});

describe('writes: prepared, then confirmed once through the app’s rules', () => {
  beforeEach(async () => {
    await start();
    await pro(ctx.user.id);
  });

  it('an expense: the preview saves nothing; confirm runs it once; a second confirm returns the same outcome', async () => {
    const client = await connect((await token(true)).token);
    expect((await client.listTools()).tools.map((x) => x.name)).toEqual(expect.arrayContaining(['prepare_expense', 'prepare_income', 'prepare_budget', 'confirm_action', 'cancel_action']));

    const missing = data(await call(client, 'prepare_expense', { amount: '120' }));
    expect(missing).toMatchObject({ status: 'needs_more_information' });

    const prepared = data(await call(client, 'prepare_expense', { amount: '120.50', category: 'أكل', wallet: 'البنك', date: '2026-10-10', description: 'عشاء' }));
    expect(prepared).toMatchObject({ status: 'needs_confirmation', confirmation_id: expect.any(String) });
    expect(JSON.stringify(prepared.preview)).toContain('120.50');
    expect(await balanceOf(ctx, bank)).toBe('10000.00');

    const done = data(await call(client, 'confirm_action', { confirmation_id: prepared.confirmation_id }));
    expect(done).toMatchObject({ status: 'executed' });
    expect(await balanceOf(ctx, bank)).toBe('9879.50');
    expect(data(await call(client, 'confirm_action', { confirmation_id: prepared.confirmation_id }))).toMatchObject({ status: 'executed', already: true });
    expect(await balanceOf(ctx, bank)).toBe('9879.50');

    // The security log names the tool and the outcome — never an amount, a description or a token.
    const log = (await ctx.rawDb.query<{ detail: Record<string, unknown> }>(`SELECT detail FROM security_events WHERE kind = 'mcp_write'`)).rows;
    expect(log).toEqual([{ detail: expect.objectContaining({ tool: 'prepare_expense', outcome: 'executed' }) }]);
    expect(JSON.stringify(log)).not.toMatch(/120|عشاء|pfmm_/);
    await client.close();
  });

  it('cancelled, expired, another connection’s, or against the app’s rules: nothing runs', async () => {
    const t = await token(true);
    const client = await connect(t.token);
    const prepare = async () => data(await call(client, 'prepare_income', { amount: '1000', source: 'مرتب', wallet: 'البنك', date: '2026-10-01' })).confirmation_id as string;

    const a = await prepare();
    expect(data(await call(client, 'cancel_action', { confirmation_id: a }))).toEqual({ status: 'cancelled' });
    expect((await call(client, 'confirm_action', { confirmation_id: a })).isError).toBe(true);

    const b = await prepare();
    await ctx.rawDb.query(`UPDATE mcp_pending_actions SET expires_at = now() - interval '1 second' WHERE id = $1`, [b]);
    expect((await call(client, 'confirm_action', { confirmation_id: b })).isError).toBe(true);

    const c = await prepare();
    const other = await connect((await token(true)).token);
    expect((await call(other, 'confirm_action', { confirmation_id: c })).isError).toBe(true);
    expect(await balanceOf(ctx, bank)).toBe('10000.00');

    // A wallet's rules still hold at confirmation: archived after preparing → refused, nothing saved.
    const d = await prepare();
    await ctx.rawDb.query(`UPDATE wallets SET status = 'archived' WHERE id = $1`, [bank]);
    const refused = await call(client, 'confirm_action', { confirmation_id: d });
    expect(refused.isError).toBe(true);
    await ctx.rawDb.query(`UPDATE wallets SET status = 'active' WHERE id = $1`, [bank]);
    expect(await balanceOf(ctx, bank)).toBe('10000.00');
    expect((await ctx.rawDb.query<{ status: string }>('SELECT status FROM mcp_pending_actions WHERE id = $1', [d])).rows[0]!.status).toBe('failed');

    // Turning writes off removes the write tools at once.
    expect((await ctx.patch(`/api/account/mcp/connections/${t.connection.id}`, { canWrite: false })).body.data.canWrite).toBe(false);
    const readOnly = await connect(t.token);
    expect((await readOnly.listTools()).tools.map((x) => x.name)).not.toContain('confirm_action');
    await Promise.all([client.close(), other.close(), readOnly.close()]);
  });

  it('a budget for the month, through the budget service', async () => {
    const client = await connect((await token(true)).token);
    const p = data(await call(client, 'prepare_budget', { category: 'أكل', amount: '3000', year: 2026, month: 10 }));
    expect(p.preview).toMatchObject({ category: 'أكل', new: '3000.00', scope: 'month' });
    expect(data(await call(client, 'confirm_action', { confirmation_id: p.confirmation_id }))).toMatchObject({ status: 'executed' });
    const line = (await ctx.get('/api/budgets?year=2026&month=10')).body.data.lines.find((l: { name: string }) => l.name === 'أكل');
    expect(line.budget).toBe('3000.00');
    await client.close();
  });
});

describe('stocks: portfolio reports and trades, prepared then confirmed', () => {
  beforeEach(async () => {
    await start();
    await pro(ctx.user.id);
    await created(ctx.post('/api/investments/portfolios', { name: 'محفظة البورصة', initialDate: '2026-01-01', initialCapital: '50000' }));
  });

  const holding = async (client: Client, symbol: string) => (data(await call(client, 'get_portfolio')).holdings as { symbol: string; quantity: string; marketValue: string }[]).find((h) => h.symbol === symbol);
  const confirm = async (client: Client, prepared: { confirmation_id: string }) => expect(data(await call(client, 'confirm_action', { confirmation_id: prepared.confirmation_id }))).toMatchObject({ status: 'executed' });

  it('buy (a new stock), price, sell, dividends and cash — each saved only on confirm, through the investment services', async () => {
    const client = await connect((await token(true)).token);
    expect((await client.listTools()).tools.map((x) => x.name)).toEqual(
      expect.arrayContaining(['get_portfolio', 'get_stock_report', 'get_market_intelligence', 'prepare_stock_trade', 'prepare_stock_price', 'prepare_dividend', 'prepare_dividend_receipt', 'prepare_portfolio_cash']),
    );

    // Buy a stock the portfolio doesn't hold yet: the preview adds it, nothing is saved before confirm.
    const buy = data(await call(client, 'prepare_stock_trade', { side: 'buy', stock: 'التجاري الدولي', symbol: 'comi', quantity: '100', price: '80', fees: '10', date: '2026-10-01' }));
    expect(buy.preview).toMatchObject({ newStock: true, stock: 'التجاري الدولي (COMI)', gross: '8000.00', totalCost: '8010.00', holdingBefore: '0', holdingAfter: '100' });
    expect(await holding(client, 'COMI')).toBeUndefined();
    await confirm(client, buy);
    expect(await holding(client, 'COMI')).toMatchObject({ quantity: expect.stringMatching(/^100(\.0+)?$/) });

    // A manual price by ticker; the value follows it.
    const price = data(await call(client, 'prepare_stock_price', { stock: 'comi', price: '90', date: '2026-10-05' }));
    expect(price.preview).toMatchObject({ stock: 'التجاري الدولي (COMI)', new: expect.stringMatching(/^90(\.0+)?$/) });
    await confirm(client, price);
    expect((await holding(client, 'COMI'))!.marketValue).toBe('9000.00');

    // Selling more than is held is refused before anything is stored; a valid sell runs.
    const tooMany = await call(client, 'prepare_stock_trade', { side: 'sell', stock: 'COMI', quantity: '150', price: '95' });
    expect(tooMany.isError).toBe(true);
    expect(tooMany.content[0]!.text).toContain('100');
    const sell = data(await call(client, 'prepare_stock_trade', { side: 'sell', stock: 'COMI', quantity: '40', price: '95', fees: '5', date: '2026-10-10' }));
    expect(sell.preview).toMatchObject({ netProceeds: '3795.00', holdingAfter: '60' });
    await confirm(client, sell);
    expect(await holding(client, 'COMI')).toMatchObject({ quantity: expect.stringMatching(/^60(\.0+)?$/) });
    const realized = data(await call(client, 'get_stock_report', { report: 'realized' }));
    expect(realized.data.rows).toHaveLength(1);

    // An expected dividend on the current holding, then its receipt.
    const div = data(await call(client, 'prepare_dividend', { stock: 'COMI', per_share: '1.5', payment_date: '2026-10-20' }));
    expect(div.preview).toMatchObject({ status: 'expected', gross: '90.00', net: '90.00' });
    await confirm(client, div);
    const receipt = data(await call(client, 'prepare_dividend_receipt', { stock: 'COMI', received_on: '2026-10-20' }));
    expect(receipt.preview).toMatchObject({ net: '90.00' });
    await confirm(client, receipt);
    const dividends = data(await call(client, 'get_stock_report', { report: 'dividends' }));
    expect(dividends.data.records).toEqual([expect.objectContaining({ status: 'received', net: '90.00' })]);
    expect((await call(client, 'prepare_dividend_receipt', { stock: 'COMI' })).isError).toBe(true);

    // Cash from a wallet into the portfolio.
    const cash = data(await call(client, 'prepare_portfolio_cash', { kind: 'deposit', amount: '1000', wallet: 'البنك', date: '2026-10-15' }));
    expect(cash.preview).toMatchObject({ amount: '1000.00', wallet: 'البنك' });
    expect(await balanceOf(ctx, bank)).toBe('10000.00');
    await confirm(client, cash);
    expect(await balanceOf(ctx, bank)).toBe('9000.00');

    // Every report and market view answers.
    for (const report of ['performance', 'risk', 'decisions', 'concentration']) expect(data(await call(client, 'get_stock_report', { report })).report).toBe(report);
    for (const view of ['news', 'scanner', 'overview']) expect(data(await call(client, 'get_market_intelligence', { view })).view).toBe(view);

    // Unknown names list the account's own choices.
    const unknown = await call(client, 'prepare_stock_price', { stock: 'HRHO', price: '10' });
    expect(unknown.isError).toBe(true);
    const wrongPortfolio = await call(client, 'get_portfolio', { portfolio: 'محفظة غير موجودة' });
    expect(wrongPortfolio.content[0]!.text).toContain('محفظة البورصة');
    await client.close();
  });

  it('a read-only connection can read the reports but is offered no stock writes', async () => {
    const client = await connect((await token(false)).token);
    const names = (await client.listTools()).tools.map((x) => x.name);
    expect(names).toEqual(expect.arrayContaining(['get_portfolio', 'get_stock_report', 'get_market_intelligence']));
    expect(names.some((n) => n.startsWith('prepare_'))).toBe(false);
    expect(data(await call(client, 'get_portfolio')).portfolio).toMatchObject({ name: 'محفظة البورصة' });
    await client.close();
  });
});

// ======================================================================= OAuth

describe('OAuth 2.1: registration, consent, PKCE, refresh and revocation', () => {
  beforeEach(async () => {
    await start();
    await pro(ctx.user.id);
  });

  const form = (url: string, fields: Record<string, string>) => fetch(`${base}${url}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });

  it('a full authorization-code flow with PKCE; codes are single-use; refresh tokens rotate; revocation ends it', async () => {
    const reg = await fetch(`${base}/api/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }) });
    expect(reg.status).toBe(201);
    const { client_id } = await reg.json().then((v): any => v);
    expect((await fetch(`${base}/api/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['javascript:alert(1)'] }) })).status).toBe(400);
    expect((await fetch(`${base}/api/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://evil.example/cb'] }) })).status).toBe(400);

    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const params = { client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', scope: 'finance:read finance:write' };
    const info = await ctx.get(`/api/oauth/authorize/info?${new URLSearchParams(params)}`);
    expect(info.body.data).toMatchObject({ clientName: 'Claude', redirectHost: 'claude.ai', wantsWrite: true, pro: true });
    // A redirect URI that wasn't registered is never used.
    expect((await ctx.get(`/api/oauth/authorize/info?${new URLSearchParams({ ...params, redirect_uri: 'https://evil.example/cb' })}`)).status).toBe(400);

    const denied = (await ctx.post('/api/oauth/authorize', { ...params, approve: false })).body.data.redirect as string;
    expect(new URL(denied).searchParams.get('error')).toBe('access_denied');
    const approved = new URL((await ctx.post('/api/oauth/authorize', { ...params, approve: true, allowWrite: false })).body.data.redirect);
    expect(approved.origin + approved.pathname).toBe('https://claude.ai/api/mcp/auth_callback');
    expect(approved.searchParams.get('state')).toBe('xyz');
    const code = approved.searchParams.get('code')!;

    expect((await form('/api/oauth/token', { grant_type: 'authorization_code', code, code_verifier: randomBytes(32).toString('base64url'), client_id, redirect_uri: params.redirect_uri })).status).toBe(400);
    // The failed attempt used the code up.
    expect((await form('/api/oauth/token', { grant_type: 'authorization_code', code, code_verifier: verifier, client_id, redirect_uri: params.redirect_uri })).status).toBe(400);

    const code2 = new URL((await ctx.post('/api/oauth/authorize', { ...params, approve: true, allowWrite: false })).body.data.redirect).searchParams.get('code')!;
    const tok = await (await form('/api/oauth/token', { grant_type: 'authorization_code', code: code2, code_verifier: verifier, client_id, redirect_uri: params.redirect_uri })).json().then((v): any => v);
    expect(tok).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'finance:read' });
    expect((await form('/api/oauth/token', { grant_type: 'authorization_code', code: code2, code_verifier: verifier, client_id, redirect_uri: params.redirect_uri })).status).toBe(400);

    const client = await connect(tok.access_token);
    expect(data(await call(client, 'list_wallets')).wallets).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'البنك' })]));
    expect((await client.listTools()).tools.map((x) => x.name)).not.toContain('prepare_expense');
    await client.close();
    expect((await ctx.get('/api/account/mcp')).body.data.connections).toEqual([expect.objectContaining({ kind: 'oauth', name: 'Claude', canWrite: false })]);

    const renewed = await (await form('/api/oauth/token', { grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id })).json().then((v): any => v);
    expect(renewed.access_token).not.toBe(tok.access_token);
    expect((await raw(tok.access_token)).status).toBe(401);
    expect((await raw(renewed.access_token)).status).toBe(200);
    expect((await form('/api/oauth/token', { grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id })).status).toBe(400);

    expect((await form('/api/oauth/revoke', { token: renewed.refresh_token })).status).toBe(200);
    expect((await raw(renewed.access_token)).status).toBe(401);
    expect((await form('/api/oauth/token', { grant_type: 'refresh_token', refresh_token: renewed.refresh_token, client_id })).status).toBe(400);
  });

  it('a Free account can see the request but can’t approve it', async () => {
    const b = await ctx.registerUser('free@example.com', testPhone());
    const { client_id } = await (await fetch(`${base}/api/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Cursor', redirect_uris: ['cursor://anysphere.cursor-mcp/oauth/callback'] }) })).json().then((v): any => v);
    const params = { client_id, redirect_uri: 'cursor://anysphere.cursor-mcp/oauth/callback', response_type: 'code', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' };
    expect((await ctx.request('GET', `/api/oauth/authorize/info?${new URLSearchParams(params)}`, undefined, b.cookie)).body.data).toMatchObject({ clientName: 'Cursor', pro: false });
    const res = await ctx.request('POST', '/api/oauth/authorize', { ...params, approve: true }, b.cookie);
    expect(res.status).toBe(422);
    expect(res.body.error.rule).toBe('PLAN_LIMIT');
    // Without a session the consent endpoints refuse.
    expect((await ctx.request('GET', `/api/oauth/authorize/info?${new URLSearchParams(params)}`)).status).toBe(401);
  });
});

describe('rate limits', () => {
  it('requests and writes per account are limited', async () => {
    await start({ rateLimits: { ...DEFAULT_RATE_LIMITS, mcp: { max: 3, windowSec: 60 } } });
    await pro(ctx.user.id);
    const t = await token();
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await raw(t.token)).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
  });
});
