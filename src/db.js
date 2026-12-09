'use strict';

/**
 * Postgres access via Netlify Database.
 *
 * On Netlify, @netlify/database connects to the site's database automatically.
 * Locally (no NETLIFY_DB_URL), an embedded Postgres from @netlify/database-dev is
 * started and the migrations in netlify/database/migrations are applied to it.
 *
 * Queries use `?` placeholders, converted to Postgres `$1, $2…` here.
 */
const fs = require('node:fs');
const path = require('node:path');
const pg = require('pg');
const { getDatabase } = require('@netlify/database');

const MIGRATIONS_DIR = [
  path.join(__dirname, '..', 'netlify', 'database', 'migrations'),
  path.join(process.cwd(), 'netlify', 'database', 'migrations'),
].find((dir) => fs.existsSync(dir)) || path.join(__dirname, '..', 'netlify', 'database', 'migrations');

// COUNT(*) and BIGINT come back as strings by default; numbers are what the app expects.
const types = {
  getTypeParser(oid, format) {
    if (oid === 20) return (v) => (v === null ? null : Number(v));
    return pg.types.getTypeParser(oid, format);
  },
};

let ready;
let localServer;

async function connect() {
  let missing;
  try {
    return getDatabase();
  } catch (err) {
    if (err.name !== 'MissingDatabaseConnectionError') throw err;
    missing = err;
  }
  // Local development and tests: embedded Postgres. The module name is held in a
  // variable so the Netlify function bundler does not bundle it; it is a dev
  // dependency, so on the live site this import fails and the real error is shown.
  const devModule = '@netlify/database-dev';
  let NetlifyDB;
  try {
    ({ NetlifyDB } = await import(devModule));
  } catch {
    throw missing;
  }
  const memory = process.env.DB_DIR === ':memory:';
  localServer = new NetlifyDB({
    directory: memory ? undefined : process.env.DB_DIR || path.join(path.dirname(path.dirname(MIGRATIONS_DIR)), '..', 'data', 'pg'),
    logger: () => {},
  });
  const connectionString = await localServer.start();
  await localServer.applyMigrations(MIGRATIONS_DIR);
  return getDatabase({ connectionString });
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
  const all = async (sql, params = []) => {
    const result = await executor.query({ text: toPg(sql), values: params, types });
    // Belt and braces for drivers that ignore per-query type parsers.
    const bigints = (result.fields || []).filter((f) => f.dataTypeID === 20).map((f) => f.name);
    if (bigints.length) {
      for (const row of result.rows) {
        for (const k of bigints) if (typeof row[k] === 'string') row[k] = Number(row[k]);
      }
    }
    return result.rows;
  };
  const get = async (sql, params = []) => (await all(sql, params))[0];
  return { all, get, run: all };
}

const runner = makeRunner({ query: async (cfg) => (await db()).pool.query(cfg) });

/** Run `fn` inside a transaction; it receives { all, get, run } bound to one connection. */
async function tx(fn) {
  const client = await (await db()).pool.connect();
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
  const conn = await ready.catch(() => null);
  ready = undefined;
  if (conn) await conn.pool.end().catch(() => {});
  if (localServer) await localServer.stop().catch(() => {});
  localServer = undefined;
}

module.exports = { ...runner, tx, db, close, MIGRATIONS_DIR };
