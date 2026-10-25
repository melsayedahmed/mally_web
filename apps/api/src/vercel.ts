/**
 * Vercel serverless entry point. Vercel calls the default export with Node's
 * request/response for every /api/* request; there is no app.listen().
 *
 * The database connection, migrations and Fastify app are created once per
 * function instance (on the first request) and reused while the instance is
 * warm. A failed start-up is not cached, so the next request retries.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { createApplication } from './bootstrap';
import { ConfigError, loadConfig } from './config';
import { recordDeployedRelease } from './services/releases.service';

let starting: Promise<FastifyInstance> | undefined;

async function start(): Promise<FastifyInstance> {
  const { app, db } = await createApplication(loadConfig(), { trustProxy: true });
  await app.ready();
  // A production deployment that runs is a successful one: publish its release notes (once; never blocks start-up).
  await recordDeployedRelease(db);
  return app;
}

function sendUnavailable(res: ServerResponse, message: string) {
  res.statusCode = 503;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', message } }));
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let app: FastifyInstance;
  try {
    starting ??= start().catch((err: unknown) => {
      starting = undefined;
      throw err;
    });
    app = await starting;
  } catch (err) {
    // Details go to the function logs (no secrets: ConfigError lists variable names only).
    console.error(err instanceof ConfigError ? err.message : err);
    sendUnavailable(
      res,
      err instanceof ConfigError
        ? 'إعدادات الخادم غير مكتملة. راجع متغيرات البيئة في Vercel ثم أعد النشر.'
        : 'تعذر الاتصال بقاعدة البيانات. حاول مرة أخرى بعد قليل.',
    );
    return;
  }
  app.server.emit('request', req, res);
}
