'use strict';

const express = require('express');
const { db } = require('../db');
const { TOWNS, ACCOUNT_TYPES } = require('../constants');
const { clean, isHttpUrl } = require('../helpers');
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

router.post('/signup', rateLimit(10, 15 * 60 * 1000), (req, res) => {
  const values = {
    email: clean(req.body.email, 254).toLowerCase(),
    display_name: clean(req.body.display_name, 80),
    account_type: clean(req.body.account_type, 20),
    town: clean(req.body.town, 60),
  };
  const password = String(req.body.password || '');
  const errors = [];
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) errors.push('Enter a valid email address.');
  if (values.display_name.length < 2) errors.push('Name must be at least 2 characters.');
  if (!ACCOUNT_TYPES[values.account_type]) errors.push('Choose what kind of account you need.');
  if (values.town && !TOWNS.includes(values.town)) errors.push('Choose a town from the list.');
  if (password.length < 8) errors.push('Password must be at least 8 characters.');
  if (password !== String(req.body.password_confirm || '')) errors.push('Passwords do not match.');
  if (!req.body.terms) errors.push('Please agree to the community guidelines.');
  if (!errors.length && db.prepare('SELECT 1 FROM users WHERE email = ?').get(values.email)) {
    errors.push('An account with that email already exists. Try logging in.');
  }
  const next = safeNext(req.body.next);
  if (errors.length) {
    return res.status(400).render('auth/signup', { title: 'Sign up', values, errors, next });
  }
  const info = db
    .prepare('INSERT INTO users (email, password_hash, display_name, account_type, town) VALUES (?, ?, ?, ?, ?)')
    .run(values.email, hashPassword(password), values.display_name, values.account_type, values.town);
  createSession(res, Number(info.lastInsertRowid));
  setFlash(res, 'success', `Welcome to North West Live Music, ${values.display_name}! Finish your profile so people can find you.`);
  res.redirect(next !== '/' ? next : '/account');
});

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('auth/login', { title: 'Log in', email: '', error: null, next: safeNext(req.query.next) });
});

router.post('/login', rateLimit(20, 15 * 60 * 1000), (req, res) => {
  const email = clean(req.body.email, 254).toLowerCase();
  const password = String(req.body.password || '');
  const next = safeNext(req.body.next);
  const user = db.prepare('SELECT id, display_name, password_hash FROM users WHERE email = ?').get(email);
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).render('auth/login', { title: 'Log in', email, error: 'Email or password is incorrect.', next });
  }
  createSession(res, user.id);
  setFlash(res, 'success', `Welcome back, ${user.display_name}.`);
  res.redirect(next);
});

router.post('/logout', (req, res) => {
  destroySession(req, res);
  setFlash(res, 'info', 'You have been logged out.');
  res.redirect('/');
});

router.get('/account', requireLogin, (req, res) => {
  const values = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.render('auth/account', { title: 'Your account', values, errors: [] });
});

router.post('/account', requireLogin, (req, res) => {
  const values = {
    display_name: clean(req.body.display_name, 80),
    account_type: clean(req.body.account_type, 20),
    town: clean(req.body.town, 60),
    genres: clean(req.body.genres, 200),
    bio: clean(req.body.bio, 4000),
    website: clean(req.body.website, 300),
    capacity: req.body.capacity ? parseInt(req.body.capacity, 10) : null,
  };
  const errors = [];
  if (values.display_name.length < 2) errors.push('Name must be at least 2 characters.');
  if (!ACCOUNT_TYPES[values.account_type]) errors.push('Choose an account type.');
  if (values.town && !TOWNS.includes(values.town)) errors.push('Choose a town from the list.');
  if (!isHttpUrl(values.website)) errors.push('Website must start with http:// or https://');
  if (values.capacity !== null && (!Number.isFinite(values.capacity) || values.capacity < 1 || values.capacity > 100000)) {
    errors.push('Capacity must be a number between 1 and 100,000.');
  }
  if (errors.length) {
    return res.status(400).render('auth/account', { title: 'Your account', values: { ...values, email: req.user.email }, errors });
  }
  db.prepare(`UPDATE users SET display_name=?, account_type=?, town=?, genres=?, bio=?, website=?, capacity=? WHERE id=?`)
    .run(values.display_name, values.account_type, values.town, values.genres, values.bio, values.website,
      values.account_type === 'venue' ? values.capacity : null, req.user.id);
  setFlash(res, 'success', 'Profile saved.');
  res.redirect(`/u/${req.user.id}`);
});

router.post('/account/password', requireLogin, (req, res) => {
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  const next = String(req.body.new_password || '');
  if (!verifyPassword(String(req.body.current_password || ''), row.password_hash)) {
    setFlash(res, 'error', 'Current password is incorrect.');
  } else if (next.length < 8) {
    setFlash(res, 'error', 'New password must be at least 8 characters.');
  } else {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(next), req.user.id);
    setFlash(res, 'success', 'Password changed.');
  }
  res.redirect('/account');
});

router.post('/account/delete', requireLogin, (req, res) => {
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!verifyPassword(String(req.body.password || ''), row.password_hash)) {
    setFlash(res, 'error', 'Password incorrect, account not deleted.');
    return res.redirect('/account');
  }
  db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id);
  res.clearCookie('nwlm_sid', { path: '/' });
  setFlash(res, 'info', 'Your account and everything you posted has been deleted.');
  res.redirect('/');
});

module.exports = router;
