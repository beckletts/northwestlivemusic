'use strict';

const crypto = require('node:crypto');
const Busboy = require('busboy');
const { all, get, run } = require('./db');
const storage = require('./storage');
const { prepareImage, TYPES } = require('./images');

const MAX_FILE_BYTES = 5 * 1024 * 1024; // per photo, after the browser has resized it
const MAX_FILES = 6;
const DAILY_LIMIT = 100; // photos per member per day
const KEY = /^[a-f0-9]{24}\.(jpg|png|webp)$/;

class UploadError extends Error {}

/**
 * Parses multipart/form-data (forms with photos) into req.body and req.files.
 * Runs before CSRF checking, which then reads req.body._csrf as for any other form.
 */
function multipart(req, res, next) {
  if (req.method !== 'POST' || !req.is('multipart/form-data')) return next();
  let bb;
  try {
    bb = Busboy({ headers: req.headers, limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES, fields: 80, fieldSize: 100 * 1024, parts: 100 } });
  } catch {
    return res.status(400).render('error', { title: 'Bad request', message: 'That form could not be read. Please try again.' });
  }
  req.body = {};
  req.files = {};
  req.uploadProblems = [];
  bb.on('field', (name, value) => {
    if (name in req.body) req.body[name] = [].concat(req.body[name], value);
    else req.body[name] = value;
  });
  bb.on('file', (name, stream, info) => {
    const chunks = [];
    stream.on('data', (c) => chunks.push(c));
    stream.on('limit', () => req.uploadProblems.push(`"${info.filename}" is too big. Photos can be up to 5 MB.`));
    stream.on('end', () => {
      if (stream.truncated || !info.filename) return; // too big, or an empty file input
      (req.files[name] ??= []).push({ name: info.filename, data: Buffer.concat(chunks) });
    });
  });
  bb.on('filesLimit', () => req.uploadProblems.push(`You can upload up to ${MAX_FILES} photos at once.`));
  bb.on('error', () => res.headersSent || res.status(400).render('error', { title: 'Upload failed', message: 'The upload was interrupted. Please try again.' }));
  bb.on('close', () => next());
  req.pipe(bb);
}

/** Checks and stores one photo. Returns its key. Throws UploadError with a message for the member. */
async function saveImage(file, userId) {
  const img = prepareImage(file.data);
  if (!img) throw new UploadError(`"${file.name}" isn't a JPEG, PNG or WebP photo.`);
  const recent = await get("SELECT COUNT(*) AS n FROM uploads WHERE user_id = ? AND created_at > now() - interval '1 day'", [userId]);
  if (recent.n >= DAILY_LIMIT) throw new UploadError('You have uploaded a lot of photos today. Please try again tomorrow.');
  const key = `${crypto.randomBytes(12).toString('hex')}.${img.ext}`;
  await storage.put(key, img.data, img.type);
  await run('INSERT INTO uploads (key, user_id, content_type, bytes) VALUES (?, ?, ?, ?)', [key, userId, img.type, img.data.length]);
  return key;
}

/**
 * Saves every photo in req.files[field]. Returns { keys, errors }.
 * Photos that fail are skipped with a message; the others are kept.
 */
async function saveImages(req, field, max) {
  const keys = [];
  const errors = [...(req.uploadProblems || [])];
  for (const file of (req.files?.[field] || []).slice(0, max)) {
    try {
      keys.push(await saveImage(file, req.user.id));
    } catch (err) {
      if (!(err instanceof UploadError)) throw err;
      errors.push(err.message);
    }
  }
  if ((req.files?.[field] || []).length > max) errors.push(`Only the first ${max} photo${max === 1 ? '' : 's'} were kept.`);
  return { keys, errors };
}

/** Deletes photos from storage and the uploads table. Accepts keys or comma-separated strings. */
async function deleteUploads(...lists) {
  const keys = lists.flat().flatMap((k) => String(k || '').split(',')).filter((k) => KEY.test(k));
  for (const key of keys) await storage.remove(key);
  if (keys.length) await run(`DELETE FROM uploads WHERE key IN (${keys.map(() => '?').join(',')})`, keys);
}

/** Every photo a member uploaded (used before deleting the account). */
async function uploadsOf(userId) {
  return (await all('SELECT key FROM uploads WHERE user_id = ?', [userId])).map((r) => r.key);
}

/** GET /img/:key — serves a stored photo, cached for a year by browsers and Netlify's CDN. */
async function serveImage(req, res, next) {
  const key = req.params.key;
  if (!KEY.test(key)) return next();
  const data = await storage.read(key);
  if (!data) return next();
  const cache = 'public, max-age=31536000, immutable';
  res.set({
    'Content-Type': TYPES[key.split('.').pop()],
    'Cache-Control': cache,
    'Netlify-CDN-Cache-Control': cache,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Content-Disposition': 'inline',
  });
  res.end(data);
}

/**
 * Applies a photo field from a submitted form: drops photos ticked "Remove", then adds new
 * uploads up to `max` in total. Call only once the rest of the form is valid.
 * Returns { photos, removed, errors }; delete `removed` with deleteUploads after saving.
 */
async function applyPhotoField(req, field, existing, max) {
  const remove = new Set([].concat(req.body[`remove_${field}`] || []));
  const kept = existing.filter((k) => !remove.has(k));
  const removed = existing.filter((k) => remove.has(k));
  // A single-photo field (poster, profile picture) is replaced by a new upload.
  const room = max === 1 ? 1 : max - kept.length;
  const chosen = (req.files?.[field] || []).length;
  if (room <= 0) {
    const errors = [...(req.uploadProblems || [])];
    if (chosen) errors.push(`You already have ${max} photo${max === 1 ? '' : 's'}. Remove one to add another.`);
    return { photos: kept, removed, errors };
  }
  const { keys, errors } = await saveImages(req, field, room);
  // A single-photo field replaces the old photo when a new one is uploaded.
  if (max === 1 && keys.length && kept.length) return { photos: keys, removed: [...removed, ...kept], errors };
  return { photos: [...kept, ...keys], removed, errors };
}

const photoList = (s) => String(s || '').split(',').filter((k) => KEY.test(k));
const imageUrl = (key) => (KEY.test(String(key || '')) ? `/img/${key}` : '');
/** Cover image for a gear listing: its first uploaded photo, or an older photo link. */
const coverOf = (item) => imageUrl(photoList(item.photos)[0]) || item.image_url || '';

module.exports = {
  multipart, saveImages, applyPhotoField, deleteUploads, uploadsOf, serveImage, photoList, imageUrl, coverOf, UploadError,
};
