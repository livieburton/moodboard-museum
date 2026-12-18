const express = require('express');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const https = require('https');
const http = require('http');
const { pipeline } = require('stream/promises');
const { openDb } = require('./db');
const { loadColors } = require('../src/search/color-search');
const { loadFlags, initLevels } = require('../src/moderation/levels');

// Read the content flags before anything else. If the file is missing or
// invalid, stop here: the server must never run without them, because then
// search-only works would appear on the homepage, in themes and color search.
try {
  const f = loadFlags();
  console.log(`[levels] Content flags loaded: ${f.rows} rows, ${f.everywhere} overridden to everywhere.`);
} catch (err) {
  console.error(`\nERROR: ${err.message}\n`);
  process.exit(1);
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json());

const PORT = process.env.PORT || 3001;

// Tracks whether the DB and color index have finished loading.
// API routes are gated behind this so callers get a fast 503 (not a hang)
// during the cold-start window rather than waiting in silence.
let serverReady = false;
app.use('/api/', (_req, res, next) => {
  if (!serverReady) return res.status(503).json({ error: 'Server is starting up — please try again in a moment.' });
  next();
});

app.use('/api/themes', require('./routes/themes'));
app.use('/api/search/color', require('./routes/color-search')); // must be before /api/search
app.use('/api/search', require('./routes/search'));
app.use('/api/random', require('./routes/random'));
app.use('/api/image-proxy', require('./routes/image-proxy'));
app.use('/api/stats', require('./routes/stats'));

