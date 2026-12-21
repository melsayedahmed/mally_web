/**
 * Android app notifications (Firebase Cloud Messaging): configuration, the
 * signed service-account assertion, per-account phone registration (a token
 * moves with the account signed in), data-only wakes with no text, waking
 * right after a change and from the daily job only when something new is
 * unread, pruning of dead tokens, and honest "off" behaviour.
 */
import { generateKeyPairSync, verify } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FcmConfig, fcmAssertion, fcmConfigFrom, resetFcmTokenCache } from '../src/lib/fcm';
import { TEST_CRON_SECRET, type TestContext, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
beforeEach(() => resetFcmTokenCache());
afterEach(async () => {
  vi.unstubAllGlobals();
  await ctx?.close();
  ctx = undefined as unknown as TestContext;
});

function serviceAccount(): FcmConfig & { publicKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    projectId: 'mally-test',
    clientEmail: 'push@mally-test.iam.gserviceaccount.com',
    privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    publicKey: publicKey.export({ format: 'pem', type: 'spki' }).toString(),
  };
}
const fcmOf = ({ projectId, clientEmail, privateKey }: FcmConfig): FcmConfig => ({ projectId, clientEmail, privateKey });

const TOKEN = (n: string) => `fcm-token-${n}:${'A'.repeat(40)}`;
const runDaily = () => ctx.app.inject({ method: 'GET', url: '/api/internal/daily-jobs', headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } });

/** Google's two endpoints, recorded: the token exchange and the message sends (status per token). */
function fakeGoogle(status: (token: string) => number = () => 200) {
  const sends: { url: string; body: { message: { token: string; data: Record<string, string>; notification?: unknown; android: Record<string, unknown> } } }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'ya29.test', expires_in: 3600 });
      const body = JSON.parse(String(init.body));
      sends.push({ url, body });
      const s = status(body.message.token);
      return s === 400
        ? Response.json({ error: { status: 'INVALID_ARGUMENT', details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }] } }, { status: 400 })
        : new Response(s === 200 ? '{}' : null, { status: s });
    }),
  );
  return sends;
}

