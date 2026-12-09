'use strict';

const express = require('express');
const { db } = require('../db');
const { clean, numericParam } = require('../helpers');
const { requireLogin, setFlash } = require('../auth');

const router = express.Router();
router.param('id', numericParam);
router.use(requireLogin);

router.get('/', (req, res) => {
  const me = req.user.id;
  const conversations = db.prepare(`
    WITH pairs AS (
      SELECT CASE WHEN sender_id = :me THEN recipient_id ELSE sender_id END AS other_id, MAX(id) AS last_id
      FROM messages WHERE sender_id = :me OR recipient_id = :me
      GROUP BY other_id
    )
    SELECT u.id AS other_id, u.display_name, u.account_type, m.body, m.created_at, m.sender_id,
      (SELECT COUNT(*) FROM messages x WHERE x.sender_id = u.id AND x.recipient_id = :me AND x.read_at IS NULL) AS unread
    FROM pairs p JOIN messages m ON m.id = p.last_id JOIN users u ON u.id = p.other_id
    ORDER BY m.id DESC
  `).all({ me });
  res.render('messages/index', { title: 'Messages', conversations });
});

function loadOther(req, res) {
  const other = db.prepare('SELECT id, display_name, account_type, town FROM users WHERE id = ?').get(Number(req.params.id));
  if (!other) { res.status(404).render('error', { title: 'Not found', message: 'That member does not exist.' }); return null; }
  if (other.id === req.user.id) { res.redirect('/messages'); return null; }
  return other;
}

const threadStmt = db.prepare(`
  SELECT id, sender_id, body, created_at FROM messages
  WHERE ((sender_id = :me AND recipient_id = :other) OR (sender_id = :other AND recipient_id = :me)) AND id > :after
  ORDER BY id LIMIT 500
`);
const markRead = db.prepare(`UPDATE messages SET read_at = datetime('now') WHERE sender_id = ? AND recipient_id = ? AND read_at IS NULL`);

router.get('/:id', (req, res) => {
  const other = loadOther(req, res);
  if (!other) return;
  const msgs = threadStmt.all({ me: req.user.id, other: other.id, after: 0 });
  markRead.run(other.id, req.user.id);
  res.locals.unreadCount = db.prepare('SELECT COUNT(*) AS n FROM messages WHERE recipient_id = ? AND read_at IS NULL').get(req.user.id).n;
  const about = clean(req.query.about, 200);
  res.render('messages/thread', { title: `Chat with ${other.display_name}`, other, msgs, about });
});

/** JSON endpoint polled by the chat page for new messages. */
router.get('/:id/poll', (req, res) => {
  const other = db.prepare('SELECT id FROM users WHERE id = ?').get(Number(req.params.id));
  if (!other) return res.status(404).json({ error: 'not found' });
  const after = Math.max(0, parseInt(req.query.after, 10) || 0);
  const msgs = threadStmt.all({ me: req.user.id, other: other.id, after });
  if (msgs.length) markRead.run(other.id, req.user.id);
  res.json({ messages: msgs.map((m) => ({ ...m, mine: m.sender_id === req.user.id })) });
});

router.post('/:id', (req, res) => {
  const other = loadOther(req, res);
  if (!other) return;
  const body = clean(req.body.body, 4000);
  const wantsJson = req.get('accept')?.includes('application/json');
  if (!body) {
    if (wantsJson) return res.status(400).json({ error: 'Message is empty' });
    setFlash(res, 'error', 'Message is empty.');
    return res.redirect(`/messages/${other.id}`);
  }
  const info = db.prepare('INSERT INTO messages (sender_id, recipient_id, body) VALUES (?, ?, ?)').run(req.user.id, other.id, body);
  if (wantsJson) return res.json({ ok: true, id: Number(info.lastInsertRowid) });
  res.redirect(`/messages/${other.id}#latest`);
});

module.exports = router;
