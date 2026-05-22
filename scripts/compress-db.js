/**
 * compress-db.js — compresses moodboard.sqlite into the deployable snapshot.
 *
 * Run this after any pipeline update (build-aic, enrich, extract-colors) to
 * bake the current local database into the file that gets committed and
 * deployed.
 *
 * Usage:
 *   node scripts/compress-db.js
 *
 * Output:
 *   data/moodboard.sqlite.snapshot.gz  (overwrites existing)
 *
 * After running, commit and push the .gz file:
 *   git add data/moodboard.sqlite.snapshot.gz
 *   git commit -m "Update DB snapshot"
 *   git push
 */

'use strict';

const fs       = require('fs');
const path     = require('path');
const zlib     = require('zlib');
const { pipeline } = require('stream/promises');

const DB_PATH  = path.join(__dirname, '..', 'data', 'moodboard.sqlite');
const GZ_PATH  = path.join(__dirname, '..', 'data', 'moodboard.sqlite.snapshot.gz');

async function main() {
  if (!fs.existsSync(DB_PATH)) {
    console.error(`ERROR: database not found at ${DB_PATH}`);
    console.error('Run the pipeline first (npm run build-db, npm run build-aic, etc.)');
    process.exit(1);
  }

  const sizeMB = (fs.statSync(DB_PATH).size / 1024 / 1024).toFixed(1);
  console.log(`Compressing ${sizeMB} MB database → ${path.basename(GZ_PATH)} …`);

  const start = Date.now();
  await pipeline(
    fs.createReadStream(DB_PATH),
    zlib.createGzip({ level: 9 }),
    fs.createWriteStream(GZ_PATH),
  );

  const gzMB    = (fs.statSync(GZ_PATH).size / 1024 / 1024).toFixed(1);
  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`Done — ${gzMB} MB compressed in ${elapsed}s`);
  console.log(`\nNext steps:`);
  console.log(`  git add data/moodboard.sqlite.snapshot.gz`);
  console.log(`  git commit -m "Update DB snapshot"`);
  console.log(`  git push`);
}

main().catch((err) => {
  console.error('Compression failed:', err.message);
  process.exit(1);
});
