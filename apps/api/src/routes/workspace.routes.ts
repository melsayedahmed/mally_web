/**
 * Finding and following one's own records: global search, the activity log
 * and the getting-started checklist. Search and the record part of the
 * activity log run in the signed-in account's row-level-security scope; the
 * account part of the log and the getting-started choices read that account's
 * own rows with the API's rights (`db`), by the session's id.
 */
import { activityQuerySchema, gettingStartedUpdateSchema, searchQuerySchema } from '@pfm/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Database } from '../db/client';
import { runAsTenant } from '../db/tenant';
import { HttpError } from '../lib/errors';
import { validate } from '../lib/validate';
import * as activity from '../services/activity.service';
import * as gettingStarted from '../services/getting-started.service';
import { search } from '../services/search.service';

const ACCOUNT = { config: { tenant: false } } as const;

function userId(req: FastifyRequest): number {
  if (!req.auth) throw new HttpError(401, 'UNAUTHORIZED', 'انتهت الجلسة، سجّل الدخول مرة أخرى');
  return req.auth.userId;
}

export function workspaceRoutes(app: FastifyInstance, db: Database, data: Database) {
  app.get('/api/search', async (req) => ({ data: await search(data, validate(searchQuerySchema, req.query)) }));

  // An account route: the account's security events are read, then the record part runs in its own scope —
  // one after the other, never two connections held at once.
  app.get('/api/activity', ACCOUNT, async (req) => {
    const id = userId(req);
    const query = validate(activityQuerySchema, req.query);
    return { data: await activity.list((fn) => runAsTenant(db, id, fn), db, id, query) };
  });

  app.get('/api/getting-started', ACCOUNT, async (req) => ({ data: await gettingStarted.getState(db, userId(req)) }));

  app.patch('/api/getting-started', ACCOUNT, async (req) => ({
    data: await gettingStarted.update(db, userId(req), validate(gettingStartedUpdateSchema, req.body)),
  }));
}
