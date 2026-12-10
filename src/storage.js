'use strict';

/**
 * Where uploaded photos live.
 *  - On Netlify (UPLOADS_BACKEND=blobs, set by the function): Netlify Blobs, store "uploads".
 *  - Locally: files in UPLOAD_DIR (default data/uploads), or in memory when DB_DIR=:memory: (tests).
 */

const fs = require('node:fs');
const path = require('node:path');

let memory = null;
let blobStore = null;

function backend() {
  if (process.env.UPLOADS_BACKEND === 'blobs') return 'blobs';
  if (process.env.DB_DIR === ':memory:') return 'memory';
  return 'disk';
}

async function blobs() {
  if (!blobStore) {
    // Imported lazily, and with a computed name, so local runs and tests never load it.
    const { getStore } = await import(['@netlify', 'blobs'].join('/'));
    blobStore = getStore({ name: 'uploads', consistency: 'strong' });
  }
  return blobStore;
}

const dir = () => process.env.UPLOAD_DIR || path.join(process.cwd(), 'data', 'uploads');

async function put(key, data, contentType) {
  switch (backend()) {
    case 'blobs': {
      const store = await blobs();
      // Copy into a standalone ArrayBuffer (a Buffer may share a larger pool).
      const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.length);
      await store.set(key, ab, { metadata: { contentType } });
      return;
    }
    case 'memory':
      (memory ??= new Map()).set(key, Buffer.from(data));
      return;
    default:
      await fs.promises.mkdir(dir(), { recursive: true });
      await fs.promises.writeFile(path.join(dir(), key), data);
  }
}

/** Returns a Buffer, or null when there is no such file. */
async function read(key) {
  switch (backend()) {
    case 'blobs': {
      const ab = await (await blobs()).get(key, { type: 'arrayBuffer' });
      return ab ? Buffer.from(ab) : null;
    }
    case 'memory':
      return memory?.get(key) || null;
    default:
      try {
        return await fs.promises.readFile(path.join(dir(), key));
      } catch (err) {
        if (err.code === 'ENOENT') return null;
        throw err;
      }
  }
}

async function remove(key) {
  try {
    switch (backend()) {
      case 'blobs':
        await (await blobs()).delete(key);
        return;
      case 'memory':
        memory?.delete(key);
        return;
      default:
        await fs.promises.rm(path.join(dir(), key), { force: true });
    }
  } catch (err) {
    console.error('Could not delete upload', key, err.message);
  }
}

module.exports = { put, read, remove, backend };
