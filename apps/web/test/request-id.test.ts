/**
 * Request ids: a valid UUID v4 whether or not crypto.randomUUID exists (it is
 * missing outside secure contexts, e.g. the dev server opened by LAN address).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newRequestId } from '../src/lib/request-id';

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => vi.restoreAllMocks());

describe('newRequestId', () => {
  it('uses crypto.randomUUID when available', () => {
    expect(newRequestId()).toMatch(V4);
  });

  it('falls back to getRandomValues outside secure contexts — still a unique v4 id, never undefined', () => {
    vi.spyOn(globalThis, 'crypto', 'get').mockReturnValue({ getRandomValues: crypto.getRandomValues.bind(crypto) } as Crypto);
    const ids = new Set(Array.from({ length: 200 }, () => newRequestId()));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(V4);
  });
});
