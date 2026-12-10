-- Following members, new-gig alerts and the weekly "gigs near you" email.

CREATE TABLE follows (
  follower_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followee_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_alert_at TIMESTAMPTZ,
  PRIMARY KEY (follower_id, followee_id),
  CHECK (follower_id <> followee_id)
);
CREATE INDEX follows_followee ON follows (followee_id);

-- New-gig alerts are on by default (you only get them for people you chose to follow).
ALTER TABLE users ADD COLUMN follow_alerts BOOLEAN NOT NULL DEFAULT true;
-- The weekly email is opt-in.
ALTER TABLE users ADD COLUMN weekly_digest BOOLEAN NOT NULL DEFAULT false;
-- The week (date of its Thursday) of the last weekly email sent, so each member gets one per week.
ALTER TABLE users ADD COLUMN digest_week TEXT NOT NULL DEFAULT '';
-- Secret for one-click unsubscribe links in emails.
ALTER TABLE users ADD COLUMN email_token TEXT NOT NULL DEFAULT md5(random()::text || clock_timestamp()::text || random()::text);
CREATE UNIQUE INDEX users_email_token ON users (email_token);
