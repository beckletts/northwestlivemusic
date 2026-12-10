'use strict';

const express = require('express');
const { all, get, run, tx } = require('../db');
const { clean, numericParam } = require('../helpers');
const { requireLogin, setFlash } = require('../auth');

const { threadMeta } = require('../meta');

const router = express.Router();
router.param('id', numericParam);

const PAGE_SIZE = 30;

router.get('/', async (req, res) => {
  const [categories, recent] = await Promise.all([
    all(`
      SELECT c.*,
        (SELECT COUNT(*) FROM forum_threads t WHERE t.category_id = c.id) AS thread_count,
        (SELECT COUNT(*) FROM forum_posts p JOIN forum_threads t ON t.id = p.thread_id WHERE t.category_id = c.id) AS post_count,
        latest.id AS latest_id, latest.title AS latest_title, latest.last_post_at AS latest_at
      FROM forum_categories c
      LEFT JOIN LATERAL (
        SELECT t.id, t.title, t.last_post_at FROM forum_threads t
        WHERE t.category_id = c.id ORDER BY t.last_post_at DESC LIMIT 1
      ) latest ON true
      ORDER BY c.position
    `),
    all(`
      SELECT t.id, t.title, t.last_post_at, c.name AS category, c.slug,
        (SELECT COUNT(*) - 1 FROM forum_posts p WHERE p.thread_id = t.id) AS replies
      FROM forum_threads t JOIN forum_categories c ON c.id = t.category_id
      ORDER BY t.last_post_at DESC LIMIT 8
    `),
  ]);
  res.render('forum/index', { title: 'Forum', categories, recent });
});

const findCategory = (slug) => get('SELECT * FROM forum_categories WHERE slug = ?', [slug]);
const noCategory = (res) => res.status(404).render('error', { title: 'Not found', message: 'No such forum category.' });

router.get('/c/:slug', async (req, res) => {
  const category = await findCategory(req.params.slug);
  if (!category) return noCategory(res);
  const threads = await all(`
    SELECT t.*, u.display_name AS author,
      (SELECT COUNT(*) - 1 FROM forum_posts p WHERE p.thread_id = t.id) AS replies,
      (SELECT u2.display_name FROM forum_posts p2 JOIN users u2 ON u2.id = p2.user_id
         WHERE p2.thread_id = t.id ORDER BY p2.id DESC LIMIT 1) AS last_author
    FROM forum_threads t JOIN users u ON u.id = t.user_id
    WHERE t.category_id = ? ORDER BY t.last_post_at DESC LIMIT 100
  `, [category.id]);
  res.render('forum/category', { title: category.name, category, threads });
});

router.get('/c/:slug/new', requireLogin, async (req, res) => {
  const category = await findCategory(req.params.slug);
  if (!category) return noCategory(res);
  res.render('forum/new', { title: 'New thread', category, values: {}, errors: [] });
});

router.post('/c/:slug/new', requireLogin, async (req, res) => {
  const category = await findCategory(req.params.slug);
  if (!category) return noCategory(res);
  const values = { title: clean(req.body.title, 150), body: clean(req.body.body, 10000) };
  const errors = [];
  if (values.title.length < 5) errors.push('Thread title should be at least 5 characters.');
  if (values.body.length < 2) errors.push('Write something to start the conversation.');
  if (errors.length) return res.status(400).render('forum/new', { title: 'New thread', category, values, errors });
  const threadId = await tx(async (q) => {
    const thread = await q.get('INSERT INTO forum_threads (category_id, user_id, title) VALUES (?, ?, ?) RETURNING id', [category.id, req.user.id, values.title]);
    await q.run('INSERT INTO forum_posts (thread_id, user_id, body) VALUES (?, ?, ?)', [thread.id, req.user.id, values.body]);
    return thread.id;
  });
  res.redirect(`/forum/t/${threadId}`);
});

router.get('/t/:id', async (req, res) => {
  const thread = await get(`
    SELECT t.*, c.name AS category, c.slug,
      (SELECT COUNT(*) FROM forum_posts p WHERE p.thread_id = t.id) AS total
    FROM forum_threads t JOIN forum_categories c ON c.id = t.category_id WHERE t.id = ?
  `, [Number(req.params.id)]);
  if (!thread) return res.status(404).render('error', { title: 'Not found', message: 'That thread does not exist.' });
  const pages = Math.max(1, Math.ceil(thread.total / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, parseInt(req.query.page, 10) || 1));
  const posts = await all(`
    SELECT p.*, u.display_name AS author, u.account_type AS author_type, u.town AS author_town, u.avatar_key AS author_avatar,
      (SELECT COUNT(*) FROM forum_posts x WHERE x.user_id = u.id) AS author_posts
    FROM forum_posts p JOIN users u ON u.id = p.user_id
    WHERE p.thread_id = ? ORDER BY p.id LIMIT ? OFFSET ?
  `, [thread.id, PAGE_SIZE, (page - 1) * PAGE_SIZE]);
  const first = page === 1 ? posts[0] : await get('SELECT body FROM forum_posts WHERE thread_id = ? ORDER BY id LIMIT 1', [thread.id]);
  res.render('forum/thread', { title: thread.title, thread, posts, page, pages, meta: threadMeta(thread, first) });
});

router.post('/t/:id/reply', requireLogin, async (req, res) => {
  const thread = await get('SELECT id FROM forum_threads WHERE id = ?', [Number(req.params.id)]);
  if (!thread) return res.status(404).render('error', { title: 'Not found', message: 'That thread does not exist.' });
  const body = clean(req.body.body, 10000);
  if (body.length < 2) {
    setFlash(res, 'error', 'Your reply was empty.');
    return res.redirect(`/forum/t/${thread.id}`);
  }
  const total = await tx(async (q) => {
    await q.run('INSERT INTO forum_posts (thread_id, user_id, body) VALUES (?, ?, ?)', [thread.id, req.user.id, body]);
    await q.run('UPDATE forum_threads SET last_post_at = now() WHERE id = ?', [thread.id]);
    return (await q.get('SELECT COUNT(*) AS n FROM forum_posts WHERE thread_id = ?', [thread.id])).n;
  });
  res.redirect(`/forum/t/${thread.id}?page=${Math.ceil(total / PAGE_SIZE)}#latest`);
});

router.post('/p/:id/delete', requireLogin, async (req, res) => {
  const post = await get('SELECT * FROM forum_posts WHERE id = ?', [Number(req.params.id)]);
  if (!post || post.user_id !== req.user.id) {
    return res.status(403).render('error', { title: 'Forbidden', message: 'You can only delete your own posts.' });
  }
  const first = (await get('SELECT MIN(id) AS id FROM forum_posts WHERE thread_id = ?', [post.thread_id])).id;
  if (first === post.id) {
    // Deleting the opening post removes the whole thread.
    await run('DELETE FROM forum_threads WHERE id = ?', [post.thread_id]);
    setFlash(res, 'info', 'Thread deleted.');
    return res.redirect('/forum');
  }
  await run('DELETE FROM forum_posts WHERE id = ?', [post.id]);
  setFlash(res, 'info', 'Post deleted.');
  res.redirect(`/forum/t/${post.thread_id}`);
});

module.exports = router;
