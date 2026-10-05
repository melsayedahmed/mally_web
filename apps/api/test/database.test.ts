import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { type TestContext, createTestContext, createWallet } from './helpers';

const REQUIRED_TABLES = [
  'settings',
  'expense_categories',
  'wallets',
  'income_sources',
  'income_transactions',
  'expense_transactions',
  'wallet_transfers',
  'loans',
  'debts',
  'associations',
  'budgets',
  'income_plans',
  'payday_plans',
  'gold_transactions',
  'gold_pricing',
  'bank_certificates',
  'certificate_returns',
];

describe('migrations', () => {
  it('apply on a fresh database and are idempotent', async () => {
    const db = await openDatabase();
    const first = await runMigrations(db);
    expect(first.applied).toEqual(migrations.map((m) => m.id));
    const second = await runMigrations(db);
    expect(second.applied).toEqual([]);
    expect(second.skipped).toHaveLength(migrations.length);
    await db.close();
  });

  it('are safe when two instances start at once (each migration applied exactly once)', async () => {
    const db = await openDatabase();
    const [a, b] = await Promise.all([runMigrations(db), runMigrations(db)]);
    expect([...a.applied, ...b.applied].sort()).toEqual(migrations.map((m) => m.id).sort());
    const { rows } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM schema_migrations');
    expect(rows[0]!.n).toBe(migrations.length);
    await db.close();
  });

  it('refuse to run when an applied migration was edited', async () => {
    const db = await openDatabase();
    await runMigrations(db);
    const tampered = migrations.map((m, i) => (i === 0 ? { ...m, sql: `${m.sql}\n-- edited` } : m));
    await expect(runMigrations(db, tampered)).rejects.toThrow(/checksum mismatch/);
    await db.close();
  });
});

describe('schema', () => {
  let ctx: TestContext;
  beforeEach(async () => {
    ctx = await createTestContext();
  });
  afterEach(() => ctx.close());

  it('has every required table', async () => {
    const { rows } = await ctx.db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    const names = rows.map((r) => r.table_name);
    for (const t of REQUIRED_TABLES) expect(names).toContain(t);
  });

  it('uses NUMERIC for money and DATE for dates', async () => {
    const { rows } = await ctx.db.query<{ column_name: string; data_type: string; numeric_scale: number | null }>(
      `SELECT column_name, data_type, numeric_scale FROM information_schema.columns
        WHERE table_name = 'expense_transactions' AND column_name IN ('amount', 'date')`,
    );
    const byName = Object.fromEntries(rows.map((r) => [r.column_name, r]));
    expect(byName.amount).toMatchObject({ data_type: 'numeric', numeric_scale: 2 });
    expect(byName.date).toMatchObject({ data_type: 'date' });
  });

  it('indexes transaction dates, wallets, categories and statuses', async () => {
    const { rows } = await ctx.db.query<{ indexname: string }>(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`);
    const idx = rows.map((r) => r.indexname);
    for (const name of [
      'idx_income_transactions_date',
      'idx_income_transactions_wallet',
      'idx_income_transactions_source',
      'idx_expense_transactions_date',
      'idx_expense_transactions_category',
      'idx_loans_status',
      'idx_debts_status',
      'idx_association_payments_association',
      'idx_bank_certificates_maturity_date',
      'idx_certificate_returns_due_date',
      'idx_gold_transactions_date',
    ]) {
      expect(idx).toContain(name);
    }
  });

  it('seeds settings, the system "جمعيات" category and the certificate-returns income source', async () => {
    const settings = await ctx.get('/api/settings');
    expect(settings.body.data).toMatchObject({ currencyCode: 'EGP', timezone: 'Africa/Cairo' });
    const { rows } = await ctx.db.query<{ name: string }>(
      `SELECT name FROM expense_categories WHERE is_system UNION ALL SELECT name FROM income_sources WHERE is_system`,
    );
    expect(rows.map((r) => r.name)).toEqual(['جمعيات', 'عائد شهادات']);
  });

  it('stores and sums money exactly', async () => {
    const { rows } = await ctx.db.query<{ total: string }>(`SELECT (100.10::numeric(14,2) + 200.20::numeric(14,2)) AS total`);
    expect(rows[0]!.total).toBe('300.30');
  });

  it('enforces positive amounts and distinct transfer wallets at the database level', async () => {
    const a = await createWallet(ctx, 'أ');
    const b = await createWallet(ctx, 'ب');
    await expect(
      ctx.db.query(`INSERT INTO wallet_transfers (date, amount, from_wallet_id, to_wallet_id) VALUES ('2026-01-02', 10, $1, $1)`, [a]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      ctx.db.query(`INSERT INTO wallet_transfers (date, amount, from_wallet_id, to_wallet_id) VALUES ('2026-01-02', 0, $1, $2)`, [a, b]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('enforces foreign keys', async () => {
    await expect(
      ctx.db.query(
        `INSERT INTO expense_transactions (date, amount, wallet_id, category_id) VALUES ('2026-01-02', 10, 9999, 1)`,
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('maintains updated_at and writes an audit trail for changes', async () => {
    const id = await createWallet(ctx, 'محفظة', '100.00');
    const before = await ctx.db.query<{ updated_at: Date }>('SELECT updated_at FROM wallets WHERE id = $1', [id]);
    await ctx.patch(`/api/wallets/${id}`, { name: 'محفظة معدلة' });
    const after = await ctx.db.query<{ updated_at: Date }>('SELECT updated_at FROM wallets WHERE id = $1', [id]);
    expect(after.rows[0]!.updated_at.getTime()).toBeGreaterThanOrEqual(before.rows[0]!.updated_at.getTime());

    const audit = await ctx.db.query<{ action: string; old_data: { name: string }; new_data: { name: string } }>(
      `SELECT action, old_data, new_data FROM audit_log WHERE table_name = 'wallets' AND row_id = $1`,
      [id],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({ action: 'UPDATE', old_data: { name: 'محفظة' }, new_data: { name: 'محفظة معدلة' } });
  });
});
