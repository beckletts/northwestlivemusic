'use strict';

const express = require('express');
const { all, get, run } = require('../db');
const { TOWNS, LISTING_KINDS, LISTING_CATEGORIES, CONDITIONS } = require('../constants');
const { clean, isHttpUrl, parsePrice, likeTerm, numericParam, readTown, townWhere } = require('../helpers');
const { requireLogin, setFlash } = require('../auth');
const { applyPhotoField, deleteUploads, photoList } = require('../uploads');

const { listingMeta } = require('../meta');

const MAX_PHOTOS = 4;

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
  return { errors, pence };
}

const listingValues = (v, pence) => [v.kind, v.category, v.title, pence, v.condition, v.town, v.description];

/** Flash any photos that could not be saved, then go to the listing. */
function finish(res, id, message, photoErrors) {
  if (photoErrors.length) setFlash(res, 'error', `${message} But some photos were not added: ${photoErrors.join(' ')}`);
  else setFlash(res, 'success', message);
  res.redirect(`/market/${id}`);
}
const photosNote = 'Your photos were not uploaded. Please choose them again.';

router.get('/new', requireLogin, async (req, res) => {
  const me = await get('SELECT town FROM users WHERE id = ?', [req.user.id]);
  res.render('market/form', { title: 'List an item', values: { kind: 'sale', town: me.town }, errors: [], action: '/market/new', ...options });
});

router.post('/new', requireLogin, async (req, res) => {
  const values = listingForm(req.body);
  const { errors, pence } = validateListing(values);
  if (errors.length) {
    if (req.files?.photos) errors.push(photosNote);
    return res.status(400).render('market/form', { title: 'List an item', values, errors, action: '/market/new', ...options });
  }
  const photo = await applyPhotoField(req, 'photos', [], MAX_PHOTOS);
  const item = await get(`
    INSERT INTO listings (user_id, kind, category, title, price_pence, condition, town, description, photos)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
  `, [req.user.id, ...listingValues(values, pence), photo.photos.join(',')]);
  finish(res, item.id, 'Your listing is live.', photo.errors);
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
    SELECT id, title, price_pence, kind, town, image_url, photos, category FROM listings
    WHERE category = ? AND id != ? AND status = 'active' ORDER BY created_at DESC LIMIT 4
  `, [item.category, item.id]);
  res.render('market/show', { title: item.title, item, related, meta: listingMeta(item, res.locals.siteUrl) });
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
  const values = { ...listingForm(req.body), photos: item.photos, image_url: item.image_url };
  const { errors, pence } = validateListing(values);
  if (errors.length) {
    if (req.files?.photos) errors.push(photosNote);
    return res.status(400).render('market/form', { title: 'Edit listing', values, errors, action: `/market/${item.id}/edit`, ...options });
  }
  const photo = await applyPhotoField(req, 'photos', photoList(item.photos), MAX_PHOTOS);
  // Uploading photos replaces an old-style photo link.
  const imageUrl = photo.photos.length || req.body.remove_image_url ? '' : item.image_url;
  await run(
    'UPDATE listings SET kind=?, category=?, title=?, price_pence=?, condition=?, town=?, description=?, photos=?, image_url=? WHERE id=?',
    [...listingValues(values, pence), photo.photos.join(','), imageUrl, item.id],
  );
  await deleteUploads(photo.removed);
  finish(res, item.id, 'Listing updated.', photo.errors);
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
  await deleteUploads(item.photos);
  setFlash(res, 'info', 'Listing deleted.');
  res.redirect('/market');
});

module.exports = router;
