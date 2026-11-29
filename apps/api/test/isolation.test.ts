/**
 * Multi-user isolation audit: user A and user B (and an administrator) each
 * own a complete set of financial records. Every attempt by one account to
 * read, change, delete or reference the other's records — through the API by
 * id, through crafted request bodies, or directly in the database under the
 * app role — must fail, and the other account's data must be byte-for-byte
 * unchanged afterwards (checked across every table that holds user data,
 * discovered from the schema so new tables are covered automatically).
 */
import { generateKeyPairSync } from 'node:crypto';
import { today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AiChatMessage, AiProvider } from '../src/ai/provider';
import { databaseForUser } from '../src/db/tenant';
import { TEST_PASSWORD, type TestContext, type TestUser, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
let A: TestUser;
let B: TestUser;

const as = (u: TestUser) => ({
  get: (url: string) => ctx.request('GET', url, undefined, u.cookie),
  post: (url: string, body: unknown = {}) => ctx.request('POST', url, body, u.cookie),
  put: (url: string, body: unknown) => ctx.request('PUT', url, body, u.cookie),
  patch: (url: string, body: unknown) => ctx.request('PATCH', url, body, u.cookie),
  del: (url: string) => ctx.request('DELETE', url, undefined, u.cookie),
});

/** Tables holding a user's data (everything with a user_id except sign-in sessions, known sign-in devices, two-factor secrets and challenges, linked-device, MCP connection, reset and verification tokens). */
async function userTables(): Promise<string[]> {
  const { rows } = await ctx.rawDb.query<{ t: string }>(
    `SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
        AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'user_id' AND NOT a.attisdropped)
        AND c.relname NOT IN ('sessions', 'password_resets', 'email_verifications', 'security_events', 'device_tokens', 'mcp_connections', 'mcp_auth_codes', 'login_known_devices', 'user_mfa', 'user_mfa_recovery_codes', 'mfa_challenges')
      ORDER BY 1`,
  );
  return rows.map((r) => r.t);
}

/** Every row a user owns, in every user table, as one comparable fingerprint per table. */
async function snapshot(userId: number): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of await userTables()) {
    const { rows } = await ctx.rawDb.query<{ n: number; h: string | null }>(
      `SELECT count(*)::int AS n, md5(string_agg(row_to_json(x)::text, '|' ORDER BY row_to_json(x)::text)) AS h FROM ${t} x WHERE user_id = $1`,
      [userId],
    );
    out[t] = `${rows[0]!.n}:${rows[0]!.h ?? '-'}`;
  }
  return out;
}

interface Records {
  wallet: number;
  wallet2: number;
  category: number;
  source: number;
  income: number;
  expense: number;
  transfer: number;
  loan: number;
  loanRepayment: number;
  debt: number;
  association: number;
  associationPayment: number;
  associationPayout: number;
  gold: number;
  goldSale: number;
  weightPrice: number;
  certificate: number;
  certificateReturn: number;
  notification: number;
  importBatch: number;
  recurring: number;
  recurringOccurrence: number;
  conversation: number;
  pushEndpoint: string;
}

