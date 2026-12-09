'use strict';

const express = require('express');
const { db } = require('../db');
const { TOWNS, ACCOUNT_TYPES } = require('../constants');
const { clean, today, likeTerm, numericParam } = require('../helpers');

const router = express.Router();
router.param('id', numericParam);

router.get('/', (req, res) => {
  const gigs = db.prepare(`
    SELECT id, title, lineup, venue_name, town, gig_date, start_time, price, genres
    FROM gigs WHERE gig_date >= ? ORDER BY gig_date, start_time LIMIT 6
  `).all(today());
  const listings = db.prepare(`
    SELECT id, title, price_pence, kind, town, category, image_url FROM listings
    WHERE status = 'active' ORDER BY created_at DESC, id DESC LIMIT 4
  `).all();
  const board = db.prepare(`
    SELECT b.id, b.kind, b.title, b.town, b.created_at, u.display_name AS author
    FROM board_posts b JOIN users u ON u.id = b.user_id WHERE b.closed = 0
    ORDER BY b.created_at DESC, b.id DESC LIMIT 4
  `).all();
  const threads = db.prepare(`
    SELECT t.id, t.title, t.last_post_at, c.name AS category,
      (SELECT COUNT(*) - 1 FROM forum_posts p WHERE p.thread_id = t.id) AS replies
    FROM forum_threads t JOIN forum_categories c ON c.id = t.category_id
    ORDER BY t.last_post_at DESC LIMIT 5
  `).all();
  const stats = db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM gigs WHERE gig_date >= :today) AS gigs,
      (SELECT COUNT(*) FROM users WHERE account_type = 'artist') AS artists,
      (SELECT COUNT(*) FROM users WHERE account_type = 'venue') AS venues,
      (SELECT COUNT(*) FROM listings WHERE status = 'active') AS listings
  `).get({ today: today() });
  res.render('home', { title: 'North West Live Music', gigs, listings, board, threads, stats, TOWNS });
});

router.get('/directory', (req, res) => {
  const filters = {
    q: clean(req.query.q, 100),
    type: ACCOUNT_TYPES[req.query.type] && req.query.type !== 'fan' ? req.query.type : '',
    town: TOWNS.includes(req.query.town) ? req.query.town : '',
  };
  const where = ["account_type != 'fan'"];
  const params = [];
  if (filters.type) { where.push('account_type = ?'); params.push(filters.type); }
  if (filters.town) { where.push('town = ?'); params.push(filters.town); }
  if (filters.q) {
    where.push("(display_name LIKE ? ESCAPE '\\' OR genres LIKE ? ESCAPE '\\' OR bio LIKE ? ESCAPE '\\')");
    const t = likeTerm(filters.q);
    params.push(t, t, t);
  }
  const members = db.prepare(`
    SELECT id, display_name, account_type, town, genres, bio, capacity,
      (SELECT COUNT(*) FROM gigs g WHERE g.user_id = users.id AND g.gig_date >= ?) AS upcoming
    FROM users WHERE ${where.join(' AND ')}
    ORDER BY display_name COLLATE NOCASE LIMIT 300
  `).all(today(), ...params);
  res.render('directory', { title: 'Directory', members, filters, TOWNS });
});

router.get('/u/:id', (req, res) => {
  const member = db.prepare(`
    SELECT id, display_name, account_type, town, genres, bio, website, capacity, created_at FROM users WHERE id = ?
  `).get(Number(req.params.id));
  if (!member) return res.status(404).render('error', { title: 'Not found', message: 'That member does not exist.' });
  const gigs = db.prepare(`SELECT * FROM gigs WHERE user_id = ? AND gig_date >= ? ORDER BY gig_date LIMIT 20`).all(member.id, today());
  const listings = db.prepare(`SELECT * FROM listings WHERE user_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 12`).all(member.id);
  const board = db.prepare(`SELECT * FROM board_posts WHERE user_id = ? AND closed = 0 ORDER BY created_at DESC LIMIT 10`).all(member.id);
  const postCount = db.prepare('SELECT COUNT(*) AS n FROM forum_posts WHERE user_id = ?').get(member.id).n;
  res.render('profile', { title: member.display_name, member, gigs, listings, board, postCount });
});

router.get('/guidelines', (req, res) => res.render('guidelines', { title: 'Community guidelines' }));

module.exports = router;
