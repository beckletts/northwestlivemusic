-- Photo uploads: gear listing photos, gig posters and profile pictures.
-- The files themselves live in Netlify Blobs (see src/storage.js); this table tracks who uploaded what.

CREATE TABLE uploads (
  key          TEXT PRIMARY KEY,
  user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  content_type TEXT NOT NULL,
  bytes        INTEGER NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX uploads_user ON uploads (user_id, created_at);

ALTER TABLE listings ADD COLUMN photos TEXT NOT NULL DEFAULT '';      -- comma-separated upload keys, first is the cover
ALTER TABLE gigs ADD COLUMN poster_key TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN avatar_key TEXT NOT NULL DEFAULT '';
