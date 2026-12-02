/**
 * One-off: move inline data-URL photos (goats.photo_url) to R2.
 * Usage (with R2_* and TURSO_* env vars set): node scripts/migrate-photos-to-r2.js
 */
'use strict';

const db = require('../db');
const storage = require('../services/storage');

(async () => {
  if (!storage.isEnabled()) throw new Error('R2_* env vars are not set');
  await db.init();
  const rows = db.all("SELECT id, photo_url FROM goats WHERE photo_url LIKE 'data:image/%'");
  console.log(`Migrating ${rows.length} photo(s)...`);
  for (const r of rows) {
    const url = await storage.uploadDataUrl(r.photo_url);
    db.run('UPDATE goats SET photo_url = ? WHERE id = ?', [url, r.id]);
    console.log(`goat ${r.id} -> ${url}`);
  }
  db.save();
  // Give the debounced Turso snapshot time to flush.
  setTimeout(() => process.exit(0), 5000);
})().catch((e) => { console.error(e); process.exit(1); });
