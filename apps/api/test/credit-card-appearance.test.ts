/**
 * A card's look (colour, accent, nickname, network, masked-number display):
 * saved per card and read back, the default for cards saved before colours
 * existed (migration 0073 changes no row), validation, an update that leaves a
 * field out keeping it, the card's wallet wearing its colour, and isolation
 * between accounts. Readability of every face is checked on the palette.
 */
import { CARD_COLOR_PRESETS, CARD_MIN_CONTRAST, DARK_INK, LIGHT_INK, cardLook, cardNumberText, contrastRatio, creditCardCreateSchema, creditCardUpdateSchema, mutedContrast } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { runMigrations } from '../src/db/migrate';
import { databaseForUser } from '../src/db/tenant';
import { TEST_PASSWORD, type TestContext, createTestContext, openTestDatabase, testPhone, schemaBefore } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const settings = (extra: Record<string, unknown> = {}) => ({ name: 'بطاقة أ', issuer: 'بنك مصر', lastFour: '4321', creditLimit: '30000', repaymentMode: 'purchase_days', repaymentDays: 55, ...extra });
const create = async (extra: Record<string, unknown> = {}) => {
  const res = await ctx.post('/api/credit-cards', { ...settings(extra), openingDate: '2025-01-01' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
};
const card = async (id: number) => (await ctx.get(`/api/credit-cards/${id}`)).body.data;
const walletColor = async (walletId: number) => (await ctx.get(`/api/wallets/${walletId}`)).body.data.color;

describe('saving a card’s look', () => {
  it('a card created without a look gets the default (the face every card had before colours existed)', async () => {
    const a = await create();
    expect(a).toMatchObject({ color: null, accentColor: null, nickname: null, network: null, numberDisplay: 'last_four' });
    expect(await walletColor(a.walletId)).toBe('#7c3aed');
  });

  it('each card keeps its own colour, accent, nickname, network and number display — after reloading too', async () => {
    const a = await create({ color: 'gold', accentColor: '#FBBF24', nickname: 'بطاقة السفر', network: 'visa', numberDisplay: 'grouped' });
    const b = await create({ name: 'بطاقة ب', color: '#1E40AF', network: 'meeza', numberDisplay: 'hidden' });
    expect(await card(a.id)).toMatchObject({ color: 'gold', accentColor: '#fbbf24', nickname: 'بطاقة السفر', network: 'visa', numberDisplay: 'grouped' });
    expect(await card(b.id)).toMatchObject({ color: '#1e40af', accentColor: null, nickname: null, network: 'meeza', numberDisplay: 'hidden' });
    const overview = (await ctx.get('/api/credit-cards')).body.data.cards;
    expect(overview.map((c: { color: string }) => c.color).sort()).toEqual(['#1e40af', 'gold']);
    // The card's wallet wears the card's colour.
    expect(await walletColor(a.walletId)).toBe(cardLook('gold').base);
    expect(await walletColor(b.walletId)).toBe('#1e40af');
  });

  it('editing changes the look; reset to default clears it; a field left out of an update is kept', async () => {
    const a = await create({ color: 'teal', accentColor: '#22d3ee', nickname: 'اليومية', network: 'mastercard', numberDisplay: 'grouped' });
    expect((await ctx.put(`/api/credit-cards/${a.id}`, settings({ color: 'red', nickname: 'المشتريات', network: 'amex', accentColor: '#ffffff', numberDisplay: 'last_four' }))).status).toBe(200);
    expect(await card(a.id)).toMatchObject({ color: 'red', nickname: 'المشتريات', network: 'amex', accentColor: '#ffffff', numberDisplay: 'last_four' });
    expect(await walletColor(a.walletId)).toBe(cardLook('red').base);

    // An older app that doesn't send the look never wipes it.
    expect((await ctx.put(`/api/credit-cards/${a.id}`, settings({ creditLimit: '35000' }))).status).toBe(200);
    expect(await card(a.id)).toMatchObject({ creditLimit: '35000.00', color: 'red', nickname: 'المشتريات', network: 'amex', accentColor: '#ffffff' });

    // Reset to default: '' / null clears.
    expect((await ctx.put(`/api/credit-cards/${a.id}`, settings({ color: '', accentColor: null, numberDisplay: 'last_four', nickname: '', network: null }))).status).toBe(200);
    expect(await card(a.id)).toMatchObject({ color: null, accentColor: null, nickname: null, network: null, numberDisplay: 'last_four' });
    expect(await walletColor(a.walletId)).toBe('#7c3aed');
  });

  it('changing the look never touches the card’s money', async () => {
    const a = await create({ color: 'blue' });
    const food = (await ctx.get('/api/categories')).body.data[0].id;
    expect((await ctx.post(`/api/credit-cards/${a.id}/purchases`, { date: '2026-10-01', amount: '1250.50', categoryId: food })).status).toBe(201);
    const before = (await card(a.id)).figures;
    expect((await ctx.put(`/api/credit-cards/${a.id}`, settings({ color: '#123456', network: 'visa' }))).status).toBe(200);
    expect((await card(a.id)).figures).toEqual(before);
  });
});

describe('what the settings form sends', () => {
  // The form validates with the shared schema and sends its output, which the API validates again.
  const statement = { name: 'بطاقة كشف', creditLimit: '50000', repaymentMode: 'statement', statementClosingDay: 20, dueRule: 'days_after_close', paymentDueDays: 15 };
  it.each([
    ['purchase days', settings({ color: 'emerald', nickname: 'اليومية' })],
    ['statement', { ...statement, color: '#123456', network: 'visa' }],
  ])('a %s card: the form’s parsed values are accepted when creating and editing (nothing fails silently)', async (_mode, input) => {
    const body = creditCardCreateSchema.parse({ ...input, openingDate: '2025-01-01' });
    expect(creditCardCreateSchema.parse(body)).toEqual(body);
    const res = await ctx.post('/api/credit-cards', body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const update = creditCardUpdateSchema.parse({ ...input, creditLimit: '60000', color: 'red' });
    expect(creditCardUpdateSchema.parse(update)).toEqual(update);
    const saved = await ctx.put(`/api/credit-cards/${res.body.data.id}`, update);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.data).toMatchObject({ creditLimit: '60000.00', color: 'red', repaymentMode: input.repaymentMode });
  });
});

describe('validation', () => {
  it('refuses an unknown colour, a malformed accent, an unknown network or display, and a long nickname — and saves nothing', async () => {
    const a = await create({ color: 'emerald' });
    for (const [field, value] of [
      ['color', 'pink'],
      ['color', '#12345'],
      ['color', 'url(javascript:alert(1))'],
      ['accentColor', 'red'],
      ['accentColor', '#zzzzzz'],
      ['network', 'diners'],
      ['numberDisplay', 'full'],
      ['nickname', 'ن'.repeat(41)],
    ] as const) {
      const res = await ctx.put(`/api/credit-cards/${a.id}`, settings({ [field]: value }));
      expect(res.status, `${field}=${value}`).toBe(400);
      expect(res.body.error.fields?.[field], `${field}=${value}`).toBeTruthy();
      expect((await ctx.post('/api/credit-cards', { ...settings({ name: 'بطاقة جديدة', [field]: value }), openingDate: '2025-01-01' })).status).toBe(400);
    }
    expect(await card(a.id)).toMatchObject({ color: 'emerald', network: null, nickname: null });
    expect((await ctx.get('/api/credit-cards')).body.data.cards).toHaveLength(1);
  });

  it('the database refuses a malformed look even past the API (defence in depth)', async () => {
    const a = await create();
    await expect(ctx.db.query("UPDATE credit_cards SET color = 'pink' WHERE id = $1", [a.id])).rejects.toThrow();
    await expect(ctx.db.query("UPDATE credit_cards SET accent_color = '#FFF' WHERE id = $1", [a.id])).rejects.toThrow();
    await expect(ctx.db.query("UPDATE credit_cards SET number_display = 'all' WHERE id = $1", [a.id])).rejects.toThrow();
  });

  it('never accepts a full card number — only the last four digits', async () => {
    expect((await ctx.post('/api/credit-cards', { ...settings({ lastFour: '4111111111111111' }), openingDate: '2025-01-01' })).status).toBe(400);
  });
});

describe('isolation', () => {
  it('another account can’t see or change a card’s look, and its own cards are unaffected', async () => {
    const a = await create({ color: 'gold', nickname: 'خاصة' });
    const other = await ctx.registerUser('look.b@example.com', testPhone());
    const as = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) => ctx.request(method, url, body, other.cookie);
    expect((await as('GET', `/api/credit-cards/${a.id}`)).status).toBe(404);
    expect((await as('PUT', `/api/credit-cards/${a.id}`, settings({ color: 'red' }))).status).toBe(404);
    const own = (await as('POST', '/api/credit-cards', { ...settings({ color: 'graphite' }), openingDate: '2025-01-01' })).body.data;
    expect(own.color).toBe('graphite');
    expect(await card(a.id)).toMatchObject({ color: 'gold', nickname: 'خاصة' });
    expect((await as('GET', '/api/credit-cards')).body.data.cards.map((c: { id: number }) => c.id)).toEqual([own.id]);
  });
});

describe('migration 0073', () => {
  it('cards saved before it keep their settings and get the default look; nothing else changes', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0073'));
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    const res = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm73@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
    const cookie = String(res.headers['set-cookie']).split(';')[0]!;
    const mine = databaseForUser(db, res.json().data.user.id);
    const call = async (method: 'GET', url: string, payload?: object) => (await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) })).json();
    // A card as the app stored it before 0073 (the old columns only).
    const wallet = await mine.query<{ id: number }>("INSERT INTO wallets (name, type, opening_balance, opening_date, color) VALUES ('بطاقة أ', 'card', -1500, '2025-01-01', '#7c3aed') RETURNING id");
    await mine.query(
      `INSERT INTO credit_cards (wallet_id, name, issuer, last_four, credit_limit, repayment_mode, repayment_days, initial_due_date)
       VALUES ($1, 'بطاقة أ', 'بنك مصر', '4321', 30000, 'purchase_days', 55, '2025-01-01')`,
      [wallet.rows[0]!.id],
    );
    const before = await mine.query('SELECT * FROM credit_cards ORDER BY id');
    expect(before.rows).toHaveLength(1);

    expect((await runMigrations(db)).applied).toEqual(['0073_credit_card_appearance', '0074_credit_card_deletion', '0075_wallet_order', '0076_silver', '0077_app_updates', '0078_app_releases', '0079_app_update_languages', '0080_billing', '0081_platform_wealth_silver', '0082_billing_period_fees', '0083_billing_telegram_url', '0084_billing_revenue_baseline', '0085_referrals', '0086_admin_support', '0087_assets', '0088_referral_paid_ladder', '0089_xp_price_rewards', '0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    const after = await mine.query('SELECT * FROM credit_cards ORDER BY id');
    const added = ['nickname', 'network', 'color', 'accent_color', 'number_display', 'deleted_at'];
    expect(after.rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !added.includes(k))))).toEqual(before.rows);
    expect(after.rows[0]).toMatchObject({ nickname: null, network: null, color: null, accent_color: null, number_display: 'last_four' });
    const [legacy] = (await call('GET', '/api/credit-cards')).data.cards;
    expect(legacy).toMatchObject({ name: 'بطاقة أ', issuer: 'بنك مصر', lastFour: '4321', creditLimit: '30000.00', color: null, accentColor: null, nickname: null, network: null, numberDisplay: 'last_four' });
    expect(legacy.figures.outstanding).toBe('1500.00');
    // Running again changes nothing.
    expect((await runMigrations(db)).applied).toEqual([]);
    await app.close();
    await db.close();
  });
});

