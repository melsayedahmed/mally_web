import type { Migration } from './types';

/**
 * The account's ledger currency and interface language.
 *
 * - settings.currency_code: any ISO 4217 code (it was EGP only). Every
 *   existing account stays EGP — no row is changed. Which codes are allowed
 *   (a circulating currency with two decimals) and when (only while the
 *   account has no financial records, so no amount silently changes
 *   meaning) is decided by the API from the ISO catalog.
 * - settings.language: 'ar' (default — every existing account) or 'en'.
 * - freelance projects, obligations and receipts, and the gold prices the
 *   user enters, record the account's currency (it was EGP only); existing
 *   rows keep EGP, which they are. (The stock market — EGX — stays EGP: its
 *   portfolios keep their EGP-only check; the API offers it to EGP accounts.)
 * Additive and backward compatible: defaults keep today's behaviour.
 */
export const migration: Migration = {
  id: '0068_account_currency_language',
  sql: /* sql */ `
ALTER TABLE settings DROP CONSTRAINT settings_currency_code_check;
ALTER TABLE settings ADD CONSTRAINT chk_settings_currency_code CHECK (currency_code ~ '^[A-Z]{3}$');
ALTER TABLE settings ADD COLUMN language TEXT NOT NULL DEFAULT 'ar' CHECK (language IN ('ar', 'en'));

ALTER TABLE freelance_projects DROP CONSTRAINT freelance_projects_currency_check;
ALTER TABLE freelance_projects ADD CONSTRAINT chk_freelance_projects_currency CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE freelance_obligations DROP CONSTRAINT freelance_obligations_currency_check;
ALTER TABLE freelance_obligations ADD CONSTRAINT chk_freelance_obligations_currency CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE freelance_receipts DROP CONSTRAINT freelance_receipts_currency_check;
ALTER TABLE freelance_receipts ADD CONSTRAINT chk_freelance_receipts_currency CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE gold_price_updates DROP CONSTRAINT gold_price_updates_currency_check;
ALTER TABLE gold_price_updates ADD CONSTRAINT chk_gold_price_updates_currency CHECK (currency ~ '^[A-Z]{3}$');

-- New rows record the inserting account's currency (EGP when it has no settings yet).
CREATE FUNCTION account_currency() RETURNS TEXT
LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT currency_code::text FROM settings WHERE user_id = app_user_id()), 'EGP')
$$;
ALTER TABLE freelance_projects ALTER COLUMN currency SET DEFAULT account_currency();
ALTER TABLE freelance_obligations ALTER COLUMN currency SET DEFAULT account_currency();
ALTER TABLE freelance_receipts ALTER COLUMN currency SET DEFAULT account_currency();
ALTER TABLE gold_price_updates ALTER COLUMN currency SET DEFAULT account_currency();
`,
};
