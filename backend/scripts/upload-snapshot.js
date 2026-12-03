/**
 * One-off: upload the local SQLite file to Turso as the db_snapshot row that
 * db.js restores on startup.
 * Usage: TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... node scripts/upload-snapshot.js [path-to-db]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { createClient } = require('@libsql/client');

const file = process.argv[2] || path.join(__dirname, '..', 'data', 'goatfarm.db');
if (!process.env.TURSO_DATABASE_URL) { console.error('Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN'); process.exit(1); }

(async () => {
  const data = fs.readFileSync(file);
  const c = createClient({ url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN });
  await c.execute('CREATE TABLE IF NOT EXISTS db_snapshot (id INTEGER PRIMARY KEY, data BLOB NOT NULL)');
  await c.execute({
    sql: 'INSERT INTO db_snapshot (id, data) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data',
    args: [data],
  });
  const r = await c.execute('SELECT length(data) AS n FROM db_snapshot WHERE id = 1');
  console.log(`Uploaded ${data.length} bytes from ${file}; Turso now holds ${r.rows[0].n} bytes.`);
})().catch((e) => { console.error('Upload failed:', e.message); process.exit(1); });
