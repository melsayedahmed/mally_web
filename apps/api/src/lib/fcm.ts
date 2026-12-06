/**
 * Firebase Cloud Messaging (HTTP v1) for the Android app, data-only.
 *
 * Like web push (lib/web-push.ts), a message only wakes the phone: it carries
 * no title, text or amount — just `{ kind: 'notifications' }` (or `'test'` for the settings test). The app then
 * fetches the notification text from the API with its own session and shows
 * it on the phone. So nothing financial passes through Google.
 *
 * Configuration: a Firebase service account key (JSON, from Firebase console →
 * Project settings → Service accounts), given either as a file path in
 * FCM_SERVICE_ACCOUNT_FILE or base64-encoded in FCM_SERVICE_ACCOUNT_BASE64.
 * Without one, app notifications are simply off. Only Google's fixed hosts
 * are contacted (oauth2.googleapis.com, fcm.googleapis.com); no extra package.
 */
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

export interface FcmConfig {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

/** Read the service account; null when not configured. Problems are reported, not thrown. */
export function fcmConfigFrom(env: NodeJS.ProcessEnv, problems: string[]): FcmConfig | null {
  const file = env.FCM_SERVICE_ACCOUNT_FILE?.trim();
  const b64 = env.FCM_SERVICE_ACCOUNT_BASE64?.trim();
  if (!file && !b64) return null;
  if (file && b64) {
    problems.push('Set FCM_SERVICE_ACCOUNT_FILE or FCM_SERVICE_ACCOUNT_BASE64, not both');
    return null;
  }
  let raw: string;
  try {
    raw = file ? readFileSync(file, 'utf8') : Buffer.from(b64!, 'base64').toString('utf8');
  } catch {
    problems.push(`FCM_SERVICE_ACCOUNT_FILE could not be read: ${file}`);
    return null;
  }
  try {
    const j = JSON.parse(raw) as Record<string, unknown>;
    const config = { projectId: String(j.project_id ?? ''), clientEmail: String(j.client_email ?? ''), privateKey: String(j.private_key ?? '') };
    if (!/^[a-z0-9-]{4,40}$/.test(config.projectId) || !config.clientEmail.includes('@')) throw new Error('bad');
    createPrivateKey(config.privateKey);
    return config;
  } catch {
    problems.push('The FCM service account must be the JSON key file of a Firebase service account (project_id, client_email, private_key)');
    return null;
  }
}

let cached: { key: string; token: string; expires: number } | null = null;

/** The signed assertion exchanged for an access token (RS256, valid one hour). */
export function fcmAssertion(config: FcmConfig, now = Date.now()): string {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const iat = Math.floor(now / 1000);
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: config.clientEmail, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 })}`;
  return `${unsigned}.${sign('sha256', Buffer.from(unsigned), createPrivateKey(config.privateKey)).toString('base64url')}`;
}

async function accessToken(config: FcmConfig): Promise<string> {
  const key = `${config.projectId}/${config.clientEmail}`;
  if (cached && cached.key === key && cached.expires > Date.now() + 60_000) return cached.token;
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: fcmAssertion(config) }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`FCM access token refused (${res.status})`);
  const j = (await res.json()) as { access_token: string; expires_in?: number };
  cached = { key, token: j.access_token, expires: Date.now() + (j.expires_in ?? 3600) * 1000 };
  return j.access_token;
}

/** Tests: forget the cached access token. */
export function resetFcmTokenCache() {
  cached = null;
}

export type FcmResult = 'sent' | 'gone' | 'failed';

/** Wake one app install. UNREGISTERED / an invalid token mean it no longer exists. */
export async function sendFcm(config: FcmConfig, token: string, kind: 'notifications' | 'test' = 'notifications', ttlSeconds = 24 * 3600): Promise<FcmResult> {
  try {
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${config.projectId}/messages:send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await accessToken(config)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: {
          token,
          data: { kind },
          // High priority so a sleeping phone shows the notice now; one pending wake per phone is enough.
          android: { priority: 'HIGH', ttl: `${ttlSeconds}s`, collapse_key: 'notifications' },
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return 'sent';
    if (res.status === 404) return 'gone';
    if (res.status === 400) {
      const body = (await res.json().catch(() => null)) as { error?: { details?: { errorCode?: string }[] } } | null;
      if (body?.error?.details?.some((d) => d.errorCode === 'UNREGISTERED' || d.errorCode === 'INVALID_ARGUMENT')) return 'gone';
    }
    return 'failed';
  } catch {
    return 'failed';
  }
}
