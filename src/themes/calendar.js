/**
 * calendar.js — which collections are featured each month.
 *
 * No collection appears in two months. Slugs that don't have a recipe yet
 * are skipped, so a month can be filled in later just by adding the recipe
 * to theme-recipe.js.
 *
 * SEASONAL collections are listed on the site only in their own month.
 * Everything else is listed all year.
 */

const FEATURED = {
  1: ['first-snow', 'cabincore', 'clean-girl'],
  2: ['true-love', 'night-out', 'masquerade'],
  3: ['girlboss', 'mermaidcore', 'stormy-seas'],
  4: ['plant-mom', 'cats', 'april-showers'],
  5: ['cottagecore', 'grandmacore', 'secret-garden'],
  6: ['coastal-grandmother', 'regency-romance', 'balletcore'],
  7: ['celestial', 'beach-day', 'fireworks'],
  8: ['dogs', 'summer-picnic', 'grand-tour'],
  9: ['dark-academia', 'old-money', 'horse-girl'],
  10: ['witchy', 'goth', 'here-be-monsters'],
  11: ['goblincore', 'dinner-party', 'autumnal'],
  12: ['yuletide', 'hygge', 'new-years'],
};

const SEASONAL = new Set([
  'first-snow', 'true-love', 'masquerade', 'stormy-seas', 'april-showers',
  'secret-garden', 'regency-romance', 'balletcore', 'beach-day', 'fireworks',
  'summer-picnic', 'grand-tour', 'horse-girl', 'here-be-monsters', 'autumnal',
  'yuletide', 'new-years',
]);

/** Month number (1–12) in US Central time, so it doesn't flip early on a UTC server. */
function currentMonth(now = new Date()) {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', month: 'numeric' }).format(now));
}

function isListed(slug, month = currentMonth()) {
  return !SEASONAL.has(slug) || FEATURED[month].includes(slug);
}

module.exports = { FEATURED, SEASONAL, currentMonth, isListed };
