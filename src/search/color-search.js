/**
 * color-search.js — in-memory color index + deltaE search.
 *
 * At server startup, call loadColors(db) once to build the index.
 * Then call searchByColor(labColor, limit) to get ranked results.
 *
 * Memory layout (post-refactor):
 *   colorIndex:  Map<number, Float32Array>
 *     Float32Array layout: [l0, a0, b0, w0,  l1, a1, b1, w1, ...]  (stride 4)
 *     ~28 MB for 235 k objects @ avg 5 clusters each.
 *
 *   metaIndex:   Map<number, {title,artist_name,department,museum,
 *                              primary_image_small,primary_image,link_resource}>
 *     ~188 MB for 235 k objects with full metadata strings.
 *
 * Scoring: for each candidate, compute the weighted sum of deltaE distances
 * between the query color and each of the artwork's extracted cluster colors,
 * weighted by cluster weight.  Lower score = closer color match.
 */

'use strict';

// colorIndex: Map<objectId, Float32Array>  — compact cluster storage
let colorIndex = new Map();
// metaIndex: Map<objectId, object>  — metadata for result construction
let metaIndex  = new Map();

/**
 * Build the in-memory color index from a better-sqlite3 Database.
 * Call once at server startup.
 *
 * Uses stmt.iterate() so rows stream one at a time — never holds the full
 * 1M+ row result set in memory at once.  Cluster data is packed into
 * Float32Arrays (~28 MB total) instead of plain JS objects (~96 MB).
 *
 * @param {import('better-sqlite3').Database} db
 */
