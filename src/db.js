'use strict';

/**
 * Postgres access.
 *
 * - Live (Netlify): connects to DATABASE_URL, e.g. a Neon database.
 * - Locally / tests: with no DATABASE_URL, an embedded Postgres (PGlite, via the
 *   @netlify/database-dev dev dependency) is started automatically.
 *
 * Either way, SQL files in /migrations are applied on first connect, in name
 * order, each exactly once (tracked in the schema_migrations table).
 *
 * Queries use `?` placeholders, converted to Postgres `$1, $2…` here.
 */
const fs = require('node:fs');
const path = require('node:path');
const pg = require('pg');

const MIGRATIONS_DIR = [
  path.join(__dirname, '..', 'migrations'),
  path.join(process.cwd(), 'migrations'),
].find((dir) => fs.existsSync(dir)) || path.join(__dirname, '..', 'migrations');

// COUNT(*) and BIGINT come back as strings by default; numbers are what the app expects.
const types = {
  getTypeParser(oid, format) {
    if (oid === 20) return (v) => (v === null ? null : Number(v));
    return pg.types.getTypeParser(oid, format);
  },
};

let ready;
let localServer;

/** Pool options for a hosted database such as Neon. */
function remotePoolConfig(url) {
  const u = new URL(url);
  // pg already treats sslmode=require as verify-full; say so explicitly to avoid a warning.
  if (u.searchParams.get('sslmode') === 'require') u.searchParams.set('sslmode', 'verify-full');
  const channelBinding = u.searchParams.get('channel_binding') === 'require';
  u.searchParams.delete('channel_binding');
  return {
    connectionString: u.toString(),
    enableChannelBinding: channelBinding,
    // Each serverless instance handles one request at a time; keep the footprint small.
    max: 3,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  };
}

const MISSING_URL = 'DATABASE_URL is not set. Add it in Netlify under Project configuration → Environment variables, then redeploy.';

async function startLocal() {
  // On Netlify, a local database would live in a temporary folder and lose data.
  if (process.env.REQUIRE_DATABASE_URL === '1') throw new Error(MISSING_URL);
  // The name is built at runtime so the function bundler does not ship this dev-only package.
  const devModule = ['@netlify', 'database-dev'].join('/');
  let NetlifyDB;
  try {
    ({ NetlifyDB } = await import(devModule));
  } catch {
    throw new Error(MISSING_URL);
  }
  const memory = process.env.DB_DIR === ':memory:';
  localServer = new NetlifyDB({
    directory: memory ? undefined : process.env.DB_DIR || path.join(path.dirname(MIGRATIONS_DIR), 'data', 'pg'),
    logger: () => {},
  });
  return { connectionString: await localServer.start() };
}

/**
 * Applies pending migrations in one transaction. Several cold-starting instances may
 * race here: a transaction-scoped advisory lock (safe through Neon's pooled
 * connections, unlike a session lock) makes the others wait, after which they see
 * the migrations already recorded. Postgres DDL is transactional, so a failure
 * leaves the database untouched.
 */
async function migrate(pool) {
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  const client = await pool.connect();
  let current = '';
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(7465821)');
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    for (const file of files) {
      const name = file.replace(/\.sql$/, '');
      if (done.has(name)) continue;
      current = file;
      await client.query(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (current) err.message = `Migration ${current} failed: ${err.message}`;
    throw err;
  } finally {
    client.release();
  }
}

async function connect() {
  const url = process.env.DATABASE_URL;
  const config = url ? remotePoolConfig(url) : await startLocal();
  const pool = new pg.Pool(config);
  pool.on('error', (err) => console.error('Idle database client error', err)); // don't crash on dropped idle connections
  await migrate(pool);
  return pool;
}

function db() {
  if (!ready) {
    ready = connect().catch((err) => {
      ready = undefined;
      throw err;
    });
  }
  return ready;
}

function toPg(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

function makeRunner(executor) {
  const all = async (sql, params = []) => (await executor.query({ text: toPg(sql), values: params, types })).rows;
  const get = async (sql, params = []) => (await all(sql, params))[0];
  return { all, get, run: all };
}

const runner = makeRunner({ query: async (cfg) => (await db()).query(cfg) });

/** Run `fn` inside a transaction; it receives { all, get, run } bound to one connection. */
async function tx(fn) {
  const client = await (await db()).connect();
  try {
    await client.query('BEGIN');
    const out = await fn(makeRunner(client));
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function close() {
  if (!ready) return;
  const pool = await ready.catch(() => null);
  ready = undefined;
  if (pool) await pool.end().catch(() => {});
  if (localServer) await localServer.stop().catch(() => {});
  localServer = undefined;
}

module.exports = { ...runner, tx, db, close, MIGRATIONS_DIR };
