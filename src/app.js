'use strict';

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const ejs = require('ejs');
const { sessionMiddleware, csrfProtection } = require('./auth');
const { viewHelpers } = require('./helpers');
const { turnstileSiteKey, HONEYPOT } = require('./spam');
const { multipart, serveImage, photoList, imageUrl, coverOf } = require('./uploads');
const { siteUrl } = require('./email');
const { router: seo, PRIVATE } = require('./routes/seo');

/**
 * Templates are read from disk at runtime. Inside a Netlify Function the code is
 * bundled, so look in the usual places instead of trusting __dirname alone.
 */
function findDir(name) {
  const candidates = [
    process.env[`${name.toUpperCase()}_DIR`],
    path.join(__dirname, '..', name),
    path.join(process.cwd(), name),
    path.join(__dirname, name),
    path.join(__dirname, '..', '..', name),
    path.join(__dirname, '..', '..', '..', name),
  ].filter(Boolean);
  return candidates.find((dir) => fs.existsSync(path.join(dir))) || candidates[1];
}

function createApp() {
  const app = express();
  app.engine('ejs', ejs.__express);
  app.set('view engine', 'ejs');
  app.set('views', findDir('views'));
  app.set('trust proxy', process.env.TRUST_PROXY === '1' ? true : 'loopback');
  app.disable('x-powered-by');
  Object.assign(app.locals, viewHelpers, { turnstileSiteKey, HONEYPOT, photoList, imageUrl, coverOf });

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' https: data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com https://open.spotify.com https://www.youtube-nocookie.com https://w.soundcloud.com https://player-widget.mixcloud.com https://embed.music.apple.com; connect-src 'self'; form-action 'self'; frame-ancestors 'none'",
    });
    next();
  });

  // On Netlify the CDN serves /public before requests reach the function.
  app.use(express.static(findDir('public'), { maxAge: '1h' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(express.json({ limit: '20kb' }));
  app.use(multipart);
  app.get('/img/:key', serveImage);
  app.use(sessionMiddleware);
  app.use(require('./routes/follows').unsubscribe);
  app.use(csrfProtection);
  app.use((req, res, next) => {
    res.locals.siteUrl = siteUrl(req); // absolute links for previews and canonical URLs
    if (PRIVATE.test(req.path)) res.set('X-Robots-Tag', 'noindex');
    next();
  });
  app.use(require('./analytics').trackPageView);
  app.use('/', seo);

  app.use('/', require('./routes/main'));
  app.use('/', require('./routes/auth'));
  app.use('/', require('./routes/follows').router);
  app.use('/gigs', require('./routes/gigs'));
  app.use('/market', require('./routes/market'));
  app.use('/board', require('./routes/board'));
  app.use('/forum', require('./routes/forum'));
  app.use('/messages', require('./routes/messages'));
  app.use('/', require('./routes/reports'));
  app.use('/admin', require('./routes/admin'));

  app.use((req, res) => {
    res.status(404).render('error', { title: 'Not found', message: 'We could not find that page.' });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(err);
    if (err.type === 'entity.too.large') {
      return res.status(413).render('error', { title: 'Too long', message: 'That was too much text to send in one go.' });
    }
    res.status(500).render('error', { title: 'Something went wrong', message: 'An unexpected error occurred. Please try again.' });
  });

  return app;
}

module.exports = { createApp };
