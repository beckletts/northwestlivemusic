'use strict';

const crypto = require('node:crypto');
const { db } = require('./db');

const SESSION_COOKIE = 'nwlm_sid';
const CSRF_COOKIE = 'nwlm_csrf';
const SESSION_DAYS = 30;
const secure = process.env.NODE_ENV === 'production';

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  const [scheme, saltHex, hashHex] = String(stored).split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

const cookieOpts = (maxAgeMs) => ({
  httpOnly: true,
  sameSite: 'lax',
  secure,
  path: '/',
  ...(maxAgeMs ? { maxAge: maxAgeMs } : {}),
});

function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const ms = SESSION_DAYS * 24 * 60 * 60 * 1000;
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, userId, Date.now() + ms);
  res.cookie(SESSION_COOKIE, token, cookieOpts(ms));
}

function destroySession(req, res) {
  if (req.cookies[SESSION_COOKIE]) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(req.cookies[SESSION_COOKIE]);
  }
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}

const findSession = db.prepare(`
  SELECT u.id, u.email, u.display_name, u.account_type, u.town
  FROM sessions s JOIN users u ON u.id = s.user_id
  WHERE s.token = ? AND s.expires_at > ?
`);
const unreadStmt = db.prepare('SELECT COUNT(*) AS n FROM messages WHERE recipient_id = ? AND read_at IS NULL');

/** Populates req.cookies, req.user, CSRF token and shared template locals. */
function sessionMiddleware(req, res, next) {
  req.cookies = parseCookies(req.headers.cookie);

  const token = req.cookies[SESSION_COOKIE];
  req.user = token ? findSession.get(token, Date.now()) || null : null;

  let csrf = req.cookies[CSRF_COOKIE];
  if (!csrf || !/^[a-f0-9]{48}$/.test(csrf)) {
    csrf = crypto.randomBytes(24).toString('hex');
    res.cookie(CSRF_COOKIE, csrf, cookieOpts(365 * 24 * 60 * 60 * 1000));
  }
  req.csrfToken = csrf;

  let flash = null;
  if (req.cookies.nwlm_flash) {
    try {
      flash = JSON.parse(req.cookies.nwlm_flash);
    } catch {
      flash = null;
    }
    res.clearCookie('nwlm_flash', { path: '/' });
  }

  res.locals.currentUser = req.user;
  res.locals.csrfToken = csrf;
  res.locals.flash = flash;
  res.locals.unreadCount = req.user ? unreadStmt.get(req.user.id).n : 0;
  res.locals.path = req.path;
  next();
}

/** Double-submit-cookie CSRF check for every state-changing request. */
function csrfProtection(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const sent = (req.body && req.body._csrf) || req.get('x-csrf-token');
  const a = Buffer.from(String(sent || ''));
  const b = Buffer.from(req.csrfToken);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(403).render('error', { title: 'Forbidden', message: 'Your form expired. Go back, refresh the page and try again.' });
  }
  next();
}

function setFlash(res, type, text) {
  res.cookie('nwlm_flash', JSON.stringify({ type, text }), { ...cookieOpts(60 * 1000), httpOnly: true });
}

function requireLogin(req, res, next) {
  if (req.user) return next();
  setFlash(res, 'info', 'Please log in or sign up to do that.');
  const nextUrl = req.method === 'GET' ? req.originalUrl : '/';
  res.redirect(`/login?next=${encodeURIComponent(nextUrl)}`);
}

// Very small in-memory limiter for login / signup attempts.
const attempts = new Map();
function rateLimit(limit, windowMs) {
  return (req, res, next) => {
    if (process.env.NODE_ENV === 'test') return next();
    const key = `${req.path}:${req.ip}`;
    const now = Date.now();
    const rec = attempts.get(key);
    if (!rec || rec.reset < now) {
      attempts.set(key, { count: 1, reset: now + windowMs });
      return next();
    }
    rec.count += 1;
    if (rec.count > limit) {
      return res.status(429).render('error', { title: 'Slow down', message: 'Too many attempts. Please wait a few minutes and try again.' });
    }
    next();
  };
}

function purgeExpiredSessions() {
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
}

module.exports = {
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  sessionMiddleware,
  csrfProtection,
  requireLogin,
  setFlash,
  rateLimit,
  purgeExpiredSessions,
};