/** A complete set of financial records for one user, all through the API. Amounts carry a marker so leaks are detectable. */
async function seed(u: TestUser, tag: string, marker: string): Promise<Records> {
  const c = as(u);
  const ok = async (p: Promise<{ status: number; body: any }>, what: string) => {
    const r = await p;
    if (r.status >= 300) throw new Error(`${tag} ${what}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.data;
  };
  const wallet = (await ok(c.post('/api/wallets', { name: `${tag}-محفظة`, type: 'bank', openingBalance: marker, openingDate: '2025-01-01' }), 'wallet')).id;
  const wallet2 = (await ok(c.post('/api/wallets', { name: `${tag}-كاش`, type: 'cash', openingBalance: '0', openingDate: '2025-01-01' }), 'wallet2')).id;
  const category = (await ok(c.post('/api/categories', { name: `${tag}-تصنيف` }), 'category')).id;
  const source = (await ok(c.post('/api/income-sources', { name: `${tag}-مصدر` }), 'source')).id;
  const income = (await ok(c.post('/api/income', { date: '2026-09-01', amount: marker, walletId: wallet, incomeSourceId: source, description: `${tag} دخل` }), 'income')).id;
  const expense = (await ok(c.post('/api/expenses', { date: '2026-09-02', amount: '123.45', walletId: wallet, categoryId: category, description: `${tag} مصروف` }), 'expense')).id;
  const transfer = (await ok(c.post('/api/transfers', { date: '2026-09-03', amount: '50', fromWalletId: wallet, toWalletId: wallet2 }), 'transfer')).id;
  const loanD = await ok(c.post('/api/loans', { date: '2026-09-04', borrowerName: `${tag} مقترض`, walletId: wallet, principal: '300' }), 'loan');
  const loanR = await ok(c.post(`/api/loans/${loanD.id}/repayments`, { date: '2026-09-05', amount: '100', walletId: wallet }), 'loan repayment');
  const debt = (await ok(c.post('/api/debts', { date: '2026-09-04', lenderName: `${tag} مُقرض`, walletId: wallet, principal: '400' }), 'debt')).id;
  const assoc = (await ok(c.post('/api/associations', { name: `${tag} جمعية`, installmentAmount: '1000', installmentsCount: 10, startDate: '2026-01-01', defaultWalletId: wallet }), 'association')).id;
  const assocD = await ok(c.post(`/api/associations/${assoc}/payments`, { date: '2026-09-06', walletId: wallet }), 'association payment');
  const payoutD = await ok(c.post(`/api/associations/${assoc}/payouts`, { date: '2026-09-07', amount: '500', walletId: wallet }), 'association payout');
  await ok(c.put(`/api/budgets/${category}`, { year: 2026, month: 9, scope: 'month', amount: '700' }), 'budget');
  await ok(c.put('/api/income-plans/2026/9', { expectedAmount: '9000' }), 'income plan');
  // Paid from the wallet, so within its balance (a gold purchase checks funds); 2 g of it sold into the second wallet.
  const gold = (await ok(c.post('/api/gold', { date: '2026-09-08', karat: 21, weightGrams: '5', purchasePrice: '1000', walletId: wallet }), 'gold')).id;
  const goldSale = (await ok(c.post('/api/gold/sales', { date: '2026-09-09', sourcePurchaseId: gold, weightGrams: '2', grossProceeds: '420', saleFees: '20', walletId: wallet2 }), 'gold sale')).id;
  const prices = await ok(c.put('/api/gold/weight-prices', { karat: 21, weightGrams: '3', salePrice: '650' }), 'weight price');
  await ok(c.put('/api/gold/prices', { date: '2026-09-08', karat: 24, buyPricePerGram: '4000', sellPricePerGram: '3900' }), 'market price');
  const certD = await ok(
    c.post('/api/certificates', { certificateNumber: `${tag}-CERT`, principal: '10000', annualRatePercent: '20', maturityDate: '2026-12-31', durationYears: 1, walletId: wallet }),
    'certificate',
  );
  const certReturn = certD.returns[0].id;
  await ok(c.post(`/api/certificates/${certD.id}/returns/${certReturn}/receive`, { receivedDate: '2026-09-09', walletId: wallet }), 'receive return');
  await ok(c.patch('/api/settings', { paydayDay: tag === 'A' ? 1 : 16 }), 'settings');
  const prefs = (await c.get('/api/notifications/preferences')).body.data;
  const { channels: _c, ...p } = prefs;
  await ok(c.put('/api/notifications/preferences', { ...p, inAppFinancial: tag !== 'A' }), 'prefs');
  await ok(c.put('/api/gamification/settings', { leaderboardVisibility: 'public' }), 'gamification settings');
  const notification = (await c.get('/api/notifications?limit=50')).body.data.items[0].id;
  const file = Buffer.from(`\uFEFFالتاريخ,المبلغ,التصنيف,المحفظة\r\n2026-09-10,77,${tag}-تصنيف,${tag}-محفظة`);
  const analysis = (await ctx.app.inject({ method: 'POST', url: '/api/imports/analyze?fileName=x.csv', payload: file, headers: { cookie: u.cookie, 'content-type': 'application/octet-stream' } })).json().data;
  const sheet = analysis.sheets[0];
  const imp = await ok(
    c.post('/api/imports', { dataset: 'expenses', mapping: { date: 0, amount: 1, category: 2, wallet: 3, description: null, notes: null }, rows: sheet.rows, file: analysis.file, sheetName: sheet.name }),
    'import',
  );
  // Newer features: a confirm-first schedule due today (pending occurrence), an AI conversation, a device subscription.
  const rec = await ok(
    c.post('/api/recurring-transactions', { kind: 'expense', name: `${tag}-متكررة`, amount: '55.55', walletId: wallet, categoryId: category, frequency: 'monthly', startDate: today(), autoCreate: false }),
    'recurring',
  );
  await ok(c.post('/api/ai/consent', { accept: true }), 'ai consent');
  const conv = await ok(c.post('/api/ai/ask', { question: `${tag}-سؤال عن أموالي` }), 'ai ask');
  const pushEndpoint = `https://fcm.googleapis.com/fcm/send/${tag}-device`;
  await ok(c.post('/api/push/subscriptions', { endpoint: pushEndpoint, keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } }), 'push');
  return {
    recurring: rec.id,
    recurringOccurrence: rec.occurrences[0].id,
    conversation: conv.conversationId,
    pushEndpoint,
    wallet,
    wallet2,
    category,
    source,
    income,
    expense,
    transfer,
    loan: loanD.id,
    loanRepayment: loanR.repayments[0].id,
    debt,
    association: assoc,
    associationPayment: assocD.payments[0].id,
    associationPayout: payoutD.payouts[0].id,
    gold,
    goldSale,
    weightPrice: prices[0].id,
    certificate: certD.id,
    certificateReturn: certReturn,
    notification,
    importBatch: imp.batchId,
  };
}

let a: Records;
let b: Records;

/** What the AI provider received (a recording test double; the real one is configured by env in production). */
const aiCalls: { system: string; messages: AiChatMessage[] }[] = [];
const aiProvider: AiProvider = {
  name: 'test',
  model: 'test-model',
  complete: async (input) => (aiCalls.push(input), { text: 'إجابة', inputTokens: 10, outputTokens: 5 }),
};
function vapidKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pub = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(pub.x!, 'base64url'), Buffer.from(pub.y!, 'base64url')]);
  return { publicKey: raw.toString('base64url'), privateKey: privateKey.export({ format: 'jwk' }).d!, subject: 'mailto:ops@example.com' };
}

