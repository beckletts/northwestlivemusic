'use strict';

const express = require('express');
const { all, get, run } = require('../db');
const { clean, likeTerm, numericParam } = require('../helpers');
const { requireAdmin, setFlash, isAdminEmail } = require('../auth');
const { TARGETS, REASONS, banUser } = require('../moderation');
const { ukDay } = require('../analytics');
const { columnChart, barList } = require('../charts');
const { ACCOUNT_TYPES } = require('../constants');
const { sendDigestTo, DIGEST_USER } = require('../digest');
const { siteUrl } = require('../email');

const router = express.Router();
router.param('id', numericParam);
router.use(requireAdmin);

function readTarget(body) {
  const type = String(body.type || '');
  const id = /^\d{1,9}$/.test(String(body.id || '')) ? Number(body.id) : 0;
  return TARGETS[type] && id ? { type, id } : null;
}

const closeReports = (type, id, status, adminId) => run(`
  UPDATE reports SET status = ?, resolved_at = now(), resolved_by = ?
  WHERE target_type = ? AND target_id = ? AND status = 'open'
`, [status, adminId, type, id]);

router.get('/', async (req, res) => {
  const rows = await all(`
    SELECT r.*, u.display_name AS reporter FROM reports r LEFT JOIN users u ON u.id = r.reporter_id
    WHERE r.status = 'open' ORDER BY r.created_at LIMIT 500
  `);
  // One card per reported item, with every report about it.
  const groups = new Map();
  for (const r of rows) {
    const key = `${r.target_type}:${r.target_id}`;
    if (!groups.has(key)) groups.set(key, { type: r.target_type, id: r.target_id, reports: [] });
    groups.get(key).reports.push(r);
  }
  const items = [];
  for (const g of groups.values()) {
    const target = await TARGETS[g.type].load(g.id);
    if (!target) { // already deleted by its owner
      await closeReports(g.type, g.id, 'resolved', req.user.id);
      continue;
    }
    const owner = await get('SELECT id, display_name, email, banned_at FROM users WHERE id = ?', [target.user_id]);
    items.push({ ...g, target, owner, label: TARGETS[g.type].label, removable: Boolean(TARGETS[g.type].remove) });
  }
  const recent = await all(`
    SELECT r.target_type, r.target_id, r.reason, r.status, r.resolved_at, a.display_name AS admin
    FROM reports r LEFT JOIN users a ON a.id = r.resolved_by
    WHERE r.status <> 'open' ORDER BY r.resolved_at DESC LIMIT 20
  `);
  res.render('admin/index', { title: 'Admin', items, recent, REASONS, TARGETS });
});

router.post('/reports/dismiss', async (req, res) => {
  const t = readTarget(req.body);
  if (t) await closeReports(t.type, t.id, 'dismissed', req.user.id);
  setFlash(res, 'info', 'Report dismissed. Nothing was removed.');
  res.redirect('/admin');
});

router.post('/remove', async (req, res) => {
  const t = readTarget(req.body);
  if (!t || !TARGETS[t.type].remove) {
    return res.status(400).render('error', { title: 'Cannot remove', message: 'That cannot be removed here.' });
  }
  const target = await TARGETS[t.type].load(t.id);
  if (target) await TARGETS[t.type].remove(t.id);
  await closeReports(t.type, t.id, 'resolved', req.user.id);
  setFlash(res, 'success', target ? `${TARGETS[t.type].label} removed.` : 'That had already been deleted.');
  const listPage = { gig: '/gigs', listing: '/market', board: '/board', post: '/forum' }[t.type];
  res.redirect(req.body.back === 'admin' ? '/admin' : listPage);
});

async function loadMember(req, res) {
  const member = await get('SELECT id, email, display_name, banned_at FROM users WHERE id = ?', [Number(req.params.id)]);
  if (!member) { res.status(404).render('error', { title: 'Not found', message: 'That member does not exist.' }); return null; }
  return member;
}

router.post('/users/:id/ban', async (req, res) => {
  const member = await loadMember(req, res);
  if (!member) return;
  if (member.id === req.user.id || isAdminEmail(member.email)) {
    setFlash(res, 'error', 'Admins cannot be banned. Remove them from ADMIN_EMAILS first.');
    return res.redirect(`/u/${member.id}`);
  }
  const purge = req.body.purge === '1';
  await banUser(member.id, { purge });
  await closeReports('user', member.id, 'resolved', req.user.id);
  if (purge) {
    // Their content is gone, so reports about it are settled.
    await run(`UPDATE reports SET status = 'resolved', resolved_at = now(), resolved_by = ?
      WHERE status = 'open' AND NOT EXISTS (
        SELECT 1 FROM gigs WHERE reports.target_type = 'gig' AND gigs.id = reports.target_id
        UNION ALL SELECT 1 FROM listings WHERE reports.target_type = 'listing' AND listings.id = reports.target_id
        UNION ALL SELECT 1 FROM board_posts WHERE reports.target_type = 'board' AND board_posts.id = reports.target_id
        UNION ALL SELECT 1 FROM forum_posts WHERE reports.target_type = 'post' AND forum_posts.id = reports.target_id
        UNION ALL SELECT 1 FROM users WHERE reports.target_type = 'user' AND users.id = reports.target_id
      )`, [req.user.id]);
  }
  setFlash(res, 'success', `${member.display_name} is banned${purge ? ' and everything they posted has been removed' : ''}.`);
  res.redirect(req.body.back === 'admin' ? '/admin' : `/u/${member.id}`);
});

