const express = require('express');
const router = express.Router();
const { openDb } = require('../db');
const { ensureLevels, everywhereOnlySql } = require('../../src/moderation/levels');

// Homepage mosaic and banner: browsing, so only `everywhere` works.
router.get('/', async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 20, 60);

  try {
    const { db } = await openDb();
    ensureLevels(db);
    const artworks = db.prepare(`
      SELECT object_id, title, primary_image_small, primary_image
      FROM objects o
      WHERE is_public_domain = 1
        AND ${everywhereOnlySql('o')}
        AND (
          (primary_image_small IS NOT NULL AND primary_image_small != '')
          OR  (primary_image   IS NOT NULL AND primary_image   != '')
        )
      ORDER BY RANDOM()
      LIMIT ?
    `).all(limit);

    res.json({ results: artworks });
  } catch (err) {
    console.error('[random]', err.message);
    res.status(500).json({ error: 'Failed to fetch random artworks', detail: err.message });
  }
});

module.exports = router;
