'use strict';

const crypto = require('node:crypto');
const express = require('express');
const { get, run } = require('../db');
const { sendEmail, siteUrl } = require('../email');
const { checkHuman } = require('../spam');
const { applyPhotoField, deleteUploads, uploadsOf, photoList } = require('../uploads');
const { ACCOUNT_TYPES } = require('../constants');
const { clean, isHttpUrl, readTown } = require('../helpers');
const { readMusicLinks, savedLinks, MAX_LINKS } = require('../music');
const { digestWeek } = require('../digest');

const musicInputs = (body) => Array.from({ length: MAX_LINKS }, (_, i) => clean(body[`music_${i + 1}`], 600)).filter(Boolean);
const {
  hashPassword, verifyPassword, createSession, destroySession, requireLogin, setFlash, rateLimit,
} = require('../auth');

const router = express.Router();

/** Only allow same-site relative redirects after login. */
function safeNext(value) {
  const s = String(value || '');
  return s.startsWith('/') && !s.startsWith('//') && !s.startsWith('/\\') ? s : '/';
}

router.get('/signup', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('auth/signup', { title: 'Sign up', values: { account_type: req.query.type || 'artist' }, errors: [], next: safeNext(req.query.next) });
});

router.post('/signup', rateLimit(10, 15 * 60 * 1000), async (req, res) => {
  const values = {
    email: clean(req.body.email, 254).toLowerCase(),
    display_name: clean(req.body.display_name, 80),
    account_type: clean(req.body.account_type, 20),
    weekly_digest: Boolean(req.body.weekly_digest),
  };
  const town = readTown(req.body);
  values.town = town.town;
  const password = String(req.body.password || '');
  const errors = [];
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) errors.push('Enter a valid email address.');
  if (values.display_name.length < 2) errors.push('Name must be at least 2 characters.');
  if (!ACCOUNT_TYPES[values.account_type]) errors.push('Choose what kind of account you need.');
  if (town.error) errors.push(town.error);
  if (password.length < 8) errors.push('Password must be at least 8 characters.');
  if (password !== String(req.body.password_confirm || '')) errors.push('Passwords do not match.');
  if (!req.body.terms) errors.push('Please agree to the community guidelines.');
  if (!errors.length) {
    const bot = await checkHuman(req);
    if (bot) errors.push(bot);
  }
  if (!errors.length && await get('SELECT 1 FROM users WHERE lower(email) = lower(?)', [values.email])) {
    errors.push('An account with that email already exists. Try logging in.');
  }
  const next = safeNext(req.body.next);
  if (errors.length) {
    return res.status(400).render('auth/signup', { title: 'Sign up', values, errors, next });
  }
  let user;
  try {
    user = await get(
      'INSERT INTO users (email, password_hash, display_name, account_type, town, weekly_digest, digest_week) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id',
      [values.email, hashPassword(password), values.display_name, values.account_type, values.town, Boolean(req.body.weekly_digest), digestWeek()],
    );
  } catch (err) {
    if (err.code !== '23505') throw err; // unique violation: someone signed up with this email in the meantime
    return res.status(400).render('auth/signup', { title: 'Sign up', values, errors: ['An account with that email already exists. Try logging in.'], next });
  }
  await createSession(res, user.id);
  setFlash(res, 'success', `Welcome to North West Live Music, ${values.display_name}! Finish your profile so people can find you.`);
  res.redirect(next !== '/' ? next : '/account');
});

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('auth/login', { title: 'Log in', email: '', error: null, next: safeNext(req.query.next) });
});

router.post('/login', rateLimit(20, 15 * 60 * 1000), async (req, res) => {
  const email = clean(req.body.email, 254).toLowerCase();
  const password = String(req.body.password || '');
  const next = safeNext(req.body.next);
  const user = await get('SELECT id, display_name, password_hash, banned_at FROM users WHERE lower(email) = lower(?)', [email]);
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).render('auth/login', { title: 'Log in', email, error: 'Email or password is incorrect.', next });
  }
  if (user.banned_at) {
    return res.status(403).render('auth/login', { title: 'Log in', email, error: 'This account has been suspended for breaking the community guidelines.', next });
  }
  await createSession(res, user.id);
  setFlash(res, 'success', `Welcome back, ${user.display_name}.`);
  res.redirect(next);
});

