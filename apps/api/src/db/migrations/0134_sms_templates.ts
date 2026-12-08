import type { Migration } from './types';

/**
 * Bank message templates (P2): how each bank writes its messages, taught by the administrator, so the Android app
 * (the direct-download build, when the user turned «رسائل البنك» on) reads them on the phone.
 *
 * - sms_templates: platform reference data, not any user's — the sender's name, money out or in, the currency, and
 *   the template: the bank's words with {amount}, {card}, {merchant} and {#} in place of a message's values. The
 *   message the administrator pasted is never stored, only the template made from it.
 * - The app role reads it (every signed-in phone downloads the active ones); only the administrator's routes write
 *   it, on the owner's connection, and each change is in security_events.
 *
 * Additive: one new empty table. No existing row changes.
 */
export const migration: Migration = {
  id: '0134_sms_templates',
  sql: `
CREATE TABLE sms_templates (
  id          SERIAL      PRIMARY KEY,
  sender      TEXT        NOT NULL CHECK (char_length(sender) BETWEEN 2 AND 40),
  direction   TEXT        NOT NULL CHECK (direction IN ('debit', 'credit')),
  currency    CHAR(3)     NOT NULL DEFAULT 'EGP' CHECK (currency IN ('EGP', 'USD', 'EUR', 'SAR', 'AED', 'GBP')),
  template    TEXT        NOT NULL CHECK (char_length(template) BETWEEN 10 AND 1000 AND position('{amount}' IN template) > 0),
  active      BOOLEAN     NOT NULL DEFAULT true,
  created_by  INTEGER     REFERENCES users (id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_sms_templates_template ON sms_templates (lower(sender), template);
CREATE TRIGGER trg_sms_templates_updated_at BEFORE UPDATE ON sms_templates FOR EACH ROW EXECUTE FUNCTION set_updated_at();

GRANT SELECT ON sms_templates TO pfm_app;
`,
};
