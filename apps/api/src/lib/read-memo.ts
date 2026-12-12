/**
 * A request-scoped memo for reads that one GET request repeats (the account's currency, the schema checks, the
 * associations behind the dashboard figures and the calendar, …): the first call runs, the others reuse its
 * result. Only GET requests open a memo (app.ts), and they don't change the records these reads return; outside a
 * memo (writes, jobs, tests calling services directly) every call runs as before.
 *
 * Every caller gets its own copy (structuredClone), so a caller that changes what it got can't change what another
 * one sees. Only plain data (no class instances, no functions) may be memoized. A failed read is not kept.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage<Map<string, Promise<unknown>>>();

/** Runs `fn` with a fresh memo. */
export function withReadMemo<T>(fn: () => T): T {
  return store.run(new Map(), fn);
}

/** Runs `fn` with no memo (e.g. after the request's transaction committed early). */
export function withoutReadMemo<T>(fn: () => T): T {
  return store.exit(fn);
}

/** The memoized result of `read` for `key` in the current memo, or a plain call outside one. */
export async function readMemo<T>(key: string, read: () => Promise<T>): Promise<T> {
  const memo = store.getStore();
  if (!memo) return read();
  let pending = memo.get(key) as Promise<T> | undefined;
  if (!pending) {
    pending = read();
    memo.set(key, pending);
    pending.catch(() => memo.delete(key));
  }
  return structuredClone(await pending);
}
