/**
 * Latest updates (آخر التحديثات): administrators write drafts and publish
 * them; every account sees published updates only, newest first, with the
 * publication time the server recorded (never one sent in a request). Drafts
 * are hidden by row level security, not only by the query. Updates published
 * since the last visit are new until the list is opened again. A retried
 * create returns the first update; one title + version is recorded once.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { type TestContext, type TestUser, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
let open: TestContext | null = null;
afterEach(async () => {
  const c = open;
  open = null;
  await c?.close();
});

/** An administrator (the context's own user) and a regular account. */
async function setup() {
  ctx = await createTestContext();
  open = ctx;
  await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
  const reader = await ctx.registerUser('reader.updates@example.com', testPhone());
  return { admin: ctx.user, reader };
}
const as = async (u: TestUser, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) => ctx.request(method, url, body, u.cookie);
const ok = async <T = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<T> => {
  const res = await p;
  if (res.status !== status) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body?.data as T;
};
const draft = (u: TestUser, body: Record<string, unknown>) => ok<any>(as(u, 'POST', '/api/admin/updates', { category: 'feature', body: 'وصف التحديث', ...body }), 201);
const feed = (u: TestUser) => ok<any>(as(u, 'GET', '/api/updates'));

describe('publishing', () => {
  it('a draft is hidden from accounts; publishing stamps the server time; newest first', async () => {
    const { admin, reader } = await setup();
    const a = await draft(admin, { title: 'الفضة في صفحة الذهب', category: 'feature', version: '2.4.0' });
    expect(a).toMatchObject({ status: 'draft', publishedAt: null, version: '2.4.0' });
    expect((await feed(reader)).updates).toEqual([]);

    const before = Date.now();
    // A publication time in the request is ignored (the schema has no such field; the server stamps it).
    const published = await ok<any>(as(admin, 'POST', `/api/admin/updates/${a.id}/publish`, { publishedAt: '2020-01-01T00:00:00Z' }));
    expect(published.status).toBe('published');
    expect(new Date(published.publishedAt).getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(new Date(published.publishedAt).getTime()).toBeLessThanOrEqual(Date.now() + 1000);

    await new Promise((r) => setTimeout(r, 20));
    const b = await draft(admin, { title: 'إصلاح ترتيب المحافظ', category: 'fix', publish: true });
    const list = (await feed(reader)).updates;
    expect(list.map((u: any) => [u.id, u.category, u.version])).toEqual([
      [b.id, 'fix', null],
      [a.id, 'feature', '2.4.0'],
    ]);
    expect(list[1]).toMatchObject({ title: 'الفضة في صفحة الذهب', body: 'وصف التحديث', editedAt: null });
  });

  it('editing keeps the publication time (shown as edited); back to draft hides it and clears the time; only drafts are deleted', async () => {
    const { admin, reader } = await setup();
    const u = await draft(admin, { title: 'تحسين التقارير', category: 'improvement', publish: true });
    await new Promise((r) => setTimeout(r, 20));
    const edited = await ok<any>(as(admin, 'PATCH', `/api/admin/updates/${u.id}`, { body: 'وصف أوضح' }));
    expect(edited.publishedAt).toBe(u.publishedAt);
    const seen = (await feed(reader)).updates[0];
    expect(seen).toMatchObject({ body: 'وصف أوضح', publishedAt: u.publishedAt });
    expect(seen.editedAt).not.toBeNull();

    expect((await as(admin, 'DELETE', `/api/admin/updates/${u.id}`)).status).toBe(422);
    const back = await ok<any>(as(admin, 'POST', `/api/admin/updates/${u.id}/unpublish`));
    expect(back).toMatchObject({ status: 'draft', publishedAt: null });
    expect((await feed(reader)).updates).toEqual([]);
    expect((await as(admin, 'DELETE', `/api/admin/updates/${u.id}`)).status).toBe(204);
    expect(await ok<any[]>(as(admin, 'GET', '/api/admin/updates'))).toEqual([]);
  });
});

describe('access', () => {
  it('only administrators manage updates; drafts never reach an account, even through its own database connection', async () => {
    const { admin, reader } = await setup();
    const d = await draft(admin, { title: 'مسودة سرية' });
    expect((await as(reader, 'GET', '/api/admin/updates')).status).toBe(403);
    expect((await as(reader, 'POST', '/api/admin/updates', { title: 'x', body: 'y', category: 'fix' })).status).toBe(403);
    expect((await as(reader, 'POST', `/api/admin/updates/${d.id}/publish`)).status).toBe(403);
    expect((await as(reader, 'PATCH', `/api/admin/updates/${d.id}`, { title: 'z' })).status).toBe(403);
    expect((await as(reader, 'DELETE', `/api/admin/updates/${d.id}`)).status).toBe(403);
    // The app role (what every account's requests use) sees published rows only, whatever the query.
    expect((await ctx.db.query('SELECT id FROM app_updates')).rows).toEqual([]);
    await ok(as(admin, 'POST', `/api/admin/updates/${d.id}/publish`));
    expect((await ctx.db.query('SELECT id FROM app_updates')).rows).toEqual([{ id: d.id }]);
    // Signed out: nothing.
    expect((await ctx.request('GET', '/api/updates')).status).toBe(401);
  });

  it('every change is in the security log', async () => {
    const { admin } = await setup();
    const u = await draft(admin, { title: 'سجل' });
    await ok(as(admin, 'POST', `/api/admin/updates/${u.id}/publish`));
    const { rows } = await ctx.rawDb.query<{ detail: { action: string } }>(`SELECT detail FROM security_events WHERE kind = 'admin_update' ORDER BY id`);
    expect(rows.map((r) => r.detail.action)).toEqual(['created_draft', 'published']);
  });
});

describe('no duplicates, valid input', () => {
  it('a retried create returns the first update; the same title and version twice is refused', async () => {
    const { admin } = await setup();
    const requestId = randomUUID();
    const first = await draft(admin, { title: 'ميزة', version: '1.0', requestId });
    const again = await draft(admin, { title: 'ميزة', version: '1.0', requestId });
    expect(again.id).toBe(first.id);
    const dup = await as(admin, 'POST', '/api/admin/updates', { title: '  ميزة ', body: 'آخر', category: 'feature', version: '1.0' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.message).toContain('بنفس العنوان');
    // Another version of the same title is a different update.
    await draft(admin, { title: 'ميزة', version: '1.1' });
    expect(await ok<any[]>(as(admin, 'GET', '/api/admin/updates'))).toHaveLength(2);
  });

  it('title, description, category and version are validated', async () => {
    const { admin } = await setup();
    const bad = (body: Record<string, unknown>) => as(admin, 'POST', '/api/admin/updates', { title: 'عنوان', body: 'وصف', category: 'fix', ...body });
    for (const body of [{ title: '' }, { title: 'x'.repeat(121) }, { body: '   ' }, { body: 'x'.repeat(1001) }, { category: 'news' }, { version: 'v 1' }, { version: '-1' }]) {
      expect((await bad(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await bad({ version: '' })).status).toBe(201);
  });
});

describe('languages', () => {
  it('an update holds an English and an Arabic text; a language comes as a whole pair; old updates keep their text', async () => {
    const { admin, reader } = await setup();
    const u = await draft(admin, { title: 'المحافظ', body: 'اسحب البطاقات', titleAr: 'المحافظ', bodyAr: 'اسحب البطاقات', titleEn: 'Wallets', bodyEn: 'Drag the cards', publish: true });
    expect(u).toMatchObject({ titleAr: 'المحافظ', bodyAr: 'اسحب البطاقات', titleEn: 'Wallets', bodyEn: 'Drag the cards' });
    expect((await feed(reader)).updates[0]).toMatchObject({ titleEn: 'Wallets', titleAr: 'المحافظ' });

    // Half a pair is refused; an empty one is none.
    expect((await as(admin, 'POST', '/api/admin/updates', { title: 'x', body: 'y', category: 'fix', titleEn: 'Only a title' })).status).toBe(400);
    expect((await as(admin, 'PATCH', `/api/admin/updates/${u.id}`, { bodyEn: 'Only a body' })).status).toBe(400);
    const cleared = await ok<any>(as(admin, 'PATCH', `/api/admin/updates/${u.id}`, { titleEn: '', bodyEn: '' }));
    expect(cleared).toMatchObject({ titleEn: null, bodyEn: null, titleAr: 'المحافظ' });

    // An update written before translations: no translations, its text unchanged.
    await ctx.rawDb.query(`INSERT INTO app_updates (title, body, category, status, published_at) VALUES ('قديم', 'نص قديم', 'fix', 'published', now())`);
    expect((await feed(reader)).updates[0]).toMatchObject({ title: 'قديم', body: 'نص قديم', titleEn: null, titleAr: null });
  });
});

describe('new since the last visit', () => {
  it('new until the list is opened; updates published before the account existed are not new', async () => {
    const { admin, reader } = await setup();
    // Published before the reader's account was created: not new to it.
    await ctx.rawDb.query(`UPDATE settings SET created_at = now() + interval '1 second' WHERE user_id = $1`, [reader.id]);
    await draft(admin, { title: 'قديم', publish: true });
    expect(await ok<any>(as(reader, 'GET', '/api/updates/unread'))).toEqual({ count: 0 });
    await ctx.rawDb.query(`UPDATE settings SET created_at = now() - interval '1 day' WHERE user_id = $1`, [reader.id]);

    const list = await feed(reader);
    expect([list.unreadCount, list.updates[0].unread]).toEqual([1, true]);
    expect(await ok<any>(as(reader, 'GET', '/api/updates/unread'))).toEqual({ count: 1 });
    expect((await as(reader, 'POST', '/api/updates/seen', {})).status).toBe(204);
    expect(await ok<any>(as(reader, 'GET', '/api/updates/unread'))).toEqual({ count: 0 });
    expect((await feed(reader)).updates[0].unread).toBe(false);

    await new Promise((r) => setTimeout(r, 20));
    await draft(admin, { title: 'جديد', publish: true });
    expect(await ok<any>(as(reader, 'GET', '/api/updates/unread'))).toEqual({ count: 1 });
    // Seen is per account: the administrator's own count is separate.
    expect((await ok<any>(as(admin, 'GET', '/api/updates/unread'))).count).toBeGreaterThanOrEqual(1);
  });
});