beforeEach(async () => {
  aiCalls.length = 0;
  ctx = await createTestContext({ aiProvider, vapid: vapidKeys() });
  A = ctx.user;
  B = await ctx.registerUser('user.b@example.com', testPhone());
  a = await seed(A, 'A', '777.77');
  b = await seed(B, 'B', '888.88');
}, 60_000);
afterEach(() => ctx.close());

/** Everything one account can attempt against the other's records, by id. */
function attacks(r: Records) {
  return [
    ['GET', `/api/wallets/${r.wallet}`],
    ['GET', `/api/wallets/${r.wallet}/statement?year=2026&month=9`],
    ['PATCH', `/api/wallets/${r.wallet}`, { name: 'hacked' }],
    ['DELETE', `/api/wallets/${r.wallet2}`],
    ['PATCH', `/api/categories/${r.category}`, { name: 'hacked' }],
    ['DELETE', `/api/categories/${r.category}`],
    ['PATCH', `/api/income-sources/${r.source}`, { name: 'hacked' }],
    ['DELETE', `/api/income-sources/${r.source}`],
    ['GET', `/api/income/${r.income}`],
    ['PATCH', `/api/income/${r.income}`, { amount: '1' }],
    ['DELETE', `/api/income/${r.income}`],
    ['GET', `/api/expenses/${r.expense}`],
    ['PATCH', `/api/expenses/${r.expense}`, { amount: '1' }],
    ['DELETE', `/api/expenses/${r.expense}`],
    ['GET', `/api/transfers/${r.transfer}`],
    ['PATCH', `/api/transfers/${r.transfer}`, { amount: '1' }],
    ['DELETE', `/api/transfers/${r.transfer}`],
    ['GET', `/api/loans/${r.loan}`],
    ['PATCH', `/api/loans/${r.loan}`, { principal: '1' }],
    ['POST', `/api/loans/${r.loan}/repayments`, { date: '2026-09-20', amount: '1', walletId: r.wallet }],
    ['PATCH', `/api/loans/${r.loan}/repayments/${r.loanRepayment}`, { amount: '1' }],
    ['DELETE', `/api/loans/${r.loan}/repayments/${r.loanRepayment}`],
    ['DELETE', `/api/loans/${r.loan}`],
    ['GET', `/api/debts/${r.debt}`],
    ['PATCH', `/api/debts/${r.debt}`, { principal: '1' }],
    ['DELETE', `/api/debts/${r.debt}`],
    ['GET', `/api/associations/${r.association}`],
    ['PATCH', `/api/associations/${r.association}`, { name: 'hacked' }],
    ['POST', `/api/associations/${r.association}/payments`, { date: '2026-09-20', walletId: r.wallet }],
    ['PATCH', `/api/associations/${r.association}/payments/${r.associationPayment}`, { notes: 'hacked' }],
    ['DELETE', `/api/associations/${r.association}/payments/${r.associationPayment}`],
    ['POST', `/api/associations/${r.association}/payouts`, { date: '2026-09-20', amount: '1', walletId: r.wallet }],
    ['DELETE', `/api/associations/${r.association}/payouts/${r.associationPayout}`],
    ['DELETE', `/api/associations/${r.association}`],
    ['PUT', `/api/budgets/${r.category}`, { year: 2026, month: 9, scope: 'month', amount: '1' }],
    ['PATCH', `/api/gold/${r.gold}`, { purchasePrice: '1' }],
    ['DELETE', `/api/gold/${r.gold}`],
    ['POST', '/api/gold/sales', { date: '2026-09-20', sourcePurchaseId: r.gold, weightGrams: '1', grossProceeds: '1' }],
    ['PATCH', `/api/gold/sales/${r.goldSale}`, { grossProceeds: '1' }],
    ['DELETE', `/api/gold/sales/${r.goldSale}`],
    ['DELETE', `/api/gold/weight-prices/${r.weightPrice}`],
    ['GET', `/api/certificates/${r.certificate}`],
    ['PATCH', `/api/certificates/${r.certificate}`, { notes: 'hacked' }],
    ['POST', `/api/certificates/${r.certificate}/redeem`, { date: '2026-09-20', walletId: r.wallet }],
    ['DELETE', `/api/certificates/${r.certificate}/redeem`],
    ['POST', `/api/certificates/${r.certificate}/returns/${r.certificateReturn}/receive`, { receivedDate: '2026-09-20', walletId: r.wallet }],
    ['DELETE', `/api/certificates/${r.certificate}/returns/${r.certificateReturn}/receive`],
    ['DELETE', `/api/certificates/${r.certificate}`],
    ['POST', `/api/notifications/${r.notification}/read`],
    ['DELETE', `/api/notifications/${r.notification}`],
    ['GET', `/api/imports/${r.importBatch}`],
    ['GET', `/api/imports/${r.importBatch}/error-report`],
    ['POST', `/api/imports/${r.importBatch}/undo`],
    ['GET', `/api/recurring-transactions/${r.recurring}`],
    ['PATCH', `/api/recurring-transactions/${r.recurring}`, { amount: '1' }],
    ['POST', `/api/recurring-transactions/${r.recurring}/pause`],
    ['POST', `/api/recurring-transactions/${r.recurring}/end`],
    ['POST', `/api/recurring-transactions/${r.recurring}/skip-next`],
    ['POST', `/api/recurring-transactions/occurrences/${r.recurringOccurrence}/confirm`],
    ['POST', `/api/recurring-transactions/occurrences/${r.recurringOccurrence}/skip`],
    ['DELETE', `/api/recurring-transactions/${r.recurring}`],
    ['GET', `/api/ai/conversations/${r.conversation}`],
    ['POST', '/api/ai/ask', { question: 'أكمل المحادثة', conversationId: r.conversation }],
    ['DELETE', `/api/ai/conversations/${r.conversation}`],
  ] as const;
}

