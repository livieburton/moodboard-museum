/**
 * build-aic-db.js — fetches Art Institute of Chicago artworks and inserts
 * them into the existing moodboard.sqlite database.
 *
 * Key design decisions:
 *   - AIC object IDs are offset by 2,000,000 to avoid collision with Met IDs.
 *   - Image URLs are constructed from image_id at insert time — no separate
 *     enrichment step needed (unlike the Met pipeline).
 *   - Runs against the live moodboard.sqlite; idempotent (INSERT OR REPLACE for
 *     objects; each object's tags are cleared and re-inserted).
 *   - After this script, run extract-colors.js to extract colors from AIC images.
 *
 * Pagination: uses AIC's search API with search_after cursor to retrieve all
 * public-domain artworks with images (typically 30–50k items), bypassing the
 * 10,000-result cap on standard pagination.
 *
 * Usage:
 *   node src/pipeline/build-aic-db.js --test        # 200 objects, no DB write
 *   node src/pipeline/build-aic-db.js               # full pull into moodboard.sqlite
 *   node src/pipeline/build-aic-db.js --limit 5000  # partial pull
 */

'use strict';

const { DatabaseSync } = require('node:sqlite');
const { DB_PATH } = require('./db');

// ─── Config ──────────────────────────────────────────────────────────────────

const AIC_API      = 'https://api.artic.edu/api/v1';
const IIIF_BASE    = 'https://www.artic.edu/iiif/2';
const AIC_LINK     = 'https://www.artic.edu/artworks';
const ID_OFFSET    = 2_000_000;  // ensures no collision with Met IDs (max ~900k)
const PAGE_SIZE    = 100;
const PAGE_DELAY   = 1100;       // ms between API pages (AIC rate limit: 60 req/min)
const SAVE_EVERY   = 50;         // save progress every N pages (~5,000 objects)
const TEST_LIMIT   = 200;
const MUSEUM_NAME  = 'Art Institute of Chicago';

// Fields we request from the AIC search API
const FIELDS = [
  'id', 'title', 'artist_display', 'artist_title',
  'date_display', 'date_start', 'date_end',
  'medium_display', 'artwork_type_title', 'department_title',
  'place_of_origin', 'credit_line', 'is_public_domain',
  'image_id', 'style_title', 'subject_titles', 'term_titles',
  'classification_titles',
].join(',');

// ─── CLI args ─────────────────────────────────────────────────────────────────

const argv  = process.argv.slice(2);
const TEST  = argv.includes('--test');
const li    = argv.indexOf('--limit');
const LIMIT = li !== -1 ? parseInt(argv[li + 1], 10) : (TEST ? TEST_LIMIT : Infinity);

// ─── Helpers ──────────────────────────────────────────────────────────────────

const clean = (v) => (v == null || v === '' ? null : String(v).trim()) || null;

// Map AIC artwork_type_title values to the shared classification vocabulary
// used by the Met and the recipe/query layer. Without this, classification
// filters in theme recipes silently exclude all AIC works.
const CLASSIFICATION_MAP = {
  'Print':                   'Prints',
  'Drawing and Watercolor':  'Drawings',
  'Painting':                'Paintings',
  'Photograph':              'Photographs',
  'Textile':                 'Textiles',
  'Costume and Accessories': 'Costume',
  'Arms':                    'Arms and Armor',
  'Armor':                   'Arms and Armor',
};

function normalizeClassification(raw) {
  if (!raw) return null;
  return CLASSIFICATION_MAP[raw] || raw;
}
const toInt = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : null; };
const toBool = (v) => (v ? 1 : 0);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Parse AIC's artist_display string (e.g. "Georges Seurat (French, 1859–1891)")
 * into separate name and bio fields.
 */
function parseArtist(artistDisplay, artistTitle) {
  if (!artistDisplay && !artistTitle) return { name: null, bio: null, nationality: null };
  const display = artistDisplay || artistTitle;
  const match   = display.match(/^(.*?)\s*\(([^)]+)\)\s*$/s);
  if (match) {
    const bio          = clean(match[2]);
    const nationality  = bio ? clean(bio.split(',')[0]) : null;
    return {
      name:        clean(artistTitle || match[1]),
      bio,
      nationality,
    };
  }
  return { name: clean(artistTitle || display), bio: null, nationality: null };
}

