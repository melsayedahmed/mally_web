/**
 * Web push readiness: VAPID configuration and signing, the push-service
 * allowlist (no requests to arbitrary hosts), per-account subscriptions and
 * their isolation, payload-less delivery from the daily job, pruning of dead
 * subscriptions, and honest "off" behaviour without keys.
 */
import { generateKeyPairSync, verify } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type VapidConfig, isAllowedPushEndpoint, vapidConfigFrom, vapidJwt } from '../src/lib/web-push';
import { TEST_CRON_SECRET, TEST_PASSWORD, type TestContext, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
afterEach(async () => {
  vi.unstubAllGlobals();
  await ctx?.close();
  ctx = undefined as unknown as TestContext;
});

function vapidKeys(): VapidConfig {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pub = publicKey.export({ format: 'jwk' });
  const priv = privateKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(pub.x!, 'base64url'), Buffer.from(pub.y!, 'base64url')]);
  return { publicKey: raw.toString('base64url'), privateKey: priv.d!, subject: 'mailto:ops@example.com' };
}

const KEYS = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) };
const sub = (n: number | string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/device-${n}`, keys: KEYS });
const runDaily = () => ctx.app.inject({ method: 'GET', url: '/api/internal/daily-jobs', headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } });

describe('configuration and signing', () => {
  it('push is off without keys; partial or invalid keys are reported', () => {
    expect(vapidConfigFrom({}, [])).toBeNull();
    const problems: string[] = [];
    expect(vapidConfigFrom({ VAPID_PUBLIC_KEY: 'x' }, problems)).toBeNull();
    expect(vapidConfigFrom({ VAPID_PUBLIC_KEY: 'abc', VAPID_PRIVATE_KEY: 'def' }, problems)).toBeNull();
    expect(problems).toHaveLength(2);
    const k = vapidKeys();
    expect(vapidConfigFrom({ VAPID_PUBLIC_KEY: k.publicKey, VAPID_PRIVATE_KEY: k.privateKey, VAPID_SUBJECT: 'mailto:ops@example.com' }, [])).toEqual(k);
  });

  it('the VAPID JWT is a valid ES256 signature for the push service origin', () => {
    const k = vapidKeys();
    const now = Date.UTC(2026, 9, 6, 12);
    const jwt = vapidJwt(k, 'https://fcm.googleapis.com', now);
    const [h, p, s] = jwt.split('.');
    expect(JSON.parse(Buffer.from(h!, 'base64url').toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(JSON.parse(Buffer.from(p!, 'base64url').toString())).toEqual({ aud: 'https://fcm.googleapis.com', exp: now / 1000 + 12 * 3600, sub: 'mailto:ops@example.com' });
    const pub = Buffer.from(k.publicKey, 'base64url');
    const jwk = { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') };
    const ok = verify('sha256', Buffer.from(`${h}.${p}`), { key: jwk, format: 'jwk', dsaEncoding: 'ieee-p1363' }, Buffer.from(s!, 'base64url'));
    expect(ok).toBe(true);
  });

  it('only the browsers’ push services are allowed as endpoints', () => {
    for (const ok of [
      'https://fcm.googleapis.com/fcm/send/abc',
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://wns2-par02p.notify.windows.com/w/?token=abc',
      'https://web.push.apple.com/abc',
    ]) {
      expect(isAllowedPushEndpoint(ok), ok).toBe(true);
    }
    for (const bad of [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://evil.example/fcm.googleapis.com',
      'https://fcm.googleapis.com.evil.example/x',
      'https://169.254.169.254/latest/meta-data',
      'https://localhost/x',
      'https://user:pw@fcm.googleapis.com/x',
      'https://fcm.googleapis.com:8443/x',
      'https://notify.windows.com/x',
      'not a url',
    ]) {
      expect(isAllowedPushEndpoint(bad), bad).toBe(false);
    }
  });
});

describe('subscriptions', () => {
  it('without keys: reported as off, subscribing is refused', async () => {
    ctx = await createTestContext();
    expect((await ctx.get('/api/push/config')).body.data).toEqual({ enabled: false, publicKey: null, devices: 0 });
    expect((await ctx.get('/api/config')).body.data.features.push).toBe(false);
    expect((await ctx.post('/api/push/subscriptions', sub(1))).status).toBe(503);
  });

  it('subscribe, re-subscribe the same device, unsubscribe; invalid input and foreign hosts refused', async () => {
    const k = vapidKeys();
    ctx = await createTestContext({ vapid: k });
    expect((await ctx.get('/api/push/config')).body.data).toEqual({ enabled: true, publicKey: k.publicKey, devices: 0 });
    expect((await ctx.post('/api/push/subscriptions', sub(1))).body.data.devices).toBe(1);
    expect((await ctx.post('/api/push/subscriptions', sub(1))).body.data.devices).toBe(1);
    expect((await ctx.post('/api/push/subscriptions', sub(2))).body.data.devices).toBe(2);
    for (const bad of [
      { ...sub(3), endpoint: 'https://evil.example/push' },
      { ...sub(3), endpoint: 'http://fcm.googleapis.com/x' },
      { ...sub(3), keys: { p256dh: 'short', auth: KEYS.auth } },
      { ...sub(3), keys: { p256dh: KEYS.p256dh, auth: 'has spaces in it!!' } },
      { endpoint: sub(3).endpoint },
    ]) {
      expect((await ctx.post('/api/push/subscriptions', bad)).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    }
    const off = await ctx.inject({ method: 'DELETE', url: '/api/push/subscriptions', payload: { endpoint: sub(1).endpoint } });
    expect(off.json().data.devices).toBe(1);
  });

  it('another account can’t see or remove a subscription', async () => {
    ctx = await createTestContext({ vapid: vapidKeys() });
    await ctx.post('/api/push/subscriptions', sub('a'));
    const b = await ctx.registerUser('b@example.com', testPhone());
    expect((await ctx.request('GET', '/api/push/config', undefined, b.cookie)).body.data.devices).toBe(0);
    await ctx.app.inject({ method: 'DELETE', url: '/api/push/subscriptions', payload: { endpoint: sub('a').endpoint }, headers: { cookie: b.cookie } });
    expect((await ctx.get('/api/push/config')).body.data.devices).toBe(1);
    // The same browser used by B registers separately (rows are per account).
    await ctx.request('POST', '/api/push/subscriptions', sub('a'), b.cookie);
    const { rows } = await ctx.rawDb.query<{ user_id: number }>('SELECT user_id FROM push_subscriptions ORDER BY user_id');
    expect(rows.map((r) => r.user_id)).toEqual([ctx.user.id, b.id]);
  });

  it('the account’s subscriptions go with the account', async () => {
    ctx = await createTestContext({ vapid: vapidKeys() });
    await ctx.post('/api/push/subscriptions', sub(1));
    expect((await ctx.post('/api/account/delete', { password: TEST_PASSWORD, confirmation: 'حذف حسابي' })).status).toBe(200);
    expect((await ctx.rawDb.query('SELECT 1 FROM push_subscriptions')).rows).toHaveLength(0);
  });
});

describe('delivery', () => {
  it('the daily job wakes only devices with new unread notifications, without any payload', async () => {
    const k = vapidKeys();
    ctx = await createTestContext({ vapid: k });
    const b = await ctx.registerUser('b@example.com', testPhone());
    await ctx.post('/api/push/subscriptions', sub('a'));
    await ctx.request('POST', '/api/push/subscriptions', sub('b'), b.cookie);
    // Nothing unread for either account yet (welcome notices read).
    await ctx.post('/api/notifications/read-all', {});
    await ctx.request('POST', '/api/notifications/read-all', {}, b.cookie);
    await ctx.rawDb.query(`INSERT INTO notifications (user_id, category, type, title, message) VALUES ($1, 'financial', 'test_notice', 'عنوان', 'رسالة خاصة بالمبلغ 777')`, [ctx.user.id]);

    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => (calls.push({ url, init }), new Response(null, { status: 201 }))));
    const run = await runDaily();
    expect(run.json().data.push).toMatchObject({ sent: 1, removed: 0, failed: 0, enabled: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(sub('a').endpoint);
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.Authorization).toMatch(new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${k.publicKey}$`));
    expect(headers.TTL).toBe('86400');
    expect(calls[0]!.init.body).toBeUndefined();
    expect(JSON.stringify(calls[0])).not.toContain('777');

    // Already pushed: nothing new → no second wake-up.
    expect((await runDaily()).json().data.push.sent).toBe(0);
  });

  it('turning a device on enables the account-wide switch; switching it off stops all pushes', async () => {
    ctx = await createTestContext({ vapid: vapidKeys() });
    expect((await ctx.get('/api/notifications/preferences')).body.data).toMatchObject({ pushEnabled: false, channels: { push: true } });
    await ctx.post('/api/push/subscriptions', sub('a'));
    const prefs = (await ctx.get('/api/notifications/preferences')).body.data;
    expect(prefs.pushEnabled).toBe(true);
    const { channels: _c, ...rest } = prefs;
    expect((await ctx.put('/api/notifications/preferences', { ...rest, pushEnabled: false })).status).toBe(200);

    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (calls.push(url), new Response(null, { status: 201 }))));
    await ctx.rawDb.query(`INSERT INTO notifications (user_id, category, type, title, message) VALUES ($1, 'financial', 'test_notice', 'عنوان', 'رسالة')`, [ctx.user.id]);
    expect((await runDaily()).json().data.push.sent).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('gone subscriptions are removed; repeated failures drop a subscription', async () => {
    ctx = await createTestContext({ vapid: vapidKeys() });
    await ctx.post('/api/push/subscriptions', sub('gone'));
    await ctx.post('/api/push/subscriptions', sub('flaky'));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(null, { status: String(url).endsWith('gone') ? 410 : 500 })));
    const first = await ctx.post('/api/push/test', {});
    expect(first.body.data).toEqual({ sent: 0, removed: 1, failed: 1 });
    for (let i = 0; i < 4; i++) await ctx.post('/api/push/test', {}).catch(() => undefined);
    expect((await ctx.rawDb.query('SELECT 1 FROM push_subscriptions')).rows).toHaveLength(0);
  });

  it('a test push reaches only the caller’s own devices', async () => {
    ctx = await createTestContext({ vapid: vapidKeys() });
    const b = await ctx.registerUser('b@example.com', testPhone());
    await ctx.request('POST', '/api/push/subscriptions', sub('b'), b.cookie);
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (urls.push(url), new Response(null, { status: 201 }))));
    expect((await ctx.post('/api/push/test', {})).status).toBe(422);
    await ctx.post('/api/push/subscriptions', sub('a'));
    expect((await ctx.post('/api/push/test', {})).body.data.sent).toBe(1);
    expect(urls).toEqual([sub('a').endpoint]);
  });
});
