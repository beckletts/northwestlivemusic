'use strict';

const constants = require('./constants');

/** Trim a form value and cap its length. */
function clean(value, max = 200) {
  return String(value ?? '').trim().slice(0, max);
}

function isHttpUrl(value) {
  if (!value) return true;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function isDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function formatDate(iso) {
  const d = new Date(`${iso}T12:00:00Z`);
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function dateParts(iso) {
  const d = new Date(`${iso}T12:00:00Z`);
  return {
    day: d.toLocaleDateString('en-GB', { day: 'numeric', timeZone: 'UTC' }),
    month: d.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }),
    weekday: d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' }),
  };
}

/** SQLite datetime('now') strings are UTC without a zone marker. */
function timeAgo(sqlDate) {
  const then = new Date(`${String(sqlDate).replace(' ', 'T')}Z`).getTime();
  const secs = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (secs < 60) return 'just now';
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min${mins === 1 ? '' : 's'} ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hour${hrs === 1 ? '' : 's'} ago`;
  const days = Math.round(hrs / 24);
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
  return new Date(then).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatPrice(pence) {
  if (pence === null || pence === undefined) return '';
  if (pence === 0) return 'Free';
  return `£${(pence / 100).toLocaleString('en-GB', { minimumFractionDigits: pence % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

/** Parse a "£1,250.50" style input into pence, or null when blank / invalid. */
function parsePrice(value) {
  const s = String(value ?? '').replace(/[£,\s]/g, '');
  if (!s) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN;
  return Math.round(parseFloat(s) * 100);
}

function initials(name) {
  return String(name || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
}

/** Deterministic hue from an id so avatars are colourful but stable. */
function avatarHue(id) {
  return (Number(id) * 137) % 360;
}

function splitTags(s) {
  return String(s || '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}

/** Escape LIKE wildcards in user search input. */
function likeTerm(q) {
  return `%${String(q).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

/** router.param handler: non-numeric ids fall through to a 404. */
function numericParam(req, res, next, value) {
  if (/^\d+$/.test(value)) return next();
  next('route');
}

module.exports = {
  numericParam,
  clean,
  isHttpUrl,
  isDate,
  today,
  formatDate,
  dateParts,
  timeAgo,
  formatPrice,
  parsePrice,
  initials,
  avatarHue,
  splitTags,
  likeTerm,
  viewHelpers: {
    formatDate,
    dateParts,
    timeAgo,
    formatPrice,
    initials,
    avatarHue,
    splitTags,
    ...constants,
  },
};
