'use strict';

const express = require('express');
const { all, get, run } = require('../db');
const { TOWNS } = require('../constants');
const { clean, isHttpUrl, isDate, today, likeTerm, numericParam, readTown, townWhere } = require('../helpers');
const { requireLogin, setFlash } = require('../auth');

const router = express.Router();
router.param('id', numericParam);

router.get('/', async (req, res) => {
  const filters = {
    q: clean(req.query.q, 100),
    town: clean(req.query.town, 60),
    from: isDate(req.query.from) ? req.query.from : today(),
    to: isDate(req.query.to) ? req.query.to : '',
  };
  const where = ['g.gig_date >= ?'];
  const params = [filters.from];
  if (filters.to) { where.push('g.gig_date <= ?'); params.push(filters.to); }
  if (filters.town) { const t = townWhere('g.town', filters.town); where.push(t.sql); params.push(...t.params); }
  if (filters.q) {
    where.push("(g.title ILIKE ? ESCAPE '\\' OR g.lineup ILIKE ? ESCAPE '\\' OR g.venue_name ILIKE ? ESCAPE '\\' OR g.genres ILIKE ? ESCAPE '\\')");
    const t = likeTerm(filters.q);
    params.push(t, t, t, t);
  }
  const gigs = await all(`
    SELECT g.*, u.display_name AS poster
    FROM gigs g JOIN users u ON u.id = g.user_id
    WHERE ${where.join(' AND ')}
    ORDER BY g.gig_date, g.start_time
    LIMIT 200
  `, params);
  res.render('gigs/index', { title: 'Gig listings', gigs, filters, TOWNS });
});

function gigForm(body) {
  return {
    title: clean(body.title, 120),
    lineup: clean(body.lineup, 300),
    venue_name: clean(body.venue_name, 120),
    ...townFields(body),
    gig_date: clean(body.gig_date, 10),
    start_time: clean(body.start_time, 5),
    price: clean(body.price, 40),
    genres: clean(body.genres, 150),
    description: clean(body.description, 4000),
    ticket_url: clean(body.ticket_url, 300),
  };
}

function townFields(body) {
  const { town, error } = readTown(body, { required: true });
  return { town, townError: error };
}

function validateGig(v) {
  const errors = [];
  if (v.title.length < 3) errors.push('Give the gig a title.');
  if (!v.venue_name) errors.push('Add the venue name.');
  if (v.townError) errors.push(v.townError);
  if (!isDate(v.gig_date)) errors.push('Choose a valid date.');
  if (v.start_time && !/^\d{2}:\d{2}$/.test(v.start_time)) errors.push('Start time should look like 19:30.');
  if (!isHttpUrl(v.ticket_url)) errors.push('Ticket link must start with http:// or https://');
  return errors;
}

const gigValues = (v) => [v.title, v.lineup, v.venue_name, v.town, v.gig_date, v.start_time, v.price, v.genres, v.description, v.ticket_url];

router.get('/new', requireLogin, async (req, res) => {
  const me = await get('SELECT display_name, account_type, town FROM users WHERE id = ?', [req.user.id]);
  const values = {
    town: me.town,
    venue_name: me.account_type === 'venue' ? me.display_name : '',
    lineup: me.account_type === 'artist' ? me.display_name : '',
  };
  res.render('gigs/form', { title: 'Post a gig', values, errors: [], TOWNS, action: '/gigs/new' });
});

router.post('/new', requireLogin, async (req, res) => {
  const values = gigForm(req.body);
  const errors = validateGig(values);
  if (errors.length) return res.status(400).render('gigs/form', { title: 'Post a gig', values, errors, TOWNS, action: '/gigs/new' });
  const gig = await get(`
    INSERT INTO gigs (user_id, title, lineup, venue_name, town, gig_date, start_time, price, genres, description, ticket_url)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
  `, [req.user.id, ...gigValues(values)]);
  setFlash(res, 'success', 'Gig posted!');
  res.redirect(`/gigs/${gig.id}`);
});

async function loadOwnGig(req, res) {
  const gig = await get('SELECT * FROM gigs WHERE id = ?', [Number(req.params.id)]);
  if (!gig) { res.status(404).render('error', { title: 'Not found', message: 'That gig does not exist.' }); return null; }
  if (gig.user_id !== req.user.id) { res.status(403).render('error', { title: 'Forbidden', message: 'You can only edit gigs you posted.' }); return null; }
  return gig;
}

router.get('/:id', async (req, res) => {
  const gig = await get(`
    SELECT g.*, u.display_name AS poster, u.account_type AS poster_type
    FROM gigs g JOIN users u ON u.id = g.user_id WHERE g.id = ?
  `, [Number(req.params.id)]);
  if (!gig) return res.status(404).render('error', { title: 'Not found', message: 'That gig does not exist.' });
  const more = await all(
    'SELECT id, title, venue_name, town, gig_date FROM gigs WHERE town = ? AND id != ? AND gig_date >= ? ORDER BY gig_date LIMIT 4',
    [gig.town, gig.id, today()],
  );
  res.render('gigs/show', { title: gig.title, gig, more });
});

router.get('/:id/edit', requireLogin, async (req, res) => {
  const gig = await loadOwnGig(req, res);
  if (!gig) return;
  res.render('gigs/form', { title: 'Edit gig', values: gig, errors: [], TOWNS, action: `/gigs/${gig.id}/edit` });
});

router.post('/:id/edit', requireLogin, async (req, res) => {
  const gig = await loadOwnGig(req, res);
  if (!gig) return;
  const values = gigForm(req.body);
  const errors = validateGig(values);
  if (errors.length) return res.status(400).render('gigs/form', { title: 'Edit gig', values, errors, TOWNS, action: `/gigs/${gig.id}/edit` });
  await run(`
    UPDATE gigs SET title=?, lineup=?, venue_name=?, town=?, gig_date=?, start_time=?, price=?, genres=?, description=?, ticket_url=?
    WHERE id=?
  `, [...gigValues(values), gig.id]);
  setFlash(res, 'success', 'Gig updated.');
  res.redirect(`/gigs/${gig.id}`);
});

router.post('/:id/delete', requireLogin, async (req, res) => {
  const gig = await loadOwnGig(req, res);
  if (!gig) return;
  await run('DELETE FROM gigs WHERE id = ?', [gig.id]);
  setFlash(res, 'info', 'Gig deleted.');
  res.redirect('/gigs');
});

module.exports = router;
