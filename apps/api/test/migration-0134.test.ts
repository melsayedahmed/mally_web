/**
 * Migration 0134 (bank message templates) on a database that already has records: it only adds one empty platform
 * table the app role may read and never write. No record, balance or figure changes.
 */
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate';
import { openTestDatabase, schemaBefore } from './helpers';

describe('migration 0134_sms_templates', () => {
  it('adds an empty read-only platform table; nothing else changes', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0134'));
    const tables = async () => (await db.query<{ t: string }>(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)).rows.map((r) => r.t);
    const before = await tables();
    expect(before).not.toContain('sms_templates');

    expect((await runMigrations(db)).applied).toEqual(['0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);

    // 0137, 0139, 0140 and 0141 (applied after it here) add market_index_readings, the «عم فلوس» tables, the subcategories and the app banners; 0148 the assistant's usage log.
    expect(await tables()).toEqual([...before, 'ai_usage', 'app_banners', 'expense_subcategories', 'fx_rates', 'market_index_readings', 'metal_prices', 'price_source_checks', 'sms_templates', 'stock_quotes', 'uncle_money_comments', 'uncle_money_settings'].sort());
    expect((await db.query('SELECT count(*)::int AS n FROM sms_templates')).rows[0]).toEqual({ n: 0 });
    const grants = await db.query<{ p: string }>(`SELECT privilege_type AS p FROM information_schema.role_table_grants WHERE grantee = 'pfm_app' AND table_name = 'sms_templates'`);
    expect(grants.rows).toEqual([{ p: 'SELECT' }]);
    // A template must name the amount.
    await expect(db.query(`INSERT INTO sms_templates (sender, direction, template) VALUES ('NBE', 'debit', 'تم خصم مبلغ جنيه')`)).rejects.toMatchObject({ code: '23514' });
  });
});
