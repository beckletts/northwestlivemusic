-- Privacy-friendly analytics: no cookies, nothing that identifies a person.
-- Visitors are counted per day with a hash of (daily random salt + IP + browser).
-- Each salt is deleted when its day is over, so hashes can't be linked across days or reversed.

CREATE TABLE page_views (
  day   DATE NOT NULL,
  path  TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, path)
);

CREATE TABLE daily_visitors (
  day     DATE NOT NULL,
  visitor TEXT NOT NULL,
  PRIMARY KEY (day, visitor)
);

CREATE TABLE referrers (
  day   DATE NOT NULL,
  host  TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, host)
);

CREATE TABLE analytics_salts (
  day  DATE PRIMARY KEY,
  salt TEXT NOT NULL
);
