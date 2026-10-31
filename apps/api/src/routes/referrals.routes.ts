import { idParamSchema, referralSettingsSchema } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import { logSecurityEvent } from '../lib/security-log';
import { validate } from '../lib/validate';
import * as referrals from '../services/referrals.service';

/** The account's own referral data: the API's rights, always filtered to the signed-in account. */
const ACCOUNT = { config: { tenant: false } } as const;
const ADMIN = { config: { tenant: false, admin: true } } as const;

/**
 * Referrals. Accounts: their code and link, counts, progress, rewards and
 * place, the leaderboard (public names and counts only), and whether they
 * appear on it by name. Administrators: the numbers, referrers and recent
 * referrals (referred emails shortened), and granting a reward an account
 * reached but didn't receive — logged in the security log.
 */
export function referralRoutes(app: FastifyInstance, db: Database, appUrl: string) {
  const me = (req: { auth?: { userId: number } | null }) => req.auth!.userId;

  app.get('/api/referrals', ACCOUNT, async (req) => ({ data: await referrals.myReferrals(db, me(req), appUrl) }));
  app.get('/api/referrals/leaderboard', ACCOUNT, async (req) => ({ data: await referrals.leaderboard(db, me(req)) }));
  app.put('/api/referrals/settings', ACCOUNT, async (req) => {
    const { leaderboardHidden } = validate(referralSettingsSchema, req.body);
    await referrals.setLeaderboardHidden(db, me(req), leaderboardHidden);
    return { data: { leaderboardHidden } };
  });

  app.get('/api/admin/referrals', ADMIN, async () => ({ data: await referrals.adminStats(db) }));
  app.get('/api/admin/referrals/ladder-backfill', ADMIN, async () => ({ data: await referrals.paidLadderBackfill(db) }));
  app.post('/api/admin/referrals/:id/reprocess', ADMIN, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const granted = await referrals.reprocess(db, id);
    await logSecurityEvent(db, { kind: 'admin_billing', userId: me(req), client: req.ip, detail: { action: 'referral_rewards_reprocessed', account: id, granted } });
    return { data: { granted } };
  });
}
