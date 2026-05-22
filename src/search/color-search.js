/**
 * color-search.js — in-memory color index + deltaE search.
 *
 * At server startup, call loadColors(db) once to build the index.
 * Then call searchByColor(labColor, limit) to get ranked results.
 *
 * The index is a Map:  object_id → [ { l, a, b, weight }, … ]
 *
 * Scoring: for each candidate, compute the weighted sum of deltaE distances
 * between the query color and each of the artwork's extracted cluster colors,
 * weighted by cluster weight.  Lower score = closer color match.
 */

'use strict';

// In-memory index: Map<number, Array<{l, a, b, weight}>>
let colorIndex = new Map();
// Parallel lookup for object metadata needed by the search results
let metaIndex = new Map(); // object_id → { title, artist_name, museum, primary_image_small, primary_image, link_resource }

/**
 * Build the in-memory color index from the sql.js Database.
 * Call once at server startup.
 *
 * @param {import('sql.js').Database} db
 */
function loadColors(db) {
  colorIndex = new Map();
  metaIndex  = new Map();

  // Check the table exists before querying — production DB may not have it yet.
  const tableCheck = db.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='colors'");
  if (!tableCheck.length || !tableCheck[0].values.length) {
    console.log('[color-search] colors table not found — color features disabled until migration runs.');
    return;
  }

  // Load all color rows — exclude fragments and inlays (small isolated
  // archaeological objects on plain backdrops that dominate color results).
  const colorStmt = db.prepare(
    `SELECT c.object_id, c.l, c.a, c.b, c.weight
     FROM   colors c
     INNER JOIN objects o ON o.object_id = c.object_id
     WHERE  c.weight > 0
       AND  NOT (
              LOWER(o.title) LIKE '%fragment%'
              AND LOWER(o.title) NOT LIKE '%textile%'
              AND LOWER(o.title) NOT LIKE '%silk%'
              AND LOWER(o.title) NOT LIKE '%embroid%'
              AND LOWER(o.title) NOT LIKE '%woven%'
              AND LOWER(o.title) NOT LIKE '%weav%'
              AND LOWER(o.title) NOT LIKE '%tapestry%'
              AND LOWER(o.title) NOT LIKE '%carpet%'
              AND LOWER(o.title) NOT LIKE '%lace%'
              AND LOWER(o.title) NOT LIKE '%fabric%'
           )
       AND  LOWER(o.title) NOT LIKE '%inlay%'
     ORDER BY c.object_id`
  );
  colorStmt.bind([]);
  while (colorStmt.step()) {
    const row = colorStmt.getAsObject();
    const id = row.object_id;
    if (!colorIndex.has(id)) colorIndex.set(id, []);
    colorIndex.get(id).push({ l: row.l, a: row.a, b: row.b, weight: row.weight });
  }
  colorStmt.free();

  if (colorIndex.size === 0) {
    console.log('[color-search] No color data found — color search will return empty results.');
    return;
  }

  // Load metadata via JOIN — same fragment/inlay exclusion
  const metaStmt = db.prepare(
    `SELECT DISTINCT o.object_id, o.title, o.artist_name, o.department, o.museum,
            o.primary_image_small, o.primary_image, o.link_resource
     FROM   objects o
     INNER JOIN colors c ON c.object_id = o.object_id
     WHERE  NOT (
              LOWER(o.title) LIKE '%fragment%'
              AND LOWER(o.title) NOT LIKE '%textile%'
              AND LOWER(o.title) NOT LIKE '%silk%'
              AND LOWER(o.title) NOT LIKE '%embroid%'
              AND LOWER(o.title) NOT LIKE '%woven%'
              AND LOWER(o.title) NOT LIKE '%weav%'
              AND LOWER(o.title) NOT LIKE '%tapestry%'
              AND LOWER(o.title) NOT LIKE '%carpet%'
              AND LOWER(o.title) NOT LIKE '%lace%'
              AND LOWER(o.title) NOT LIKE '%fabric%'
           )
       AND  LOWER(o.title) NOT LIKE '%inlay%'`
  );
  metaStmt.bind([]);
  while (metaStmt.step()) {
    const row = metaStmt.getAsObject();
    metaIndex.set(row.object_id, { ...row, department: row.department || '', museum: row.museum || 'The Met' });
  }
  metaStmt.free();

  console.log(`[color-search] Loaded ${colorIndex.size} objects into color index.`);
}

