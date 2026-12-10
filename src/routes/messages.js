'use strict';

const express = require('express');
const { all, get, run } = require('../db');
const { clean, numericParam } = require('../helpers');
const { requireLogin, setFlash } = require('../auth');
const { sendEmail, siteUrl } = require('../email');

const router = express.Router();
router.param('id', numericParam);
router.use(requireLogin);

router.get('/', async (req, res) => {
  const me = req.user.id;
  const conversations = await all(`
    WITH pairs AS (
      SELECT CASE WHEN sender_id = ? THEN recipient_id ELSE sender_id END AS other_id, MAX(id) AS last_id
      FROM messages WHERE sender_id = ? OR recipient_id = ?
      GROUP BY 1
    )
    SELECT u.id AS other_id, u.display_name, u.account_type, u.avatar_key, m.body, m.created_at, m.sender_id,
      (SELECT COUNT(*) FROM messages x WHERE x.sender_id = u.id AND x.recipient_id = ? AND x.read_at IS NULL) AS unread
    FROM pairs p JOIN messages m ON m.id = p.last_id JOIN users u ON u.id = p.other_id
    ORDER BY m.id DESC
  `, [me, me, me, me]);
  res.render('messages/index', { title: 'Messages', conversations });
});

async function loadOther(req, res) {
  const other = await get('SELECT id, display_name, account_type, town, avatar_key FROM users WHERE id = ?', [Number(req.params.id)]);
  if (!other) { res.status(404).render('error', { title: 'Not found', message: 'That member does not exist.' }); return null; }
  if (other.id === req.user.id) { res.redirect('/messages'); return null; }
  return other;
}

const thread = (me, other, after) => all(`
  SELECT id, sender_id, body, created_at FROM messages
  WHERE ((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?)) AND id > ?
  ORDER BY id LIMIT 500
`, [me, other, other, me, after]);

/** Marks messages from `other` to `me` as read and returns how many were updated. */
async function markRead(other, me) {
  const rows = await run('UPDATE messages SET read_at = now() WHERE sender_id = ? AND recipient_id = ? AND read_at IS NULL RETURNING id', [other, me]);
  return rows.length;
}

router.get('/:id', async (req, res) => {
  const other = await loadOther(req, res);
  if (!other) return;
  const msgs = await thread(req.user.id, other.id, 0);
  res.locals.unreadCount = Math.max(0, res.locals.unreadCount - (await markRead(other.id, req.user.id)));
  const about = clean(req.query.about, 200);
  res.render('messages/thread', { title: `Chat with ${other.display_name}`, other, msgs, about });
});

/** JSON endpoint polled by the chat page for new messages. */
router.get('/:id/poll', async (req, res) => {
  const other = await get('SELECT id FROM users WHERE id = ?', [Number(req.params.id)]);
  if (!other) return res.status(404).json({ error: 'not found' });
  const after = Math.max(0, parseInt(req.query.after, 10) || 0);
  const msgs = await thread(req.user.id, other.id, after);
  if (msgs.length) await markRead(other.id, req.user.id);
  res.json({ messages: msgs.map((m) => ({ ...m, mine: m.sender_id === req.user.id })) });
});

router.post('/:id', async (req, res) => {
  const other = await loadOther(req, res);
  if (!other) return;
  const body = clean(req.body.body, 4000);
  const wantsJson = req.get('accept')?.includes('application/json');
  if (!body) {
    if (wantsJson) return res.status(400).json({ error: 'Message is empty' });
    setFlash(res, 'error', 'Message is empty.');
    return res.redirect(`/messages/${other.id}`);
  }
  const msg = await get('INSERT INTO messages (sender_id, recipient_id, body) VALUES (?, ?, ?) RETURNING id', [req.user.id, other.id, body]);
  await notifyByEmail(req, other.id, body);
  if (wantsJson) return res.json({ ok: true, id: msg.id });
  res.redirect(`/messages/${other.id}#latest`);
});

/**
 * Email the recipient about a new message. To avoid one email per line of a chat,
 * only the first unread message from this sender triggers an email; once they
 * read the conversation the next new message emails them again.
 */
async function notifyByEmail(req, recipientId, body) {
  const recipient = await get(`
    SELECT email, display_name,
      (SELECT COUNT(*) FROM messages WHERE sender_id = ? AND recipient_id = users.id AND read_at IS NULL) AS unread
    FROM users WHERE id = ? AND email_notifications AND banned_at IS NULL
  `, [req.user.id, recipientId]);
  if (!recipient || recipient.unread !== 1) return;
  const preview = body.length > 300 ? `${body.slice(0, 300)}…` : body;
  const site = siteUrl(req);
  await sendEmail({
    to: recipient.email,
    subject: `New message from ${req.user.display_name}`,
    text: [
      `Hi ${recipient.display_name},`,
      '',
      `${req.user.display_name} sent you a message on North West Live Music:`,
      '',
      preview.split('\n').map((l) => `> ${l}`).join('\n'),
      '',
      `Read and reply: ${site}/messages/${req.user.id}`,
      '',
      `Don't want these emails? Turn them off on your account page: ${site}/account`,
    ].join('\n'),
  });
}

module.exports = router;
