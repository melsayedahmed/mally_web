/**
 * Profile photos (migration 0103): upload, replace and remove one's own photo; it is
 * checked by its bytes (type and size); it is private to its account; the profile
 * carries its version; deleting the account deletes it.
 */
import { ACCOUNT_DELETE_CONFIRMATION, MAX_AVATAR_BYTES } from '@pfm/shared';
import sharp from 'sharp';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEST_PASSWORD, type TestContext, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

/** A real, valid 1×1 PNG (every chunk checksum correct: a broken one is refused), and the same bytes padded to a given size. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==', 'base64');
let JPEG: Buffer;
beforeAll(async () => {
  JPEG = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#2a6' } }).jpeg().toBuffer();
});
/** The stored photo is the upload decoded and re-encoded (lib/image-upload.ts): same format and size, not the same bytes. */
const samePicture = async (payload: Buffer, format: string, width = 1, height = 1) => expect(await sharp(payload).metadata()).toMatchObject({ format, width, height });
const upload = (type: string, bytes: Buffer, cookie = ctx.user.cookie) => ctx.request('PUT', '/api/account/avatar', { type, data: bytes.toString('base64') }, cookie);

describe('profile photo', () => {
  it('uploads, is served privately with its version, replaces, and is removed', async () => {
    expect((await ctx.get('/api/account')).body.data.avatarVersion).toBeNull();
    expect((await ctx.get('/api/account/avatar')).status).toBe(404);

    const put = await upload('image/png', PNG);
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const v1 = put.body.data.avatarVersion as string;
    expect(v1).toMatch(/^\d+$/);
    expect((await ctx.get('/api/account')).body.data.avatarVersion).toBe(v1);

    const img = await ctx.inject({ method: 'GET', url: `/api/account/avatar?v=${v1}` });
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['cache-control']).toContain('no-store');
    expect(img.headers['x-content-type-options']).toBe('nosniff');
    expect(img.headers['content-security-policy']).toContain("default-src 'none'");
    await samePicture(img.rawPayload, 'png');

    const replaced = await upload('image/jpeg', JPEG);
    expect(replaced.status).toBe(200);
    expect(replaced.body.data.avatarVersion).not.toBe(v1);
    expect((await ctx.inject({ method: 'GET', url: '/api/account/avatar' })).headers['content-type']).toBe('image/jpeg');
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM user_avatars')).rows[0]!.n).toBe(1);

    const removed = await ctx.del('/api/account/avatar');
    expect(removed.status).toBe(200);
    expect(removed.body.data.avatarVersion).toBeNull();
    expect((await ctx.get('/api/account/avatar')).status).toBe(404);
  });

  it('is checked by its bytes: wrong type, not an image, too big or not base64 are refused', async () => {
    expect((await upload('image/jpeg', PNG)).status).toBe(400); // declared type ≠ content
    expect((await upload('image/png', Buffer.from('%PDF-1.7 not a photo'))).status).toBe(400);
    expect((await upload('image/svg+xml', Buffer.from('<svg/>'))).status).toBe(400);
    expect((await upload('image/png', Buffer.concat([PNG, Buffer.alloc(MAX_AVATAR_BYTES)]))).status).toBe(400);
    expect((await ctx.put('/api/account/avatar', { type: 'image/png', data: '***' })).status).toBe(400);
    expect((await ctx.get('/api/account')).body.data.avatarVersion).toBeNull();
  });

  it('is private to its account, needs a session, and goes with the account', async () => {
    await upload('image/png', PNG);
    const other = await ctx.registerUser('other.avatar@example.com', testPhone());
    expect((await ctx.request('GET', '/api/account/avatar', undefined, other.cookie)).status).toBe(404);
    expect((await ctx.request('GET', '/api/account', undefined, other.cookie)).body.data.avatarVersion).toBeNull();
    // The other account's upload and removal touch only its own photo.
    await upload('image/jpeg', JPEG, other.cookie);
    await ctx.request('DELETE', '/api/account/avatar', undefined, other.cookie);
    expect((await ctx.inject({ method: 'GET', url: '/api/account/avatar' })).headers['content-type']).toBe('image/png');

    expect((await ctx.app.inject({ method: 'GET', url: '/api/account/avatar' })).statusCode).toBe(401);

    const gone = await ctx.post('/api/account/delete', { password: TEST_PASSWORD, confirmation: ACCOUNT_DELETE_CONFIRMATION });
    expect(gone.status, JSON.stringify(gone.body)).toBeLessThan(300);
    expect((await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM user_avatars')).rows[0]!.n).toBe(0);
  });

  it('other members see it on the leaderboard by a random key that changes with each upload (migration 0112)', async () => {
    const other = await ctx.registerUser('viewer.avatar@example.com', testPhone());
    const month = new Date().toISOString().slice(0, 7);
    for (const [u, xp] of [[ctx.user, 500], [other, 200]] as const) {
      await ctx.rawDb.query('INSERT INTO gamification_profiles (user_id, total_xp) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET total_xp = $2', [u.id, xp]);
      await ctx.rawDb.query("INSERT INTO league_memberships (user_id, period, league, xp) VALUES ($1, $2, 'bronze', $3) ON CONFLICT (user_id, period) DO UPDATE SET xp = $3", [u.id, month, xp]);
    }
    const board = async () => (await ctx.request('GET', `/api/gamification/leaderboard?scope=all&period=${month}`, undefined, other.cookie)).body.data;
    expect((await board()).entries.map((e: { avatarKey: string | null }) => e.avatarKey)).toEqual([null, null]);

    await upload('image/png', PNG);
    const key1 = (await board()).entries[0].avatarKey as string;
    expect(key1).toMatch(/^[0-9a-f]{32}$/);
    const seen = await ctx.app.inject({ method: 'GET', url: `/api/avatars/${key1}`, headers: { cookie: other.cookie } });
    expect(seen.statusCode).toBe(200);
    expect(seen.headers['content-type']).toBe('image/png');
    expect(seen.headers['x-content-type-options']).toBe('nosniff');
    await samePicture(seen.rawPayload, 'png');

    // Signed-in members only; a malformed or unknown key is simply not found.
    expect((await ctx.app.inject({ method: 'GET', url: `/api/avatars/${key1}` })).statusCode).toBe(401);
    expect((await ctx.request('GET', `/api/avatars/${'0'.repeat(32)}`, undefined, other.cookie)).status).toBe(404);
    expect((await ctx.request('GET', `/api/avatars/${ctx.user.id}`, undefined, other.cookie)).status).toBe(404);

    // A new upload gets a new key (the old link stops working); removing the photo removes it everywhere.
    await upload('image/jpeg', JPEG);
    const key2 = (await board()).entries[0].avatarKey as string;
    expect(key2).not.toBe(key1);
    expect((await ctx.request('GET', `/api/avatars/${key1}`, undefined, other.cookie)).status).toBe(404);
    expect((await ctx.request('GET', `/api/avatars/${key2}`, undefined, other.cookie)).status).toBe(200);
    await ctx.del('/api/account/avatar');
    expect((await board()).entries[0].avatarKey).toBeNull();
    expect((await ctx.request('GET', `/api/avatars/${key2}`, undefined, other.cookie)).status).toBe(404);
  });
});
