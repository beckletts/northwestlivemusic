'use strict';

const express = require('express');
const { all, get } = require('../db');
const { TOWNS, ACCOUNT_TYPES } = require('../constants');
const { clean, today, likeTerm, numericParam, townWhere } = require('../helpers');

const { profileMeta } = require('../meta');
const { savedLinks } = require('../music');

const router = express.Router();
router.param('id', numericParam);

router.get('/', async (req, res) => {
  const [gigs, listings, board, threads, stats] = await Promise.all([
    all(`
      SELECT id, title, lineup, venue_name, town, gig_date, start_time, price, genres
      FROM gigs WHERE gig_date >= ? ORDER BY gig_date, start_time LIMIT 6
    `, [today()]),
    all(`
      SELECT id, title, price_pence, kind, town, category, image_url, photos, status FROM listings
      WHERE status = 'active' ORDER BY created_at DESC, id DESC LIMIT 4
    `),
    all(`
      SELECT b.id, b.kind, b.title, b.town, b.created_at, u.display_name AS author
      FROM board_posts b JOIN users u ON u.id = b.user_id WHERE b.closed = 0
      ORDER BY b.created_at DESC, b.id DESC LIMIT 4
    `),
    all(`
      SELECT t.id, t.title, t.last_post_at, c.name AS category,
        (SELECT COUNT(*) - 1 FROM forum_posts p WHERE p.thread_id = t.id) AS replies
      FROM forum_threads t JOIN forum_categories c ON c.id = t.category_id
      ORDER BY t.last_post_at DESC LIMIT 5
    `),
    get(`
      SELECT
        (SELECT COUNT(*) FROM gigs WHERE gig_date >= ?) AS gigs,
        (SELECT COUNT(*) FROM users WHERE account_type IN ('artist', 'dj')) AS artists,
        (SELECT COUNT(*) FROM users WHERE account_type = 'venue') AS venues,
        (SELECT COUNT(*) FROM listings WHERE status = 'active') AS listings
    `, [today()]),
  ]);
  res.render('home', { title: 'North West Live Music', gigs, listings, board, threads, stats, TOWNS });
});

router.get('/directory', async (req, res) => {
  const filters = {
    q: clean(req.query.q, 100),
    type: ACCOUNT_TYPES[req.query.type] && req.query.type !== 'fan' ? req.query.type : '',
    town: TOWNS.includes(req.query.town) ? req.query.town : '',
  };
  const where = ["account_type != 'fan'", 'banned_at IS NULL'];
  const params = [today()];
  if (filters.type) { where.push('account_type = ?'); params.push(filters.type); }
  if (filters.town) { const t = townWhere('town', filters.town); where.push(t.sql); params.push(...t.params); }
  if (filters.q) {
    where.push("(display_name ILIKE ? ESCAPE '\\' OR genres ILIKE ? ESCAPE '\\' OR bio ILIKE ? ESCAPE '\\')");
    const t = likeTerm(filters.q);
    params.push(t, t, t);
  }
  const members = await all(`
    SELECT id, display_name, account_type, town, genres, bio, capacity, avatar_key,
      (SELECT COUNT(*) FROM gigs g WHERE g.user_id = users.id AND g.gig_date >= ?) AS upcoming
    FROM users WHERE ${where.join(' AND ')}
    ORDER BY lower(display_name) LIMIT 300
  `, params);
  res.render('directory', { title: 'Directory', members, filters, TOWNS });
});

router.get('/u/:id', async (req, res) => {
  const id = Number(req.params.id);
  const member = await get(
    'SELECT id, display_name, account_type, town, genres, bio, website, capacity, created_at, banned_at, avatar_key, music_links FROM users WHERE id = ?',
    [id],
  );
  if (member && member.banned_at && !req.user?.is_admin) {
    return res.status(404).render('error', { title: 'Account suspended', message: 'This account has been suspended.' });
  }
  if (!member) return res.status(404).render('error', { title: 'Not found', message: 'That member does not exist.' });
  const [gigs, listings, board, posts, followers, following] = await Promise.all([
    all('SELECT * FROM gigs WHERE user_id = ? AND gig_date >= ? ORDER BY gig_date LIMIT 20', [id, today()]),
    all("SELECT * FROM listings WHERE user_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 12", [id]),
    all('SELECT * FROM board_posts WHERE user_id = ? AND closed = 0 ORDER BY created_at DESC LIMIT 10', [id]),
    get('SELECT COUNT(*) AS n FROM forum_posts WHERE user_id = ?', [id]),
    get('SELECT COUNT(*) AS n FROM follows f JOIN users u ON u.id = f.follower_id WHERE f.followee_id = ? AND u.banned_at IS NULL', [id]),
    req.user ? get('SELECT 1 AS yes FROM follows WHERE follower_id = ? AND followee_id = ?', [req.user.id, id]) : null,
  ]);
  res.render('profile', { title: member.display_name, member, music: savedLinks(member.music_links), gigs, listings, board, postCount: posts.n, followerCount: followers.n, isFollowing: Boolean(following), meta: profileMeta(member, res.locals.siteUrl) });
});

router.get('/guidelines', (req, res) => res.render('guidelines', { title: 'Community guidelines' }));

router.get('/privacy', (req, res) => {
  const email = String(process.env.CONTACT_EMAIL || '').trim();
  res.render('privacy', {
    title: 'Privacy policy',
    contactEmail: /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email) ? email : '',
    owner: String(process.env.SITE_OWNER || '').trim().slice(0, 120),
    meta: { description: 'What North West Live Music collects about you, why, who we share it with and your rights.' },
  });
});

module.exports = router;
