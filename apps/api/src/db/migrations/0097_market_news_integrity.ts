import type { Migration } from './types';

/**
 * News from connected sources (RSS feeds and listing pages) keeps, beside the
 * original headline and link, how far it can be trusted:
 * - language: ar / en;
 * - time_kind: publisher (the publisher's own publication time), feed_updated
 *   (the feed's update time) or sitemap (the sitemap's time, Cairo clock);
 * - integrity: whether the link leads to the article the headline describes
 *   (verified_match / likely_match / mismatch / unverifiable), checked_at, and
 *   final_url when the link led elsewhere.
 * All columns are nullable: rows of a licensed provider keep NULL (not
 * checked). Additive only; rollback = DROP INDEX + DROP COLUMN.
 */
export const migration: Migration = {
  id: '0097_market_news_integrity',
  sql: /* sql */ `
ALTER TABLE market_news
  ADD COLUMN language   TEXT CHECK (language IN ('ar', 'en')),
  ADD COLUMN time_kind  TEXT CHECK (time_kind IN ('publisher', 'feed_updated', 'sitemap')),
  ADD COLUMN integrity  TEXT CHECK (integrity IN ('verified_match', 'likely_match', 'mismatch', 'unverifiable')),
  ADD COLUMN final_url  TEXT CHECK (final_url ~ '^https?://' AND length(final_url) <= 2000),
  ADD COLUMN checked_at TIMESTAMPTZ;
CREATE INDEX idx_market_news_integrity ON market_news (integrity);
`,
};
