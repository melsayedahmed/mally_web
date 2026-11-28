/**
 * After a price write is committed: one portfolio's follow-up (its decision check and its figures for the
 * response), run one at a time per portfolio, and shared by the writes that are waiting for it.
 *
 * Why sharing is exact: a follow-up reads the portfolio only once it has started (and, inside, only once it
 * holds the portfolio's lock). A write that finds a follow-up of its portfolio that has NOT started yet was
 * committed before that follow-up will read, so that follow-up's result already includes it — the write
 * awaits it instead of queueing another. A write that finds one already running queues exactly one more
 * (which later writes join). Nothing is kept once a follow-up has finished: this is not a cache, and the
 * result is never older than the write that receives it.
 *
 * Waiting here holds no database connection (a burst of updates cannot exhaust the pool). One API process
 * shares in memory; across processes the portfolio's row lock still serializes the checks.
 */
import { type InvestmentPortfolioDetail, today } from '@pfm/shared';
import type { FastifyRequest } from 'fastify';
import type { Database } from '../db/client';
import { afterCommit } from '../lib/early-commit';
import type { MarketData } from '../market-data/provider';
import { monitorDecisionsLocked } from './investment-decisions.service';
import { getPortfolioDetail, withComputedMemo } from './investments.service';

interface Slot {
  /** The latest follow-up (running or waiting). */
  tail: Promise<unknown>;
  /** The follow-up that has not started yet, which new writes join. */
  waiting: Promise<unknown> | null;
}

const slots = new Map<string, Slot>();

/** `key`: the portfolio and everything the result depends on besides the data (e.g. the display language). */
export function followUpPortfolio<T>(key: string, run: () => Promise<T>): Promise<T> {
  let slot = slots.get(key);
  if (!slot) {
    slot = { tail: Promise.resolve(), waiting: null };
    slots.set(key, slot);
  }
  if (slot.waiting) return slot.waiting as Promise<T>;
  const s = slot;
  const job: Promise<T> = s.tail
    .catch(() => undefined)
    .then(() => {
      // Started: from now on a new write queues the next follow-up (this one may have read before it).
      if (s.waiting === job) s.waiting = null;
      return run();
    });
  s.waiting = job;
  s.tail = job;
  job
    .finally(() => {
      if (s.tail === job && slots.get(key) === s) slots.delete(key);
    })
    .catch(() => undefined);
  return job;
}

/** Follow-ups not finished yet (tests). */
export const pendingFollowUps = () => slots.size;

/**
 * The follow-up of a committed price write: the portfolio's decision check (under its lock; a failure is
 * logged and never undoes the saved price) and its figures, computed once for both, in a transaction of its
 * own — shared by the writes of the same portfolio waiting for it (see followUpPortfolio).
 */
export function checkAndDetail(req: FastifyRequest, db: Database, market: MarketData, portfolioId: number): Promise<InvestmentPortfolioDetail> {
  // Shared only with writes that would build the same answer (same account display: currency, language).
  return followUpPortfolio(`${portfolioId}|${JSON.stringify(req.auth?.display ?? null)}`, () =>
    afterCommit(req, () =>
      withComputedMemo(async () => {
        await monitorDecisionsLocked(db, market, portfolioId, today()).catch((err: unknown) => req.log.error({ err }, 'Decision check failed'));
        return getPortfolioDetail(db, market, portfolioId, today());
      }),
    ),
  );
}
