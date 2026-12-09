'use strict';

const express = require('express');
const { all, get, run } = require('../db');
const { clean, likeTerm, numericParam } = require('../helpers');
const { requireAdmin, setFlash, isAdminEmail } = require('../auth');
const { TARGETS, REASONS, banUser } = require('../moderation');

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

module.exports = router;
