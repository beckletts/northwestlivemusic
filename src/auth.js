'use strict';

const crypto = require('node:crypto');
const { get, run } = require('./db');

const SESSION_COOKIE = 'nwlm_sid';
const CSRF_COOKIE = 'nwlm_csrf';
const SESSION_DAYS = 30;
const isSecure = () => process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === '1';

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
  secure: isSecure(),
  path: '/',
  ...(maxAgeMs ? { maxAge: maxAgeMs } : {}),
});

async function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const ms = SESSION_DAYS * 24 * 60 * 60 * 1000;
  await run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)', [token, userId, Date.now() + ms]);
  await purgeExpiredSessions();
  res.cookie(SESSION_COOKIE, token, cookieOpts(ms));
}

async function destroySession(req, res) {
  if (req.cookies[SESSION_COOKIE]) {
    await run('DELETE FROM sessions WHERE token = ?', [req.cookies[SESSION_COOKIE]]);
  }
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}

const FIND_SESSION = `
  SELECT u.id, u.email, u.display_name, u.account_type, u.town, u.avatar_key, u.weekly_digest,
    (SELECT COUNT(*) FROM messages m WHERE m.recipient_id = u.id AND m.read_at IS NULL) AS unread
  FROM sessions s JOIN users u ON u.id = s.user_id
  WHERE s.token = ? AND s.expires_at > ? AND u.banned_at IS NULL
`;

/** Admins are named by email in the ADMIN_EMAILS environment variable (comma separated). */
function isAdminEmail(email) {
  const list = String(process.env.ADMIN_EMAILS || '').toLowerCase().split(',').map((e) => e.trim()).filter(Boolean);
  return Boolean(email) && list.includes(String(email).toLowerCase());
}

/** Populates req.cookies, req.user, CSRF token and shared template locals. */
async function sessionMiddleware(req, res, next) {
  req.cookies = parseCookies(req.headers.cookie);

  const token = req.cookies[SESSION_COOKIE];
  req.user = token && /^[a-f0-9]{64}$/.test(token) ? (await get(FIND_SESSION, [token, Date.now()])) || null : null;
  if (req.user) req.user.is_admin = isAdminEmail(req.user.email);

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
  res.locals.unreadCount = req.user ? req.user.unread : 0;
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

function requireAdmin(req, res, next) {
  if (req.user && req.user.is_admin) return next();
  if (!req.user) return requireLogin(req, res, next);
  res.status(403).render('error', { title: 'Forbidden', message: 'Only site admins can see that page.' });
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

async function purgeExpiredSessions() {
  await run('DELETE FROM sessions WHERE expires_at < ?', [Date.now()]);
}

module.exports = {
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  sessionMiddleware,
  csrfProtection,
  requireLogin,
  requireAdmin,
  isAdminEmail,
  setFlash,
  rateLimit,
  purgeExpiredSessions,
};