/**
 * Chroma (colorfulness) of a LAB cluster: sqrt(a² + b²).
 * Near-grey pixels have chroma < ~10; vivid colors > ~30.
 */
function labChroma(a, b) {
  return Math.sqrt(a * a + b * b);
}

/**
 * For a given query color, return only the "relevant" clusters from an artwork.
 * If the query is chromatic (has real hue), we ignore near-grey/near-white
 * background clusters so museum backdrops don't pollute color matching.
 * Falls back to all clusters if no chromatic ones exist.
 *
 * @param {Array<{l,a,b,weight}>} clusters
 * @param {number} queryChroma
 * @returns {Array<{l,a,b,weight}>}
 */
/**
 * @param {boolean} strict — true for multi-color search (min-cluster-distance
 *   doesn't use weights, so we must filter by weight to stop calibration-bar
 *   colour patches from matching). False for single-color (weighted-sum scoring
 *   already marginalises tiny clusters, so no weight floor needed).
 */
function relevantClusters(clusters, queryChroma, strict = false) {
  if (queryChroma < 12) return clusters; // grey/neutral query: match everything
  // For chromatic queries: require real hue.
  // In strict (multi-color) mode, also require meaningful pixel share (≥3%)
  // to filter out colour-calibration ruler patches (~0.5–1% of pixels).
  const chromatic = strict
    ? clusters.filter(c => labChroma(c.a, c.b) > 10 && c.weight >= 0.03)
    : clusters.filter(c => labChroma(c.a, c.b) > 10);
  return chromatic.length > 0 ? chromatic : clusters;
}

/**
 * Score multiplier based on department — boosts paintings so they
 * float above decorative objects with equally good color matches.
 * Lower multiplier = better rank (scores are distances, lower = closer).
 */
/**
 * @param {string}  dept
 * @param {boolean} singleColor — true for single-color search (let pure color
 *   matches win naturally); false for multi-color (boost paintings that carry
 *   complex palettes).
 */
function deptMultiplier(dept, singleColor = false) {
  if (!dept) return 1.0;
  const d = dept.toLowerCase();

  if (singleColor) {
    // Single color: very light touch — let the closest color win.
    // Slight painting nudge so they're not completely buried.
    if (d.includes('paint')) return 0.85;
    if (d.includes('drawing') || d.includes('print')) return 0.90;
    return 1.0;
  }

  // Multi-color: strongly favour flat visual art; penalise single-hue objects.
  // Textiles are checked before decorative arts — a woven fabric is exactly the
  // kind of multi-color object we want to surface.
  if (d.includes('paint')) return 0.40;
  if (d.includes('drawing') || d.includes('print')) return 0.55;
  if (d.includes('photograph')) return 0.60;
  if (d.includes('medieval')) return 0.65;
  if (d.includes('textile') || d.includes('fiber') || d.includes('ratti')) return 0.70;
  if (d.includes('decorative') || d.includes('sculpture')) return 1.40;
  if (d.includes('asian')) return 1.30;
  if (d.includes('egyptian') || d.includes('ancient')) return 1.30;
  return 1.0;
}

/**
 * Remove duplicate titles from a scored+sorted results array,
 * keeping only the highest-scoring (first) result per title.
 */