describe('readability of every face', () => {
  const custom = ['#ffffff', '#000000', '#808080', '#777777', '#767676', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#00ffff', '#ff00ff', '#3b82f6', '#e11d48', '#fdba74', '#94a3b8', '#334155', '#16a34a'];
  it.each([...CARD_COLOR_PRESETS.map((p) => p.key), ...custom])('%s: name, issuer, nickname and number stay at least 4.5:1 on every colour stop', (color) => {
    const look = cardLook(color);
    expect([LIGHT_INK, DARK_INK]).toContain(look.ink);
    for (const stop of look.stops) {
      expect(contrastRatio(look.ink, stop)).toBeGreaterThanOrEqual(CARD_MIN_CONTRAST);
      expect(mutedContrast(stop, look.ink)).toBeGreaterThanOrEqual(CARD_MIN_CONTRAST);
    }
  });

  it('curated colours render exactly as listed (no readability correction needed); the default is the original violet', () => {
    for (const p of CARD_COLOR_PRESETS) expect(cardLook(p.key).stops).toEqual([...p.stops]);
    expect(cardLook(null).stops).toEqual(['#7c3aed', '#4f46e5', '#1e293b']);
    expect(cardLook('not-a-colour').preset).toBe('violet');
  });

  it('the masked number shows at most the last four digits', () => {
    expect(cardNumberText('4321', 'last_four')).toBe('•••• 4321');
    expect(cardNumberText('4321', 'grouped')).toBe('•••• •••• •••• 4321');
    expect(cardNumberText('4321', 'hidden')).toBeNull();
    expect(cardNumberText(null, 'last_four')).toBe('•••• ••••');
  });
});
