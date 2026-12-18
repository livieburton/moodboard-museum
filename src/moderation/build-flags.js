/**
 * build-flags.js — decides, by fixed rules, which works are `search_only`.
 *
 * Nothing is removed from the collection. A work listed in content-flags.csv
 * is left out of the homepage, themes and color search, and appears only in
 * searches about a difficult subject. Nobody judges individual works: the
 * rules below look only at each museum's own titles and tags.
 *
 * Output: src/moderation/content-flags.csv (committed to git)
 *   object_id, museum, title, object_date, link_resource, matched, override
 *
 *   - Every work in the file is `search_only` unless `override` says
 *     `everywhere`. `override` starts blank and is only for fixing a mistake
 *     someone reports. It accepts no other value.
 *   - To hide a work the rules missed, add a row for it by hand (object_id is
 *     enough; put a short reason in `matched`). The script fills in the rest.
 *
 * Re-running never erases a row:
 *   - rows the rules match are refreshed, keeping their override;
 *   - rows the rules no longer match (hand-added rows, or works whose title
 *     or tags changed) are kept with their own `matched` text;
 *   - rows for works no longer in the database are kept unchanged.
 *
 * Usage:
 *   node src/moderation/build-flags.js          # writes content-flags.csv
 *   node src/moderation/build-flags.js --dry    # reports counts, writes nothing
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { parse } = require('csv-parse/sync');
const { DB_PATH } = require('../pipeline/db');

const CSV_PATH = path.join(__dirname, 'content-flags.csv');
const COLUMNS = ['object_id', 'museum', 'title', 'object_date', 'link_resource', 'matched', 'override'];
const OVERRIDE_VALUES = new Set(['', 'everywhere']);
const DRY = process.argv.includes('--dry');

// ─── Rules ───────────────────────────────────────────────────────────────────
// Case-insensitive, applied to titles and to each tag. Keep the word
// boundaries: without them "Grape" and "Laocoön" get flagged.

const RULES = [
  // Racist or outdated terms
  /nigg/i,
  /\bdark(y|ies|ey)\b/i,
  /\bmammy\b/i,
  /pickaninn/i,
  /\bsambo/i,
  /samboe/i,
  /\bcoon\b/i,
  /uncle tom/i,
  /blackface/i,
  /jim crow/i,
  /\bsquaw/i,
  /\bnegro(es|s)?\b/i,
  // Slavery and violence
  /\bslave/i,
  /enslaved/i,
  /whipping/i,
  /lynch/i,
  /tortur/i,
  /\bexecution/i,
  /executioner/i,
  /massacre/i,
  /\bhanged\b/i,
  /hung alive/i,
  /corpse/i,
  /swastika/i,
  /flagellation/i,
];

// "minstrel" only for works from 1830 on, so medieval minstrels aren't caught.
const MINSTREL = /minstrel/i;
const MINSTREL_FROM_YEAR = 1830;

/** Returns the matched text, e.g. `title "Slave Collar"; tag "Slavery"`, or null. */
function matchWork(row) {
  const year = row.begin_date ?? row.end_date;
  const minstrelApplies = year != null && year >= MINSTREL_FROM_YEAR;
  const test = (text) =>
    RULES.some((re) => re.test(text)) || (minstrelApplies && MINSTREL.test(text));

  const hits = [];
  if (row.title && test(row.title)) hits.push(`title "${row.title}"`);
  for (const tag of row.tags) {
    if (test(tag)) hits.push(`tag "${tag}"`);
  }
  return hits.length ? hits.join('; ') : null;
}

// ─── CSV ─────────────────────────────────────────────────────────────────────