if (process.env.NODE_ENV === 'production') {
  const distDir = path.join(__dirname, '..', 'dist');
  app.use(express.static(distDir));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

// Start listening immediately so Railway's health check passes right away.
// The DB and color index finish loading in the background; API routes return
// 503 until serverReady flips to true.
app.listen(PORT, () => {
  console.log(`Moodboard Museum server on http://localhost:${PORT} (loading database…)`);
  console.log(process.env.ANTHROPIC_API_KEY ? 'API key loaded' : 'API KEY MISSING');
});

// Minimum sizes to distinguish real files from Git LFS pointers (~134 bytes)
// or zero-byte crash artifacts.
const MIN_DB_BYTES = 50 * 1024 * 1024;  // 50 MB — real sqlite is 200 MB+
const MIN_GZ_BYTES = 10 * 1024 * 1024;  // 10 MB — real gz is 100 MB+

/**
 * Download a file from a URL to a local path, following redirects.
 * Shows a progress indicator. Used to fetch the database snapshot from
 * GitHub Releases (or any public URL set in DATABASE_URL).
 */
function downloadFile(url, destPath, redirectsLeft = 10) {
  return new Promise((resolve, reject) => {
    if (redirectsLeft < 0) return reject(new Error('Too many redirects'));
    const mod = url.startsWith('https') ? https : http;
    mod.get(url, { headers: { 'User-Agent': 'MoodboardMuseum/1.0' } }, (res) => {
      // Follow redirects (GitHub Releases uses several)
      if (res.statusCode >= 301 && res.statusCode <= 308 && res.headers.location) {
        res.resume();
        return downloadFile(res.headers.location, destPath, redirectsLeft - 1)
          .then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} downloading database`));
      }
      const total    = parseInt(res.headers['content-length'] || '0', 10);
      const file     = fs.createWriteStream(destPath);
      let   received = 0;
      res.on('data', (chunk) => {
        received += chunk.length;
        const mb  = (received  / 1024 / 1024).toFixed(0);
        const tot = (total     / 1024 / 1024).toFixed(0);
        process.stdout.write(total ? `\r  ${mb} / ${tot} MB` : `\r  ${mb} MB`);
      });
      res.pipe(file);
      file.on('finish', () => file.close(() => { console.log(''); resolve(); }));
      file.on('error', (err) => { try { fs.unlinkSync(destPath); } catch (_) {} reject(err); });
      res.on('error',  (err) => { try { fs.unlinkSync(destPath); } catch (_) {} reject(err); });
    }).on('error', reject);
  });
}

async function ensureDatabase() {
  const dbPath = path.join(__dirname, '..', 'data', 'moodboard.sqlite');
  const gzPath = path.join(__dirname, '..', 'data', 'moodboard.sqlite.snapshot.gz');

  // Skip decompression only if the sqlite file looks like a real database.
  // Stale/empty files from crash loops are smaller than MIN_DB_BYTES.
  if (fs.existsSync(dbPath)) {
    const dbBytes = fs.statSync(dbPath).size;
    if (dbBytes >= MIN_DB_BYTES) {
      console.log(`Database found (${(dbBytes / 1024 / 1024).toFixed(0)} MB), skipping decompression.`);
      return;
    }
    console.log(`Stale database (${dbBytes} bytes) — removing and starting fresh.`);
    fs.unlinkSync(dbPath);
  }

  // Check if the gz is real or a Git LFS pointer.
  const gzExists = fs.existsSync(gzPath);
  const gzBytes  = gzExists ? fs.statSync(gzPath).size : 0;
  const gzIsReal = gzExists && gzBytes >= MIN_GZ_BYTES;

  // If the gz is missing or is just an LFS pointer, try downloading it.
  if (!gzIsReal) {
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) {
      console.error('ERROR: No valid database snapshot found and DATABASE_URL is not set.');
      console.error('Set DATABASE_URL to the public download URL of moodboard.sqlite.snapshot.gz');
      console.error('(e.g. a GitHub Releases asset URL)');
      process.exit(1);
    }
    console.log(`Downloading database snapshot from ${dbUrl}`);
    fs.mkdirSync(path.dirname(gzPath), { recursive: true });
    await downloadFile(dbUrl, gzPath);
  }

  const finalGzBytes = fs.statSync(gzPath).size;
  console.log(`Decompressing snapshot (${(finalGzBytes / 1024 / 1024).toFixed(0)} MB)…`);
  await pipeline(
    fs.createReadStream(gzPath),
    zlib.createGunzip(),
    fs.createWriteStream(dbPath),
  );
  const mb = (fs.statSync(dbPath).size / 1024 / 1024).toFixed(0);
  console.log(`Database ready (${mb} MB).`);
}

ensureDatabase()
  .then(() => openDb())
  .then(({ db }) => {
    // Apply museum column migration if the snapshot predates multi-museum support.
    // Safe to run on every startup — skips immediately if the column already exists.
    const colNames = db.prepare('PRAGMA table_info(objects)').all().map((r) => r.name);
    if (!colNames.includes('museum')) {
      console.log('[db] Applying museum column migration…');
      db.exec("ALTER TABLE objects ADD COLUMN museum TEXT NOT NULL DEFAULT 'The Met'");
      db.exec('CREATE INDEX IF NOT EXISTS idx_objects_museum ON objects(museum)');
    }

    // Case-insensitive tag index used by every theme and search query. Older
    // snapshots don't have it; building it takes a few seconds, once.
    const hasLowerTagIndex = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_tags_lower'"
    ).get();
    if (!hasLowerTagIndex) {
      console.log('[db] Building lowercase tag index…');
      const t0 = Date.now();
      db.exec('CREATE INDEX IF NOT EXISTS idx_tags_lower ON object_tags(LOWER(tag), object_id)');
      console.log(`[db] Lowercase tag index ready (${Date.now() - t0} ms).`);
    }

    // Decide every work's level (search_only or everywhere) before serving.
    const lv = initLevels(db);
    console.log(`[levels] ${lv.searchOnly} works are search_only ` +
      `(${lv.fromCsv} from content-flags.csv, ${lv.fromTags} from GLOBAL_EXCLUDE_TAGS).`);

    // Build in-memory color index (non-blocking — empty index if no rows yet)
    loadColors(db);
    serverReady = true;
    console.log('Server fully ready.');
  })
  .catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
