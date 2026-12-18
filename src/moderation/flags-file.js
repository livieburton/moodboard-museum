/**
 * flags-file.js — reads and validates src/moderation/content-flags.csv.
 *
 * Shared by build-flags.js (which writes the file) and levels.js (which the
 * server uses), so both accept and reject exactly the same file.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { parse } = require('csv-parse/sync');

const CSV_PATH = path.join(__dirname, 'content-flags.csv');
const COLUMNS = ['object_id', 'museum', 'title', 'object_date', 'link_resource', 'matched', 'override'];
const OVERRIDE_VALUES = new Set(['', 'everywhere']);

/**
 * Returns Map<object_id, row>, with `override` normalized to '' or 'everywhere'.
 * Throws a descriptive Error if the file can't be read or a row is invalid.
 */
function readFlagsFile(csvPath = CSV_PATH) {
  const records = parse(fs.readFileSync(csvPath), {
    columns: true, bom: true, skip_empty_lines: true, trim: true,
  });
  if (records.length > 0 && !('object_id' in records[0] && 'override' in records[0])) {
    throw new Error(`${path.basename(csvPath)} must have object_id and override columns.`);
  }
  const rows = new Map();
  for (const [i, r] of records.entries()) {
    const line = i + 2;
    const id = Number(r.object_id);
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error(`${path.basename(csvPath)} line ${line}: object_id "${r.object_id}" is not a number.`);
    }
    const override = (r.override || '').trim().toLowerCase();
    if (!OVERRIDE_VALUES.has(override)) {
      throw new Error(`${path.basename(csvPath)} line ${line}: override "${r.override}" is not allowed. ` +
        'Leave it blank, or write "everywhere".');
    }
    if (rows.has(id)) throw new Error(`${path.basename(csvPath)} line ${line}: object_id ${id} appears twice.`);
    rows.set(id, { ...r, object_id: id, override });
  }
  return rows;
}

module.exports = { readFlagsFile, CSV_PATH, COLUMNS };