function readExisting() {
  if (!fs.existsSync(CSV_PATH)) return new Map();
  const records = parse(fs.readFileSync(CSV_PATH), {
    columns: true, bom: true, skip_empty_lines: true, trim: true,
  });
  const rows = new Map();
  for (const [i, r] of records.entries()) {
    const line = i + 2;
    const id = Number(r.object_id);
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error(`content-flags.csv line ${line}: object_id "${r.object_id}" is not a number.`);
    }
    const override = (r.override || '').trim().toLowerCase();
    if (!OVERRIDE_VALUES.has(override)) {
      throw new Error(`content-flags.csv line ${line}: override "${r.override}" is not allowed. ` +
        'Leave it blank, or write "everywhere".');
    }
    if (rows.has(id)) throw new Error(`content-flags.csv line ${line}: object_id ${id} appears twice.`);
    rows.set(id, { ...r, object_id: id, override });
  }
  return rows;
}

function csvField(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function writeCsv(rows) {
  const lines = [COLUMNS.join(',')];
  for (const r of rows) lines.push(COLUMNS.map((c) => csvField(r[c])).join(','));
  fs.writeFileSync(CSV_PATH, lines.join('\n') + '\n', 'utf8');
}

// ─── Main ────────────────────────────────────────────────────────────────────

function main() {
  console.log(`\nMoodboard Museum — content flags${DRY ? ' (DRY RUN, nothing written)' : ''}\n`);

  const existing = readExisting();
  const db = new DatabaseSync(DB_PATH, { readOnly: true });

  const tagsById = new Map();
  for (const { object_id, tag } of db.prepare(
    'SELECT DISTINCT object_id, tag FROM object_tags',
  ).iterate()) {
    if (!tagsById.has(object_id)) tagsById.set(object_id, []);
    tagsById.get(object_id).push(tag);
  }

  const works = new Map();
  for (const w of db.prepare(`
    SELECT object_id, museum, title, object_date, begin_date, end_date, link_resource
    FROM objects
  `).iterate()) {
    works.set(w.object_id, w);
  }
  db.close();

  const out = new Map();
  const matchedByMuseum = {};
  for (const w of works.values()) {
    const matched = matchWork({ ...w, tags: tagsById.get(w.object_id) || [] });
    if (!matched) continue;
    matchedByMuseum[w.museum] = (matchedByMuseum[w.museum] || 0) + 1;
    out.set(w.object_id, {
      object_id: w.object_id, museum: w.museum, title: w.title,
      object_date: w.object_date, link_resource: w.link_resource,
      matched, override: existing.get(w.object_id)?.override || '',
    });
  }

  // Keep every existing row the rules didn't produce this time.
  let kept = 0, keptMissing = 0;
  for (const [id, r] of existing) {
    if (out.has(id)) continue;
    const w = works.get(id);
    if (w) {
      out.set(id, {
        object_id: id, museum: w.museum, title: w.title,
        object_date: w.object_date, link_resource: w.link_resource,
        matched: r.matched || 'added by hand', override: r.override,
      });
      kept++;
    } else {
      out.set(id, r);
      keptMissing++;
    }
  }

  const rows = [...out.values()].sort((a, b) =>
    String(a.museum).localeCompare(String(b.museum)) || a.object_id - b.object_id);

  const byMuseum = {};
  let everywhere = 0;
  for (const r of rows) {
    byMuseum[r.museum] = (byMuseum[r.museum] || 0) + 1;
    if (r.override === 'everywhere') everywhere++;
  }

  console.log('  Matched by the rules:', matchedByMuseum);
  console.log(`  Kept rows the rules didn't match: ${kept} (hand-added or changed)`);
  if (keptMissing) console.log(`  Kept rows for works no longer in the database: ${keptMissing}`);
  console.log('  Rows in the file, by museum:', byMuseum);
  console.log(`  Total rows: ${rows.length.toLocaleString()} — search_only: ${(rows.length - everywhere).toLocaleString()}, override everywhere: ${everywhere}`);

  if (!DRY) {
    writeCsv(rows);
    console.log(`\n  Wrote ${path.relative(process.cwd(), CSV_PATH)}\n`);
  }
}

try {
  main();
} catch (err) {
  console.error('\nbuild-flags failed:', err.message);
  process.exit(1);
}
