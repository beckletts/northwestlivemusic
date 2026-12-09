'use strict';

const express = require('express');
const { db } = require('../db');
const { TOWNS, BOARD_KINDS } = require('../constants');
const { clean, likeTerm, numericParam } = require('../helpers');
const { requireLogin, setFlash } = require('../auth');

const router = express.Router();
router.param('id', numericParam);

router.get('/', (req, res) => {
  const filters = {
    q: clean(req.query.q, 100),
    kind: BOARD_KINDS[req.query.kind] ? req.query.kind : '',
    town: TOWNS.includes(req.query.town) ? req.query.town : '',
  };
  const where = ['b.closed = 0'];
  const params = [];
  if (filters.kind) { where.push('b.kind = ?'); params.push(filters.kind); }
  if (filters.town) { where.push('b.town = ?'); params.push(filters.town); }
  if (filters.q) {
    where.push("(b.title LIKE ? ESCAPE '\\' OR b.body LIKE ? ESCAPE '\\' OR b.genres LIKE ? ESCAPE '\\')");
    const t = likeTerm(filters.q);
    params.push(t, t, t);
  }
  const posts = db.prepare(`
    SELECT b.*, u.display_name AS author, u.account_type AS author_type
    FROM board_posts b JOIN users u ON u.id = b.user_id
    WHERE ${where.join(' AND ')}
    ORDER BY b.created_at DESC, b.id DESC LIMIT 200
  `).all(...params);
  res.render('board/index', { title: 'Connect board', posts, filters, TOWNS, BOARD_KINDS });
});

function postForm(body) {
  return {
    kind: clean(body.kind, 20),
    title: clean(body.title, 120),
    town: clean(body.town, 60),
    genres: clean(body.genres, 150),
    body: clean(body.body, 5000),
  };
}

function validate(v) {
  const errors = [];
  if (!BOARD_KINDS[v.kind]) errors.push('Choose a post type.');
  if (v.title.length < 5) errors.push('Title should be at least 5 characters.');
  if (v.town && !TOWNS.includes(v.town)) errors.push('Choose a town.');
  if (v.body.length < 20) errors.push('Tell people a bit more (at least 20 characters).');
  return errors;
}

function defaultKind(type) {
  return { venue: 'acts-wanted', promoter: 'acts-wanted', artist: 'gig-wanted' }[type] || 'member-wanted';
}

router.get('/new', requireLogin, (req, res) => {
  const me = db.prepare('SELECT account_type, town, genres FROM users WHERE id = ?').get(req.user.id);
  const values = { kind: BOARD_KINDS[req.query.kind] ? req.query.kind : defaultKind(me.account_type), town: me.town, genres: me.genres };
  res.render('board/form', { title: 'New board post', values, errors: [], TOWNS, BOARD_KINDS, action: '/board/new' });
});

router.post('/new', requireLogin, (req, res) => {
  const values = postForm(req.body);
  const errors = validate(values);
  if (errors.length) return res.status(400).render('board/form', { title: 'New board post', values, errors, TOWNS, BOARD_KINDS, action: '/board/new' });
  const info = db.prepare('INSERT INTO board_posts (user_id, kind, title, town, genres, body) VALUES (?, ?, ?, ?, ?, ?)')
    .run(req.user.id, values.kind, values.title, values.town, values.genres, values.body);
  setFlash(res, 'success', 'Posted to the connect board.');
  res.redirect(`/board/${info.lastInsertRowid}`);
});

function loadOwn(req, res) {
  const post = db.prepare('SELECT * FROM board_posts WHERE id = ?').get(Number(req.params.id));
  if (!post) { res.status(404).render('error', { title: 'Not found', message: 'That post does not exist.' }); return null; }
  if (post.user_id !== req.user.id) { res.status(403).render('error', { title: 'Forbidden', message: 'You can only change your own posts.' }); return null; }
  return post;
}

router.get('/:id', (req, res) => {
  const post = db.prepare(`
    SELECT b.*, u.display_name AS author, u.account_type AS author_type, u.town AS author_town, u.genres AS author_genres
    FROM board_posts b JOIN users u ON u.id = b.user_id WHERE b.id = ?
  `).get(Number(req.params.id));
  if (!post) return res.status(404).render('error', { title: 'Not found', message: 'That post does not exist.' });
  res.render('board/show', { title: post.title, post });
});

router.get('/:id/edit', requireLogin, (req, res) => {
  const post = loadOwn(req, res);
  if (!post) return;
  res.render('board/form', { title: 'Edit post', values: post, errors: [], TOWNS, BOARD_KINDS, action: `/board/${post.id}/edit` });
});

router.post('/:id/edit', requireLogin, (req, res) => {
  const post = loadOwn(req, res);
  if (!post) return;
  const values = postForm(req.body);
  const errors = validate(values);
  if (errors.length) return res.status(400).render('board/form', { title: 'Edit post', values, errors, TOWNS, BOARD_KINDS, action: `/board/${post.id}/edit` });
  db.prepare('UPDATE board_posts SET kind=?, title=?, town=?, genres=?, body=? WHERE id=?')
    .run(values.kind, values.title, values.town, values.genres, values.body, post.id);
  setFlash(res, 'success', 'Post updated.');
  res.redirect(`/board/${post.id}`);
});

router.post('/:id/close', requireLogin, (req, res) => {
  const post = loadOwn(req, res);
  if (!post) return;
  db.prepare('UPDATE board_posts SET closed = ? WHERE id = ?').run(post.closed ? 0 : 1, post.id);
  setFlash(res, 'success', post.closed ? 'Post re-opened.' : 'Post closed. It no longer shows on the board.');
  res.redirect(`/board/${post.id}`);
});

router.post('/:id/delete', requireLogin, (req, res) => {
  const post = loadOwn(req, res);
  if (!post) return;
  db.prepare('DELETE FROM board_posts WHERE id = ?').run(post.id);
  setFlash(res, 'info', 'Post deleted.');
  res.redirect('/board');
});

module.exports = router;
