/**
 * build-nga-db.js — loads National Gallery of Art (Washington, DC) open access
 * works into the existing moodboard.sqlite database.
 *
 * Source: the NGA's bulk CSVs at github.com/NationalGalleryOfArt/opendata,
 * refreshed daily. No API calls and no rate limits: five CSVs are downloaded
 * once (~240 MB) and joined in memory.
 *
 * Key design decisions:
 *   - NGA object IDs are offset by 4,000,000 (Met: none, AIC: 2,000,000).
 *   - Only works whose PRIMARY image is flagged openaccess=1 are loaded.
 *   - Image URLs come from the NGA's IIIF server, so there is no separate
 *     enrichment step.
 *   - NGA tags are mostly singular ("Flower"); theme recipes use the Met's
 *     plural vocabulary ("Flowers"). translateTag() converts at ingest so every
 *     existing theme works against the NGA without changes.
 *   - Nothing is dropped for its subject matter. Sensitive works are loaded like
 *     any other and handled by the content flags, which decide where they appear.
 *   - Idempotent: re-running replaces NGA rows in a single transaction and
 *     never touches Met or AIC rows. If it fails midway, nothing changes.
 *
 * Usage:
 *   node src/pipeline/build-nga-db.js --test          # report only, no DB write
 *   node src/pipeline/build-nga-db.js                 # full load
 *   node src/pipeline/build-nga-db.js --refresh       # re-download the CSVs first
 *   node src/pipeline/build-nga-db.js --csv-dir path  # use CSVs already on disk
 */

'use strict';

const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { DatabaseSync } = require('node:sqlite');
const { parse } = require('csv-parse');
const { DB_PATH } = require('./db');

// ─── Config ──────────────────────────────────────────────────────────────────

const CSV_BASE    = 'https://raw.githubusercontent.com/NationalGalleryOfArt/opendata/main/data';
const NGA_LINK    = 'https://www.nga.gov/collection/art-object-page';
const ID_OFFSET   = 4_000_000;
const MUSEUM_NAME = 'National Gallery of Art';

// Kept outside the project folder so OneDrive doesn't sync 240 MB of CSVs.
const DEFAULT_CSV_DIR = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), '.cache'),
  'moodboard-museum-cache', 'nga',
);

const argv    = process.argv.slice(2);
const TEST    = argv.includes('--test');
const REFRESH = argv.includes('--refresh');
const dirIdx  = argv.indexOf('--csv-dir');
const CSV_DIR = dirIdx !== -1 ? argv[dirIdx + 1] : DEFAULT_CSV_DIR;

// ─── Mapping to the shared vocabulary ────────────────────────────────────────

// The Index of American Design is ~18k watercolor renderings of American folk
// art and everyday objects, so it belongs with Drawings.
const CLASSIFICATION_MAP = {
  'Painting':                 'Paintings',
  'Print':                    'Prints',
  'Portfolio':                'Prints',
  'Drawing':                  'Drawings',
  'Index of American Design': 'Drawings',
  'Photograph':               'Photographs',
  'Sculpture':                'Sculpture',
  'Decorative Art':           'Decorative Arts',
  'Volume':                   'Books',
};

// The dataset only has internal department codes, so these are our own labels.
// Color search ranks by words in the department name ("paint", "print"…).
const DEPARTMENT_MAP = {
  'Painting':                 'Paintings',
  'Print':                    'Prints and Drawings',
  'Portfolio':                'Prints and Drawings',
  'Drawing':                  'Prints and Drawings',
  'Volume':                   'Prints and Drawings',
  'Index of American Design': 'Index of American Design',
  'Photograph':               'Photographs',
  'Sculpture':                'Sculpture and Decorative Arts',
  'Decorative Art':           'Sculpture and Decorative Arts',
};

// Translations that simple pluralizing can't work out.
const TAG_OVERRIDES = {
  'man': 'Men', 'male': 'Men', 'male figure': 'Men',
  'woman': 'Women', 'female': 'Women', 'female figure': 'Women', 'lady': 'Women',
  'child': 'Children', 'baby': 'Infants',
  'nude': 'Nudes', 'female nude': 'Nudes', 'male nude': 'Nudes',
  'leaf': 'Leaves', 'botanical': 'Botany',
  'city': 'Cities', 'cityscape': 'Cities', 'urban scene': 'Cities',
  'self': 'Self-portraits', 'civil war': 'American Civil War',
  'classical': 'Mythology', 'peasant': 'Peasants',
  'washington, george': 'George Washington',
  'ice skating': 'Skating', 'skater': 'Skating', 'ice skate': 'Skating',
  'snow scene': 'Snow', 'sleighing': 'Sleighs',
  'dancer': 'Dancers',
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

const clean = (v) => (v == null ? null : String(v).trim() || null);
const toInt = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : null; };

/** Turn an NGA term into the equivalent tag the recipes already use. */
function translateTag(term, knownTags) {
  const lower = term.toLowerCase();
  if (TAG_OVERRIDES[lower]) return TAG_OVERRIDES[lower];
  const candidates = [
    `${lower}s`, `${lower}es`, lower.replace(/y$/, 'ies'), lower.replace(/fe?$/, 'ves'), lower,
  ];
  for (const c of candidates) if (knownTags.has(c)) return knownTags.get(c);
  return term;
}

function imageUrls(iiifUrl) {
  return {
    full:  `${iiifUrl}/full/!843,843/0/default.jpg`,
    small: `${iiifUrl}/full/!400,400/0/default.jpg`,
  };
}

