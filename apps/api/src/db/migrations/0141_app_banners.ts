import type { Migration } from './types';

/**
 * App banners: the ticket-shaped card on the phone app's home, above «أحدث العمليات» (never on the web).
 *
 * - app_banners: platform content, not any user's — the administrator's words, colours, the days it shows, on/off,
 *   priority and where its button goes. A «ملخص السنة» banner (action 'year_review') also names its year, how many
 *   records open it and the words while it is locked.
 * - The app role reads it (every signed-in phone asks for the banner to show); only the administrator's routes
 *   write it, on the owner's connection, and each change is in security_events.
 * - Seeds one banner: «ملخص عام 2026 في مالي», from today to 31 January 2027, opening at 30 records.
 *
 * Additive: one new table. No existing row changes.
 */
export const migration: Migration = {
  id: '0141_app_banners',
  sql: /* sql */ `
CREATE TABLE app_banners (
  id               SERIAL      PRIMARY KEY,
  title            TEXT        NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 80),
  body             TEXT        CHECK (char_length(body) <= 200),
  cta_label        TEXT        CHECK (char_length(cta_label) <= 30),
  side_label       TEXT        CHECK (char_length(side_label) <= 12),
  background_color CHAR(7)     NOT NULL DEFAULT '#dcf05a' CHECK (background_color ~ '^#[0-9a-f]{6}$'),
  text_color       CHAR(7)     NOT NULL DEFAULT '#111111' CHECK (text_color ~ '^#[0-9a-f]{6}$'),
  accent_color     CHAR(7)     NOT NULL DEFAULT '#6b8a00' CHECK (accent_color ~ '^#[0-9a-f]{6}$'),
  action           TEXT        NOT NULL DEFAULT 'none' CHECK (action IN ('none', 'year_review', 'route', 'url')),
  action_target    TEXT        CHECK (char_length(action_target) <= 300),
  year             SMALLINT    CHECK (year BETWEEN 2020 AND 2100),
  min_transactions INTEGER     CHECK (min_transactions BETWEEN 0 AND 10000),
  locked_body      TEXT        CHECK (char_length(locked_body) <= 200),
  locked_cta_label TEXT        CHECK (char_length(locked_cta_label) <= 30),
  starts_on        DATE        NOT NULL,
  ends_on          DATE        NOT NULL,
  priority         INTEGER     NOT NULL DEFAULT 100 CHECK (priority BETWEEN 0 AND 1000),
  active           BOOLEAN     NOT NULL DEFAULT true,
  created_by       INTEGER     REFERENCES users (id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ck_app_banners_days CHECK (ends_on >= starts_on),
  CONSTRAINT ck_app_banners_year_review CHECK (action <> 'year_review' OR year IS NOT NULL),
  CONSTRAINT ck_app_banners_target CHECK (action NOT IN ('route', 'url') OR action_target IS NOT NULL)
);
CREATE INDEX idx_app_banners_showing ON app_banners (starts_on, ends_on) WHERE active;
CREATE TRIGGER trg_app_banners_updated_at BEFORE UPDATE ON app_banners FOR EACH ROW EXECUTE FUNCTION set_updated_at();

GRANT SELECT ON app_banners TO pfm_app;

INSERT INTO app_banners (title, body, cta_label, side_label, background_color, text_color, accent_color, action, year, min_transactions,
                         locked_body, locked_cta_label, starts_on, ends_on, priority)
VALUES ('ملخص عام 2026 في مالي', 'سنتك كلها في رحلة قصيرة: صرفت فين، وفرت كام، وإيه شخصيتك المالية.', 'شوف رحلتك', '2026',
        '#dcf05a', '#111111', '#6b8a00', 'year_review', 2026, 30,
        'فاضل {0} معاملة ونجهزهولك.', 'أضف معاملة', DATE '2026-12-21', DATE '2027-01-31', 100);
`,
};