function loadColors(db) {
  colorIndex = new Map();
  metaIndex  = new Map();

  // Check the table exists before querying — production DB may not have it yet.
  const tableCheck = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='colors'").get();
  if (!tableCheck) {
    console.log('[color-search] colors table not found — color features disabled until migration runs.');
    return;
  }

  // ── Phase 1: load color clusters via GROUP_CONCAT ────────────────────────
  // GROUP_CONCAT reduces 1.2M cluster rows → 235k rows (one per object),
  // each containing all of that object's cluster values as a comma-separated
  // string.  .all() on 235k rows is fast (~85 MB peak) and avoids the
  // 1.2M-object allocation that caused OOM with the per-row approach.
  // Values are parsed into Float32Array for compact storage (~50 MB total).
  const colorSQL = `
    SELECT c.object_id,
           GROUP_CONCAT(c.l || ',' || c.a || ',' || c.b || ',' || c.weight) AS cluster_data
    FROM   colors c
    INNER  JOIN objects o ON o.object_id = c.object_id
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
    GROUP BY c.object_id`;

  for (const row of db.prepare(colorSQL).all()) {
    colorIndex.set(row.object_id, new Float32Array(row.cluster_data.split(',').map(Number)));
  }

  if (colorIndex.size === 0) {
    console.log('[color-search] No color data found — color search will return empty results.');
    return;
  }

  // ── Phase 2: stream metadata one row at a time ────────────────────────────
  const metaSQL = `
    SELECT DISTINCT o.object_id, o.title, o.artist_name, o.department, o.museum,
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
      AND  LOWER(o.title) NOT LIKE '%inlay%'`;

  for (const row of db.prepare(metaSQL).iterate()) {
    metaIndex.set(row.object_id, {
      title:               row.title,
      artist_name:         row.artist_name,
      department:          row.department || '',
      museum:              row.museum || 'The Met',
      primary_image_small: row.primary_image_small,
      primary_image:       row.primary_image,
      link_resource:       row.link_resource,
    });
  }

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
 * Falls back to the original Float32Array if no chromatic clusters survive.
 *
 * @param {Float32Array} clusters  — packed [l,a,b,w, l,a,b,w, ...] stride-4
 * @param {number}       queryChroma
 * @param {boolean}      strict — true for multi-color search
 * @returns {Float32Array}
 */
function relevantClusters(clusters, queryChroma, strict = false) {
  if (queryChroma < 12) return clusters; // grey/neutral query: match everything

  const indices = [];
  for (let i = 0; i < clusters.length; i += 4) {
    const a = clusters[i + 1], b = clusters[i + 2], w = clusters[i + 3];
    if (labChroma(a, b) > 10 && (!strict || w >= 0.03)) {
      indices.push(i);
    }
  }
  if (indices.length === 0) return clusters; // fall back to all

  // Build a compact Float32Array containing only the selected strides.
  const filtered = new Float32Array(indices.length * 4);
  indices.forEach((offset, j) => filtered.set(clusters.subarray(offset, offset + 4), j * 4));
  return filtered;
}

/**
 * Score multiplier based on department — boosts paintings so they
 * float above decorative objects with equally good color matches.
 * Lower multiplier = better rank (scores are distances, lower = closer).
 */
function deptMultiplier(dept, singleColor = false) {
  if (!dept) return 1.0;
  const d = dept.toLowerCase();

  if (singleColor) {
    if (d.includes('paint')) return 0.85;
    if (d.includes('drawing') || d.includes('print')) return 0.90;
    return 1.0;
  }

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
function searchByColor(labColor, limit = 48, { exclude } = {}) {
  if (colorIndex.size === 0) return [];

  const { l: ql, a: qa, b: qb } = labColor;
  const scored = [];

  for (const [objectId, clusters] of colorIndex) {
    // Weighted deltaE: use ALL clusters, weighted by pixel share.
    let score = 0;
    for (let i = 0; i < clusters.length; i += 4) {
      const dl = ql - clusters[i];
      const da = qa - clusters[i + 1];
      const db = qb - clusters[i + 2];
      score += clusters[i + 3] * Math.sqrt(dl * dl + da * da + db * db);
    }
    scored.push({ objectId, score });
  }

  scored.sort((a, b) => a.score - b.score);

  // `exclude` drops works from what's returned (e.g. search_only works) while
  // still filling the page; the color index itself is never changed, so
  // getColorScore/reRankByColor keep working for every work.
  const results = [];
  for (let i = 0; i < scored.length && results.length < limit; i++) {
    const { objectId } = scored[i];
    if (exclude && exclude(objectId)) continue;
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
  for (let i = 0; i < clusters.length; i += 4) {
    const dl = ql - clusters[i];
    const da = qa - clusters[i + 1];
    const db = qb - clusters[i + 2];
    score += clusters[i + 3] * Math.sqrt(dl * dl + da * da + db * db);
  }
  return score;
}

/**
 * Re-rank an array of theme results by blending thematic position with
 * color proximity.  Strong theme fits drift down only slightly when the
 * color doesn't match; on-theme + on-color results rise to the top.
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
 * OR  mode ('any'): score each color independently, then round-robin interleave.
 * AND mode ('all'): score each artwork by its WORST match across all colors.
 *
 * @param {string[]}        hexColors  — Array of hex strings (1–3 colors)
 * @param {'any'|'all'}     mode       — 'any' = OR, 'all' = AND
 * @param {number}          limit      — max results to return (default 48)
 * @returns {Array<object>}
 */
function searchByMultipleColors(hexColors, mode = 'any', limit = 48, { exclude } = {}) {
  if (colorIndex.size === 0 || hexColors.length === 0) return [];
  if (hexColors.length === 1) return searchByColor(hexToLab(hexColors[0]), limit, { exclude });

  const labColors = hexColors.map(hex => hexToLab(hex));

  function buildResult(objectId) {
    if (exclude && exclude(objectId)) return null;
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
    const perColor = labColors.map(({ l: ql, a: qa, b: qb }) => {
      const qChroma = labChroma(qa, qb);
      const colorScored = [];
      for (const [objectId, clusters] of colorIndex) {
        const pool = relevantClusters(clusters, qChroma, true);
        let dist = Infinity;
        for (let i = 0; i < pool.length; i += 4) {
          const dl = ql - pool[i], da = qa - pool[i + 1], db = qb - pool[i + 2];
          const d = Math.sqrt(dl * dl + da * da + db * db);
          if (d < dist) dist = d;
        }
        const meta = metaIndex.get(objectId);
        const mult = deptMultiplier(meta?.department, false);
        colorScored.push({ objectId, score: dist * mult });
      }
      colorScored.sort((a, b) => a.score - b.score);
      return colorScored;
    });

    const seen   = new Set();
    const merged = [];
    for (let i = 0; merged.length < limit * 2; i++) {
      let addedAny = false;
      for (const colorResults of perColor) {
        if (i >= colorResults.length) continue;
        const { objectId } = colorResults[i];
        if (exclude && exclude(objectId)) continue;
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
  const AND_DISTANCE_CUTOFF = 35;
  const scored = [];

  for (const [objectId, clusters] of colorIndex) {
    if (exclude && exclude(objectId)) continue;
    let rawScore = 0;
    for (const { l: ql, a: qa, b: qb } of labColors) {
      const pool = relevantClusters(clusters, labChroma(qa, qb), true);
      let minDist = Infinity;
      for (let i = 0; i < pool.length; i += 4) {
        const dl = ql - pool[i], da = qa - pool[i + 1], db = qb - pool[i + 2];
        const d = Math.sqrt(dl * dl + da * da + db * db);
        if (d < minDist) minDist = d;
      }
      if (minDist > rawScore) rawScore = minDist; // worst match sets the rank
    }
    if (rawScore > AND_DISTANCE_CUTOFF) continue;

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
