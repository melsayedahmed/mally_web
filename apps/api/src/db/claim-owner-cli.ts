/**
 * Give the owner of the pre-accounts data (created by migration 0013) its
 * sign-in credentials. Works only while that account is still unclaimed.
 *
 *   OWNER_PASSWORD='…' npm run account:claim-owner -- --email you@example.com [--phone 01012345678]
 *
 * Uses DATABASE_URL when set (hosted database), otherwise the local PGlite
 * directory. The password is read from the environment so it doesn't land in
 * shell history or process listings.
 */
import { configureTimeZone, emailField, newPasswordField, phoneField } from '@pfm/shared';
import { loadConfig } from '../config';
import { hashPassword } from '../lib/auth';
import { openDatabase } from './client';
import { runMigrations } from './migrate';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
};

const fail = (message: string): never => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

const email = emailField.safeParse(arg('email') ?? '');
if (!email.success) fail('Usage: OWNER_PASSWORD=… npm run account:claim-owner -- --email you@example.com [--phone 01012345678]');
const password = newPasswordField.safeParse(process.env.OWNER_PASSWORD ?? '');
if (!password.success) fail(`OWNER_PASSWORD: ${password.error?.issues[0]?.message ?? 'required'}`);
const phoneArg = arg('phone');
const phone = phoneArg === undefined ? undefined : phoneField.safeParse(phoneArg);
if (phone && !phone.success) fail(`--phone: ${phone.error.issues[0]?.message}`);

const config = loadConfig();
configureTimeZone(config.timezone);
const db = await openDatabase(config.databaseUrl ? { databaseUrl: config.databaseUrl, poolMax: 1 } : { dataDir: config.dataDir });
try {
  await runMigrations(db);
  const hash = await hashPassword(password.data!);
  const { rows } = await db.query<{ id: number }>(
    `UPDATE users SET email = $1, phone = $2, password_hash = $3, password_changed_at = now()
      WHERE is_legacy_owner AND password_hash IS NULL RETURNING id`,
    [email.data, phone?.data ?? null, hash],
  );
  const owner = rows[0] ?? fail('No unclaimed owner account: it was claimed already, or this database had no data before accounts were added.');
  const counts = await db.query<{ wallets: number; gold: number; certificates: number; income: number; expenses: number }>(
    `SELECT (SELECT count(*)::int FROM wallets WHERE user_id = $1) AS wallets,
            (SELECT count(*)::int FROM gold_transactions WHERE user_id = $1) AS gold,
            (SELECT count(*)::int FROM bank_certificates WHERE user_id = $1) AS certificates,
            (SELECT count(*)::int FROM income_transactions WHERE user_id = $1) AS income,
            (SELECT count(*)::int FROM expense_transactions WHERE user_id = $1) AS expenses`,
    [owner.id],
  );
  process.stdout.write(`Owner account ${owner.id} can now sign in as ${email.data}.\nIts data: ${JSON.stringify(counts.rows[0])}\n`);
} catch (err) {
  const constraint = (err as { constraint?: string }).constraint;
  fail(constraint === 'uq_users_email' ? 'That email already belongs to another account.' : constraint === 'uq_users_phone' ? 'That phone already belongs to another account.' : String(err));
} finally {
  await db.close();
}
