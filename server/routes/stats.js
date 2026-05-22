const express = require('express');
const router = express.Router();
const { openDb } = require('../db');

router.get('/', async (req, res) => {
  try {
    const { db } = await openDb();
    const row = db.prepare(`
      SELECT COUNT(*) as total FROM objects
      WHERE primary_image_small IS NOT NULL AND primary_image_small != ''
    `).get();
    res.json({ total: row?.total ?? 0 });
  } catch (err) {
    console.error('[stats]', err.message);
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

module.exports = router;
