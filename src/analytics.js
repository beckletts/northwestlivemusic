'use strict';

const crypto = require('node:crypto');
const { get, run } = require('./db');

/** Only real pages are counted (not scans for /wp-login.php and the like). Private pages are grouped. */
const PAGE = /^\/(?:|gigs|gigs\/\d+|market|market\/\d+|board|board\/\d+|forum|forum\/c\/[a-z0-9-]+|forum\/t\/\d+|directory|u\/\d+|signup|login|forgot|guidelines|messages|account)$/;
const BOT = /bot|crawl|spider|slurp|preview|monitor|fetch|curl|wget|python|java\/|go-http|headless|lighthouse|pingdom|uptime|facebookexternalhit|whatsapp|telegram|discord|slack|embedly|semrush|ahrefs/i;

/** Today's date in the UK, as YYYY-MM-DD. */
function ukDay(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

let saltCache = { day: null, salt: null };
async function saltFor(day) {
  if (saltCache.day === day) return saltCache.salt;
  await run('DELETE FROM analytics_salts WHERE day < ?', [day]);
  await run('INSERT INTO analytics_salts (day, salt) VALUES (?, ?) ON CONFLICT (day) DO NOTHING', [day, crypto.randomBytes(16).toString('hex')]);
  const row = await get('SELECT salt FROM analytics_salts WHERE day = ?', [day]);
  saltCache = { day, salt: row.salt };
  return row.salt;
}

function externalReferrer(req) {
  const ref = req.get('referer');
  if (!ref) return null;
  try {
    const host = new URL(ref).hostname.toLowerCase().replace(/^www\./, '');
    const own = String(req.hostname || '').toLowerCase().replace(/^www\./, '');
    if (!host || host === own || host === 'localhost' || host === '127.0.0.1') return null;
    return host.slice(0, 100);
  } catch {
    return null;
  }
}

/** Middleware: count the page view. Never blocks or breaks the page. */
async function trackPageView(req, res, next) {
  try {
    const ua = req.get('user-agent') || '';
    const prefetch = /prefetch|prerender/i.test(`${req.get('purpose') || ''} ${req.get('sec-purpose') || ''}`);
    if (req.method === 'GET' && PAGE.test(req.path) && !(req.user && req.user.is_admin) && ua && !BOT.test(ua) && !prefetch) {
      const day = ukDay();
      const salt = await saltFor(day);
      const visitor = crypto.createHash('sha256').update(`${salt}|${req.ip}|${ua}`).digest('hex').slice(0, 32);
      const ref = externalReferrer(req);
      await run(`
        WITH pv AS (
          INSERT INTO page_views (day, path, views) VALUES (?, ?, 1)
          ON CONFLICT (day, path) DO UPDATE SET views = page_views.views + 1
        ), v AS (
          INSERT INTO daily_visitors (day, visitor) VALUES (?, ?) ON CONFLICT DO NOTHING
        )${ref ? `, r AS (
          INSERT INTO referrers (day, host, views) VALUES (?, ?, 1)
          ON CONFLICT (day, host) DO UPDATE SET views = referrers.views + 1
        )` : ''}
        SELECT 1
      `, [day, req.path, day, visitor, ...(ref ? [day, ref] : [])]);
    }
  } catch (err) {
    console.error('Analytics error:', err.message);
  }
  next();
}

module.exports = { trackPageView, ukDay, _resetSaltCache: () => { saltCache = { day: null, salt: null }; } };