router.post('/logout', async (req, res) => {
  await destroySession(req, res);
  setFlash(res, 'info', 'You have been logged out.');
  res.redirect('/');
});

router.get('/account', requireLogin, async (req, res) => {
  const values = await get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  values.music_inputs = savedLinks(values.music_links).map((l) => l.url);
  res.render('auth/account', { title: 'Your account', values, errors: [] });
});

router.post('/account', requireLogin, async (req, res) => {
  const values = {
    display_name: clean(req.body.display_name, 80),
    account_type: clean(req.body.account_type, 20),
    town: '',
    genres: clean(req.body.genres, 200),
    bio: clean(req.body.bio, 4000),
    website: clean(req.body.website, 300),
    capacity: req.body.capacity ? parseInt(req.body.capacity, 10) : null,
    email_notifications: Boolean(req.body.email_notifications),
    follow_alerts: Boolean(req.body.follow_alerts),
    weekly_digest: Boolean(req.body.weekly_digest),
  };
  const errors = [];
  if (values.display_name.length < 2) errors.push('Name must be at least 2 characters.');
  if (!ACCOUNT_TYPES[values.account_type]) errors.push('Choose an account type.');
  const town = readTown(req.body);
  values.town = town.town;
  if (town.error) errors.push(town.error);
  if (!isHttpUrl(values.website)) errors.push('Website must start with http:// or https://');
  const saved = await get('SELECT music_links, weekly_digest FROM users WHERE id = ?', [req.user.id]);
  const music = await readMusicLinks(req.body, saved.music_links);
  values.music_links = JSON.stringify(music.links);
  errors.push(...music.errors);
  if (values.capacity !== null && (!Number.isFinite(values.capacity) || values.capacity < 1 || values.capacity > 100000)) {
    errors.push('Capacity must be a number between 1 and 100,000.');
  }
  if (errors.length) {
    if (req.files?.avatar) errors.push('Your photo was not uploaded. Please choose it again.');
    const shown = { ...values, email: req.user.email, avatar_key: req.user.avatar_key, music_inputs: musicInputs(req.body) };
    return res.status(400).render('auth/account', { title: 'Your account', values: shown, errors });
  }
  const avatar = await applyPhotoField(req, 'avatar', photoList(req.user.avatar_key), 1);
  await run('UPDATE users SET display_name=?, account_type=?, town=?, genres=?, bio=?, website=?, capacity=?, email_notifications=?, avatar_key=?, music_links=? WHERE id=?', [
    values.display_name, values.account_type, values.town, values.genres, values.bio, values.website,
    values.account_type === 'venue' ? values.capacity : null, values.email_notifications, avatar.photos[0] || '', values.music_links, req.user.id,
  ]);
  await run('UPDATE users SET follow_alerts = ?, weekly_digest = ? WHERE id = ?', [values.follow_alerts, values.weekly_digest, req.user.id]);
  // Turning the weekly email on starts from next Thursday's, not a catch-up one straight away.
  if (values.weekly_digest && !saved.weekly_digest) await run('UPDATE users SET digest_week = ? WHERE id = ?', [digestWeek(), req.user.id]);
  await deleteUploads(avatar.removed);
  if (avatar.errors.length) setFlash(res, 'error', `Profile saved, but your photo was not added: ${avatar.errors.join(' ')}`);
  else setFlash(res, 'success', 'Profile saved.');
  res.redirect(`/u/${req.user.id}`);
});

