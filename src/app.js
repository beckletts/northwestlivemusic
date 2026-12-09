'use strict';

const path = require('node:path');
const express = require('express');
const { sessionMiddleware, csrfProtection, purgeExpiredSessions } = require('./auth');
const { viewHelpers } = require('./helpers');

function createApp() {
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.set('trust proxy', 'loopback');
  app.disable('x-powered-by');
  Object.assign(app.locals, viewHelpers);

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; form-action 'self'; frame-ancestors 'none'",
    });
    next();
  });

  app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(express.json({ limit: '20kb' }));
  app.use(sessionMiddleware);
  app.use(csrfProtection);

  app.use('/', require('./routes/main'));
  app.use('/', require('./routes/auth'));
  app.use('/gigs', require('./routes/gigs'));
  app.use('/market', require('./routes/market'));
  app.use('/board', require('./routes/board'));
  app.use('/forum', require('./routes/forum'));
  app.use('/messages', require('./routes/messages'));

  app.use((req, res) => {
    res.status(404).render('error', { title: 'Not found', message: 'We could not find that page.' });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).render('error', { title: 'Something went wrong', message: 'An unexpected error occurred. Please try again.' });
  });

  purgeExpiredSessions();
  setInterval(purgeExpiredSessions, 6 * 60 * 60 * 1000).unref();
  return app;
}

module.exports = { createApp };