router.post('/users/:id/unban', async (req, res) => {
  const member = await loadMember(req, res);
  if (!member) return;
  await run('UPDATE users SET banned_at = NULL WHERE id = ?', [member.id]);
  setFlash(res, 'success', `${member.display_name} can log in again.`);
  res.redirect(req.body.back === 'users' ? '/admin/users' : `/u/${member.id}`);
});

router.get('/users', async (req, res) => {
  const q = clean(req.query.q, 100);
  const banned = req.query.banned === '1';
  const where = [];
  const params = [];
  if (q) { where.push("(display_name ILIKE ? ESCAPE '\\' OR email ILIKE ? ESCAPE '\\')"); params.push(likeTerm(q), likeTerm(q)); }
  if (banned) where.push('banned_at IS NOT NULL');
  const members = await all(`
    SELECT id, email, display_name, account_type, town, created_at, banned_at FROM users
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT 100
  `, params);
  res.render('admin/users', { title: 'Members · Admin', members, q, banned });
});

// ---- Stats ---------------------------------------------------------------

const RANGES = { 7: 'Last 7 days', 30: 'Last 30 days', 90: 'Last 90 days' };
const SECTIONS = [
  [/^\/$/, 'Homepage'], [/^\/gigs/, 'Gigs'], [/^\/market/, 'Gear'], [/^\/board/, 'Connect board'],
  [/^\/forum/, 'Forum'], [/^\/(directory|u\/)/, 'Bands & venues'], [/^\/messages/, 'Messages'],
  [/^\/(signup|login|forgot|account)/, 'Sign-up & account'], [/^\/guidelines/, 'Guidelines'],
];
const sectionOf = (path) => (SECTIONS.find(([re]) => re.test(path)) || [null, 'Other'])[1];

/** Every UK day from `days - 1` days ago to today, oldest first. */
function dayList(days) {
  const out = [];
  for (let i = days - 1; i >= 0; i -= 1) out.push(ukDay(new Date(Date.now() - i * 864e5)));
  return [...new Set(out)];
}
const dayLabel = (d, opts) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts });

/** Sends the admin their own weekly email now, to see what members get. */
router.post('/digest/preview', async (req, res) => {
  const me = await get(`SELECT ${DIGEST_USER} FROM users WHERE id = ?`, [req.user.id]);
  const sent = await sendDigestTo(me, siteUrl(req));
  setFlash(res, sent ? 'success' : 'info', sent
    ? `Preview of this week's email sent to ${me.email}.`
    : 'No upcoming gigs in the next week, so there was nothing to send. Members get no email in a week like that.');
  res.redirect('/admin/stats');
});

