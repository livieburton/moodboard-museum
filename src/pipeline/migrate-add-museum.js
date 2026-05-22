/**
 * migrate-add-museum.js — adds a `museum` column to the objects table.
 *
 * Existing Met records default to 'The Met'.
 * Safe to run multiple times (ALTER TABLE is skipped if column exists).
 *
 * Usage:
 *   node src/pipeline/migrate-add-museum.js
 *   npm run migrate-museum
 */

'use strict';

const { DatabaseSync } = require('node:sqlite');
const { DB_PATH } = require('./db');

const db = new DatabaseSync(DB_PATH, { timeout: 30000 });
db.exec('PRAGMA busy_timeout = 30000;');

// Check whether the column already exists
const cols = db.prepare("PRAGMA table_info(objects)").all();
const hasMuseum = cols.some((c) => c.name === 'museum');

if (hasMuseum) {
  console.log('museum column already exists — nothing to do.');
} else {
  db.exec(`ALTER TABLE objects ADD COLUMN museum TEXT NOT NULL DEFAULT 'The Met';`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_objects_museum ON objects(museum);`);
  console.log("Migration complete: museum column added (existing rows default to 'The Met').");
}

db.close();
