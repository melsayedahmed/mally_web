import type { Migration } from './types';

/**
 * Half turns for whole shares («دورين، كل دور نص فرد»).
 *
 * Until now the turns followed the shares alone: one whole turn per whole share, one half turn for a half
 * share (1 → [1]; 1.5 → [1, ½]). A member may instead hold a share as two half turns: they still pay one
 * share's installment each period, but collect half the pot in two different periods (1 share → [½, ½];
 * 2 shares → [1, ½, ½] or [½, ½, ½, ½]).
 *
 * associations.half_turns: how many of the member's turns are half turns. NULL = the default split above,
 * which every existing row keeps (no row is changed). When set, the rest of the shares must be whole:
 * shares − half_turns ÷ 2 is a whole number ≥ 0. The turns themselves (association_turns.weight, 1 or 0.5)
 * already allow any mix, so nothing else changes: the installment, the total and every payment, collection,
 * expense and income stay as they are.
 */
export const migration: Migration = {
  id: '0119_association_half_turns',
  sql: /* sql */ `
ALTER TABLE associations
  ADD COLUMN half_turns SMALLINT,
  ADD CONSTRAINT chk_associations_half_turns CHECK (
    half_turns IS NULL
    OR (half_turns BETWEEN 0 AND 240
        AND shares - half_turns * 0.5 >= 0
        AND shares - half_turns * 0.5 = trunc(shares - half_turns * 0.5))
  );
`,
};
