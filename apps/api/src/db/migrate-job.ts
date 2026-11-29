/**
 * The migration job of the VPS (docker-compose.yml service "migrate", security audit 2026-11-29 M1): applies the
 * pending migrations as the schema OWNER (mally_owner), then exits. The API itself runs as a login that owns nothing
 * and may not change the schema; it only verifies the schema is up to date when it starts (MIGRATE_ON_START=false).
 *
 * Needs only DATABASE_URL (the owner's) and APP_TIMEZONE — none of the API's secrets. Prints the migration ids
 * applied, never the connection string. Exit code 0 = up to date, 1 = failed (the API then does not start).
 */
import { DEFAULT_TIMEZONE, configureTimeZone, isValidTimeZone } from '@pfm/shared';
import { openDatabase } from './client';
import { runMigrations } from './migrate';

const url = process.env.DATABASE_URL?.trim();
const timeZone = process.env.APP_TIMEZONE?.trim() || DEFAULT_TIMEZONE;
if (!url) {
  console.error('migrate: DATABASE_URL is not set');
  process.exit(1);
}
if (!isValidTimeZone(timeZone)) {
  console.error('migrate: APP_TIMEZONE is not a valid IANA timezone');
  process.exit(1);
}
configureTimeZone(timeZone);

try {
  const db = await openDatabase({ databaseUrl: url, timeZone, poolMax: 1 });
  try {
    const { rows } = await db.query<{ who: string; super: boolean }>('SELECT current_user AS who, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS super');
    // Objects a superuser creates would be owned by it, out of the owner / runtime split: only a brand-new install
    // (before scripts/owner-separation.sql) may migrate as the superuser, and must say so.
    if (rows[0]?.super && process.env.MIGRATE_AS_SUPERUSER?.trim() !== 'true') {
      console.error(JSON.stringify({ msg: 'migrations refused', reason: 'connected as a superuser; use the schema owner (MIGRATION_DB_USER) or set MIGRATE_AS_SUPERUSER=true for a brand-new install' }));
      process.exit(1);
    }
    const { applied, skipped } = await runMigrations(db);
    console.log(JSON.stringify({ msg: 'migrations', as: rows[0]?.who, applied, upToDate: skipped.length }));
  } finally {
    await db.close();
  }
} catch (err) {
  // The error's message only (a failing statement names the migration's object); never the URL.
  console.error(JSON.stringify({ msg: 'migrations failed', error: err instanceof Error ? err.message.replace(/postgres(ql)?:\/\/\S+/g, '[url]') : 'error' }));
  process.exit(1);
}
