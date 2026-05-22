const express = require('express');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const { pipeline } = require('stream/promises');
const { openDb } = require('../src/pipeline/db');
const { loadColors } = require('../src/search/color-search');

const app = express();
app.set('trust proxy', 1);
app.use(express.json());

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

const PORT = process.env.PORT || 3001;

async function ensureDatabase() {
  const dbPath  = path.join(__dirname, '..', 'data', 'moodboard.sqlite');
  const gzPath  = path.join(__dirname, '..', 'data', 'moodboard.sqlite.snapshot.gz');

  if (fs.existsSync(dbPath)) {
    console.log('Database found, skipping decompression.');
    return;
  }

  if (!fs.existsSync(gzPath)) {
    console.error('ERROR: no database or compressed snapshot found at', gzPath);
    process.exit(1);
  }

  console.log('Decompressing database snapshot…');
  await pipeline(
    fs.createReadStream(gzPath),
    zlib.createGunzip(),
    fs.createWriteStream(dbPath),
  );
  const mb = (fs.statSync(dbPath).size / 1024 / 1024).toFixed(2);
  console.log(`Database ready (${mb} MB).`);
}

ensureDatabase()
  .then(() => openDb())
  .then(({ db }) => {
    // Apply museum column migration if the snapshot predates multi-museum support.
    // Safe to run on every startup — skips immediately if the column already exists.
    const tableInfo = db.exec('PRAGMA table_info(objects)');
    const colNames  = tableInfo[0]?.values?.map((r) => r[1]) ?? [];
    if (!colNames.includes('museum')) {
      console.log('[db] Applying museum column migration…');
      db.run("ALTER TABLE objects ADD COLUMN museum TEXT NOT NULL DEFAULT 'The Met'");
      db.run('CREATE INDEX IF NOT EXISTS idx_objects_museum ON objects(museum)');
    }

    // Build in-memory color index (non-blocking — empty index if no rows yet)
    loadColors(db);
    app.listen(PORT, () => {
      console.log(`Moodboard Museum server on http://localhost:${PORT}`);
      console.log(process.env.ANTHROPIC_API_KEY ? 'API key loaded' : 'API KEY MISSING');
    });
  })
  .catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
