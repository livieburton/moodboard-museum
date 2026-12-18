/**
 * GET /api/search/color
 *
 * Single color (backward-compatible):
 *   hex=RRGGBB       — 6-digit hex (with or without #)
 *   l=&a=&b=         — CIELAB values directly
 *
 * Multiple colors:
 *   hexes=RRGGBB,RRGGBB,...   — comma-separated list (1–3 colors)
 *   mode=any|all              — OR (default) or AND
 *
 * Optional:
 *   limit=N          — max results (default 48, max 96)
 */

'use strict';

const express = require('express');
const router = express.Router();
const { searchByColor, searchByMultipleColors, hexToLab } = require('../../src/search/color-search');
const { isSearchOnly } = require('../../src/moderation/levels');

// Color search is browsing: only `everywhere` works.
const BROWSE = { exclude: isSearchOnly };

const HEX_RE = /^[0-9a-f]{6}$/;

router.get('/', (req, res) => {
  try {
    const { hex, hexes, mode = 'any', l, a, b, limit: limitParam } = req.query;
    const limit = Math.min(parseInt(limitParam, 10) || 48, 96);

    // ── Multi-color path ─────────────────────────────────────────────────────
    if (hexes) {
      const rawList = String(hexes).split(',').map(h => h.trim().replace(/^#/, '').toLowerCase());
      if (rawList.length < 1 || rawList.length > 3) {
        return res.status(400).json({ error: 'hexes must contain 1–3 colors' });
      }
      for (const h of rawList) {
        if (!HEX_RE.test(h)) {
          return res.status(400).json({ error: `Invalid hex: ${h}` });
        }
      }
      const validMode = mode === 'all' ? 'all' : 'any';
      const results = searchByMultipleColors(rawList, validMode, limit, BROWSE);
      const labels = rawList.map(h => `#${h.toUpperCase()}`).join(', ');
      const modeLabel = validMode === 'all' ? 'containing all of' : 'closest to';
      return res.json({
        results,
        matchReason: results.length > 0
          ? `Artworks ${modeLabel} ${labels}`
          : 'No matching artworks found for this color combination.',
      });
    }

    // ── Single-color path (backward-compatible) ──────────────────────────────
    let labColor;
    if (hex) {
      const clean = String(hex).replace(/^#/, '').toLowerCase();
      if (!HEX_RE.test(clean)) {
        return res.status(400).json({ error: 'Invalid hex color — expected 6 hex digits, e.g. 8B4513' });
      }
      labColor = hexToLab(clean);
    } else if (l !== undefined && a !== undefined && b !== undefined) {
      const lv = parseFloat(l), av = parseFloat(a), bv = parseFloat(b);
      if (isNaN(lv) || isNaN(av) || isNaN(bv)) {
        return res.status(400).json({ error: 'l, a, b must be valid numbers' });
      }
      labColor = { l: lv, a: av, b: bv };
    } else {
      return res.status(400).json({ error: 'Provide ?hex=RRGGBB, ?hexes=HEX,HEX, or ?l=&a=&b=' });
    }

    const results = searchByColor(labColor, limit, BROWSE);
    const displayHex = hex
      ? `#${String(hex).replace(/^#/, '').toUpperCase()}`
      : `LAB(${labColor.l.toFixed(0)}, ${labColor.a.toFixed(0)}, ${labColor.b.toFixed(0)})`;

    res.json({
      results,
      matchReason: results.length > 0
        ? `Artworks closest to ${displayHex}`
        : 'No color data yet — run extract-colors to populate the index',
    });
  } catch (err) {
    console.error('[color-search route]', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
