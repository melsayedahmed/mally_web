import type { Migration } from './types';

/**
 * Certificate rate types: fixed, variable, floating or declining.
 *
 * - bank_certificates.rate_type: how the rate behaves over the term.
 *   annual_rate_percent stays the rate at issue (year 1 when declining).
 * - Floating certificates follow a reference rate plus a fixed margin:
 *   reference_rate_percent (at issue) and rate_margin_percent, set for
 *   floating certificates only, with annual_rate_percent = their sum.
 * - certificate_rate_changes: the rate in effect from each date after issue —
 *   the preset years of a declining certificate, or the changes recorded for
 *   a variable/floating one (with the reference rate they came from).
 *
 * Existing data: every certificate becomes 'fixed' (the column default) and
 * has no rate change, so its figures, schedule and received returns are
 * exactly as before. No amount or date is changed.
 */
export const migration: Migration = {
  id: '0028_certificate_rate_types',
  sql: /* sql */ `
ALTER TABLE bank_certificates
  ADD COLUMN rate_type TEXT NOT NULL DEFAULT 'fixed' CHECK (rate_type IN ('fixed', 'variable', 'floating', 'declining')),
  ADD COLUMN reference_rate_percent NUMERIC(7,4) CHECK (reference_rate_percent > 0 AND reference_rate_percent <= 100),
  ADD COLUMN rate_margin_percent NUMERIC(7,4) CHECK (rate_margin_percent > -100 AND rate_margin_percent < 100),
  ADD CONSTRAINT chk_bank_certificates_floating CHECK (
    CASE WHEN rate_type = 'floating'
      THEN reference_rate_percent IS NOT NULL AND rate_margin_percent IS NOT NULL
           AND annual_rate_percent = reference_rate_percent + rate_margin_percent
      ELSE reference_rate_percent IS NULL AND rate_margin_percent IS NULL
    END
  );

CREATE TABLE certificate_rate_changes (
  id                     INTEGER      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id                INTEGER      NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  certificate_id         INTEGER      NOT NULL,
  effective_date         DATE         NOT NULL,
  rate_percent           NUMERIC(7,4) NOT NULL CHECK (rate_percent > 0 AND rate_percent <= 100),
  reference_rate_percent NUMERIC(7,4) CHECK (reference_rate_percent > 0 AND reference_rate_percent <= 100),
  notes                  TEXT         CHECK (length(notes) <= 200),
  created_at             TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT fk_certificate_rate_changes_certificate FOREIGN KEY (user_id, certificate_id) REFERENCES bank_certificates (user_id, id) ON DELETE CASCADE,
  CONSTRAINT uq_certificate_rate_changes_date UNIQUE (certificate_id, effective_date),
  CONSTRAINT uq_certificate_rate_changes_user_id UNIQUE (user_id, id)
);
CREATE INDEX idx_certificate_rate_changes_user ON certificate_rate_changes (user_id);
ALTER TABLE certificate_rate_changes ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON certificate_rate_changes USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, DELETE ON certificate_rate_changes TO pfm_app;
`,
};
