import type { Migration } from './types';

/**
 * A credit card's look, set per card:
 * - color: a curated preset key or a #rrggbb colour of the user's own; NULL =
 *   the default look, so every existing card keeps exactly its current face.
 * - accent_color: optional #rrggbb for the chip and the face's accents.
 * - nickname: an optional short personal name shown under the card's name.
 * - network: optional (visa / mastercard / meeza / amex / other).
 * - number_display: how the masked number shows — only the last four digits
 *   are ever stored (last_four), never a full number, CVV or PIN.
 * Additive: nullable columns and one defaulted column; no existing row
 * changes. Same table, so Row Level Security and the existing grants cover
 * them.
 */
export const migration: Migration = {
  id: '0073_credit_card_appearance',
  sql: /* sql */ `
ALTER TABLE credit_cards
  ADD COLUMN nickname       TEXT CHECK (length(btrim(nickname)) BETWEEN 1 AND 40),
  ADD COLUMN network        TEXT CHECK (network IN ('visa', 'mastercard', 'meeza', 'amex', 'other')),
  ADD COLUMN color          TEXT CHECK (
    color IN ('violet', 'blue', 'teal', 'emerald', 'red', 'gold', 'graphite', 'solid_violet', 'solid_navy', 'solid_emerald', 'solid_graphite')
    OR color ~ '^#[0-9a-f]{6}$'
  ),
  ADD COLUMN accent_color   TEXT CHECK (accent_color ~ '^#[0-9a-f]{6}$'),
  ADD COLUMN number_display TEXT NOT NULL DEFAULT 'last_four' CHECK (number_display IN ('last_four', 'grouped', 'hidden'));
`,
};
