'use strict';

const express = require('express');
const { db } = require('../db');
const { TOWNS, LISTING_KINDS, LISTING_CATEGORIES, CONDITIONS } = require('../constants');
const { clean, isHttpUrl, parsePrice, likeTerm, numericParam } = require('../helpers');
const { requireLogin, setFlash } = require('../auth');

const router = express.Router();
router.param('id', numericParam);

const options = { TOWNS, LISTING_KINDS, LISTING_CATEGORIES, CONDITIONS };

router.get('/', (req, res) => {
  const filters = {
    q: clean(req.query.q, 100),
    kind: LISTING_KINDS[req.query.kind] ? req.query.kind : '',
    category: LISTING_CATEGORIES.includes(req.query.category) ? req.query.category : '',
    town: TOWNS.includes(req.query.town) ? req.query.town : '',
    sort: ['new', 'price-asc', 'price-desc'].includes(req.query.sort) ? req.query.sort : 'new',
    sold: req.query.sold === '1',
  };
  const where = [];
  const params = [];
  if (!filters.sold) where.push("l.status = 'active'");
  if (filters.kind) { where.push('l.kind = ?'); params.push(filters.kind); }
  if (filters.category) { where.push('l.category = ?'); params.push(filters.category); }
  if (filters.town) { where.push('l.town = ?'); params.push(filters.town); }
  if (filters.q) {
    where.push("(l.title LIKE ? ESCAPE '\\' OR l.description LIKE ? ESCAPE '\\')");
    const t = likeTerm(filters.q);
    params.push(t, t);
  }
  const order = {
    new: 'l.created_at DESC, l.id DESC',
    'price-asc': 'l.price_pence IS NULL, l.price_pence ASC',
    'price-desc': 'l.price_pence DESC',
  }[filters.sort];
  const listings = db.prepare(`
    SELECT l.*, u.display_name AS seller
    FROM listings l JOIN users u ON u.id = l.user_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY ${order}
    LIMIT 200
  `).all(...params);
  res.render('market/index', { title: 'Gear marketplace', listings, filters, ...options });
});

function listingForm(body) {
  return {
    kind: clean(body.kind, 10),
    category: clean(body.category, 40),
    title: clean(body.title, 120),
    price: clean(body.price, 20),
    condition: clean(body.condition, 20),
    town: clean(body.town, 60),
    description: clean(body.description, 5000),
    image_url: clean(body.image_url, 500),
  };
}

function validateListing(v) {
  const errors = [];
  if (!LISTING_KINDS[v.kind]) errors.push('Choose whether you are selling, wanting or swapping.');
  if (!LISTING_CATEGORIES.includes(v.category)) errors.push('Choose a category.');
  if (v.title.length < 3) errors.push('Give your listing a title.');
  if (v.condition && !CONDITIONS.includes(v.condition)) errors.push('Choose a condition.');
  if (!TOWNS.includes(v.town)) errors.push('Choose your town so buyers know where the item is.');
  const pence = parsePrice(v.price);
  if (Number.isNaN(pence)) errors.push('Price should be a number, e.g. 250 or 249.99');
  if (v.kind === 'sale' && pence === null) errors.push('Add a price for items for sale (0 for free).');
  if (!isHttpUrl(v.image_url)) errors.push('Photo link must start with http:// or https://');
  return { errors, pence };
}

router.get('/new', requireLogin, (req, res) => {
  const me = db.prepare('SELECT town FROM users WHERE id = ?').get(req.user.id);
  res.render('market/form', { title: 'List an item', values: { kind: 'sale', town: me.town }, errors: [], action: '/market/new', ...options });
});

router.post('/new', requireLogin, (req, res) => {
  const values = listingForm(req.body);
  const { errors, pence } = validateListing(values);
  if (errors.length) return res.status(400).render('market/form', { title: 'List an item', values, errors, action: '/market/new', ...options });
  const info = db.prepare(`
    INSERT INTO listings (user_id, kind, category, title, price_pence, condition, town, description, image_url)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(req.user.id, values.kind, values.category, values.title, pence, values.condition, values.town, values.description, values.image_url);
  setFlash(res, 'success', 'Your listing is live.');
  res.redirect(`/market/${info.lastInsertRowid}`);
});

function loadOwn(req, res) {
  const item = db.prepare('SELECT * FROM listings WHERE id = ?').get(Number(req.params.id));
  if (!item) { res.status(404).render('error', { title: 'Not found', message: 'That listing does not exist.' }); return null; }
  if (item.user_id !== req.user.id) { res.status(403).render('error', { title: 'Forbidden', message: 'You can only change your own listings.' }); return null; }
  return item;
}

router.get('/:id', (req, res) => {
  const item = db.prepare(`
    SELECT l.*, u.display_name AS seller, u.town AS seller_town, u.created_at AS seller_since
    FROM listings l JOIN users u ON u.id = l.user_id WHERE l.id = ?
  `).get(Number(req.params.id));
  if (!item) return res.status(404).render('error', { title: 'Not found', message: 'That listing does not exist.' });
  const related = db.prepare(`
    SELECT id, title, price_pence, kind, town, image_url, category FROM listings
    WHERE category = ? AND id != ? AND status = 'active' ORDER BY created_at DESC LIMIT 4
  `).all(item.category, item.id);
  res.render('market/show', { title: item.title, item, related });
});

router.get('/:id/edit', requireLogin, (req, res) => {
  const item = loadOwn(req, res);
  if (!item) return;
  const values = { ...item, price: item.price_pence === null ? '' : (item.price_pence / 100).toString() };
  res.render('market/form', { title: 'Edit listing', values, errors: [], action: `/market/${item.id}/edit`, ...options });
});

router.post('/:id/edit', requireLogin, (req, res) => {
  const item = loadOwn(req, res);
  if (!item) return;
  const values = listingForm(req.body);
  const { errors, pence } = validateListing(values);
  if (errors.length) return res.status(400).render('market/form', { title: 'Edit listing', values, errors, action: `/market/${item.id}/edit`, ...options });
  db.prepare(`
    UPDATE listings SET kind=?, category=?, title=?, price_pence=?, condition=?, town=?, description=?, image_url=? WHERE id=?
  `).run(values.kind, values.category, values.title, pence, values.condition, values.town, values.description, values.image_url, item.id);
  setFlash(res, 'success', 'Listing updated.');
  res.redirect(`/market/${item.id}`);
});

router.post('/:id/status', requireLogin, (req, res) => {
  const item = loadOwn(req, res);
  if (!item) return;
  const status = req.body.status === 'sold' ? 'sold' : 'active';
  db.prepare('UPDATE listings SET status = ? WHERE id = ?').run(status, item.id);
  setFlash(res, 'success', status === 'sold' ? 'Marked as sold. Nice one!' : 'Listing re-activated.');
  res.redirect(`/market/${item.id}`);
});

router.post('/:id/delete', requireLogin, (req, res) => {
  const item = loadOwn(req, res);
  if (!item) return;
  db.prepare('DELETE FROM listings WHERE id = ?').run(item.id);
  setFlash(res, 'info', 'Listing deleted.');
  res.redirect('/market');
});

module.exports = router;