/** Build image URLs from AIC's IIIF image_id. */
function imageUrls(imageId) {
  if (!imageId) return { full: null, small: null };
  return {
    full:  `${IIIF_BASE}/${imageId}/full/843,/0/default.jpg`,
    small: `${IIIF_BASE}/${imageId}/full/400,/0/default.jpg`,
  };
}

/** Collect tags from AIC's various tag arrays. */
function extractTags(rec) {
  const sets = [
    rec.subject_titles,
    rec.term_titles,
    rec.classification_titles,
  ];
  const seen = new Set();
  const tags = [];
  for (const arr of sets) {
    if (!Array.isArray(arr)) continue;
    for (const t of arr) {
      const cleaned = clean(t);
      if (cleaned && !seen.has(cleaned.toLowerCase())) {
        seen.add(cleaned.toLowerCase());
        tags.push(cleaned);
      }
    }
  }
  return tags;
}

/** Map an AIC API record to our database row. */
function recordToRow(rec) {
  const { name, bio, nationality } = parseArtist(rec.artist_display, rec.artist_title);
  const { full, small }            = imageUrls(rec.image_id);

  return {
    object_id:           ID_OFFSET + rec.id,
    title:               clean(rec.title),
    artist_name:         name,
    artist_bio:          bio,
    artist_nationality:  nationality,
    object_date:         clean(rec.date_display),
    begin_date:          toInt(rec.date_start),
    end_date:            toInt(rec.date_end),
    medium:              clean(rec.medium_display),
    classification:      normalizeClassification(clean(rec.artwork_type_title)),
    department:          clean(rec.department_title),
    culture:             clean(rec.place_of_origin),
    period:              clean(rec.style_title),
    credit_line:         clean(rec.credit_line),
    gallery_number:      null,
    is_highlight:        0,
    is_public_domain:    toBool(rec.is_public_domain),
    link_resource:       `${AIC_LINK}/${rec.id}`,
    wikidata_url:        null,
    primary_image:       full,
    primary_image_small: small,
    museum:              MUSEUM_NAME,
  };
}

// ─── AIC API ──────────────────────────────────────────────────────────────────

/**
 * Fetch one page of public-domain AIC artworks with images.
 * Uses an explicit id range filter (id > afterId) for reliable cursor-based
 * pagination. The AIC API's search_after parameter does not advance correctly
 * and causes the first page to be returned on every request.
 *
 * @param {number|null} afterId  — last ID from previous page (null for first page)
 */
