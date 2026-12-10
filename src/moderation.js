'use strict';

const { get, run, tx } = require('./db');
const { deleteUploads, uploadsOf } = require('./uploads');

/**
 * Everything that can be reported. load() returns
 * { id, user_id, owner, title, excerpt, url } or undefined when it no longer exists.
 */
const TARGETS = {
  gig: {
    label: 'Gig',
    load: (id) => get(`SELECT g.id, g.user_id, u.display_name AS owner, g.title, g.description AS excerpt, '/gigs/' || g.id AS url
      FROM gigs g JOIN users u ON u.id = g.user_id WHERE g.id = ?`, [id]),
    remove: async (id) => {
      const row = await get('SELECT poster_key FROM gigs WHERE id = ?', [id]);
      await run('DELETE FROM gigs WHERE id = ?', [id]);
      if (row) await deleteUploads(row.poster_key);
    },
  },
  listing: {
    label: 'Gear listing',
    load: (id) => get(`SELECT l.id, l.user_id, u.display_name AS owner, l.title, l.description AS excerpt, '/market/' || l.id AS url
      FROM listings l JOIN users u ON u.id = l.user_id WHERE l.id = ?`, [id]),
    remove: async (id) => {
      const row = await get('SELECT photos FROM listings WHERE id = ?', [id]);
      await run('DELETE FROM listings WHERE id = ?', [id]);
      if (row) await deleteUploads(row.photos);
    },
  },
  board: {
    label: 'Connect board post',
    load: (id) => get(`SELECT b.id, b.user_id, u.display_name AS owner, b.title, b.body AS excerpt, '/board/' || b.id AS url
      FROM board_posts b JOIN users u ON u.id = b.user_id WHERE b.id = ?`, [id]),
    remove: (id) => run('DELETE FROM board_posts WHERE id = ?', [id]),
  },
  post: {
    label: 'Forum post',
    load: (id) => get(`SELECT p.id, p.user_id, u.display_name AS owner, t.title, p.body AS excerpt,
        '/forum/t/' || p.thread_id || '#post-' || p.id AS url
      FROM forum_posts p JOIN forum_threads t ON t.id = p.thread_id JOIN users u ON u.id = p.user_id WHERE p.id = ?`, [id]),
    // Removing a thread's opening post removes the whole thread, as when its author deletes it.
    remove: (id) => tx(async (db) => {
      const post = await db.get('SELECT thread_id FROM forum_posts WHERE id = ?', [id]);
      if (!post) return;
      const first = await db.get('SELECT MIN(id) AS id FROM forum_posts WHERE thread_id = ?', [post.thread_id]);
      if (first.id === id) await db.run('DELETE FROM forum_threads WHERE id = ?', [post.thread_id]);
      else await db.run('DELETE FROM forum_posts WHERE id = ?', [id]);
    }),
  },
  user: {
    label: 'Member',
    load: (id) => get(`SELECT id, id AS user_id, display_name AS owner, display_name AS title, bio AS excerpt, '/u/' || id AS url
      FROM users WHERE id = ?`, [id]),
    remove: null, // members are banned, not removed
  },
};

const REASONS = {
  spam: 'Spam or advertising',
  scam: 'Scam, fraud or a fake listing',
  abuse: 'Harassment, hate or abuse',
  inappropriate: 'Inappropriate or offensive',
  other: 'Something else',
};

/** Ban a member: block log-in and end their sessions. Optionally delete everything they posted. */
async function banUser(userId, { purge = false } = {}) {
  const photos = purge ? await uploadsOf(userId) : [];
  await tx(async (db) => {
    await db.run('UPDATE users SET banned_at = COALESCE(banned_at, now()) WHERE id = ?', [userId]);
    await db.run('DELETE FROM sessions WHERE user_id = ?', [userId]);
    await db.run('DELETE FROM password_resets WHERE user_id = ?', [userId]);
    if (purge) {
      await db.run('DELETE FROM gigs WHERE user_id = ?', [userId]);
      await db.run('DELETE FROM listings WHERE user_id = ?', [userId]);
      await db.run('DELETE FROM board_posts WHERE user_id = ?', [userId]);
      await db.run('DELETE FROM forum_threads WHERE user_id = ?', [userId]);
      await db.run('DELETE FROM forum_posts WHERE user_id = ?', [userId]);
      await db.run('DELETE FROM messages WHERE sender_id = ?', [userId]);
      await db.run("UPDATE users SET avatar_key = '' WHERE id = ?", [userId]);
    }
  });
  await deleteUploads(photos);
}

module.exports = { TARGETS, REASONS, banUser };
