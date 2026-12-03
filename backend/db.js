/**
 * Database layer for the Goat Farm Management System.
 * Uses sql.js (pure-JS WASM SQLite) — relational, no native compilation required.
 * The DB file persists on disk so data survives restarts.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const initSqlJs = require('sql.js');

// On Vercel (serverless) the function instance has a read-only disk except /tmp,
// and instances are short-lived: Turso is the source of truth and every request
// is synced against it (see sync()/flush() below).
const SERVERLESS = !!process.env.VERCEL;

const DB_PATH = process.env.DB_PATH
  || (SERVERLESS ? '/tmp/goatfarm.db' : path.join(__dirname, 'data', 'goatfarm.db'));
const DB_DIR = path.dirname(DB_PATH);

let SQL = null;
let db = null;

function ensureDir() {
  if (!fs.existsSync(DB_DIR)) fs.mkdirSync(DB_DIR, { recursive: true });
}

// ---- Optional remote persistence (Turso / libSQL) ------------------------
// Free hosts (Render, etc.) have an ephemeral disk. When TURSO_DATABASE_URL is
// set, the whole SQLite file is also stored as a snapshot row in Turso, and is
// restored from there on startup. Without it, only the local file is used.
let remote = null;
if (process.env.TURSO_DATABASE_URL) {
  const { createClient } = require('@libsql/client');
  remote = createClient({
    url: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN,
  });
}

let remoteBuffer = null;   // latest bytes waiting to be uploaded
let remoteTimer = null;
let remoteBusy = Promise.resolve();

async function remoteVersion() {
  const r = await remote.execute('SELECT data FROM db_snapshot WHERE id = 2');
  return r.rows.length ? Buffer.from(r.rows[0].data).toString() : null;
}

async function remoteLoad() {
  if (!remote) return null;
  await remote.execute('CREATE TABLE IF NOT EXISTS db_snapshot (id INTEGER PRIMARY KEY, data BLOB NOT NULL)');
  // Version first, then data: if a writer slips in between we only reload once more.
  localVersion = await remoteVersion();
  const r = await remote.execute('SELECT data FROM db_snapshot WHERE id = 1');
  if (!r.rows.length) return null;
  return Buffer.from(r.rows[0].data);
}

// Row id=2 holds a version token that changes on every upload, so instances
// can cheaply tell whether their in-memory copy is stale.
let localVersion = null;

function flushRemote() {
  if (!remote || !remoteBuffer) return remoteBusy;
  const buf = remoteBuffer;
  remoteBuffer = null;
  const version = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  remoteBusy = remoteBusy.then(async () => {
    await remote.batch([
      {
        sql: 'INSERT INTO db_snapshot (id, data) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data',
        args: [buf],
      },
      {
        sql: 'INSERT INTO db_snapshot (id, data) VALUES (2, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data',
        args: [Buffer.from(version)],
      },
    ], 'write');
    localVersion = version;
  }).catch((e) => console.error('Remote DB save failed:', e.message));
  return remoteBusy;
}

function queueRemote(buffer) {
  if (!remote) return;
  remoteBuffer = buffer;
  // Serverless: the caller awaits flush() before the response ends; a timer
  // would never fire once the instance is frozen.
  if (!SERVERLESS && !remoteTimer) {
    remoteTimer = setTimeout(() => { remoteTimer = null; flushRemote(); }, 1500);
  }
}

/** Serverless: reload from Turso if another instance has written since we loaded. */
async function sync() {
  if (!SERVERLESS || !remote || remoteBuffer) return;
  const v = await remoteVersion();
  if (v === localVersion) return;
  const r = await remote.execute('SELECT data FROM db_snapshot WHERE id = 1');
  if (!r.rows.length) return;
  restored = Buffer.from(r.rows[0].data);
  localVersion = v;
  load();
}

/** Wait until pending changes are uploaded to Turso. */
function flush() {
  return flushRemote();
}

function save() {
  if (!db) return;
  ensureDir();
  const data = db.export();
  const buffer = Buffer.from(data);
  try { fs.writeFileSync(DB_PATH, buffer); } catch (e) { if (!remote) throw e; }
  queueRemote(buffer);
}

let restored = null;
function load() {
  if (!SQL) return;
  if (restored) {
    db = new SQL.Database(restored);
  } else if (fs.existsSync(DB_PATH)) {
    const data = fs.readFileSync(DB_PATH);
    db = new SQL.Database(data);
  } else {
    db = new SQL.Database();
  }
}

let initPromise = null;
function init() {
  if (!initPromise) initPromise = doInit();
  return initPromise;
}

async function doInit() {
  SQL = await initSqlJs();
  restored = await remoteLoad();
  load();

  // Run schema and seed
  const { schemaSql } = require('./schema');
  const { seedDatabase } = require('./seedData');
  db.run(schemaSql);
  seedDatabase();

  if (SERVERLESS) {
    // Only upload on cold start if schema/seed actually changed something.
    const current = Buffer.from(db.export());
    if (!restored || !current.equals(restored)) save();
    return db;
  }

  save();

  // Save periodically (every 30s) and on exit.
  setInterval(save, 30000);
  process.on('exit', save);
  const shutdown = async () => { save(); await flushRemote(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return db;
}

function getDb() {
  if (!db) throw new Error('Database not initialized');
  return db;
}

// ---- Query helpers -------------------------------------------------------

/**
 * sql.js's binder throws "Wrong API use" on `undefined` values (e.g. from a
 * destructured req.body field that wasn't sent in a partial update). SQL NULL
 * is the correct representation, so normalize here once for every caller
 * instead of requiring every route to remember `field || null`.
 */
function sanitizeParams(params) {
  return params.map((p) => (p === undefined ? null : p));
}

function run(sql, params = []) {
  const d = getDb();
  const stmt = d.prepare(sql);
  try {
    stmt.run(sanitizeParams(params));
    const changes = d.getRowsModified();
    // sql.js's Statement has no getInsertId() method (that was never a real
    // sql.js API — it always returned undefined, so every INSERT in this
    // app was silently reporting lastInsertId: null). Pull the real id via
    // SQLite's last_insert_rowid(), which reflects the most recent INSERT
    // on this connection; safe here since all DB access is synchronous.
    let lastId = null;
    if (/^\s*insert/i.test(sql)) {
      const idResult = d.exec('SELECT last_insert_rowid() AS id');
      if (idResult.length && idResult[0].values.length) {
        lastId = idResult[0].values[0][0];
      }
    }
    stmt.free();
    return { changes, lastInsertId: lastId };
  } finally {
    stmt.free();
  }
}

function get(sql, params = []) {
  const d = getDb();
  const stmt = d.prepare(sql);
  try {
    stmt.bind(sanitizeParams(params));
    if (stmt.step()) {
      const row = stmt.getAsObject();
      stmt.free();
      return row;
    }
    stmt.free();
    return null;
  } finally {
    stmt.free();
  }
}

function all(sql, params = []) {
  const d = getDb();
  const stmt = d.prepare(sql);
  const rows = [];
  try {
    stmt.bind(sanitizeParams(params));
    while (stmt.step()) rows.push(stmt.getAsObject());
  } finally {
    stmt.free();
  }
  return rows;
}

function exec(sql) {
  getDb().run(sql);
}

function transaction(fn) {
  const d = getDb();
  d.run('BEGIN');
  try {
    const result = fn();
    d.run('COMMIT');
    return result;
  } catch (e) {
    d.run('ROLLBACK');
    throw e;
  }
}

module.exports = { init, sync, flush, SERVERLESS, getDb, run, get, all, exec, transaction, save };