async function fetchPage(afterId = null) {
  const mustClauses = [
    { term:   { is_public_domain: true } },
    { exists: { field: 'image_id' } },
  ];
  if (afterId !== null) {
    mustClauses.push({ range: { id: { gt: afterId } } });
  }

  const body = {
    query: { bool: { must: mustClauses } },
    fields:  FIELDS.split(','),
    limit:   PAGE_SIZE,
    sort:    [{ id: 'asc' }],
  };

  const res = await fetch(`${AIC_API}/artworks/search`, {
    method:  'POST',
    headers: {
      'Content-Type': 'application/json',
      'AIC-User-Agent': 'MoodboardMuseum/1.0 (educational; contact via github)',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`AIC API returned HTTP ${res.status}: ${text.slice(0, 200)}`);
  }

  return res.json();
}

// ─── Database ─────────────────────────────────────────────────────────────────

function ensureMuseumColumn(db) {
  const cols    = db.prepare('PRAGMA table_info(objects)').all();
  const hasCol  = cols.some((c) => c.name === 'museum');
  if (!hasCol) {
    db.exec(`ALTER TABLE objects ADD COLUMN museum TEXT NOT NULL DEFAULT 'The Met';`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_objects_museum ON objects(museum);`);
    console.log("  [migration] Added museum column (existing rows default to 'The Met').");
  }
}

function prepareStatements(db) {
  const insertObj = db.prepare(`
    INSERT OR REPLACE INTO objects (
      object_id, title, artist_name, artist_bio, artist_nationality,
      object_date, begin_date, end_date, medium, classification,
      department, culture, period, credit_line, gallery_number,
      is_highlight, is_public_domain, link_resource, wikidata_url,
      primary_image, primary_image_small, museum
    ) VALUES (
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?
    )
  `);

  // object_tags has no unique constraint, so INSERT OR IGNORE would never skip
  // anything: each re-run used to add every tag again. Clearing an object's
  // tags before re-inserting them keeps re-runs idempotent.
  const deleteTags = db.prepare(`DELETE FROM object_tags WHERE object_id = ?`);
  const insertTag = db.prepare(
    `INSERT INTO object_tags (object_id, tag) VALUES (?, ?)`
  );

  return { insertObj, deleteTags, insertTag };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nMoodboard Museum — AIC pipeline${TEST ? ' (TEST MODE)' : ''}\n`);

  if (TEST) {
    console.log(`  Test mode: fetching up to ${LIMIT} objects (no database writes)\n`);
  }

  // Open DB (unless test mode)
  let db, insertObj, deleteTags, insertTag;
  if (!TEST) {
    db = new DatabaseSync(DB_PATH, { timeout: 60000 });
    db.exec('PRAGMA busy_timeout = 60000;');
    db.exec('PRAGMA journal_mode = WAL;');  // better write concurrency
    ensureMuseumColumn(db);
    ({ insertObj, deleteTags, insertTag } = prepareStatements(db));
    console.log(`  Writing to: ${DB_PATH}\n`);
  }

  let afterId    = null;
  let pageNum    = 0;
  let total      = 0;
  let stored     = 0;
  let skipped    = 0;
  let done       = false;

  while (!done) {
    // Fetch a page
    let json;
    try {
      json = await fetchPage(afterId);
    } catch (err) {
      console.error(`\n  API error on page ${pageNum + 1}: ${err.message}`);
      console.error('  Stopping. Re-run to resume from last checkpoint.');
      break;
    }

    const { data, pagination } = json;
    pageNum++;

    if (pageNum === 1) {
      total = pagination.total;
      console.log(`  Total public-domain AIC artworks with images: ${total.toLocaleString()}`);
      if (Number.isFinite(LIMIT)) {
        console.log(`  Limiting to ${LIMIT.toLocaleString()} objects\n`);
      } else {
        console.log('');
      }
    }

    if (!data || data.length === 0) break;

    // Process records
    if (!TEST) db.exec('BEGIN');
    for (const rec of data) {
      if (stored + skipped >= LIMIT) { done = true; break; }

      // Double-check image_id present (search filter should guarantee this)
      if (!rec.image_id) { skipped++; continue; }

      const row  = recordToRow(rec);
      const tags = extractTags(rec);

      if (!TEST) {
        insertObj.run(
          row.object_id, row.title, row.artist_name, row.artist_bio, row.artist_nationality,
          row.object_date, row.begin_date, row.end_date, row.medium, row.classification,
          row.department, row.culture, row.period, row.credit_line, row.gallery_number,
          row.is_highlight, row.is_public_domain, row.link_resource, row.wikidata_url,
          row.primary_image, row.primary_image_small, row.museum,
        );
        deleteTags.run(row.object_id);
        for (const tag of tags) {
          insertTag.run(row.object_id, tag);
        }
      }

      stored++;
    }
    if (!TEST) db.exec('COMMIT');

    // Progress
    const pct = total > 0 ? Math.round((stored + skipped) / total * 100) : '?';
    process.stdout.write(
      `\r  Page ${pageNum} — stored ${stored.toLocaleString()} | skipped ${skipped} | ${pct}%   `
    );

    // Periodic save (WAL mode keeps DB consistent, but flush journal periodically)
    if (!TEST && pageNum % SAVE_EVERY === 0) {
      db.exec('PRAGMA wal_checkpoint(PASSIVE);');
      console.log(`\n  [checkpoint] ${stored.toLocaleString()} records written`);
    }

    // Advance cursor
    afterId = data[data.length - 1].id;

    // Check if we're done
    if (data.length < PAGE_SIZE || done) break;

    // Polite delay
    await sleep(PAGE_DELAY);
  }

  console.log('\n');

  if (!TEST) {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    db.close();
  }

  console.log('  ── Done ────────────────────────────────────────────────────');
  console.log(`    Artworks stored:  ${stored.toLocaleString()}`);
  console.log(`    Skipped (no img): ${skipped}`);

  if (TEST) {
    console.log('\n  Test complete — database untouched.');
    console.log('  Run without --test to do the full pull.\n');
  } else {
    console.log('\n  Next step: run extract-colors to process AIC image colors.');
    console.log('  The server will pick up AIC artworks on next restart.\n');
  }
}

main().catch((err) => {
  console.error('\nPipeline failed:', err.message);
  process.exit(1);
});
