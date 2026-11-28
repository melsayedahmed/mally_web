/**
 * Committing a data route's write before its read-only remainder (performance: shorter locks).
 *
 * A data route normally runs in one transaction committed when the response is sent, so every row lock it
 * takes (e.g. a portfolio locked by a price update) is held until the response is built. A route whose write
 * is followed by a long read-only part calls `commitNow` right after the write: the write is committed with
 * everything that is saved at commit (feature usage, gamification, budget thresholds), its locks are released,
 * and the rest runs through `afterCommit` in a transaction of its own (the user's Row Level Security scope).
 *
 * After `commitNow` the data is saved: an error later in the request answers with a generic error (never the
 * "nothing was saved" message), and the original transaction refuses any further statement.
 */
import type { FastifyRequest } from 'fastify';

export async function commitNow(req: FastifyRequest): Promise<void> {
  if (!req.commitEarly) throw new Error('commitNow is only for data routes (inside a request transaction)');
  await req.commitEarly();
}

export function afterCommit<T>(req: FastifyRequest, fn: () => Promise<T>): Promise<T> {
  if (!req.runAfterCommit) throw new Error('afterCommit is only for data routes (inside a request transaction)');
  return req.runAfterCommit(fn);
}
