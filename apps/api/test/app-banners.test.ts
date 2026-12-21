/**
 * App banners and «ملخص السنة»: only an administrator manages banners; every signed-in account reads the one to
 * show today (the highest priority, active, within its days), with a year review's progress; the year's story is
 * the account's own figures only. Each change is in security_events.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
afterEach(async () => ctx?.close());

async function asAdmin() {
  ctx = await createTestContext();
  await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
}

const BANNER = {
  title: 'عرض جديد',
  body: 'وصف قصير',
  ctaLabel: 'شوف',
  backgroundColor: '#112233',
  textColor: '#FFFFFF',
  accentColor: '#abcdef',
  startsOn: '2020-01-01',
  endsOn: '2099-12-31',
};

describe('app banners', () => {
  it('administrators only: other accounts get 403, no session 401; nothing written', async () => {
    await asAdmin();
    const user = await ctx.registerUser('plain.banner@example.com', testPhone());
    const before = (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM app_banners')).rows[0]!.n;
    const calls: [string, string, unknown?][] = [
      ['GET', '/api/admin/app-banners'],
      ['POST', '/api/admin/app-banners', BANNER],
      ['PATCH', '/api/admin/app-banners/1', { active: false }],
      ['DELETE', '/api/admin/app-banners/1'],
    ];
    for (const [method, url, body] of calls) {
      expect((await ctx.request(method as 'GET', url, body, user.cookie)).status, `${method} ${url}`).toBe(403);
      expect((await ctx.request(method as 'GET', url, body, '')).status, `${method} ${url}`).toBe(401);
    }
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM app_banners')).rows[0]!.n).toBe(before);
    expect((await ctx.request('GET', '/api/app-banner', undefined, '')).status).toBe(401);
    expect((await ctx.request('GET', '/api/year-review/2026', undefined, '')).status).toBe(401);
  });

  it('the migration seeds «ملخص عام 2026» until 31 January 2027, opening at 30 records', async () => {
    ctx = await createTestContext();
    const { rows } = await ctx.rawDb.query(`SELECT title, action, year, min_transactions, to_char(ends_on, 'YYYY-MM-DD') AS ends_on, locked_body FROM app_banners`);
    expect(rows).toEqual([{ title: 'ملخص عام 2026 في مالي', action: 'year_review', year: 2026, min_transactions: 30, ends_on: '2027-01-31', locked_body: 'فاضل {0} معاملة ونجهزهولك.' }]);
  });

  it('created, edited, turned off and removed; the phone shows the highest priority active one within its days', async () => {
    await asAdmin();
    await ctx.rawDb.query('DELETE FROM app_banners');
    const created = await ctx.post('/api/admin/app-banners', BANNER);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.data).toMatchObject({ title: 'عرض جديد', textColor: '#ffffff', action: 'none', priority: 100, active: true, sideLabel: null });

    // Field rules: end before start, a route without a path, a link that isn't https, a year review without a year.
    const bad = async (patch: object) => (await ctx.post('/api/admin/app-banners', { ...BANNER, ...patch })).body.error?.fields ?? {};
    expect(Object.keys(await bad({ endsOn: '2019-01-01' }))).toEqual(['endsOn']);
    expect(Object.keys(await bad({ action: 'route', actionTarget: 'budget' }))).toEqual(['actionTarget']);
    expect(Object.keys(await bad({ action: 'url', actionTarget: 'http://x.com' }))).toEqual(['actionTarget']);
    expect(Object.keys(await bad({ action: 'year_review' }))).toEqual(['year']);
    expect(Object.keys(await bad({ backgroundColor: 'red' }))).toEqual(['backgroundColor']);
    // An edit is checked on the banner as it will be.
    expect((await ctx.patch(`/api/admin/app-banners/${created.body.data.id}`, { endsOn: '2019-12-31' })).status).toBe(400);

    const other = await ctx.registerUser('reader.banner@example.com', testPhone());
    const shown = async () => (await ctx.request('GET', '/api/app-banner', undefined, other.cookie)).body.data;
    expect((await shown()).banner.id).toBe(created.body.data.id);
    expect((await shown()).yearReview).toBeNull();

    const higher = (await ctx.post('/api/admin/app-banners', { ...BANNER, title: 'أهم', priority: 500, action: 'route', actionTarget: '/budget' })).body.data;
    const past = (await ctx.post('/api/admin/app-banners', { ...BANNER, title: 'انتهى', priority: 900, startsOn: '2020-01-01', endsOn: '2020-01-31' })).body.data;
    expect(past.id).toBeGreaterThan(0);
    const first = await shown();
    expect(first.banner.title).toBe('أهم');

    // Turning it off hides it; an edit changes the version (a closed banner shows again).
    expect((await ctx.patch(`/api/admin/app-banners/${higher.id}`, { active: false })).body.data.active).toBe(false);
    expect((await shown()).banner.title).toBe('عرض جديد');
    const v1 = (await shown()).version;
    await new Promise((r) => setTimeout(r, 5));
    expect((await ctx.patch(`/api/admin/app-banners/${created.body.data.id}`, { body: 'كلام جديد' })).status).toBe(200);
    expect((await shown()).version).not.toBe(v1);

    expect((await ctx.get('/api/admin/app-banners')).body.data).toHaveLength(3);
    expect((await ctx.del(`/api/admin/app-banners/${created.body.data.id}`)).status).toBe(204);
    expect((await ctx.del(`/api/admin/app-banners/${created.body.data.id}`)).status).toBe(404);
    expect(await shown()).toBeNull();

    const log = (await ctx.rawDb.query(`SELECT detail->>'action' AS action FROM security_events WHERE kind = 'admin_app_banner_change' ORDER BY id`)).rows.map((r) => r.action);
    expect(log).toEqual(['create', 'create', 'create', 'update', 'update', 'delete']);
  });
});

describe('ملخص السنة', () => {
  it('the banner counts the year’s records; the story is the account’s own figures', async () => {
    await asAdmin();
    await ctx.rawDb.query('DELETE FROM app_banners');
    await ctx.post('/api/admin/app-banners', { ...BANNER, title: 'ملخص 2025', action: 'year_review', year: 2025, minTransactions: 4, lockedBody: 'فاضل {0}' });

    const wallet = await createWallet(ctx, 'محفظة السنة', '1000.00', '2025-01-01');
    const cats = (await ctx.db.query<{ id: number; name: string }>('SELECT id, name FROM expense_categories ORDER BY id LIMIT 2')).rows;
    const source = (await ctx.db.query<{ id: number }>('SELECT id FROM income_sources ORDER BY id LIMIT 1')).rows[0]!.id;
    const expense = (date: string, amount: string, categoryId: number, description?: string) => ctx.post('/api/expenses', { date, amount, walletId: wallet, categoryId, description });

    expect((await expense('2025-03-10', '300.00', cats[0]!.id, 'عشا')).status).toBe(201);
    const banner = async () => (await ctx.get('/api/app-banner')).body.data.yearReview;
    expect(await banner()).toEqual({ year: 2025, transactions: 1, required: 4, ready: false });

    await expense('2025-03-10', '50.00', cats[1]!.id);
    await expense('2025-07-02', '100.00', cats[1]!.id);
    expect((await ctx.post('/api/income', { date: '2025-03-01', amount: '1000', walletId: wallet, incomeSourceId: source })).status).toBe(201);
    // Another year and another account never count.
    await expense('2026-01-05', '999.00', cats[0]!.id);
    const other = await ctx.registerUser('other.year@example.com', testPhone());
    expect((await ctx.request('GET', '/api/year-review/2025', undefined, other.cookie)).body.data).toMatchObject({ transactions: 0, expenses: '0.00', topCategories: [] });

    expect(await banner()).toEqual({ year: 2025, transactions: 4, required: 4, ready: true });
    const res = await ctx.get('/api/year-review/2025');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const y = res.body.data;
    expect(y).toMatchObject({
      year: 2025,
      transactions: 4,
      required: 4,
      ready: true,
      income: '1000.00',
      expenses: '450.00',
      saved: '550.00',
      savingsRate: 55,
      recordDays: 3,
      topMonth: { month: 3, expenses: '350.00' },
      calmMonth: { month: 7, expenses: '100.00' },
      topDay: { date: '2025-03-10', amount: '350.00', count: 2, category: cats[0]!.name },
      biggestExpense: { date: '2025-03-10', amount: '300.00', description: 'عشا', category: cats[0]!.name },
      persona: { key: 'saver' },
      investing: null,
    });
    expect(y.topCategories.map((c: { name: string; amount: string; share: number }) => [c.name, c.amount, c.share])).toEqual([
      [cats[0]!.name, '300.00', 66.7],
      [cats[1]!.name, '150.00', 33.3],
    ]);
    expect(y.months).toHaveLength(12);
    expect(y.months[2]).toEqual({ month: 3, income: '1000.00', expenses: '350.00' });
    expect(y.bestStreak).toBeGreaterThanOrEqual(1);
    expect(typeof y.uncle).toBe('string');
    expect((await ctx.get('/api/year-review/1999')).status).toBe(400);
  });
});
