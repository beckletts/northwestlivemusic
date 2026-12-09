'use strict';

const express = require('express');
const { all, get, run } = require('../db');
const { TOWNS, LISTING_KINDS, LISTING_CATEGORIES, CONDITIONS } = require('../constants');
const { clean, isHttpUrl, parsePrice, likeTerm, numericParam, readTown, townWhere } = require('../helpers');
const { requireLogin, setFlash } = require('../auth');

const router = express.Router();
router.param('id', numericParam);

const options = { TOWNS, LISTING_KINDS, LISTING_CATEGORIES, CONDITIONS };

router.get('/', async (req, res) => {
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
  if (filters.town) { const t = townWhere('l.town', filters.town); where.push(t.sql); params.push(...t.params); }
  if (filters.q) {
    where.push("(l.title ILIKE ? ESCAPE '\\' OR l.description ILIKE ? ESCAPE '\\')");
    const t = likeTerm(filters.q);
    params.push(t, t);
  }
  const order = {
    new: 'l.created_at DESC, l.id DESC',
    'price-asc': 'l.price_pence ASC NULLS LAST',
    'price-desc': 'l.price_pence DESC NULLS LAST',
  }[filters.sort];
  const listings = await all(`
    SELECT l.*, u.display_name AS seller
    FROM listings l JOIN users u ON u.id = l.user_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY ${order}
    LIMIT 200
  `, params);
  res.render('market/index', { title: 'Gear marketplace', listings, filters, ...options });
});

function listingForm(body) {
  return {
    kind: clean(body.kind, 10),
    category: clean(body.category, 40),
    title: clean(body.title, 120),
    price: clean(body.price, 20),
    condition: clean(body.condition, 20),
    ...townFields(body),
    description: clean(body.description, 5000),
    image_url: clean(body.image_url, 500),
  };
}

function townFields(body) {
  const { town, error } = readTown(body, { required: true });
  return { town, townError: error };
}

function validateListing(v) {
  const errors = [];
  if (!LISTING_KINDS[v.kind]) errors.push('Choose whether you are selling, wanting or swapping.');
  if (!LISTING_CATEGORIES.includes(v.category)) errors.push('Choose a category.');
  if (v.title.length < 3) errors.push('Give your listing a title.');
  if (v.condition && !CONDITIONS.includes(v.condition)) errors.push('Choose a condition.');
  if (v.townError) errors.push(v.town === 'Other' ? v.townError : 'Choose your town so buyers know where the item is.');
  const pence = parsePrice(v.price);
  if (Number.isNaN(pence)) errors.push('Price should be a number, e.g. 250 or 249.99');
  else if (pence !== null && pence > 100000000) errors.push('Price must be under £1,000,000.');
  if (v.kind === 'sale' && pence === null) errors.push('Add a price for items for sale (0 for free).');
  if (!isHttpUrl(v.image_url)) errors.push('Photo link must start with http:// or https://');
  return { errors, pence };
}

const listingValues = (v, pence) => [v.kind, v.category, v.title, pence, v.condition, v.town, v.description, v.image_url];

router.get('/new', requireLogin, async (req, res) => {
  const me = await get('SELECT town FROM users WHERE id = ?', [req.user.id]);
  res.render('market/form', { title: 'List an item', values: { kind: 'sale', town: me.town }, errors: [], action: '/market/new', ...options });
});

router.post('/new', requireLogin, async (req, res) => {
  const values = listingForm(req.body);
  const { errors, pence } = validateListing(values);
  if (errors.length) return res.status(400).render('market/form', { title: 'List an item', values, errors, action: '/market/new', ...options });
  const item = await get(`
    INSERT INTO listings (user_id, kind, category, title, price_pence, condition, town, description, image_url)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
  `, [req.user.id, ...listingValues(values, pence)]);
  setFlash(res, 'success', 'Your listing is live.');
  res.redirect(`/market/${item.id}`);
});

async function loadOwn(req, res) {
  const item = await get('SELECT * FROM listings WHERE id = ?', [Number(req.params.id)]);
  if (!item) { res.status(404).render('error', { title: 'Not found', message: 'That listing does not exist.' }); return null; }
  if (item.user_id !== req.user.id) { res.status(403).render('error', { title: 'Forbidden', message: 'You can only change your own listings.' }); return null; }
  return item;
}

router.get('/:id', async (req, res) => {
  const item = await get(`
    SELECT l.*, u.display_name AS seller, u.town AS seller_town, u.created_at AS seller_since
    FROM listings l JOIN users u ON u.id = l.user_id WHERE l.id = ?
  `, [Number(req.params.id)]);
  if (!item) return res.status(404).render('error', { title: 'Not found', message: 'That listing does not exist.' });
  const related = await all(`
    SELECT id, title, price_pence, kind, town, image_url, category FROM listings
    WHERE category = ? AND id != ? AND status = 'active' ORDER BY created_at DESC LIMIT 4
  `, [item.category, item.id]);
  res.render('market/show', { title: item.title, item, related });
});

router.get('/:id/edit', requireLogin, async (req, res) => {
  const item = await loadOwn(req, res);
  if (!item) return;
  const values = { ...item, price: item.price_pence === null ? '' : (item.price_pence / 100).toString() };
  res.render('market/form', { title: 'Edit listing', values, errors: [], action: `/market/${item.id}/edit`, ...options });
});

router.post('/:id/edit', requireLogin, async (req, res) => {
  const item = await loadOwn(req, res);
  if (!item) return;
  const values = listingForm(req.body);
  const { errors, pence } = validateListing(values);
  if (errors.length) return res.status(400).render('market/form', { title: 'Edit listing', values, errors, action: `/market/${item.id}/edit`, ...options });
  await run(
    'UPDATE listings SET kind=?, category=?, title=?, price_pence=?, condition=?, town=?, description=?, image_url=? WHERE id=?',
    [...listingValues(values, pence), item.id],
  );
  setFlash(res, 'success', 'Listing updated.');
  res.redirect(`/market/${item.id}`);
});

router.post('/:id/status', requireLogin, async (req, res) => {
  const item = await loadOwn(req, res);
  if (!item) return;
  const status = req.body.status === 'sold' ? 'sold' : 'active';
  await run('UPDATE listings SET status = ? WHERE id = ?', [status, item.id]);
  setFlash(res, 'success', status === 'sold' ? 'Marked as sold. Nice one!' : 'Listing re-activated.');
  res.redirect(`/market/${item.id}`);
});

router.post('/:id/delete', requireLogin, async (req, res) => {
  const item = await loadOwn(req, res);
  if (!item) return;
  await run('DELETE FROM listings WHERE id = ?', [item.id]);
  setFlash(res, 'info', 'Listing deleted.');
  res.redirect('/market');
});

module.exports = router;
