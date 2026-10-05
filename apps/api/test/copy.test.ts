import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Database, openDatabase } from '../src/db/client';
import { CopyRefusedError, copyDatabase } from '../src/db/copy';
import { type TestContext, createTestContext, createWallet } from './helpers';

describe('copying the local database to the hosted one', () => {
  let ctx: TestContext;
  let target: Database;

  beforeEach(async () => {
    ctx = await createTestContext();
    target = await openDatabase();
  });
  afterEach(async () => {
    await ctx.close();
    await target.close();
  });

  async function seedRecords() {
    const wallet = await createWallet(ctx, 'محفظة النقل');
    const { rows } = await ctx.db.query<{ id: number }>(`SELECT id FROM income_sources ORDER BY id LIMIT 1`);
    const income = await ctx.post('/api/income', { date: '2026-10-01', amount: '8950.00', walletId: wallet, incomeSourceId: rows[0]!.id });
    expect(income.status).toBe(201);
    // An edit and a delete leave audit-log history, which must travel too.
    await ctx.patch(`/api/income/${income.body.data.id}`, { amount: '8950.50' });
    return wallet;
  }

  it('copies every record exactly, keeps ids, and new records continue after them', async () => {
    const wallet = await seedRecords();
    const { tables } = await copyDatabase(ctx.rawDb, target);
    expect(tables.find((t) => t.name === 'income_transactions')?.rows).toBe(1);
    expect(tables.find((t) => t.name === 'audit_log')!.rows).toBeGreaterThan(0);

    const { rows } = await target.query<{ amount: string; date: string; wallet_id: number }>('SELECT amount, date, wallet_id FROM income_transactions');
    expect(rows).toEqual([{ amount: '8950.50', date: '2026-10-01', wallet_id: wallet }]);

    const next = await target.query<{ id: number }>(`SELECT nextval(pg_get_serial_sequence('wallets', 'id'))::int AS id`);
    expect(next.rows[0]!.id).toBe(wallet + 1);
  });

  it('refuses to overwrite a target that already has data unless asked to replace it', async () => {
    await seedRecords();
    await copyDatabase(ctx.rawDb, target);
    await expect(copyDatabase(ctx.rawDb, target)).rejects.toBeInstanceOf(CopyRefusedError);
    await expect(copyDatabase(ctx.rawDb, target, { replace: true })).resolves.toBeTruthy();
  });
});
