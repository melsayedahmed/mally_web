import type { Migration } from './types';

/**
 * Profile photos: one per account, kept in the database like payment proofs
 * (the app has no file storage). The browser crops and shrinks the photo to a
 * small square before upload (which also drops its EXIF / location data); the
 * server checks the bytes are really a PNG, JPEG or WebP image and at most
 * 256 KB. Deleting the account deletes its photo.
 * Row Level Security (tenant_isolation) like every account table. No existing
 * table, column, row, policy, grant or trigger changes.
 */
export const migration: Migration = {
  id: '0103_user_avatars',
  sql: /* sql */ `
CREATE TABLE user_avatars (
  user_id      INTEGER     PRIMARY KEY DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  image        BYTEA       NOT NULL,
  content_type TEXT        NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp')),
  size         INTEGER     NOT NULL CHECK (size > 0 AND size <= 262144),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (octet_length(image) = size)
);
ALTER TABLE user_avatars ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON user_avatars USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
`,
};
