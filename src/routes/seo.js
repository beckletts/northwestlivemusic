'use strict';

/** robots.txt and sitemap.xml, so search engines find gigs, gear, profiles and forum threads. */

const express = require('express');
const { all } = require('../db');
const { today } = require('../helpers');
const { siteUrl } = require('../email');

const router = express.Router();

/** Pages search engines should not index (also sent as an X-Robots-Tag header). */
const PRIVATE = /^\/(admin|messages|account|report|reset|forgot|login|signup)(\/|$)/;

router.get('/robots.txt', (req, res) => {
  res.type('text/plain').set('Cache-Control', 'public, max-age=3600').send([
    'User-agent: *',
    'Disallow: /admin',
    'Disallow: /messages',
    'Disallow: /account',
    'Disallow: /report',
    'Disallow: /reset/',
    'Disallow: /forgot',
    '',
    `Sitemap: ${siteUrl(req)}/sitemap.xml`,
    '',
  ].join('\n'));
});

const xml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const isoDay = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);

router.get('/sitemap.xml', async (req, res) => {
  const site = siteUrl(req);
  const [gigs, listings, board, threads, members] = await Promise.all([
    all('SELECT id, created_at FROM gigs WHERE gig_date >= ? ORDER BY gig_date LIMIT 5000', [today()]),
    all("SELECT id, created_at FROM listings WHERE status = 'active' ORDER BY created_at DESC LIMIT 5000"),
    all('SELECT id, created_at FROM board_posts WHERE closed = 0 ORDER BY created_at DESC LIMIT 2000'),
    all('SELECT id, last_post_at FROM forum_threads ORDER BY last_post_at DESC LIMIT 5000'),
    all("SELECT id, created_at FROM users WHERE account_type <> 'fan' AND banned_at IS NULL ORDER BY id LIMIT 5000"),
  ]);
  const urls = [
    ['/', null, 'daily', '1.0'],
    ['/gigs', null, 'daily', '0.9'],
    ['/market', null, 'daily', '0.8'],
    ['/directory', null, 'weekly', '0.7'],
    ['/board', null, 'daily', '0.7'],
    ['/forum', null, 'daily', '0.6'],
    ['/guidelines', null, 'yearly', '0.2'],
    ['/privacy', null, 'yearly', '0.1'],
    ...gigs.map((g) => [`/gigs/${g.id}`, g.created_at, 'weekly', '0.8']),
    ...listings.map((l) => [`/market/${l.id}`, l.created_at, 'weekly', '0.6']),
    ...board.map((b) => [`/board/${b.id}`, b.created_at, 'weekly', '0.5']),
    ...threads.map((t) => [`/forum/t/${t.id}`, t.last_post_at, 'weekly', '0.5']),
    ...members.map((m) => [`/u/${m.id}`, m.created_at, 'monthly', '0.5']),
  ];
  const body = urls.map(([path, mod, freq, pri]) => `  <url><loc>${xml(site + path)}</loc>${mod ? `<lastmod>${isoDay(mod)}</lastmod>` : ''}<changefreq>${freq}</changefreq><priority>${pri}</priority></url>`);
  res.type('application/xml').set('Cache-Control', 'public, max-age=3600').send(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body.join('\n')}\n</urlset>\n`,
  );
});

module.exports = { router, PRIVATE };
