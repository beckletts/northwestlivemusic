'use strict';

const express = require('express');
const { all, get, run } = require('../db');
const { requireLogin, setFlash } = require('../auth');
const { numericParam, today } = require('../helpers');
const { digestWeek } = require('../digest');

const router = express.Router();
router.param('id', numericParam);

const back = (req, fallback) => {
  const ref = String(req.get('referer') || '');
  try {
    const u = new URL(ref);
    if (u.host === req.get('host') && u.pathname.startsWith('/')) return u.pathname + u.search;
  } catch { /* ignore */ }
  return fallback;
};

router.post('/u/:id/follow', requireLogin, async (req, res) => {
  const id = Number(req.params.id);
  const member = await get('SELECT id, display_name FROM users WHERE id = ? AND banned_at IS NULL', [id]);
  if (!member) return res.status(404).render('error', { title: 'Not found', message: 'That member does not exist.' });
  if (member.id === req.user.id) {
    setFlash(res, 'error', "You can't follow yourself.");
    return res.redirect(`/u/${id}`);
  }
  const count = await get('SELECT COUNT(*) AS n FROM follows WHERE follower_id = ?', [req.user.id]);
  if (count.n >= 1000) {
    setFlash(res, 'error', 'You can follow up to 1,000 members.');
    return res.redirect(`/u/${id}`);
  }
  await run('INSERT INTO follows (follower_id, followee_id) VALUES (?, ?) ON CONFLICT DO NOTHING', [req.user.id, id]);
  setFlash(res, 'success', `You're following ${member.display_name}. We'll email you when they post a gig.`);
  res.redirect(back(req, `/u/${id}`));
});

router.post('/u/:id/unfollow', requireLogin, async (req, res) => {
  await run('DELETE FROM follows WHERE follower_id = ? AND followee_id = ?', [req.user.id, Number(req.params.id)]);
  setFlash(res, 'info', 'Unfollowed.');
  res.redirect(back(req, `/u/${req.params.id}`));
});

router.get('/following', requireLogin, async (req, res) => {
  const [people, gigs, me] = await Promise.all([
    all(`
      SELECT u.id, u.display_name, u.account_type, u.town, u.avatar_key,
        (SELECT COUNT(*) FROM gigs g WHERE g.user_id = u.id AND g.gig_date >= ?) AS upcoming
      FROM follows f JOIN users u ON u.id = f.followee_id
      WHERE f.follower_id = ? AND u.banned_at IS NULL
      ORDER BY lower(u.display_name)
    `, [today(), req.user.id]),
    all(`
      SELECT g.* FROM gigs g JOIN users u ON u.id = g.user_id
      WHERE g.user_id IN (SELECT followee_id FROM follows WHERE follower_id = ?) AND u.banned_at IS NULL AND g.gig_date >= ?
      ORDER BY g.gig_date, g.start_time LIMIT 60
    `, [req.user.id, today()]),
    get('SELECT weekly_digest, follow_alerts FROM users WHERE id = ?', [req.user.id]),
  ]);
  res.render('following', { title: 'Following', people, gigs, me });
});

/** One-click "send me the weekly email" from the gigs and following pages. */
router.post('/weekly-email', requireLogin, async (req, res) => {
  const on = req.body.on !== '0';
  const was = await get('SELECT weekly_digest FROM users WHERE id = ?', [req.user.id]);
  // Turning it on starts from next Thursday's email, not a catch-up one straight away.
  if (on && !was.weekly_digest) await run('UPDATE users SET weekly_digest = true, digest_week = ? WHERE id = ?', [digestWeek(), req.user.id]);
  else if (!on) await run('UPDATE users SET weekly_digest = false WHERE id = ?', [req.user.id]);
  setFlash(res, 'success', on ? "Done. You'll get the weekly gigs email every Thursday morning." : 'The weekly email is turned off.');
  res.redirect(back(req, '/gigs'));
});

// ---------------------------------------------------------------- unsubscribe links in emails
// Mounted before the CSRF check: the secret token in the link is what proves it's you,
// and mail apps' own "Unsubscribe" buttons POST here without a form.

const unsubscribe = express.Router();
const KINDS = {
  digest: { column: 'weekly_digest', label: 'the weekly gigs email' },
  alerts: { column: 'follow_alerts', label: 'new-gig alerts from people you follow' },
  messages: { column: 'email_notifications', label: 'emails about new messages' },
};

const tokenOk = (t) => /^[a-f0-9]{32}$/.test(t);

unsubscribe.get('/unsubscribe/:token', async (req, res) => {
  const kind = KINDS[req.query.type] ? req.query.type : 'digest';
  const user = tokenOk(req.params.token) ? await get('SELECT id FROM users WHERE email_token = ?', [req.params.token]) : null;
  res.set('X-Robots-Tag', 'noindex');
  if (!user) return res.status(404).render('error', { title: 'Link not recognised', message: 'This unsubscribe link is no longer valid. You can change your email settings on your account page.' });
  // Showing a button (rather than unsubscribing on GET) stops email link scanners unsubscribing people.
  res.render('unsubscribe', { title: 'Unsubscribe', token: req.params.token, kind, label: KINDS[kind].label, done: false });
});

unsubscribe.post('/unsubscribe/:token', async (req, res) => {
  const kind = KINDS[req.query.type] ? req.query.type : 'digest';
  const user = tokenOk(req.params.token)
    ? await get(`UPDATE users SET ${KINDS[kind].column} = false WHERE email_token = ? RETURNING id`, [req.params.token])
    : null;
  res.set('X-Robots-Tag', 'noindex');
  if (req.body['List-Unsubscribe'] === 'One-Click') return res.status(user ? 200 : 404).end();
  if (!user) return res.status(404).render('error', { title: 'Link not recognised', message: 'This unsubscribe link is no longer valid. You can change your email settings on your account page.' });
  res.render('unsubscribe', { title: 'Unsubscribed', token: req.params.token, kind, label: KINDS[kind].label, done: true });
});

module.exports = { router, unsubscribe };
