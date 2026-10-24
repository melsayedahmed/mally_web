/**
 * The account's language and currency: an account registered in English gets
 * English starter data (the system records keep the Arabic names they are
 * looked up by), the first-steps wizard finds that starter cash wallet, the
 * currency can only change before any amount is recorded, and existing
 * Arabic accounts are unchanged. Illustrative amounts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const registerIn = async (language: 'ar' | 'en') => {
  const res = await ctx.request('POST', '/api/auth/register', {
    email: `locale.${language}@example.com`,
    phone: testPhone(),
    password: 'test-password-1',
    confirmPassword: 'test-password-1',
    language,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.data.user.id as number, cookie: String(res.headers['set-cookie']).split(';')[0]!, user: res.body.data.user };
};
const namesOf = async (userId: number, table: string) =>
  (await ctx.rawDb.query<{ name: string; system: boolean }>(`SELECT name, ${table === 'wallets' ? 'false' : 'is_system'} AS system FROM ${table} WHERE user_id = $1 ORDER BY id`, [userId])).rows;

describe('registration language', () => {
  it('English: the account keeps English, with English starter data; the system records keep their Arabic names', async () => {
    const en = await registerIn('en');
    expect(en.user).toMatchObject({ language: 'en', currencyCode: 'EGP' });
    expect((await namesOf(en.id, 'wallets')).map((w) => w.name)).toEqual(['Cash', 'InstaPay', 'Vodafone Cash', 'Fawry']);
    const cats = await namesOf(en.id, 'expense_categories');
    expect(cats.find((c) => c.system)?.name).toBe('جمعيات');
    expect(cats.filter((c) => !c.system).map((c) => c.name)).toEqual(['Other', 'Fuel', 'Coffee', 'Food', 'Drinks']);
    const sources = await namesOf(en.id, 'income_sources');
    expect(sources.find((s) => s.system)?.name).toBe('عائد شهادات');
    expect(sources.filter((s) => !s.system).map((s) => s.name)).toEqual(['Salary', 'Freelance', 'Family', 'Other']);
  });

  it('Arabic (and every existing account): the starter data is exactly as before', async () => {
    const ar = await registerIn('ar');
    expect(ar.user.language).toBe('ar');
    expect((await namesOf(ar.id, 'wallets')).map((w) => w.name)).toEqual(['كاش', 'إنستاباي', 'فودافون كاش', 'فوري']);
    expect((await namesOf(ar.id, 'income_sources')).map((s) => s.name)).toEqual(['مرتب', 'عائد شهادات', 'فريلانس', 'من الأهل', 'أخرى']);
  });

  it('English: the first-steps cash goes into the starter "Cash" wallet (no second cash wallet); the bank is named in English', async () => {
    const en = await registerIn('en');
    const res = await ctx.request('POST', '/api/onboarding/initial-position', { cash: '1500', bank: '20000' }, en.cookie);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const wallets = (await ctx.rawDb.query<{ name: string; type: string; opening_balance: string }>('SELECT name, type, opening_balance FROM wallets WHERE user_id = $1 ORDER BY id', [en.id])).rows;
    expect(wallets.filter((w) => w.type === 'cash')).toEqual([{ name: 'Cash', type: 'cash', opening_balance: '1500.00' }]);
    expect(wallets.find((w) => w.type === 'bank')?.name).toBe('Bank');
  });
});

describe('changing the language', () => {
  const language = async () => (await ctx.get('/api/settings')).body.data.language as string;
  const patchFrom = (headers: Record<string, string>, payload: Record<string, unknown> = { language: 'en' }) =>
    ctx.inject({ method: 'PATCH', url: '/api/settings', payload, headers });

  it('from the app on any dev port or address (the proxy keeps the page’s Host): saved, kept, and back to Arabic', async () => {
    for (const host of ['localhost:5174', '127.0.0.1:5173', 'localhost:5173']) {
      const en = await patchFrom({ host, origin: `http://${host}`, 'sec-fetch-site': 'same-origin' });
      expect(en.statusCode, `${host} ${en.body}`).toBe(200);
      expect(en.json().data.language).toBe('en');
      expect(await language()).toBe('en');
      const ar = await patchFrom({ host, origin: `http://${host}`, 'sec-fetch-site': 'same-origin' }, { language: 'ar' });
      expect(ar.statusCode).toBe(200);
      expect(await language()).toBe('ar');
    }
  });

  it('a foreign origin, a cross-site browser context, or another local port than the Host is refused; nothing changes', async () => {
    const refused: Record<string, string>[] = [
      { origin: 'https://evil.example' },
      { 'sec-fetch-site': 'cross-site' },
      { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
      // The old dev proxy: Host rewritten to the API, Origin from a port that isn't APP_URL.
      { host: '127.0.0.1:4000', origin: 'http://localhost:5174', 'sec-fetch-site': 'same-origin' },
    ];
    for (const headers of refused) {
      const res = await patchFrom(headers);
      expect(res.statusCode, JSON.stringify(headers)).toBe(403);
      expect(res.json().error.code).toBe('FORBIDDEN');
    }
    expect(await language()).toBe('ar');
  });

  it('only "ar" and "en" are accepted', async () => {
    for (const value of ['fr', 'EN', '', 'ar-EG', null, 1]) {
      const res = await ctx.patch('/api/settings', { language: value });
      expect(res.status, JSON.stringify(value)).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    }
    expect(await language()).toBe('ar');
  });

  it('needs a signed-in session', async () => {
    const res = await ctx.request('PATCH', '/api/settings', { language: 'en' });
    expect(res.status).toBe(401);
    expect(await language()).toBe('ar');
  });

  it('the saved language comes back with the session after a reload (/api/auth/session)', async () => {
    expect((await ctx.patch('/api/settings', { language: 'en' })).status).toBe(200);
    const me = await ctx.get('/api/auth/session');
    expect(me.status).toBe(200);
    expect(JSON.stringify(me.body)).toContain('"language":"en"');
  });
});

describe('account currency', () => {
  it('can change while the account has no amount; an amount locks it; the language can always change', async () => {
    expect((await ctx.patch('/api/settings', { currencyCode: 'USD' })).status).toBe(200);
    let s = (await ctx.get('/api/settings')).body.data;
    expect(s).toMatchObject({ currencyCode: 'USD', currencyLock: null });

    const wallet = await ctx.post('/api/wallets', { name: 'Main', type: 'bank', openingBalance: '5000', openingDate: '2025-01-01' });
    expect(wallet.status).toBe(201);
    s = (await ctx.get('/api/settings')).body.data;
    expect(s.currencyLock).toBe('records');
    const refused = await ctx.patch('/api/settings', { currencyCode: 'EUR' });
    expect(refused.status).toBe(422);
    expect((await ctx.get('/api/settings')).body.data.currencyCode).toBe('USD');

    expect((await ctx.patch('/api/settings', { language: 'en' })).status).toBe(200);
    expect((await ctx.get('/api/settings')).body.data.language).toBe('en');
  });

  it('a currency that is not a circulating 2-decimal currency is refused', async () => {
    for (const code of ['KWD', 'XAU', 'ZZZ']) expect((await ctx.patch('/api/settings', { currencyCode: code })).status, code).toBe(422);
    expect((await ctx.get('/api/settings')).body.data.currencyCode).toBe('EGP');
  });
});
