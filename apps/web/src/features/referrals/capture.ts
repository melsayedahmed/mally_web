/**
 * A referral code from a link (?ref=CODE), kept on this device until sign-up
 * (REFERRAL_LINK_DAYS), so browsing the site first doesn't lose it. Only the
 * server decides whether it attributes anything; a bad code is dropped.
 */
import { REFERRAL_LINK_DAYS, normalizeReferralCode } from '@pfm/shared';

const KEY = 'pfm.referral';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const storage = (): Store | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

/** Keep the code from a URL's ?ref= (the latest link wins). */
export function captureReferral(search: string, now = Date.now(), store: Store | null = storage()): string | null {
  const code = normalizeReferralCode(new URLSearchParams(search).get('ref'));
  if (!code || !store) return code;
  try {
    store.setItem(KEY, JSON.stringify({ code, at: now }));
  } catch {
    /* storage refused: the code still applies on this page */
  }
  return code;
}

/** The code to send with a sign-up, if one was kept and isn't too old. */
export function pendingReferral(now = Date.now(), store: Store | null = storage()): string | null {
  try {
    const raw = store?.getItem(KEY);
    if (!raw) return null;
    const { code, at } = JSON.parse(raw) as { code?: unknown; at?: unknown };
    if (typeof at !== 'number' || now - at > REFERRAL_LINK_DAYS * 86_400_000) {
      store?.removeItem(KEY);
      return null;
    }
    return normalizeReferralCode(code);
  } catch {
    return null;
  }
}

export function clearReferral(store: Store | null = storage()) {
  try {
    store?.removeItem(KEY);
  } catch {
    /* nothing kept */
  }
}