async function ensureCsv(name) {
  const file = path.join(CSV_DIR, `${name}.csv`);
  if (fs.existsSync(file) && !REFRESH) return file;
  fs.mkdirSync(CSV_DIR, { recursive: true });
  process.stdout.write(`  Downloading ${name}.csv … `);
  const res = await fetch(`${CSV_BASE}/${name}.csv`);
  if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${name}.csv`);
  // Download to a temp name so an interrupted download is never mistaken for a full one.
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(`${file}.part`));
  fs.renameSync(`${file}.part`, file);
  console.log(`${(fs.statSync(file).size / 1024 / 1024).toFixed(0)} MB`);
  return file;
}

async function eachRow(name, fn) {
  const file = await ensureCsv(name);
  const parser = fs.createReadStream(file).pipe(parse({ columns: true, bom: true }));
  for await (const row of parser) fn(row);
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nMoodboard Museum — NGA pipeline${TEST ? ' (TEST MODE, no database writes)' : ''}\n`);

  const db = new DatabaseSync(DB_PATH, { readOnly: TEST, timeout: 60000 });

  // The Met's tags are the shared vocabulary: lowercase → the Met's casing.
  const knownTags = new Map(
    db.prepare(`SELECT DISTINCT t.tag FROM object_tags t
                JOIN objects o ON o.object_id = t.object_id WHERE o.museum = 'The Met'`)
      .all().map((r) => [r.tag.toLowerCase(), r.tag]),
  );

  // 1. Open access images (this is the CC0 gate).
  const images = new Map();
  await eachRow('published_images', (r) => {
    if (r.viewtype === 'primary' && r.openaccess === '1') images.set(r.depictstmsobjectid, r.iiifurl);
  });

  // 2. Subject terms.
  const rawTerms = new Map();
  await eachRow('objects_terms', (r) => {
    if (r.termtype !== 'Keyword' && r.termtype !== 'Theme') return;
    if (!images.has(r.objectid) || !clean(r.term)) return;
    if (!rawTerms.has(r.objectid)) rawTerms.set(r.objectid, new Set());
    rawTerms.get(r.objectid).add(r.term.trim());
  });

  // 3. Lead artist (lowest display order).
  const people = new Map();
  await eachRow('constituents', (r) => people.set(r.constituentid, r));
  const lead = new Map();
  await eachRow('objects_constituents', (r) => {
    if (r.roletype !== 'artist' || !images.has(r.objectid)) return;
    const order = toInt(r.displayorder) ?? 999;
    const current = lead.get(r.objectid);
    if (!current || order < current.order) lead.set(r.objectid, { order, id: r.constituentid });
  });

  // 4. Objects.
  const rows = [];
  const byClass = {};
  let unmapped = 0;
  await eachRow('objects', (r) => {
    if (!images.has(r.objectid)) return;
    const classification = CLASSIFICATION_MAP[r.classification];
    if (!classification) { unmapped++; return; }

    const terms = [...(rawTerms.get(r.objectid) || [])];

    const artist = people.get(lead.get(r.objectid)?.id) || {};
    const { full, small } = imageUrls(images.get(r.objectid));
    const tags = new Map(); // keyed by lowercase so each tag is stored once
    for (const t of terms) {
      const tag = translateTag(t, knownTags);
      tags.set(tag.toLowerCase(), tag);
    }
    byClass[classification] = (byClass[classification] || 0) + 1;
    rows.push({
      tags: [...tags.values()],
      values: [
        ID_OFFSET + Number(r.objectid), clean(r.title), clean(r.attribution),
        clean(artist.displaydate), clean(artist.nationality),
        clean(r.displaydate), toInt(r.beginyear), toInt(r.endyear),
        clean(r.medium), classification, DEPARTMENT_MAP[r.classification],
        clean(artist.nationality), null, clean(r.creditline), null,
        0, 1, `${NGA_LINK}.${r.objectid}.html`,
        r.wikidataid ? `https://www.wikidata.org/wiki/${r.wikidataid}` : null,
        full, small, MUSEUM_NAME,
      ],
    });
  });

  const tagged = rows.filter((r) => r.tags.length > 0).length;
  console.log(`\n  Open access works:        ${rows.length.toLocaleString()}`);
  console.log(`  With subject tags:        ${tagged.toLocaleString()}`);
  console.log(`  Skipped, not artworks:    ${unmapped.toLocaleString()}`);
  console.log('  By type:', byClass);

  // A truncated download would otherwise replace good data with partial data.
  if (rows.length < 50_000) {
    throw new Error(`Expected 60k+ works, got ${rows.length}. Try again with --refresh.`);
  }

  if (TEST) {
    console.log('\n  Test complete. Run `npm run build-nga` to load these.\n');
    db.close();
    return;
  }

  // 5. Replace all NGA rows in one transaction.
  const lo = ID_OFFSET, hi = ID_OFFSET + 1_999_999;
  const insertObj = db.prepare(`
    INSERT INTO objects (
      object_id, title, artist_name, artist_bio, artist_nationality,
      object_date, begin_date, end_date, medium, classification,
      department, culture, period, credit_line, gallery_number,
      is_highlight, is_public_domain, link_resource, wikidata_url,
      primary_image, primary_image_small, museum
    ) VALUES (${Array(22).fill('?').join(', ')})`);
  const insertTag = db.prepare('INSERT INTO object_tags (object_id, tag) VALUES (?, ?)');

  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM object_tags WHERE object_id BETWEEN ? AND ?').run(lo, hi);
    db.prepare('DELETE FROM objects WHERE object_id BETWEEN ? AND ?').run(lo, hi);
    for (const { values, tags } of rows) {
      insertObj.run(...values);
      for (const tag of tags) insertTag.run(values[0], tag);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();

  console.log(`\n  Loaded into ${DB_PATH}`);
  console.log('  Next: `npm run extract-colors` so color search includes the NGA.\n');
}

main().catch((err) => {
  console.error('\nPipeline failed:', err.message);
  process.exit(1);
});
