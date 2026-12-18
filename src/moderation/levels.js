/**
 * levels.js — the one shared rule for where a work may appear.
 *
 * Nothing is removed from the collection. Every work has one of two levels:
 *
 *   everywhere   — homepage mosaic, curated themes, color search, all searches
 *   search_only  — only in keyword searches about a difficult subject
 *                  (recipe.sensitiveTopic === true)
 *
 * A work's level is:
 *   1. everywhere,  if its override in content-flags.csv says so
 *   2. search_only, if it's in content-flags.csv
 *   3. search_only, if it has a tag in GLOBAL_EXCLUDE_TAGS
 *   4. everywhere
 *
 * The CSV is read when the server starts (loadFlags), so changing an override
 * takes effect on restart without rebuilding the database. If the file is
 * missing or invalid, loadFlags throws and the server refuses to start rather
 * than running unfiltered.
 *
 * Once the database is open, initLevels(db) builds the set of search_only IDs
 * and copies it into a temporary table, so SQL queries can exclude them with
 * EVERYWHERE_ONLY_SQL. Every route uses this module; none decides on its own.
 */

'use strict';

const path = require('path');
const { readFlagsFile, CSV_PATH } = require('./flags-file');
const { GLOBAL_EXCLUDE_TAGS } = require('../themes/theme-recipe');

let flags = null;        // Map<object_id, row> from the CSV
let searchOnly = null;   // Set<object_id>
let initializedDb = null;

/** Read and validate content-flags.csv. Throws a clear error if it can't. */
function loadFlags(csvPath = CSV_PATH) {
  try {
    flags = readFlagsFile(csvPath);
  } catch (err) {
    const why = err.code === 'ENOENT' ? 'the file is missing' : err.message;
    throw new Error(
      `Can't load content flags from ${path.relative(process.cwd(), csvPath) || csvPath}: ${why}\n` +
      'The server will not start without them, so difficult works are never shown unfiltered.\n' +
      'Restore the file from git, or run `npm run build-flags`.',
    );
  }
  // The database may already be initialized (e.g. tests): rebuild on next use.
  initializedDb = null;
  let everywhere = 0;
  for (const r of flags.values()) if (r.override === 'everywhere') everywhere++;
  return { rows: flags.size, everywhere, searchOnly: flags.size - everywhere };
}

/**
 * Build the search_only set for this database connection and copy it into
 * temp.search_only_ids. Call once the database is open; loads the CSV first
 * if loadFlags() hasn't run.
 */
function initLevels(db) {
  if (!flags) loadFlags();

  const overriddenEverywhere = new Set();
  const ids = new Set();
  for (const [id, r] of flags) {
    if (r.override === 'everywhere') overriddenEverywhere.add(id);
    else ids.add(id);
  }

  const tags = GLOBAL_EXCLUDE_TAGS.map((t) => t.toLowerCase());
  const tagged = db.prepare(
    `SELECT DISTINCT object_id FROM object_tags WHERE LOWER(tag) IN (${tags.map(() => '?').join(', ')})`,
  ).all(tags);
  let fromTags = 0;
  for (const { object_id } of tagged) {
    if (overriddenEverywhere.has(object_id) || ids.has(object_id)) continue;
    ids.add(object_id);
    fromTags++;
  }

  db.exec('CREATE TEMP TABLE IF NOT EXISTS search_only_ids (object_id INTEGER PRIMARY KEY)');
  db.exec('DELETE FROM temp.search_only_ids');
  const insert = db.prepare('INSERT INTO temp.search_only_ids (object_id) VALUES (?)');
  db.exec('BEGIN');
  try {
    for (const id of ids) insert.run(id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  searchOnly = ids;
  initializedDb = db;
  return {
    searchOnly: ids.size,
    fromCsv: ids.size - fromTags,
    fromTags,
    overriddenEverywhere: overriddenEverywhere.size,
  };
}

/** Make sure this connection has the temp table (for scripts and tests). */
function ensureLevels(db) {
  if (initializedDb !== db) initLevels(db);
}

function requireReady() {
  if (!searchOnly) {
    throw new Error('Content levels are not initialized: call initLevels(db) first.');
  }
}

/** 'everywhere' or 'search_only'. */
function levelOf(objectId) {
  requireReady();
  return searchOnly.has(Number(objectId)) ? 'search_only' : 'everywhere';
}

function isSearchOnly(objectId) {
  return levelOf(objectId) === 'search_only';
}

/** Keep only works whose level is everywhere. */
function filterEverywhere(rows) {
  requireReady();
  return rows.filter((r) => !searchOnly.has(Number(r.object_id)));
}

/** SQL condition that keeps only `everywhere` works. Requires ensureLevels(db). */
function everywhereOnlySql(alias = 'o') {
  return `${alias}.object_id NOT IN (SELECT object_id FROM temp.search_only_ids)`;
}

module.exports = {
  loadFlags,
  initLevels,
  ensureLevels,
  levelOf,
  isSearchOnly,
  filterEverywhere,
  everywhereOnlySql,
};
