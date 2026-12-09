-- North West Live Music: initial schema.
-- Applied automatically by the app on first connect (see src/db.js).
-- Never edit a migration after it has been deployed; add a new file instead.

CREATE TABLE users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  account_type  TEXT NOT NULL CHECK (account_type IN ('artist','venue','promoter','fan')),
  town          TEXT NOT NULL DEFAULT '',
  genres        TEXT NOT NULL DEFAULT '',
  bio           TEXT NOT NULL DEFAULT '',
  website       TEXT NOT NULL DEFAULT '',
  capacity      INTEGER,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_unique ON users (lower(email));

CREATE TABLE sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL
);
CREATE INDEX sessions_expires ON sessions (expires_at);

CREATE TABLE gigs (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  lineup      TEXT NOT NULL DEFAULT '',
  venue_name  TEXT NOT NULL,
  town        TEXT NOT NULL,
  gig_date    TEXT NOT NULL,
  start_time  TEXT NOT NULL DEFAULT '',
  price       TEXT NOT NULL DEFAULT '',
  genres      TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  ticket_url  TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX gigs_date ON gigs (gig_date);
CREATE INDEX gigs_user ON gigs (user_id);

CREATE TABLE board_posts (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('acts-wanted','gig-wanted','member-wanted','services')),
  title      TEXT NOT NULL,
  town       TEXT NOT NULL DEFAULT '',
  genres     TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL,
  closed     INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX board_user ON board_posts (user_id);

CREATE TABLE listings (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('sale','wanted','swap')),
  category    TEXT NOT NULL,
  title       TEXT NOT NULL,
  price_pence INTEGER,
  condition   TEXT NOT NULL DEFAULT '',
  town        TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  image_url   TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','sold')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX listings_user ON listings (user_id);

CREATE TABLE forum_categories (
  id          SERIAL PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  position    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE forum_threads (
  id           SERIAL PRIMARY KEY,
  category_id  INTEGER NOT NULL REFERENCES forum_categories(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_post_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX threads_category ON forum_threads (category_id, last_post_at DESC);

CREATE TABLE forum_posts (
  id         SERIAL PRIMARY KEY,
  thread_id  INTEGER NOT NULL REFERENCES forum_threads(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX posts_thread ON forum_posts (thread_id, id);
CREATE INDEX posts_user ON forum_posts (user_id);

CREATE TABLE messages (
  id           SERIAL PRIMARY KEY,
  sender_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body         TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at      TIMESTAMPTZ
);
CREATE INDEX messages_pair ON messages (sender_id, recipient_id);
CREATE INDEX messages_recipient ON messages (recipient_id, read_at);

INSERT INTO forum_categories (slug, name, description, position) VALUES
  ('general', 'General Chat', 'Anything and everything about the North West music scene.', 1),
  ('gig-talk', 'Gig Talk', 'Shows you have been to, shows you are going to, reviews and recommendations.', 2),
  ('gear-talk', 'Gear Talk', 'Amps, pedals, PA, recording setups and repairs.', 3),
  ('venues-promoters', 'Venues & Promoters', 'Booking, door splits, backline and the business side of gigging.', 4),
  ('collaborations', 'Collaborations', 'Find bandmates, session players, producers and side projects.', 5),
  ('feedback', 'Site Feedback', 'Ideas and bug reports for North West Live Music.', 6)
ON CONFLICT (slug) DO NOTHING;
