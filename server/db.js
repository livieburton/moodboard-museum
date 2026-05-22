'use strict';

/**
 * server/db.js — lightweight wrapper around better-sqlite3 for the server.
 *
 * Unlike the pipeline's sql.js-based db module, this one opens the SQLite
 * file directly on disk.  SQLite itself reads only the pages it needs for
 * each query, so the server never loads the full 300+ MB database into RAM.
 *
 * This module is used exclusively by the Express server and the files it
 * imports (src/themes/query.js, src/search/color-search.js, server/routes/).
 * Pipeline build scripts use src/pipeline/db.js (sql.js) separately.
 */

const Database = require('better-sqlite3');
const path     = require('path');

const DB_PATH = path.join(__dirname, '..', 'data', 'moodboard.sqlite');

let _db = null;

/**
 * Open (or return the cached) better-sqlite3 database handle.
 * Returns { db } for drop-in compatibility with the sql.js openDb() callers.
 * The function is async so existing `await openDb()` calls work unchanged.
 */
async function openDb() {
  if (_db) return { db: _db };
  _db = new Database(DB_PATH);
  // WAL mode: readers don't block writers and vice-versa.
  _db.pragma('journal_mode = WAL');
  console.log('[db] Database ready (better-sqlite3).');
  return { db: _db };
}

module.exports = { openDb, DB_PATH };
