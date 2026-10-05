import type { Migration } from './types';

/**
 * Failed sign-in attempts, per client address, for throttling password
 * guessing. Kept in the database (not memory) because serverless instances
 * come and go and do not share memory. Rows are pruned after a day.
 */
export const migration: Migration = {
  id: '0012_login_attempts',
  sql: /* sql */ `
CREATE TABLE login_attempts (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  client       TEXT        NOT NULL,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_login_attempts_client ON login_attempts (client, attempted_at);
`,
};
