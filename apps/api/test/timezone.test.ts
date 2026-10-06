import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { openDatabase } from '../src/db/client';
import { type TestContext, createTestContext, createWallet } from './helpers';

describe('central timezone configuration', () => {
  it('is read from APP_TIMEZONE, defaulting to Africa/Cairo', () => {
    expect(loadConfig({}).timezone).toBe('Africa/Cairo');
    expect(loadConfig({ APP_TIMEZONE: 'Asia/Dubai' }).timezone).toBe('Asia/Dubai');
    expect(loadConfig({ APP_TIMEZONE: '  ' }).timezone).toBe('Africa/Cairo');
  });

  it('fails fast on an invalid timezone', () => {
    expect(() => loadConfig({ APP_TIMEZONE: 'Cairo' })).toThrow(/APP_TIMEZONE/);
  });

  it('applies the timezone to database sessions', async () => {
    const db = await openDatabase();
    expect((await db.query<{ tz: string }>(`SELECT current_setting('TimeZone') AS tz`)).rows[0]!.tz).toBe('Africa/Cairo');
    // SQL calendar logic uses the app timezone: 22:30Z on Oct 3 is Oct 4 in Cairo.
    const { rows } = await db.query<{ d: string }>(`SELECT ('2026-10-03 22:30:00+00'::timestamptz)::date AS d`);
    expect(rows[0]!.d).toBe('2026-10-04');
    await db.close();
    await expect(openDatabase({ timeZone: 'Nowhere/Land' })).rejects.toThrow(RangeError);
  });
});

describe('timestamps across the API', () => {
  let ctx: TestContext;
  beforeEach(async () => {
    ctx = await createTestContext();
  });
  afterEach(() => ctx.close());

  it('serves the configured timezone to the web app', async () => {
    const res = await ctx.get('/api/config');
    expect(res.body.data).toMatchObject({ timezone: 'Africa/Cairo', currencyCode: 'EGP', locale: 'ar-EG' });
    expect((await ctx.get('/api/settings')).body.data.timezone).toBe('Africa/Cairo');
  });

  it('does not allow a second timezone definition through settings', async () => {
    const res = await ctx.patch('/api/settings', { timezone: 'Europe/London' });
    expect(res.status).toBe(400);
    expect(res.body.error.fields.timezone).toContain('APP_TIMEZONE');
    const cols = await ctx.db.query(
      `SELECT 1 FROM information_schema.columns WHERE table_name = 'settings' AND column_name = 'timezone'`,
    );
    expect(cols.rows).toHaveLength(0);
    // Other settings still update normally.
    expect((await ctx.patch('/api/settings', { paydayDay: 1 })).body.data).toMatchObject({ paydayDay: 1, timezone: 'Africa/Cairo' });
  });

  it('stores created_at / updated_at as UTC instants and returns UTC ISO strings', async () => {
    const before = Date.now();
    const id = await createWallet(ctx, 'Cash', '0', '2026-01-01');
    const after = Date.now();
    const wallet = (await ctx.get(`/api/wallets/${id}`)).body.data;
    expect(wallet.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const created = new Date(wallet.createdAt).getTime();
    expect(created).toBeGreaterThanOrEqual(before - 1000);
    expect(created).toBeLessThanOrEqual(after + 1000);

    // The stored value is an absolute instant: identical when read in UTC.
    const { rows } = await ctx.db.query<{ utc: string }>(
      `SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS utc FROM wallets WHERE id = $1`,
      [id],
    );
    expect(rows[0]!.utc).toBe(wallet.createdAt);
  });

  it('audit log times are instants rendered with the Cairo offset', async () => {
    const id = await createWallet(ctx, 'Cash', '0', '2026-01-01');
    await ctx.patch(`/api/wallets/${id}`, { name: 'Cash 2' });
    const { rows } = await ctx.db.query<{ changed_at: Date; new_updated: string }>(
      `SELECT changed_at, new_data->>'updated_at' AS new_updated FROM audit_log WHERE table_name = 'wallets' AND row_id = $1`,
      [id],
    );
    expect(rows[0]!.changed_at).toBeInstanceOf(Date);
    expect(rows[0]!.new_updated).toMatch(/\+0[23]:00$/); // Cairo is UTC+2 / UTC+3
    expect(new Date(rows[0]!.new_updated).getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });
});
