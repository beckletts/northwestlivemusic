'use strict';

const express = require('express');
const { db, tx } = require('../db');
const { clean, numericParam } = require('../helpers');
const { requireLogin, setFlash } = require('../auth');

const router = express.Router();
router.param('id', numericParam);

const PAGE_SIZE = 30;

router.get('/', (req, res) => {
  const categories = db.prepare(`
    SELECT c.*,
      (SELECT COUNT(*) FROM forum_threads t WHERE t.category_id = c.id) AS thread_count,
      (SELECT COUNT(*) FROM forum_posts p JOIN forum_threads t ON t.id = p.thread_id WHERE t.category_id = c.id) AS post_count,
      (SELECT t.id FROM forum_threads t WHERE t.category_id = c.id ORDER BY t.last_post_at DESC LIMIT 1) AS latest_id,
      (SELECT t.title FROM forum_threads t WHERE t.category_id = c.id ORDER BY t.last_post_at DESC LIMIT 1) AS latest_title,
      (SELECT t.last_post_at FROM forum_threads t WHERE t.category_id = c.id ORDER BY t.last_post_at DESC LIMIT 1) AS latest_at
    FROM forum_categories c ORDER BY c.position
  `).all();
  const recent = db.prepare(`
    SELECT t.id, t.title, t.last_post_at, c.name AS category, c.slug,
      (SELECT COUNT(*) - 1 FROM forum_posts p WHERE p.thread_id = t.id) AS replies
    FROM forum_threads t JOIN forum_categories c ON c.id = t.category_id
    ORDER BY t.last_post_at DESC LIMIT 8
  `).all();
  res.render('forum/index', { title: 'Forum', categories, recent });
});

router.get('/c/:slug', (req, res) => {
  const category = db.prepare('SELECT * FROM forum_categories WHERE slug = ?').get(req.params.slug);
  if (!category) return res.status(404).render('error', { title: 'Not found', message: 'No such forum category.' });
  const threads = db.prepare(`
    SELECT t.*, u.display_name AS author,
      (SELECT COUNT(*) - 1 FROM forum_posts p WHERE p.thread_id = t.id) AS replies,
      (SELECT u2.display_name FROM forum_posts p2 JOIN users u2 ON u2.id = p2.user_id
         WHERE p2.thread_id = t.id ORDER BY p2.id DESC LIMIT 1) AS last_author
    FROM forum_threads t JOIN users u ON u.id = t.user_id
    WHERE t.category_id = ? ORDER BY t.last_post_at DESC LIMIT 100
  `).all(category.id);
  res.render('forum/category', { title: category.name, category, threads });
});

router.get('/c/:slug/new', requireLogin, (req, res) => {
  const category = db.prepare('SELECT * FROM forum_categories WHERE slug = ?').get(req.params.slug);
  if (!category) return res.status(404).render('error', { title: 'Not found', message: 'No such forum category.' });
  res.render('forum/new', { title: 'New thread', category, values: {}, errors: [] });
});

router.post('/c/:slug/new', requireLogin, (req, res) => {
  const category = db.prepare('SELECT * FROM forum_categories WHERE slug = ?').get(req.params.slug);
  if (!category) return res.status(404).render('error', { title: 'Not found', message: 'No such forum category.' });
  const values = { title: clean(req.body.title, 150), body: clean(req.body.body, 10000) };
  const errors = [];
  if (values.title.length < 5) errors.push('Thread title should be at least 5 characters.');
  if (values.body.length < 2) errors.push('Write something to start the conversation.');
  if (errors.length) return res.status(400).render('forum/new', { title: 'New thread', category, values, errors });
  const threadId = tx(() => {
    const info = db.prepare('INSERT INTO forum_threads (category_id, user_id, title) VALUES (?, ?, ?)').run(category.id, req.user.id, values.title);
    const id = Number(info.lastInsertRowid);
    db.prepare('INSERT INTO forum_posts (thread_id, user_id, body) VALUES (?, ?, ?)').run(id, req.user.id, values.body);
    return id;
  });
  res.redirect(`/forum/t/${threadId}`);
});

router.get('/t/:id', (req, res) => {
  const thread = db.prepare(`
    SELECT t.*, c.name AS category, c.slug FROM forum_threads t
    JOIN forum_categories c ON c.id = t.category_id WHERE t.id = ?
  `).get(Number(req.params.id));
  if (!thread) return res.status(404).render('error', { title: 'Not found', message: 'That thread does not exist.' });
  const total = db.prepare('SELECT COUNT(*) AS n FROM forum_posts WHERE thread_id = ?').get(thread.id).n;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, parseInt(req.query.page, 10) || 1));
  const posts = db.prepare(`
    SELECT p.*, u.display_name AS author, u.account_type AS author_type, u.town AS author_town,
      (SELECT COUNT(*) FROM forum_posts x WHERE x.user_id = u.id) AS author_posts
    FROM forum_posts p JOIN users u ON u.id = p.user_id
    WHERE p.thread_id = ? ORDER BY p.id LIMIT ? OFFSET ?
  `).all(thread.id, PAGE_SIZE, (page - 1) * PAGE_SIZE);
  res.render('forum/thread', { title: thread.title, thread, posts, page, pages });
});

router.post('/t/:id/reply', requireLogin, (req, res) => {
  const thread = db.prepare('SELECT id FROM forum_threads WHERE id = ?').get(Number(req.params.id));
  if (!thread) return res.status(404).render('error', { title: 'Not found', message: 'That thread does not exist.' });
  const body = clean(req.body.body, 10000);
  if (body.length < 2) {
    setFlash(res, 'error', 'Your reply was empty.');
    return res.redirect(`/forum/t/${thread.id}`);
  }
  tx(() => {
    db.prepare('INSERT INTO forum_posts (thread_id, user_id, body) VALUES (?, ?, ?)').run(thread.id, req.user.id, body);
    db.prepare("UPDATE forum_threads SET last_post_at = datetime('now') WHERE id = ?").run(thread.id);
  });
  const total = db.prepare('SELECT COUNT(*) AS n FROM forum_posts WHERE thread_id = ?').get(thread.id).n;
  res.redirect(`/forum/t/${thread.id}?page=${Math.ceil(total / PAGE_SIZE)}#latest`);
});

router.post('/p/:id/delete', requireLogin, (req, res) => {
  const post = db.prepare('SELECT * FROM forum_posts WHERE id = ?').get(Number(req.params.id));
  if (!post || post.user_id !== req.user.id) {
    return res.status(403).render('error', { title: 'Forbidden', message: 'You can only delete your own posts.' });
  }
  const first = db.prepare('SELECT MIN(id) AS id FROM forum_posts WHERE thread_id = ?').get(post.thread_id).id;
  if (first === post.id) {
    // Deleting the opening post removes the whole thread.
    db.prepare('DELETE FROM forum_threads WHERE id = ?').run(post.thread_id);
    setFlash(res, 'info', 'Thread deleted.');
    return res.redirect('/forum');
  }
  db.prepare('DELETE FROM forum_posts WHERE id = ?').run(post.id);
  setFlash(res, 'info', 'Post deleted.');
  res.redirect(`/forum/t/${post.thread_id}`);
});

module.exports = router;
