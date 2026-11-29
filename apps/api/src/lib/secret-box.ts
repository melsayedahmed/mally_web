/**
 * Encryption of small secrets the server must read back (the accounts' authenticator secrets): AES-256-GCM with a
 * key from the configuration (MFA_ENCRYPTION_KEY, 32 bytes as 64 hex characters; required in production), so a
 * database dump or backup alone cannot produce anyone's codes. Each value records the id of its key, so the key can
 * be replaced (MFA_ENCRYPTION_KEY_PREVIOUS keeps the old one readable until values are re-encrypted).
 *   "v1.<key id>.<iv>.<ciphertext>.<tag>" (base64url)
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/** Development and tests only (production refuses to start without its own key: config.ts). */
export const DEVELOPMENT_MFA_KEY = createHash('sha256').update('mally-development-only-mfa-key').digest('hex');

let keys: { current: string; previous: string | null } = { current: DEVELOPMENT_MFA_KEY, previous: null };

export function configureSecretBox(o: { key?: string | null; previous?: string | null }): void {
  keys = { current: o.key?.trim() || DEVELOPMENT_MFA_KEY, previous: o.previous?.trim() || null };
}

const keyId = (hex: string) => createHash('sha256').update(`mally-secret-box:${hex}`).digest('hex').slice(0, 8);
const bytes = (hex: string) => Buffer.from(hex, 'hex');

export function seal(plaintext: string, aad: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', bytes(keys.current), iv);
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return ['v1', keyId(keys.current), iv.toString('base64url'), ct.toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.');
}

/** The plaintext, or throws (unknown key, or the value or its context were altered). */
export function open(sealed: string, aad: string): string {
  const [v, id, iv, ct, tag] = sealed.split('.');
  if (v !== 'v1' || !id || !iv || !ct || !tag) throw new Error('Unreadable sealed value');
  const hex = [keys.current, keys.previous].find((k): k is string => !!k && keyId(k) === id);
  if (!hex) throw new Error('Sealed with an unknown key');
  const decipher = createDecipheriv('aes-256-gcm', bytes(hex), Buffer.from(iv, 'base64url'));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
}

/** Whether a sealed value was made with the current key (else re-seal it when it is next used). */
export const sealedWithCurrentKey = (sealed: string) => sealed.split('.')[1] === keyId(keys.current);