function deduplicate(results) {
  const seen = new Set();
  return results.filter(r => {
    const key = (r.title || '').toLowerCase().trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Convert a hex color string to CIELAB.
 *
 * @param {string} hex — e.g. '#8B4513' or '8B4513'
 * @returns {{ l: number, a: number, b: number }}
 */
function hexToLab(hex) {
  hex = hex.replace(/^#/, '');
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return rgbToLab(r, g, b);
}

function linearize(c) {
  c = c / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgbToLab(r, g, b) {
  const rl = linearize(r);
  const gl = linearize(g);
  const bl = linearize(b);

  const X = rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375;
  const Y = rl * 0.2126729 + gl * 0.7151522 + bl * 0.0721750;
  const Z = rl * 0.0193339 + gl * 0.1191920 + bl * 0.9503041;

  const Xn = 0.95047, Yn = 1.00000, Zn = 1.08883;
  const f = (t) => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;

  const L = 116 * f(Y / Yn) - 16;
  const a = 500 * (f(X / Xn) - f(Y / Yn));
  const bv = 200 * (f(Y / Yn) - f(Z / Zn));
  return { l: L, a, b: bv };
}

/**
 * Search for artworks by color.
 *
 * @param {{ l: number, a: number, b: number }} labColor
 * @param {number} limit — max results to return (default 48)
 * @returns {Array<object>} — ranked artwork objects, closest color first
 */
function searchByColor(labColor, limit = 48) {
  if (colorIndex.size === 0) return [];

  const { l: ql, a: qa, b: qb } = labColor;
  const scored = [];

  for (const [objectId, clusters] of colorIndex) {
    // Original weighted deltaE: use ALL clusters, weighted by pixel share.
    // No dept multiplier, no cluster filtering — let the closest color win.
    let score = 0;
    for (const cluster of clusters) {
      const dl = ql - cluster.l;
      const da = qa - cluster.a;
      const db = qb - cluster.b;
      score += cluster.weight * Math.sqrt(dl * dl + da * da + db * db);
    }
    scored.push({ objectId, score });
  }

  scored.sort((a, b) => a.score - b.score);

  const results = [];
  for (let i = 0; i < Math.min(scored.length, limit); i++) {
    const { objectId } = scored[i];
    const meta = metaIndex.get(objectId);
    if (!meta) continue;
    results.push({
      object_id:           objectId,
      title:               meta.title,
      artist_name:         meta.artist_name,
      museum:              meta.museum || 'The Met',
      primary_image_small: meta.primary_image_small,
      primary_image:       meta.primary_image,
      link_resource:       meta.link_resource,
    });
  }

  return results;
}

/**
 * Compute the color proximity score for a single artwork.
 * Returns null if the artwork has no color data.
 * Lower score = closer color match (same scale as searchByColor).
 */
function getColorScore(objectId, labColor) {
  const clusters = colorIndex.get(objectId);
  if (!clusters || clusters.length === 0) return null;
  const { l: ql, a: qa, b: qb } = labColor;
  let score = 0;
  for (const cluster of clusters) {
    const dl = ql - cluster.l;
    const da = qa - cluster.a;
    const db = qb - cluster.b;
    score += cluster.weight * Math.sqrt(dl * dl + da * da + db * db);
  }
  return score;
}

/**
 * Re-rank an array of theme results by blending thematic position with
 * color proximity.  Strong theme fits drift down only slightly when the
 * color doesn't match; on-theme + on-color results rise to the top.
 *
 * Scoring: 70% thematic rank + 30% color proximity (both normalised to [0,1]).
 * Artworks with no color data are treated as neutral (0.5) on the color axis.
 *
 * @param {Array<object>} results   - Ordered theme results (best theme first).
 * @param {string}        colorHex  - Target hex color, e.g. '#0047AB'.
 * @returns {Array<object>}          - Re-ordered results array.
 */
function reRankByColor(results, colorHex, colorWeight = 0.3) {
  if (!results.length || !colorHex) return results;

  const labColor = hexToLab(colorHex);
  const n = results.length;

  const withScores = results.map((r, i) => {
    const thematicScore = 1 - i / n;
    const rawColorScore = getColorScore(r.object_id, labColor);
    return { r, thematicScore, rawColorScore };
  });

  const validScores = withScores.map((x) => x.rawColorScore).filter((s) => s !== null);
  if (validScores.length === 0) return results;

  const minScore = Math.min(...validScores);
  const maxScore = Math.max(...validScores);
  const range = maxScore - minScore || 1;

  const scored = withScores.map(({ r, thematicScore, rawColorScore }) => {
    const colorNorm = rawColorScore === null
      ? 0.5
      : 1 - (rawColorScore - minScore) / range;
    return { r, score: (1 - colorWeight) * thematicScore + colorWeight * colorNorm };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.map((x) => x.r);
}

/**
 * Search for artworks by multiple colors simultaneously.
 *
 * OR  mode ('any'): score each color independently, then round-robin interleave
 *   the per-color rankings so every selected color is represented evenly.
 *
 * AND mode ('all'): score each artwork by its WORST match across all query colors
 *   (minimax). Artworks containing all selected colors rise to the top. Artworks
 *   clearly missing any color (worst deltaE > 35) are excluded entirely.
 *
 * @param {string[]}        hexColors  — Array of hex strings (1–3 colors)
 * @param {'any'|'all'}     mode       — 'any' = OR, 'all' = AND
 * @param {number}          limit      — max results to return (default 48)
 * @returns {Array<object>}
 */
function searchByMultipleColors(hexColors, mode = 'any', limit = 48) {
  if (colorIndex.size === 0 || hexColors.length === 0) return [];
  if (hexColors.length === 1) return searchByColor(hexToLab(hexColors[0]), limit);

  const labColors = hexColors.map(hex => hexToLab(hex));

  /** Build a result object from an objectId, or null if no metadata. */
  function buildResult(objectId) {
    const meta = metaIndex.get(objectId);
    if (!meta) return null;
    return {
      object_id:           objectId,
      title:               meta.title,
      artist_name:         meta.artist_name,
      museum:              meta.museum || 'The Met',
      primary_image_small: meta.primary_image_small,
      primary_image:       meta.primary_image,
      link_resource:       meta.link_resource,
    };
  }

  // ── OR mode: round-robin interleave per-color rankings ───────────────────
  if (mode === 'any') {
    // Score each artwork separately for each query color, producing one sorted
    // list per color. Then interleave round-robin so every color contributes
    // an equal share of the final results instead of the most-represented
    // color dominating the top.
    const perColor = labColors.map(({ l: ql, a: qa, b: qb }) => {
      const qChroma = labChroma(qa, qb);
      const colorScored = [];
      for (const [objectId, clusters] of colorIndex) {
        const pool = relevantClusters(clusters, qChroma, true);
        const dist = Math.min(...pool.map(({ l, a, b }) => {
          const dl = ql - l, da = qa - a, db = qb - b;
          return Math.sqrt(dl * dl + da * da + db * db);
        }));
        const meta = metaIndex.get(objectId);
        const mult = deptMultiplier(meta?.department, false);
        colorScored.push({ objectId, score: dist * mult });
      }
      colorScored.sort((a, b) => a.score - b.score);
      return colorScored;
    });

    // Round-robin: pick the next-best from each color in turn, skipping
    // artworks already chosen (they may appear in multiple color lists).
    const seen   = new Set();
    const merged = [];
    for (let i = 0; merged.length < limit * 2; i++) {
      let addedAny = false;
      for (const colorResults of perColor) {
        if (i >= colorResults.length) continue;
        const { objectId } = colorResults[i];
        if (!seen.has(objectId)) {
          seen.add(objectId);
          merged.push(objectId);
          addedAny = true;
          if (merged.length >= limit * 2) break;
        }
      }
      if (!addedAny) break;
    }

    const raw = merged.map(buildResult).filter(Boolean);
    return deduplicate(raw).slice(0, limit);
  }

  // ── AND mode: minimax with distance cutoff ───────────────────────────────
  // deltaE > 35 means the artwork clearly doesn't contain that color at all;
  // exclude it so B&W or monochrome pieces don't pollute "match all" results.
  const AND_DISTANCE_CUTOFF = 35;
  const scored = [];

  for (const [objectId, clusters] of colorIndex) {
    const closestPerColor = labColors.map(({ l: ql, a: qa, b: qb }) => {
      const pool = relevantClusters(clusters, labChroma(qa, qb), true);
      return Math.min(...pool.map(({ l, a, b }) => {
        const dl = ql - l, da = qa - a, db = qb - b;
        return Math.sqrt(dl * dl + da * da + db * db);
      }));
    });

    const rawScore = Math.max(...closestPerColor); // worst match sets the rank
    if (rawScore > AND_DISTANCE_CUTOFF) continue;  // clearly missing a color

    const meta = metaIndex.get(objectId);
    const mult = deptMultiplier(meta?.department, false);
    scored.push({ objectId, score: rawScore * mult });
  }

  scored.sort((a, b) => a.score - b.score);

  const raw = scored
    .slice(0, limit * 2)
    .map(({ objectId }) => buildResult(objectId))
    .filter(Boolean);

  return deduplicate(raw).slice(0, limit);
}

module.exports = { loadColors, searchByColor, searchByMultipleColors, hexToLab, reRankByColor };
