/**
 * `compute` through the per-account answer cache (lib/user-cache.ts), for a signed-in GET of a data route: the kept
 * answer of the same route, query, day and display settings when the account has changed nothing since, else a fresh
 * one — kept only once the request's transaction has committed (app.ts runs `req.cacheStore` after the commit).
 * Without a cache (tests, serverless) it is simply `compute()`.
 */
import { today } from '@pfm/shared';
import type { FastifyRequest } from 'fastify';

export async function cachedRead<T>(req: FastifyRequest, ttlMs: number, compute: () => Promise<T>): Promise<T> {
  const cache = req.server.userCache;
  const userId = req.auth?.userId;
  if (!cache || userId === undefined || req.method !== 'GET' || ttlMs <= 0) return compute();
  const key = JSON.stringify([req.routeOptions.url, req.url, today(), req.auth?.display ?? null]);
  const kept = cache.get(userId, key);
  if (kept.hit) return kept.value as T;
  const gen = cache.generation(userId);
  const value = await compute();
  req.cacheStore = () => cache.set(userId, key, gen, value, ttlMs);
  return value;
}