router.get('/stats', async (req, res) => {
  const range = RANGES[req.query.range] ? Number(req.query.range) : 30;
  const days = dayList(range);
  const from = days[0];
  const today = days[days.length - 1];
  const ukDate = "(created_at AT TIME ZONE 'Europe/London')::date";

  const [visitors, views, signups, pages, refs, totals, byType, towns, activity, members] = await Promise.all([
    all('SELECT day::text AS day, COUNT(*) AS n FROM daily_visitors WHERE day >= ? GROUP BY day', [from]),
    all('SELECT day::text AS day, SUM(views) AS n FROM page_views WHERE day >= ? GROUP BY day', [from]),
    all(`SELECT ${ukDate}::text AS day, COUNT(*) AS n FROM users WHERE ${ukDate} >= ? GROUP BY 1`, [from]),
    all('SELECT path, SUM(views) AS n FROM page_views WHERE day >= ? GROUP BY path ORDER BY n DESC', [from]),
    all('SELECT host, SUM(views) AS n FROM referrers WHERE day >= ? GROUP BY host ORDER BY n DESC LIMIT 10', [from]),
    get(`SELECT
      (SELECT COUNT(*) FROM users WHERE banned_at IS NULL) AS members,
      (SELECT COUNT(*) FROM reports WHERE status = 'open') AS open_reports,
      (SELECT COUNT(*) FROM gigs WHERE gig_date >= ?) AS upcoming_gigs,
      (SELECT COUNT(*) FROM listings WHERE status = 'active') AS active_listings`, [today]),
    all('SELECT account_type, COUNT(*) AS n FROM users WHERE banned_at IS NULL GROUP BY account_type'),
    all("SELECT town, COUNT(*) AS n FROM users WHERE banned_at IS NULL AND town <> '' GROUP BY town ORDER BY n DESC, town LIMIT 10"),
    get(`SELECT
      (SELECT COUNT(*) FROM gigs WHERE ${ukDate} >= ?) AS gigs,
      (SELECT COUNT(*) FROM listings WHERE ${ukDate} >= ?) AS listings,
      (SELECT COUNT(*) FROM board_posts WHERE ${ukDate} >= ?) AS board,
      (SELECT COUNT(*) FROM forum_threads WHERE ${ukDate} >= ?) AS threads,
      (SELECT COUNT(*) FROM forum_posts WHERE ${ukDate} >= ?) AS posts,
      (SELECT COUNT(*) FROM messages WHERE ${ukDate} >= ?) AS messages,
      (SELECT COUNT(*) FROM reports WHERE ${ukDate} >= ?) AS reports`, Array(7).fill(from)),
    get(`SELECT COUNT(*) AS n FROM users WHERE ${ukDate} >= ?`, [from]),
  ]);

  const byDay = (rows) => Object.fromEntries(rows.map((r) => [r.day, Number(r.n)]));
  const v = byDay(visitors);
  const pv = byDay(views);
  const su = byDay(signups);
  const series = days.map((d) => ({
    day: d,
    label: dayLabel(d, { weekday: 'short', day: 'numeric', month: 'short' }),
    short: dayLabel(d, { day: 'numeric', month: 'short' }),
    visitors: v[d] || 0,
    views: pv[d] || 0,
    signups: su[d] || 0,
  }));
  const sum = (k) => series.reduce((a, s) => a + s[k], 0);

  // Group page views by section, and find the most viewed items.
  const sections = new Map();
  for (const p of pages) sections.set(sectionOf(p.path), (sections.get(sectionOf(p.path)) || 0) + Number(p.n));
  const topIds = (re) => pages.map((p) => [re.exec(p.path), Number(p.n)]).filter(([mm]) => mm).slice(0, 8).map(([mm, n]) => ({ id: Number(mm[1]), n }));
  async function named(re, sql, url) {
    const ids = topIds(re);
    if (!ids.length) return [];
    const rows = await all(sql.replace('$IDS', ids.map(() => '?').join(',')), ids.map((i) => i.id));
    const names = Object.fromEntries(rows.map((r) => [r.id, r.name]));
    return ids.filter((i) => names[i.id]).map((i) => ({ name: names[i.id], url: url(i.id), n: i.n }));
  }
  const [topGigs, topListings, topThreads, topProfiles] = await Promise.all([
    named(/^\/gigs\/(\d+)$/, 'SELECT id, title AS name FROM gigs WHERE id IN ($IDS)', (id) => `/gigs/${id}`),
    named(/^\/market\/(\d+)$/, 'SELECT id, title AS name FROM listings WHERE id IN ($IDS)', (id) => `/market/${id}`),
    named(/^\/forum\/t\/(\d+)$/, 'SELECT id, title AS name FROM forum_threads WHERE id IN ($IDS)', (id) => `/forum/t/${id}`),
    named(/^\/u\/(\d+)$/, 'SELECT id, display_name AS name FROM users WHERE id IN ($IDS)', (id) => `/u/${id}`),
  ]);

  const email = await get('SELECT COUNT(*) FILTER (WHERE weekly_digest AND banned_at IS NULL) AS digest, (SELECT COUNT(*) FROM follows) AS follows FROM users');
  const totalViews = sum('views');
  const typeCounts = Object.fromEntries(byType.map((r) => [r.account_type, Number(r.n)]));
  res.render('admin/stats', {
    title: 'Stats · Admin',
    range,
    RANGES,
    series,
    tiles: {
      visitorsToday: v[today] || 0,
      avgVisitors: Math.round(sum('visitors') / days.length),
      views: totalViews,
      newMembers: members.n,
      members: totals.members,
      openReports: totals.open_reports,
      upcomingGigs: totals.upcoming_gigs,
      digestSubscribers: Number(email.digest),
      follows: Number(email.follows),
      activeListings: totals.active_listings,
    },
    visitorsChart: columnChart(series.map((s) => ({
      label: s.label, short: s.short, value: s.visitors, tip: `${s.views.toLocaleString('en-GB')} page views`,
    })), { title: 'Visitors per day' }),
    signupsChart: columnChart(series.map((s) => ({ label: s.label, short: s.short, value: s.signups })), { title: 'New members per day', height: 160 }),
    sectionsChart: barList([...sections].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value })), { title: 'Page views by section' }),
    typesChart: barList(Object.entries(ACCOUNT_TYPES).map(([k, label]) => ({ label, value: typeCounts[k] || 0 })), { title: 'Members by type' }),
    sections: [...sections].sort((a, b) => b[1] - a[1]),
    refs,
    towns,
    activity,
    top: { Gigs: topGigs, 'Gear listings': topListings, 'Forum threads': topThreads, Profiles: topProfiles },
  });
});

module.exports = router;
