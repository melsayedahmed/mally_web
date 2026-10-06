import type { Migration } from './types';

/**
 * Collection turns (أدوار الاستلام): one per share the member owns.
 *
 * A member with 2 shares collects twice — once per share, each time the pot
 * of one slot — so a single my_turn_number on the association is not enough.
 * association_turns holds each turn: which share (turn_number 1, 2, 3 …), its
 * period, and its weight (1 = a whole share; 0.5 = a half share, which
 * collects half the pot). A period is one collection slot, so an
 * association's turns never share a period.
 *
 * association_payouts.turn_id records which turn a payout collected (NULL for
 * payouts recorded before turns existed, which still count towards the total
 * collected). At most one payout per turn.
 *
 * Existing data: every association with my_turn_number gets that period as
 * its first (and only) turn, weight 1. my_turn_number stays, kept equal to the
 * first turn's period for older clients. No payment, payout, expense or date
 * is changed.
 */
export const migration: Migration = {
  id: '0026_association_turns',
  sql: /* sql */ `
CREATE TABLE association_turns (
  id             INTEGER      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER      NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  association_id INTEGER      NOT NULL,
  turn_number    SMALLINT     NOT NULL CHECK (turn_number BETWEEN 1 AND 120),
  period_number  SMALLINT     NOT NULL CHECK (period_number BETWEEN 1 AND 120),
  weight         NUMERIC(3,2) NOT NULL DEFAULT 1 CHECK (weight IN (0.5, 1)),
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT fk_association_turns_association FOREIGN KEY (user_id, association_id) REFERENCES associations (user_id, id) ON DELETE CASCADE,
  CONSTRAINT uq_association_turns_share UNIQUE (association_id, turn_number),
  CONSTRAINT uq_association_turns_period UNIQUE (association_id, period_number),
  CONSTRAINT uq_association_turns_user_id UNIQUE (user_id, id)
);
ALTER TABLE association_turns ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON association_turns USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, DELETE ON association_turns TO pfm_app;

ALTER TABLE association_payouts
  ADD COLUMN turn_id INTEGER,
  ADD CONSTRAINT fk_association_payouts_turn FOREIGN KEY (user_id, turn_id) REFERENCES association_turns (user_id, id);
CREATE UNIQUE INDEX uq_association_payouts_turn ON association_payouts (turn_id) WHERE turn_id IS NOT NULL;

-- Existing single turns become the first turn of their association.
INSERT INTO association_turns (user_id, association_id, turn_number, period_number, weight)
  SELECT user_id, id, 1, my_turn_number, 1 FROM associations WHERE my_turn_number IS NOT NULL;
`,
};
