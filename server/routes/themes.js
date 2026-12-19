const express = require('express');
const { queryTheme } = require('../../src/themes/query');
const { EXAMPLE_RECIPES } = require('../../src/themes/theme-recipe');
const { STORY_RECIPES } = require('../../src/themes/story-recipes');
const { FEATURED, currentMonth, isListed } = require('../../src/themes/calendar');
const { openDb } = require('../db');
const { reRankByColor } = require('../../src/search/color-search');

const router = express.Router();

router.get('/', (_req, res) => {
  const month = currentMonth();
  const themes = Object.entries(EXAMPLE_RECIPES)
    .filter(([slug]) => isListed(slug, month))
    .map(([slug, recipe]) => ({
      slug,
      label: recipe.label,
      description: recipe.description || null,
      // Position among this month's featured collections, or null.
      featured: FEATURED[month].includes(slug) ? FEATURED[month].indexOf(slug) + 1 : null,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
  res.json(themes);
});

/**
 * Order works so strong, colorful pictures come first. The thumbnails are
 * narrow slices, where a pale sketch looks like an image that failed to load.
 */
async function bySmallSizeImpact(rows) {
  if (rows.length === 0) return rows;
  const { db } = await openDb();
  const scores = new Map(db.prepare(`
    SELECT object_id,
           SUM(weight * (ABS(a) + ABS(b))) / SUM(weight)
             - CASE WHEN SUM(weight * l) / SUM(weight) > 72 THEN 30 ELSE 0 END AS score
    FROM colors
    WHERE object_id IN (${rows.map(() => '?').join(', ')})
    GROUP BY object_id
  `).all(rows.map((r) => r.object_id)).map((r) => [r.object_id, r.score]));
  return [...rows].sort((a, b) => (scores.get(b.object_id) ?? -99) - (scores.get(a.object_id) ?? -99));
}

// A few works per collection, for the small pictures on the mobile homepage.
// The page shows three; the rest are spares in case a picture won't load.
// Kept for an hour so each visit doesn't rerun the full query.
const PREVIEW_TTL = 60 * 60 * 1000;
const previews = new Map(); // slug -> { at, results }

router.get('/:slug/preview', async (req, res) => {
  const { slug } = req.params;
  const recipe = Object.hasOwn(EXAMPLE_RECIPES, slug) ? EXAMPLE_RECIPES[slug] : null;
  if (!recipe) return res.status(404).json({ error: `Unknown theme: ${slug}` });

  const cached = previews.get(slug);
  if (cached && Date.now() - cached.at < PREVIEW_TTL) return res.json({ results: cached.results });

  try {
    const { results: rows } = await queryTheme({ ...recipe, sensitiveTopic: false }, { limit: 24 });
    const usable = rows.filter((r) => r.is_public_domain === 1 && (r.primary_image_small || r.primary_image));
    const results = (await bySmallSizeImpact(usable))
      .slice(0, 8)
      .map((r) => ({ object_id: r.object_id, image: r.primary_image_small || r.primary_image }));
    previews.set(slug, { at: Date.now(), results });
    res.json({ results });
  } catch (err) {
    console.error(`[themes/${slug}/preview]`, err.message);
    res.status(500).json({ error: 'Query failed.' });
  }
});

router.get('/:slug', async (req, res) => {
  const { slug } = req.params;
  // Story recipes back the "Surprise me" button and aren't in the list above.
  const recipe = EXAMPLE_RECIPES[slug] || STORY_RECIPES[slug];
  if (!recipe) {
    return res.status(404).json({ error: `Unknown theme: ${slug}` });
  }

  try {
    // Curated themes are browsing: never include search_only works.
    const result = await queryTheme({ ...recipe, sensitiveTopic: false }, { limit: 200 });

    // Hard public-domain gate at the API boundary. The DB ingest and query
    // engine already enforce this — this is the third and final check.
    let results = result.results
      .filter((r) => r.is_public_domain === 1)
      .map((r) => ({
        object_id: r.object_id,
        title: r.title,
        artist_name: r.artist_name,
        museum: r.museum || 'The Met',
        primary_image: r.primary_image || null,
        primary_image_small: r.primary_image_small || null,
        link_resource: r.link_resource,
        tags: r.tags,
        matchReason: r.matchReason,
      }));

    if (recipe.colorHex) {
      results = reRankByColor(results, recipe.colorHex);
    }

    res.json({
      theme: result.theme,
      description: result.description || null,
      matchReason: result.matchReason,
      count: results.length,
      results,
    });
  } catch (err) {
    console.error(`[themes/${slug}]`, err.message);
    res.status(500).json({ error: 'Query failed.' });
  }
});

module.exports = router;
