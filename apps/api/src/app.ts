import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AuthConfig } from './config';
import type { Database } from './db/client';
import { errorHandler } from './lib/errors';
import { type AuthRouteOptions, authRoutes, requireSession } from './routes/auth.routes';
import { referenceRoutes } from './routes/reference.routes';
import { certificateRoutes } from './routes/certificates.routes';
import { goldRoutes } from './routes/gold.routes';
import { incomeExpenseRoutes } from './routes/income-expense.routes';
import { reportRoutes } from './routes/reports.routes';
import { settlementRoutes } from './routes/settlements.routes';
import { transferRoutes } from './routes/transfers.routes';
import { transactionRoutes } from './routes/transactions.routes';

export interface BuildAppOptions {
  db: Database;
  logger?: boolean | { level: string };
  corsOrigin?: string | boolean;
  /** Host names (without port) the API answers to. Anything else gets 403. "*" allows any host. */
  allowedHosts?: readonly string[];
  /** Password protection; null/omitted leaves the API open (local use only). */
  auth?: AuthConfig | null;
  authOptions?: AuthRouteOptions;
  /** Trust X-Forwarded-For for the client address (behind a known proxy such as Vercel's). */
  trustProxy?: boolean;
}

/** The API serves one local user; it only answers to local host names by default. */
export const DEFAULT_ALLOWED_HOSTS = ['localhost', '127.0.0.1', '::1'] as const;

/** Host header → bare host name: "localhost:4000" → "localhost", "[::1]:4000" → "::1". */
export function hostName(header: string | undefined): string {
  const h = (header ?? '').trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(1, h.indexOf(']') === -1 ? undefined : h.indexOf(']'));
  return h.split(':')[0] ?? '';
}

export async function buildApp({
  db,
  logger = false,
  corsOrigin = true,
  allowedHosts = DEFAULT_ALLOWED_HOSTS,
  auth = null,
  authOptions,
  trustProxy = false,
}: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger, trustProxy });
  const hosts = new Set(allowedHosts.map((h) => h.toLowerCase()));

  // DNS-rebinding protection: a hostile page whose domain resolves to
  // 127.0.0.1 would otherwise be same-origin with the API.
  if (!hosts.has('*')) {
    app.addHook('onRequest', async (req, reply) => {
      if (!hosts.has(hostName(req.headers.host))) {
        return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'غير مسموح بالوصول من هذا العنوان' } });
      }
    });
  }
  if (auth) app.addHook('onRequest', requireSession(auth));

  // Defensive headers: API responses are data, never pages to frame or cache.
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    reply.header('Cache-Control', 'no-store');
    return payload;
  });
  await app.register(cors, { origin: corsOrigin, methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] });

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler((_req, reply) =>
    reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'المسار غير موجود' } }),
  );

  app.get('/api/health', async () => {
    const { rows } = await db.query<{ ok: number }>('SELECT 1 AS ok');
    return { data: { status: 'ok', database: rows[0]?.ok === 1 ? 'ok' : 'error' } };
  });

  authRoutes(app, db, auth, authOptions);
  referenceRoutes(app, db);
  incomeExpenseRoutes(app, db);
  goldRoutes(app, db);
  certificateRoutes(app, db);
  transferRoutes(app, db);
  settlementRoutes(app, db);
  transactionRoutes(app, db);
  reportRoutes(app, db);
  return app;
}
