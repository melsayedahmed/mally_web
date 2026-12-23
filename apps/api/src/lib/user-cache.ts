/**
 * A short-lived cache of a few expensive read answers per account (the dashboard, the monthly report, the salary
 * plan, the gamification summary), for the long-running server only (server.ts); tests and serverless instances run
 * without it, so every read there is computed as before.
 *
 * Never stale after the account's own changes: every account has a generation, raised after each of its writes has
 * committed (app.ts), and an answer is only kept, and only served, for the generation it was computed under. A read
 * that ran while a write was still open is kept under the old generation, which that write's commit retires. Writes
 * that can touch every account (the daily jobs, admin changes) clear the whole cache. Changes no request of the
 * account makes (market prices from the provider, another account's moves) are bounded by each answer's lifetime.
 *
 * An answer is stored only after its request's transaction committed (`req.cacheStore`, app.ts), so a request whose
 * own writes were rolled back never leaves what it computed behind. Keys hold the route, its query, the day and the
 * account's display settings: never anything from another account. Bounded: at most MAX_ENTRIES answers, the oldest
 * dropped first.
 */
const MAX_ENTRIES = 2000;

interface Entry {
  gen: number;
  expires: number;
  value: unknown;
}

export class UserCache {
  private readonly gens = new Map<number, number>();
  private readonly entries = new Map<string, Entry>();
  private epoch = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** The account's current generation (with the cache-wide epoch, so clear() retires every account's answers). */
  generation(userId: number): number {
    return this.epoch * 1_000_000 + (this.gens.get(userId) ?? 0);
  }

  /** The account changed something: its kept answers are retired. */
  bump(userId: number): void {
    this.gens.set(userId, (this.gens.get(userId) ?? 0) + 1);
    for (const key of this.entries.keys()) if (key.startsWith(`${userId}|`)) this.entries.delete(key);
  }

  /** Something that can touch every account changed (daily jobs, admin changes): nothing kept is served again. */
  clear(): void {
    this.epoch += 1;
    this.gens.clear();
    this.entries.clear();
  }

  get(userId: number, key: string): { hit: true; value: unknown } | { hit: false } {
    const k = `${userId}|${key}`;
    const e = this.entries.get(k);
    if (!e) return { hit: false };
    if (e.gen !== this.generation(userId) || e.expires <= this.now()) {
      this.entries.delete(k);
      return { hit: false };
    }
    return { hit: true, value: e.value };
  }

  /** Keeps `value`, computed under generation `gen`, for `ttlMs` — unless the account changed since. */
  set(userId: number, key: string, gen: number, value: unknown, ttlMs: number): void {
    if (gen !== this.generation(userId) || ttlMs <= 0) return;
    const k = `${userId}|${key}`;
    this.entries.delete(k);
    this.entries.set(k, { gen, expires: this.now() + ttlMs, value });
    while (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  get size(): number {
    return this.entries.size;
  }
}