router.post('/account/password', requireLogin, async (req, res) => {
  const row = await get('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
  const next = String(req.body.new_password || '');
  if (!verifyPassword(String(req.body.current_password || ''), row.password_hash)) {
    setFlash(res, 'error', 'Current password is incorrect.');
  } else if (next.length < 8) {
    setFlash(res, 'error', 'New password must be at least 8 characters.');
  } else {
    await run('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(next), req.user.id]);
    await run('DELETE FROM sessions WHERE user_id = ? AND token <> ?', [req.user.id, req.cookies.nwlm_sid]);
    setFlash(res, 'success', 'Password changed.');
  }
  res.redirect('/account');
});

// ---- Forgotten password -------------------------------------------------

const RESET_MINUTES = 60;
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

router.get('/forgot', (req, res) => {
  res.render('auth/forgot', { title: 'Reset your password', email: '', sent: false, error: null });
});

router.post('/forgot', rateLimit(5, 15 * 60 * 1000), async (req, res) => {
  const email = clean(req.body.email, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).render('auth/forgot', { title: 'Reset your password', email, sent: false, error: 'Enter a valid email address.' });
  }
  const bot = await checkHuman(req);
  if (bot) return res.status(400).render('auth/forgot', { title: 'Reset your password', email, sent: false, error: bot });

  const user = await get('SELECT id, email, display_name FROM users WHERE lower(email) = lower(?) AND banned_at IS NULL', [email]);
  if (user) {
    const token = crypto.randomBytes(32).toString('hex');
    await run('DELETE FROM password_resets WHERE user_id = ? OR expires_at < now()', [user.id]);
    await run(`INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, now() + interval '${RESET_MINUTES} minutes')`,
      [hashToken(token), user.id]);
    await sendEmail({
      to: user.email,
      subject: 'Reset your North West Live Music password',
      text: [
        `Hi ${user.display_name},`,
        '',
        'Someone (hopefully you) asked to reset your password. Use this link to choose a new one:',
        '',
        `${siteUrl(req)}/reset/${token}`,
        '',
        `The link works once and expires in ${RESET_MINUTES} minutes.`,
        "If you didn't ask for this, ignore this email and your password stays the same.",
      ].join('\n'),
    });
  }
  // Same answer whether or not the account exists, so this can't be used to find out who is a member.
  res.render('auth/forgot', { title: 'Reset your password', email, sent: true, error: null });
});

async function findReset(token) {
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  return get(`
    SELECT r.user_id, u.display_name FROM password_resets r JOIN users u ON u.id = r.user_id
    WHERE r.token_hash = ? AND r.expires_at > now() AND u.banned_at IS NULL
  `, [hashToken(token)]);
}

const expiredLink = (res) => res.status(400).render('error', {
  title: 'Link expired',
  message: 'That reset link has expired or has already been used. Ask for a new one from the log-in page.',
});

router.get('/reset/:token', async (req, res) => {
  const reset = await findReset(req.params.token);
  if (!reset) return expiredLink(res);
  res.render('auth/reset', { title: 'Choose a new password', token: req.params.token, name: reset.display_name, error: null });
});

router.post('/reset/:token', rateLimit(10, 15 * 60 * 1000), async (req, res) => {
  const reset = await findReset(req.params.token);
  if (!reset) return expiredLink(res);
  const password = String(req.body.password || '');
  let error = null;
  if (password.length < 8) error = 'Password must be at least 8 characters.';
  else if (password !== String(req.body.password_confirm || '')) error = 'Passwords do not match.';
  if (error) {
    return res.status(400).render('auth/reset', { title: 'Choose a new password', token: req.params.token, name: reset.display_name, error });
  }
  await run('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(password), reset.user_id]);
  // Log out everywhere else and make every outstanding reset link useless.
  await run('DELETE FROM sessions WHERE user_id = ?', [reset.user_id]);
  await run('DELETE FROM password_resets WHERE user_id = ?', [reset.user_id]);
  await createSession(res, reset.user_id);
  setFlash(res, 'success', 'Password changed. You are now logged in.');
  res.redirect('/');
});

router.post('/account/delete', requireLogin, async (req, res) => {
  const row = await get('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
  if (!verifyPassword(String(req.body.password || ''), row.password_hash)) {
    setFlash(res, 'error', 'Password incorrect, account not deleted.');
    return res.redirect('/account');
  }
  const photos = await uploadsOf(req.user.id);
  await run('DELETE FROM users WHERE id = ?', [req.user.id]);
  await deleteUploads(photos);
  res.clearCookie('nwlm_sid', { path: '/' });
  setFlash(res, 'info', 'Your account and everything you posted has been deleted.');
  res.redirect('/');
});

module.exports = router;
