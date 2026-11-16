/**
 * "Today" for a request. Some routes take an optional `?date=` that stands in for today (card
 * statement closing, installment and salary due dates, freelance statuses). Tests and local
 * development use it to simulate time passing. In production it is ignored and the server's
 * date is always used: a client-chosen future "today" would otherwise close card statements and
 * lock purchases permanently (security audit SEC-04 / AUD-01).
 */
import { today } from '@pfm/shared';
import type { FastifyRequest } from 'fastify';

declare module 'fastify' {
  interface FastifyInstance {
    /** Whether `?date=` may replace the server's date (never in production). */
    clientDates: boolean;
  }
}

export function requestToday(req: FastifyRequest, date: string | undefined): string {
  return date !== undefined && req.server.clientDates ? date : today();
}