describe('API: one account can never read, change, delete or reference another account’s records', () => {
  it('every by-id request from B against A’s records is refused (reads are 404, as if the record did not exist) and A is unchanged', async () => {
    const before = await snapshot(A.id);
    const results: string[] = [];
    for (const [method, url, body] of attacks(a)) {
      const res = await ctx.request(method, url, body ?? (method === 'GET' || method === 'DELETE' ? undefined : {}), B.cookie);
      if (res.status < 400) results.push(`${method} ${url} → ${res.status}`);
      if (method === 'GET') expect(res.status, `${method} ${url}`).toBe(404);
      // Nothing of A's ever comes back in an error either.
      expect(JSON.stringify(res.body ?? ''), `${method} ${url}`).not.toMatch(/777\.77|A-محفظة|A-تصنيف|A-CERT/);
    }
    expect(results, 'requests that were not refused').toEqual([]);
    expect(await snapshot(A.id)).toEqual(before);
  });

  it('… and the same holds the other way round (A against B)', async () => {
    const before = await snapshot(B.id);
    for (const [method, url, body] of attacks(b)) {
      const res = await ctx.request(method, url, body ?? (method === 'GET' || method === 'DELETE' ? undefined : {}), A.cookie);
      expect(res.status, `${method} ${url}`).toBeGreaterThanOrEqual(400);
    }
    expect(await snapshot(B.id)).toEqual(before);
  });

  it("B's lists, summaries, reports and exports never include A's records", async () => {
    const urls = [
      '/api/wallets',
      '/api/categories',
      '/api/income-sources',
      '/api/income?pageSize=100',
      '/api/expenses?pageSize=100',
      '/api/transfers?pageSize=100',
      '/api/loans',
      '/api/debts',
      '/api/associations',
      '/api/budgets?year=2026&month=9',
      '/api/income-plans?year=2026',
      '/api/gold',
      '/api/gold/weight-prices',
      '/api/certificates',
      '/api/settings',
      '/api/ledger?year=2026&month=9',
      '/api/dashboard/overview?year=2026&month=9',
      '/api/reports/monthly?year=2026&month=9',
      '/api/reports/annual?year=2026',
      '/api/notifications?limit=50',
      '/api/imports',
      '/api/gamification/xp?limit=100',
      '/api/recurring-transactions',
      '/api/ai/conversations',
      '/api/ai/snapshot',
      '/api/push/config',
    ];
    for (const url of urls) {
      const res = await as(B).get(url);
      expect(res.status, url).toBe(200);
      expect(JSON.stringify(res.body), url).not.toMatch(/777\.77|A-محفظة|A-تصنيف|A-مصدر|A-CERT|A دخل|A مصروف|A مقترض|A جمعية|A-متكررة|A-سؤال/);
    }
    const csv = await ctx.app.inject({ method: 'GET', url: '/api/exports?format=csv&scope=everything', headers: { cookie: B.cookie } });
    expect(csv.statusCode).toBe(200);
    const zip = (await import('jszip')).default;
    const files = await zip.loadAsync(csv.rawPayload);
    for (const f of Object.values(files.files)) expect(await f.async('string'), f.name).not.toMatch(/777\.77|A-محفظة|A-CERT/);
  });

  it("B cannot create records that point at A's wallet, category, income source or certificate", async () => {
    const before = await snapshot(A.id);
    const attempts: [string, object][] = [
      ['/api/income', { date: '2026-09-11', amount: '5', walletId: a.wallet, incomeSourceId: b.source }],
      ['/api/income', { date: '2026-09-11', amount: '5', walletId: b.wallet, incomeSourceId: a.source }],
      ['/api/expenses', { date: '2026-09-11', amount: '5', walletId: a.wallet, categoryId: b.category }],
      ['/api/expenses', { date: '2026-09-11', amount: '5', walletId: b.wallet, categoryId: a.category }],
      ['/api/transfers', { date: '2026-09-11', amount: '5', fromWalletId: b.wallet, toWalletId: a.wallet }],
      ['/api/transfers', { date: '2026-09-11', amount: '5', fromWalletId: a.wallet, toWalletId: b.wallet }],
      ['/api/loans', { date: '2026-09-11', borrowerName: 'x', walletId: a.wallet, principal: '5' }],
      ['/api/debts', { date: '2026-09-11', lenderName: 'x', walletId: a.wallet, principal: '5' }],
      ['/api/gold', { date: '2026-09-11', karat: 24, weightGrams: '1', purchasePrice: '5', walletId: a.wallet }],
      ['/api/certificates', { certificateNumber: 'X1', principal: '5', annualRatePercent: '10', maturityDate: '2027-09-11', durationYears: 1, walletId: a.wallet }],
      ['/api/associations', { name: 'x', installmentAmount: '5', installmentsCount: 2, startDate: '2026-09-01', defaultWalletId: a.wallet }],
      [`/api/loans/${b.loan}/repayments`, { date: '2026-09-11', amount: '1', walletId: a.wallet }],
      [`/api/certificates/${b.certificate}/redeem`, { date: '2026-09-20', walletId: a.wallet }],
    ];
    for (const [url, body] of attempts) {
      const res = await as(B).post(url, body);
      expect(res.status, `${url} ${JSON.stringify(body)}`).toBeGreaterThanOrEqual(400);
    }
    expect(await snapshot(A.id)).toEqual(before);
  });

  it('a user id in the request body or query is ignored — new rows always belong to the signed-in user', async () => {
    const res = await as(B).post('/api/wallets', { name: 'ب جديدة', type: 'cash', openingBalance: '0', openingDate: '2025-01-01', user_id: A.id, userId: A.id });
    expect(res.status).toBe(201);
    const owner = await ctx.rawDb.query<{ user_id: number }>('SELECT user_id FROM wallets WHERE id = $1', [res.body.data.id]);
    expect(owner.rows[0]!.user_id).toBe(B.id);
    const list = await as(B).get(`/api/wallets?user_id=${A.id}&userId=${A.id}`);
    expect(JSON.stringify(list.body)).not.toContain('A-محفظة');
  });

  it("A editing and deleting its own records, settings and preferences never touches B", async () => {
    const before = await snapshot(B.id);
    const c = as(A);
    await c.patch(`/api/wallets/${a.wallet}`, { name: 'A-معدلة' });
    await c.patch(`/api/expenses/${a.expense}`, { amount: '1' });
    await c.del(`/api/expenses/${a.expense}`);
    await c.del(`/api/income/${a.income}`);
    await c.del(`/api/transfers/${a.transfer}`);
    await c.del(`/api/gold/${a.gold}`);
    await c.put(`/api/budgets/${a.category}`, { year: 2026, month: 9, scope: 'month', amount: null });
    await c.put('/api/income-plans/2026/9', { expectedAmount: null });
    await c.patch('/api/settings', { paydayDay: 28 });
    await c.put('/api/gamification/settings', { leaderboardVisibility: 'public' });
    await c.post('/api/notifications/read-all', {});
    await c.post(`/api/imports/${a.importBatch}/undo`, {});
    await c.patch(`/api/categories/${a.category}`, { status: 'archived' });
    await c.post('/api/wallets', { name: 'A-ثالثة', type: 'cash', openingBalance: '0', openingDate: '2025-01-01' });
    expect(await snapshot(B.id)).toEqual(before);
    expect((await as(B).get('/api/settings')).body.data.paydayDay).toBe(16);
  });
});

