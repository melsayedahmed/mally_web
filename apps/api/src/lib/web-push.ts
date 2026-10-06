/**
 * Web Push (RFC 8030) with VAPID (RFC 8292), payload-less.
 *
 * A push only wakes the device; its service worker then fetches the
 * notification text from the API with the user's own session. So no
 * financial text passes through Google / Mozilla / Apple / Microsoft push
 * services, and no message encryption is needed.
 *
 * Keys: VAPID_PUBLIC_KEY (65-byte uncompressed P-256 point, base64url) and
 * VAPID_PRIVATE_KEY (32-byte scalar, base64url), VAPID_SUBJECT (mailto: or
 * https:). Generate a key pair once (e.g. `npx web-push generate-vapid-keys`,
 * any standard VAPID generator works). Without keys, push is simply off.
 *
 * Endpoints come from browsers but are user input: only the known push
 * services are contacted (no requests to arbitrary hosts from the server).
 */
import { type KeyObject, createPrivateKey, sign } from 'node:crypto';

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

const EXACT_HOSTS = new Set(['fcm.googleapis.com', 'android.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com']);
const HOST_SUFFIXES = ['.notify.windows.com', '.push.apple.com'];

/** Only https endpoints of the browsers' push services. */
export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return false;
  const host = url.hostname.toLowerCase();
  return EXACT_HOSTS.has(host) || HOST_SUFFIXES.some((s) => host.endsWith(s) && host.length > s.length);
}

function privateKeyOf(config: VapidConfig): KeyObject {
  const pub = Buffer.from(config.publicKey, 'base64url');
  if (pub.length !== 65 || pub[0] !== 4) throw new Error('VAPID_PUBLIC_KEY must be an uncompressed P-256 public key (65 bytes, base64url)');
  const d = Buffer.from(config.privateKey, 'base64url');
  if (d.length !== 32) throw new Error('VAPID_PRIVATE_KEY must be a 32-byte P-256 private key (base64url)');
  return createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url'), d: d.toString('base64url') },
    format: 'jwk',
  });
}

/** Read VAPID settings; null when push is not configured. Problems are reported, not thrown. */
export function vapidConfigFrom(env: NodeJS.ProcessEnv, problems: string[]): VapidConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey && !privateKey) return null;
  if (!publicKey || !privateKey) {
    problems.push('Set both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY (or neither)');
    return null;
  }
  const subject = env.VAPID_SUBJECT?.trim() || 'mailto:support@example.com';
  if (!/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(subject)) problems.push('VAPID_SUBJECT must be a mailto: address or an https:// URL');
  const config = { publicKey, privateKey, subject };
  try {
    privateKeyOf(config);
  } catch (err) {
    problems.push((err as Error).message);
    return null;
  }
  return config;
}

/** The VAPID JWT for one push service origin (valid 12 hours). */
export function vapidJwt(config: VapidConfig, audience: string, now = Date.now()): string {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const unsigned = `${b64({ typ: 'JWT', alg: 'ES256' })}.${b64({ aud: audience, exp: Math.floor(now / 1000) + 12 * 3600, sub: config.subject })}`;
  const signature = sign('sha256', Buffer.from(unsigned), { key: privateKeyOf(config), dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `${unsigned}.${signature}`;
}

export type PushResult = 'sent' | 'gone' | 'failed';

/** Wake one subscription. 404/410 mean the subscription no longer exists. */
export async function sendPush(config: VapidConfig, endpoint: string, ttlSeconds = 24 * 3600): Promise<PushResult> {
  if (!isAllowedPushEndpoint(endpoint)) return 'gone';
  const audience = new URL(endpoint).origin;
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        TTL: String(ttlSeconds),
        Urgency: 'normal',
        Authorization: `vapid t=${vapidJwt(config, audience)}, k=${config.publicKey}`,
        'Content-Length': '0',
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404 || res.status === 410) return 'gone';
    return res.ok ? 'sent' : 'failed';
  } catch {
    return 'failed';
  }
}
