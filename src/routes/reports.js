'use strict';

const express = require('express');
const { all, get } = require('../db');
const { clean } = require('../helpers');
const { requireLogin, setFlash, rateLimit, isAdminEmail } = require('../auth');
const { TARGETS, REASONS } = require('../moderation');
const { sendEmail, siteUrl } = require('../email');

const router = express.Router();

async function loadTarget(req, res, src) {
  const type = String(src.type || '');
  const id = /^\d{1,9}$/.test(String(src.id || '')) ? Number(src.id) : 0;
  const target = TARGETS[type] && id ? await TARGETS[type].load(id) : null;
  if (!target) {
    res.status(404).render('error', { title: 'Not found', message: 'That item no longer exists. It may already have been removed.' });
    return null;
  }
  if (target.user_id === req.user.id) {
    res.status(400).render('error', { title: 'That is yours', message: 'You cannot report your own posts. You can edit or delete them instead.' });
    return null;
  }
  return { type, id, target, label: TARGETS[type].label };
}

router.get('/report', requireLogin, async (req, res) => {
  const t = await loadTarget(req, res, req.query);
  if (!t) return;
  res.render('report', { title: 'Report', ...t, REASONS, values: { reason: '', details: '' }, error: null });
});

router.post('/report', requireLogin, rateLimit(20, 60 * 60 * 1000), async (req, res) => {
  const t = await loadTarget(req, res, req.body);
  if (!t) return;
  const values = { reason: clean(req.body.reason, 20), details: clean(req.body.details, 2000) };
  if (!REASONS[values.reason]) {
    return res.status(400).render('report', { title: 'Report', ...t, REASONS, values, error: 'Choose a reason.' });
  }
  const row = await get(`
    INSERT INTO reports (reporter_id, target_type, target_id, reason, details) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (reporter_id, target_type, target_id) WHERE status = 'open' DO NOTHING
    RETURNING id
  `, [req.user.id, t.type, t.id, values.reason, values.details]);

  if (row) await notifyAdmins(req, t, values);
  setFlash(res, 'success', 'Thanks. Your report has been sent to the site admins, who will take a look.');
  res.redirect(t.target.url);
});

/** Emails every admin about a new report (only if email is set up). */
async function notifyAdmins(req, t, values) {
  const emails = String(process.env.ADMIN_EMAILS || '').split(',').map((e) => e.trim()).filter((e) => isAdminEmail(e));
  if (!emails.length) return;
  const open = (await all("SELECT COUNT(*) AS n FROM reports WHERE status = 'open'"))[0].n;
  const text = [
    `${req.user.display_name} reported a ${t.label.toLowerCase()}: "${t.target.title}" by ${t.target.owner}.`,
    '',
    `Reason: ${REASONS[values.reason]}`,
    values.details ? `Details: ${values.details}` : null,
    '',
    `Review it: ${siteUrl(req)}/admin`,
    `There ${open === 1 ? 'is 1 open report' : `are ${open} open reports`}.`,
  ].filter((l) => l !== null).join('\n');
  await Promise.all(emails.map((to) => sendEmail({ to, subject: `New report: ${t.target.title}`.slice(0, 120), text })));
}

module.exports = router;