describe('database: the app role is confined to the signed-in user in every user table', () => {
  it("SELECT, UPDATE and DELETE of another user's rows reach nothing; INSERT for another user is rejected", async () => {
    const before = await snapshot(B.id);
    const dbA = databaseForUser(ctx.rawDb, A.id);
    for (const t of await userTables()) {
      const read = await dbA.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t} WHERE user_id = $1`, [B.id]).catch((e: Error) => e);
      if (!(read instanceof Error)) expect(read.rows[0]!.n, `${t} select`).toBe(0);
      for (const sql of [`UPDATE ${t} SET user_id = user_id WHERE user_id = $1 RETURNING 1`, `DELETE FROM ${t} WHERE user_id = $1 RETURNING 1`]) {
        const r = await dbA.query(sql, [B.id]).catch((e: Error) => e);
        if (r instanceof Error) expect(r.message, `${t}: ${sql}`).toMatch(/permission denied/);
        else expect(r.rows, `${t}: ${sql}`).toEqual([]);
      }
    }
    const inserts = [
      [`INSERT INTO wallets (user_id, name, type, opening_date) VALUES ($1, 'x', 'cash', '2026-01-01')`, [B.id]],
      [`INSERT INTO expense_transactions (user_id, date, amount, wallet_id, category_id) VALUES ($1, '2026-09-01', 1, $2, $3)`, [B.id, b.wallet, b.category]],
      [`INSERT INTO settings (user_id, id) VALUES ($1, 1)`, [B.id]],
      [`INSERT INTO notification_preferences (user_id) VALUES ($1)`, [B.id]],
      [`INSERT INTO budgets (user_id, year, month, category_id, amount) VALUES ($1, 2026, 10, $2, 1)`, [B.id, b.category]],
    ] as const;
    for (const [sql, params] of inserts) await expect(dbA.query(sql, [...params]), sql).rejects.toThrow(/row-level security|violates|permission denied/);
    // Moving one of A's rows to B is also refused (the policy checks the new row too).
    await expect(dbA.query('UPDATE wallets SET user_id = $1 WHERE id = $2', [B.id, a.wallet])).rejects.toThrow(/row-level security/);
    expect(await snapshot(B.id)).toEqual(before);
  });

  it('user-data tables all have Row Level Security, an ownership policy for every command, and same-user foreign keys', async () => {
    const { rows } = await ctx.rawDb.query<{ t: string; rls: boolean; cmd: string | null; qual: string | null; chk: string | null }>(
      `SELECT c.relname AS t, c.relrowsecurity AS rls, p.polcmd::text AS cmd, pg_get_expr(p.polqual, p.polrelid) AS qual, pg_get_expr(p.polwithcheck, p.polrelid) AS chk
         FROM pg_class c LEFT JOIN pg_policy p ON p.polrelid = c.oid
        WHERE c.relname = ANY ($1)`,
      [await userTables()],
    );
    const platformOwned = ['users', 'subscriptions'];
    for (const r of rows.filter((x) => !platformOwned.includes(x.t))) {
      expect(r, r.t).toMatchObject({ rls: true, cmd: '*', qual: '(user_id = app_user_id())', chk: '(user_id = app_user_id())' });
    }
    const fks = await ctx.rawDb.query<{ child: string; def: string }>(
      `SELECT c.relname AS child, pg_get_constraintdef(k.oid) AS def FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_class p ON p.oid = k.confrelid
        WHERE k.contype = 'f' AND p.relname <> 'users' AND c.relname = ANY ($1)
          AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey) AND a.attname = 'user_id')`,
      [await userTables()],
    );
    // The only exceptions point at platform reference data, never at another user's rows: a notification
    // may point at a platform announcement, a stock holding at the shared (read-only) EGX symbol list, a
    // stock-points award at its rule in the shared (read-only) points configuration, and an offering you
    // follow at its exchange and its entry in the shared (read-only) offering calendar, and a payment
    // request or coupon redemption at the platform coupon it used.
    expect(fks.rows.map((r) => `${r.child}: ${r.def}`).sort()).toEqual([
      'coupon_redemptions: FOREIGN KEY (coupon_id) REFERENCES coupons(id) ON DELETE CASCADE',
      'investment_assets: FOREIGN KEY (security_id) REFERENCES market_securities(id) ON DELETE SET NULL',
      'investment_offerings: FOREIGN KEY (catalog_id) REFERENCES market_offerings(id)',
      'investment_offerings: FOREIGN KEY (exchange) REFERENCES market_exchanges(code)',
      expect.stringMatching(/^notifications: FOREIGN KEY \(announcement_id\) REFERENCES announcements/),
      'payment_requests: FOREIGN KEY (coupon_id) REFERENCES coupons(id) ON DELETE SET NULL',
      'stock_points_ledger: FOREIGN KEY (rule) REFERENCES stock_point_rules(rule)',
    ]);
  });

  it('the app role cannot rewrite its audit trail or delete its settings', async () => {
    const dbA = databaseForUser(ctx.rawDb, A.id);
    await expect(dbA.query('DELETE FROM audit_log')).rejects.toThrow(/permission denied/);
    await expect(dbA.query("UPDATE audit_log SET action = 'UPDATE'")).rejects.toThrow(/permission denied/);
    await expect(dbA.query('DELETE FROM settings')).rejects.toThrow(/permission denied/);
  });
});

describe('administrator isolation', () => {
  it("an admin's own financial screens show only the admin's own data, and admin rights never reach other users' financial records", async () => {
    await ctx.rawDb.query("UPDATE users SET role = 'admin' WHERE id = $1", [A.id]);
    const before = await snapshot(B.id);
    for (const url of ['/api/wallets', '/api/expenses?pageSize=100', '/api/income?pageSize=100', '/api/gold', '/api/certificates', '/api/categories', '/api/budgets?year=2026&month=9']) {
      expect(JSON.stringify((await as(A).get(url)).body), url).not.toMatch(/888\.88|B-محفظة|B-تصنيف|B-CERT/);
    }
    for (const [method, url, body] of attacks(b)) {
      expect((await ctx.request(method, url, body ?? (method === 'GET' || method === 'DELETE' ? undefined : {}), A.cookie)).status, `${method} ${url}`).toBeGreaterThanOrEqual(400);
    }
    expect(await snapshot(B.id)).toEqual(before);
  });

  it('admin user details show counts only — never another person’s amounts or balances', async () => {
    await ctx.rawDb.query("UPDATE users SET role = 'admin' WHERE id = $1", [A.id]);
    const detail = await as(A).get(`/api/admin/users/${B.id}`);
    expect(detail.status).toBe(200);
    const text = JSON.stringify(detail.body);
    expect(text).not.toMatch(/888\.88|123\.45|10000\.00|Total|wealth|balance/i);
    // Income includes the received certificate return and the association collection; expenses include the association instalment and the imported row.
    expect(detail.body.data.finances).toEqual({
      transactions: expect.any(Number),
      incomeCount: 3,
      expenseCount: 3,
      transferCount: 1,
      wallets: 6, // 4 starter wallets + 2 created
      certificates: 1,
      goldPurchases: 1,
      associations: 1,
      loans: 1,
      debts: 1,
      creditCards: 0,
      installmentPlans: 0,
      investmentPortfolios: 0,
      clouds: 0,
      recurring: 1,
    });
  });

  it('platform money totals are withheld until at least 5 accounts have financial data', async () => {
    await ctx.rawDb.query("UPDATE users SET role = 'admin' WHERE id = $1", [A.id]);
    let o = (await as(A).get('/api/admin/overview')).body.data;
    expect(o.financialPrivacy).toEqual({ minContributors: 5, contributors: 2, suppressed: true });
    expect(o.wealth).toBeNull();
    expect(o.transactions).toMatchObject({ incomeTotal: null, expenseTotal: null, transferTotal: null });
    expect(o.transactions).not.toHaveProperty('activityTotal');
    expect(o.transactions.count).toBeGreaterThan(0);
    expect(JSON.stringify(o)).not.toMatch(/888\.88/);
    const history = (await as(A).get('/api/admin/analytics/wealth-history?range=30d')).body.data;
    expect(history.privacy.suppressed).toBe(true);
    expect(history.points).toEqual([]);
    for (let i = 0; i < 3; i++) {
      const u = await ctx.registerUser(`c${i}@example.com`, testPhone());
      await as(u).post('/api/wallets', { name: 'w', type: 'cash', openingBalance: '10', openingDate: '2025-01-01' });
    }
    o = (await as(A).get('/api/admin/overview')).body.data;
    expect(o.financialPrivacy).toMatchObject({ contributors: 5, suppressed: false });
    expect(o.wealth.total).toBeTruthy();
  });

  it('non-admins get 403 on every admin endpoint', async () => {
    for (const url of ['/api/admin/overview', `/api/admin/users/${A.id}`, '/api/admin/users', '/api/admin/analytics/gamification', '/api/admin/activity']) {
      expect((await as(B).get(url)).status, url).toBe(403);
    }
  });
});

describe('sessions', () => {
  it('logout ends the old session; signing in as another user shows only that user', async () => {
    const oldCookie = A.cookie;
    await ctx.request('POST', '/api/auth/logout', {}, A.cookie);
    expect((await ctx.request('GET', '/api/wallets', undefined, oldCookie)).status).toBe(401);
    const login = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'user.b@example.com', password: TEST_PASSWORD } });
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    const wallets = await ctx.request('GET', '/api/wallets', undefined, cookie);
    expect(wallets.body.data.map((w: { name: string }) => w.name)).toEqual(expect.arrayContaining(['B-محفظة']));
    expect(JSON.stringify(wallets.body)).not.toContain('A-محفظة');
    // Every API response forbids caching, so nothing is reused across accounts by the browser.
    const res = await ctx.app.inject({ method: 'GET', url: '/api/wallets', headers: { cookie } });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('a forged or unknown session cookie gets nothing', async () => {
    for (const cookie of ['pfm_session=forged', `pfm_session=${'a'.repeat(43)}`, '']) {
      expect((await ctx.request('GET', '/api/wallets', undefined, cookie || undefined)).status).toBe(401);
    }
  });
});

describe('newer features: recurring schedules, AI assistant and device notifications', () => {
  it('each account’s AI request carried only its own figures', async () => {
    // seed() asked one question per account: A first, then B.
    expect(aiCalls).toHaveLength(2);
    const [toA, toB] = aiCalls.map((c) => JSON.stringify(c));
    expect(toA).toContain('777.77');
    expect(toA).not.toMatch(/888\.88|B-محفظة|B-تصنيف|B-متكررة|B-سؤال|user\.b@example\.com/);
    expect(toB).toContain('888.88');
    expect(toB).not.toMatch(/777\.77|A-محفظة|A-تصنيف|A-متكررة|A-سؤال|user\.a@example\.com/);
  });

  it('a device subscription can’t be removed or taken over by another account', async () => {
    const before = await snapshot(A.id);
    const res = await ctx.app.inject({ method: 'DELETE', url: '/api/push/subscriptions', payload: { endpoint: a.pushEndpoint }, headers: { cookie: B.cookie } });
    expect(res.json().data.devices).toBe(1); // B's own device only
    // Registering A's endpoint from B's session creates B's own row; A's stays as it was.
    await as(B).post('/api/push/subscriptions', { endpoint: a.pushEndpoint, keys: { p256dh: 'C'.repeat(87), auth: 'b'.repeat(22) } });
    expect(await snapshot(A.id)).toEqual(before);
    const { rows } = await ctx.rawDb.query<{ user_id: number; p256dh: string }>('SELECT user_id, p256dh FROM push_subscriptions WHERE endpoint = $1 ORDER BY user_id', [a.pushEndpoint]);
    expect(rows).toEqual([
      { user_id: A.id, p256dh: 'B'.repeat(87) },
      { user_id: B.id, p256dh: 'C'.repeat(87) },
    ]);
  });

  it('the daily job runs every account’s schedules into that account only', async () => {
    const beforeB = await snapshot(B.id);
    await ctx.rawDb.query(`UPDATE recurring_transactions SET auto_create = true, frequency = 'daily'`);
    await ctx.rawDb.query(`DELETE FROM recurring_occurrences`);
    await ctx.rawDb.query(`UPDATE recurring_transactions SET next_index = 0, next_date = start_date`);
    const run = await ctx.app.inject({ method: 'GET', url: '/api/internal/daily-jobs', headers: { authorization: 'Bearer test-cron-secret' } });
    expect(run.json().data.recurring).toMatchObject({ created: 2, users: 2 });
    const { rows } = await ctx.rawDb.query<{ ok: boolean }>(
      `SELECT bool_and(e.user_id = r.user_id AND w.user_id = r.user_id) AS ok
         FROM recurring_occurrences o JOIN recurring_transactions r ON r.id = o.recurring_id
         JOIN expense_transactions e ON e.id = o.transaction_id JOIN wallets w ON w.id = e.wallet_id`,
    );
    expect(rows[0]!.ok).toBe(true);
    expect(await snapshot(B.id)).not.toEqual(beforeB); // B got its own expense …
    expect(JSON.stringify((await as(B).get('/api/expenses?pageSize=100')).body)).not.toMatch(/A-متكررة|55\.55.*A-/);
  });

  it('an administrator sees no one’s conversations, questions or schedules', async () => {
    await ctx.rawDb.query("UPDATE users SET role = 'admin' WHERE id = $1", [A.id]);
    for (const url of [`/api/admin/users/${B.id}`, '/api/admin/users', '/api/admin/overview', '/api/admin/security-events?limit=100', '/api/admin/analytics/gamification']) {
      const res = await as(A).get(url);
      expect(res.status, url).toBe(200);
      expect(JSON.stringify(res.body), url).not.toMatch(/B-سؤال|B-متكررة|888\.88|fcm\.googleapis/);
    }
    expect((await as(A).get(`/api/ai/conversations/${b.conversation}`)).status).toBe(404);
    expect((await as(A).get(`/api/recurring-transactions/${b.recurring}`)).status).toBe(404);
  });
});