describe('configuration', () => {
  it('off without a service account; a broken one is reported', () => {
    expect(fcmConfigFrom({}, [])).toBeNull();
    const problems: string[] = [];
    expect(fcmConfigFrom({ FCM_SERVICE_ACCOUNT_BASE64: Buffer.from('{"project_id":"x"}').toString('base64') }, problems)).toBeNull();
    expect(fcmConfigFrom({ FCM_SERVICE_ACCOUNT_FILE: 'C:/nowhere/key.json' }, problems)).toBeNull();
    expect(problems).toHaveLength(2);
    const sa = serviceAccount();
    const json = JSON.stringify({ type: 'service_account', project_id: sa.projectId, client_email: sa.clientEmail, private_key: sa.privateKey });
    expect(fcmConfigFrom({ FCM_SERVICE_ACCOUNT_BASE64: Buffer.from(json).toString('base64') }, [])).toEqual(fcmOf(sa));
  });

  it('the assertion is an RS256 JWT for the messaging scope, signed by the service account', () => {
    const sa = serviceAccount();
    const now = Date.UTC(2026, 11, 6, 12);
    const [h, p, s] = fcmAssertion(sa, now).split('.');
    expect(JSON.parse(Buffer.from(h!, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(JSON.parse(Buffer.from(p!, 'base64url').toString())).toEqual({
      iss: sa.clientEmail,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now / 1000,
      exp: now / 1000 + 3600,
    });
    expect(verify('sha256', Buffer.from(`${h}.${p}`), sa.publicKey, Buffer.from(s!, 'base64url'))).toBe(true);
  });

  it('without a service account the phone is told notifications are off', async () => {
    ctx = await createTestContext();
    expect((await ctx.get('/api/push/mobile')).body.data).toEqual({ enabled: false, devices: 0 });
    const res = await ctx.post('/api/push/mobile', { token: TOKEN('a') });
    expect(res.status).toBe(503);
  });
});

describe('phones', () => {
  it('registers per account, moves a token to the account signed in, and removes it', async () => {
    ctx = await createTestContext({ fcm: fcmOf(serviceAccount()) });
    expect((await ctx.post('/api/push/mobile', { token: TOKEN('a') })).body.data).toEqual({ enabled: true, devices: 1 });
    // Registering again is not a second phone.
    expect((await ctx.post('/api/push/mobile', { token: TOKEN('a') })).body.data.devices).toBe(1);
    expect((await ctx.post('/api/push/mobile', { token: 'bad token!' })).status).toBe(400);
    // Registering turns the account's device switch on, as on the web.
    const prefs = await ctx.rawDb.query<{ push_enabled: boolean }>('SELECT push_enabled FROM notification_preferences WHERE user_id = $1', [ctx.user.id]);
    expect(prefs.rows[0]!.push_enabled).toBe(true);

    // Same phone, another account signs in: the token leaves the first account.
    const b = await ctx.registerUser('b@example.com', testPhone());
    expect((await ctx.request('GET', '/api/push/mobile', undefined, b.cookie)).body.data.devices).toBe(0);
    expect((await ctx.request('POST', '/api/push/mobile', { token: TOKEN('a') }, b.cookie)).body.data.devices).toBe(1);
    expect((await ctx.get('/api/push/mobile')).body.data.devices).toBe(0);
    // B cannot remove another account's phone; removing its own works.
    await ctx.post('/api/push/mobile', { token: TOKEN('mine') });
    await ctx.app.inject({ method: 'DELETE', url: '/api/push/mobile', payload: { token: TOKEN('mine') }, headers: { cookie: b.cookie } });
    expect((await ctx.get('/api/push/mobile')).body.data.devices).toBe(1);
    await ctx.app.inject({ method: 'DELETE', url: '/api/push/mobile', payload: { token: TOKEN('a') }, headers: { cookie: b.cookie } });
    expect((await ctx.request('GET', '/api/push/mobile', undefined, b.cookie)).body.data.devices).toBe(0);
  });
});

describe('waking', () => {
  it('a wake carries no text: data only, high priority, to the project of the service account', async () => {
    ctx = await createTestContext({ fcm: fcmOf(serviceAccount()) });
    await ctx.post('/api/push/mobile', { token: TOKEN('a') });
    await ctx.post('/api/notifications/read-all', {});
    await ctx.rawDb.query(`INSERT INTO notifications (user_id, category, type, title, message) VALUES ($1, 'financial', 'test_notice', 'عنوان', 'رسالة خاصة بالمبلغ 777')`, [ctx.user.id]);
    const sends = fakeGoogle();
    const run = await runDaily();
    expect(run.json().data.appPush).toEqual({ sent: 1, removed: 0, failed: 0, enabled: true });
    expect(sends).toHaveLength(1);
    expect(sends[0]!.url).toBe('https://fcm.googleapis.com/v1/projects/mally-test/messages:send');
    expect(sends[0]!.body.message).toEqual({ token: TOKEN('a'), data: { kind: 'notifications' }, android: { priority: 'HIGH', ttl: '86400s', collapse_key: 'notifications' } });
    expect(JSON.stringify(sends[0]!.body)).not.toMatch(/777|عنوان|رسالة/);
    // Nothing new since: no second wake.
    await runDaily();
    expect(sends).toHaveLength(1);
  });

  it('a change that leaves a new unread notification wakes the phone right away; reads do not', async () => {
    ctx = await createTestContext({ fcm: fcmOf(serviceAccount()) });
    await ctx.post('/api/push/mobile', { token: TOKEN('a') });
    await ctx.post('/api/notifications/read-all', {});
    const sends = fakeGoogle();
    await ctx.request('GET', '/api/notifications');
    await ctx.post('/api/notifications/read-all', {});
    expect(sends).toHaveLength(0);
    await ctx.rawDb.query(`INSERT INTO notifications (user_id, category, type, title, message) VALUES ($1, 'financial', 'test_notice', 'عنوان', 'رسالة')`, [ctx.user.id]);
    await ctx.post('/api/push/mobile', { token: TOKEN('a') });
    // The wake runs after the response is sent (onResponse): wait for it.
    await vi.waitFor(() => expect(sends).toHaveLength(1));
    // Turned off for the account: no wake.
    await ctx.rawDb.query('UPDATE notification_preferences SET push_enabled = false WHERE user_id = $1', [ctx.user.id]);
    await ctx.rawDb.query(`INSERT INTO notifications (user_id, category, type, title, message) VALUES ($1, 'financial', 'test_notice', 'ثاني', 'رسالة')`, [ctx.user.id]);
    // (Any write; registering again would turn the switch back on.)
    await ctx.inject({ method: 'DELETE', url: '/api/push/mobile', payload: { token: TOKEN('other') } });
    await new Promise((resolve) => setTimeout(resolve, 500)); // time for a wake that must not come
    expect(sends).toHaveLength(1);
  });

  it('tokens Firebase no longer knows are deleted; others after repeated failures', async () => {
    ctx = await createTestContext({ fcm: fcmOf(serviceAccount()) });
    await ctx.post('/api/push/mobile', { token: TOKEN('gone') });
    await ctx.post('/api/push/mobile', { token: TOKEN('missing') });
    await ctx.post('/api/push/mobile', { token: TOKEN('flaky') });
    fakeGoogle((t) => (t === TOKEN('gone') ? 400 : t === TOKEN('missing') ? 404 : 503));
    expect((await ctx.post('/api/push/mobile/test', {})).body.data).toEqual({ sent: 0, removed: 2, failed: 1 });
    for (let i = 0; i < 4; i++) await ctx.post('/api/push/mobile/test', {});
    const left = await ctx.rawDb.query('SELECT 1 FROM mobile_push_devices');
    expect(left.rows).toHaveLength(0);
  });

  it('the test send is marked as a test and needs a registered phone', async () => {
    ctx = await createTestContext({ fcm: fcmOf(serviceAccount()) });
    expect((await ctx.post('/api/push/mobile/test', {})).status).toBe(422);
    await ctx.post('/api/push/mobile', { token: TOKEN('a') });
    const sends = fakeGoogle();
    expect((await ctx.post('/api/push/mobile/test', {})).body.data).toEqual({ sent: 1, removed: 0, failed: 0 });
    expect(sends[0]!.body.message.data).toEqual({ kind: 'test' });
  });
});
