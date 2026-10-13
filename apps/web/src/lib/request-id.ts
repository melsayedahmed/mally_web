/**
 * A request id (UUID v4) for one user action: the API returns the first
 * result when the same id is sent again, so a retried or double-sent save is
 * recorded once. crypto.randomUUID exists only in secure contexts (HTTPS,
 * localhost); elsewhere (the dev server opened by LAN address) the id is built
 * from crypto.getRandomValues, which is available everywhere.
 */
export function newRequestId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
