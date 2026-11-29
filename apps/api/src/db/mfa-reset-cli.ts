/**
 * The server operator's recovery for a member who lost both the authenticator and the recovery codes (and for an
 * administrator locked out of the admin pages): removes the account's two-factor sign-in and signs it out
 * everywhere; the security log records it and the member is notified. Only someone with shell access to the server
 * can run it — there is deliberately no web route for it.
 *
 *   VPS:   docker compose exec app node mfa-reset.mjs member@example.com
 *   local: npm run account:reset-mfa -w @pfm/api -- member@example.com
 * Confirm the person's identity out of band first.
 */
import { DEFAULT_TIMEZONE, configureTimeZone } from '@pfm/shared';
import { resolve } from 'node:path';
import { openDatabase } from './client';
import { operatorReset } from '../services/mfa.service';

const email = process.argv[2]?.trim();
if (!email || !email.includes('@')) {
  console.error('usage: mfa-reset <email>');
  process.exit(2);
}
configureTimeZone(process.env.APP_TIMEZONE?.trim() || DEFAULT_TIMEZONE);
const url = process.env.DATABASE_URL?.trim();
const db = await openDatabase(url ? { databaseUrl: url, poolMax: 1 } : { dataDir: resolve(process.env.PFM_DATA_DIR ?? resolve(process.cwd(), 'data', 'pfm')) });
try {
  const done = await operatorReset(db, email);
  console.log(done ? `two-factor sign-in removed for account ${done.userId}; it is signed out everywhere` : 'no account with that email');
  process.exitCode = done ? 0 : 1;
} finally {
  await db.close();
}
