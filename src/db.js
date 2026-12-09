'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const DB_FILE = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'nwlm.sqlite');

if (DB_FILE !== ':memory:') {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
}

const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  account_type  TEXT NOT NULL CHECK (account_type IN ('artist','venue','promoter','fan')),
  town          TEXT NOT NULL DEFAULT '',
  genres        TEXT NOT NULL DEFAULT '',
  bio           TEXT NOT NULL DEFAULT '',
  website       TEXT NOT NULL DEFAULT '',
  capacity      INTEGER,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS gigs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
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
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS gigs_date ON gigs(gig_date);

CREATE TABLE IF NOT EXISTS board_posts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('acts-wanted','gig-wanted','member-wanted','services')),
  title      TEXT NOT NULL,
  town       TEXT NOT NULL DEFAULT '',
  genres     TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL,
  closed     INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS listings (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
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
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS forum_categories (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  position    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS forum_threads (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id  INTEGER NOT NULL REFERENCES forum_categories(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  last_post_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS forum_posts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id  INTEGER NOT NULL REFERENCES forum_threads(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS messages (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body         TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  read_at      TEXT
);
CREATE INDEX IF NOT EXISTS messages_pair ON messages(sender_id, recipient_id);
CREATE INDEX IF NOT EXISTS messages_recipient ON messages(recipient_id, read_at);
`);

const categories = [
  ['general', 'General Chat', 'Anything and everything about the North West music scene.', 1],
  ['gig-talk', 'Gig Talk', 'Shows you have been to, shows you are going to, reviews and recommendations.', 2],
  ['gear-talk', 'Gear Talk', 'Amps, pedals, PA, recording setups and repairs.', 3],
  ['venues-promoters', 'Venues & Promoters', 'Booking, door splits, backline and the business side of gigging.', 4],
  ['collaborations', 'Collaborations', 'Find bandmates, session players, producers and side projects.', 5],
  ['feedback', 'Site Feedback', 'Ideas and bug reports for North West Live Music.', 6],
];
const insertCat = db.prepare(
  'INSERT OR IGNORE INTO forum_categories (slug, name, description, position) VALUES (?, ?, ?, ?)'
);
for (const c of categories) insertCat.run(...c);

function tx(fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = { db, tx };
