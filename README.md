# Moodboard Museum

CC0 art from the world's great museums, organized by aesthetic.

**[Live demo](#)** · Built with Node.js, React, SQLite, and the Anthropic API

---

## What it is

Moodboard Museum bridges internet aesthetics and art history. Type "dark academia" or "cottagecore" and it surfaces real, human-made artwork from the Metropolitan Museum of Art and the Art Institute of Chicago — not AI-generated images.

Every result is a real artwork with a known artist, date, and provenance. Every image is CC0-licensed and links back to its full record on the source museum's site.

## Why Moodboard Museum?

Ask an AI image generator to make a "cottagecore moodboard" and you'll get thatched cottages, wildflowers in ceramic jugs, a woman reading by a window with a cat. It's beautiful. It's also exactly what you expected.

That's how generative AI works: it learns to produce the statistical average of what the internet already agrees an aesthetic looks like. The result is consensus — polished, coherent, and completely unsurprising.

Moodboard Museum runs in the opposite direction.

Search "cottagecore" and you don't get a generated image that looks vaguely right. You get Frederic Church's Hudson River landscapes. Martin Johnson Heade's hummingbird over apple blossoms. A Winslow Homer watercolor of a Bermuda garden. Real paintings by real artists — and not the obvious ones. That's discovery, not generation.

Every result has a name, a date, and a story. You can cite it, research it, follow the thread from a TikTok aesthetic back through 200 years of art history. The feelings we associate with "cottagecore" or "dark academia" didn't emerge from nowhere — they have roots in real artistic traditions, and Moodboard Museum makes that lineage visible.

Gemini shows you what the internet thinks cottagecore looks like. Moodboard Museum shows you where cottagecore came from.

Currently sourcing from the Metropolitan Museum of Art and the Art Institute of Chicago — both CC0 open access collections.

## Why it's different

AI image generators give you something that looks vaguely right. Moodboard Museum gives you Gustave Courbet.

Most art archive search tools rely on exact keyword matching — they fail with vibe-based queries. Moodboard Museum uses an LLM to translate aesthetic language ("witchy botanicals", "brat summer") into structured metadata filters, then searches 250,000+ CC0-licensed works across multiple museum collections.

Each result includes a plain-language explanation of why it matched — "Oil paintings and drawings · From 1600 to 1900 · Tagged with Portraits, Books, or Architecture" — so the tool feels curatorial rather than algorithmic.

## Features

- **Curated themes** — 13 preset aesthetics including Dark Academia, Cottagecore, Goblincore, Hygge, Cats, and Celestial
- **Free-text search** — type any aesthetic and the LLM interprets it into a recipe
- **Match explanations** — every result tells you why it matched
- **CC0 guaranteed** — only public domain works, filtered at ingest
- **Museum linkbacks** — every image links to its full record on the source museum's site

## How it works

1. **Data pipeline** — two sources, same hybrid approach:
   - **Met** — bulk CSV (~470k objects) filtered to ~248k public domain works via the `isPublicDomain` flag, loaded into SQLite, then enriched with image URLs via the Met API (one call per object, disk-cached and resumable)
   - **AIC** — AIC public API (~130k objects) filtered to ~60k public domain works via the `is_public_domain` flag; IIIF image URLs are constructed directly from the `image_id` field at ingest, so no separate enrichment step is needed
   - Both flags serve the same role: the CC0 gate applied at ingest so non-public-domain works never enter the database
2. **Theme recipes** — structured filter objects that map aesthetics to metadata (classifications, tags, date ranges, medium keywords)
3. **LLM translator** — for free-text queries, Claude interprets the aesthetic and returns a validated recipe in the same format as curated themes
4. **Query engine** — turns recipes into ranked SQL queries, returning results with match explanations

## Tech stack

- **Backend** — Node.js, Express, SQLite (sql.js)
- **Frontend** — React, Vite
- **AI** — Anthropic Claude API (theme interpretation only)
- **Data** — Met Museum Open Access collection (CC0)

## Running locally

```bash
# Install dependencies
npm install

# --- Met pipeline ---
# Download MetObjects.csv from https://github.com/metmuseum/openaccess
npm run build-db -- path/to/MetObjects.csv
npm run enrich          # populates image URLs (resumable; can be stopped and restarted)

# --- AIC pipeline ---
npm run build-aic       # fetches ~60k CC0 works from the AIC public API

# Start the dev server
npm run dev
```

Both pipelines write into the same SQLite database. Each object has a `museum` column that tracks its source (`"The Met"` or `"Art Institute of Chicago"`), which the UI uses for per-card attribution.

Set `ANTHROPIC_API_KEY` in your environment for free-text search.

## Development workflow

- Run `npm run dev` to start the local dev server (Vite on `localhost:5173`, Express on `localhost:3001`)
- Test on `localhost:5173` before pushing
- Batch related changes into one commit

## Color extraction

Color search and color-aware result re-ranking require a one-time extraction pass over all artwork images. This is slow (it downloads and processes every image) but only needs to be run once, or re-run after large enrichment batches.

1. **Add the colors table** — `npm run migrate-colors` (safe to run multiple times)
2. **Extract colors** — `npm run extract-colors` (runs until all images are processed — can be interrupted and resumed)
3. **Deploy the updated database** — follow the steps in "Deploying database updates" below once extraction is complete

Until extraction is run, color search and the search-by-color tab still work via hex color proximity — they just won't re-rank keyword results.

## Deploying database updates

1. **Stop enrichment** — if `npm run enrich` or `npm run extract-colors` is running, kill it so the DB isn't mid-write
2. **Regenerate the snapshot** — `node scripts/compress-db.js` (overwrites `data/moodboard.sqlite.snapshot.gz`)
3. **Commit and push** — `git add data/moodboard.sqlite.snapshot.gz && git commit -m "Update DB snapshot" && git push`
4. **Restart enrichment** — resume `npm run enrich` or `npm run extract-colors` locally; the deployed server decompresses the new snapshot on next start

## Managing museum data

### Updating an existing museum

Re-run the museum's pipeline script at any time. All inserts are `INSERT OR REPLACE`, so existing records are updated and new ones are added — nothing is duplicated.

**Met** — rebuild from the bulk CSV, then re-enrich image URLs:
```bash
npm run build-db -- path/to/MetObjects.csv
npm run enrich
```

**Art Institute of Chicago** — pull the latest from their API:
```bash
npm run build-aic
```

After either update, re-run `npm run extract-colors` to process any newly added images, then follow the steps in "Deploying database updates".

### Adding a new museum

1. **Check licensing** — the museum's images must be CC0 (or equivalent). Good candidates: Rijksmuseum, Smithsonian, Cleveland Museum of Art, National Gallery of Art.

2. **Add the `museum` column** if this is the first addition to an existing database:
   ```bash
   npm run migrate-museum
   ```
   Safe to run multiple times — skips if the column already exists.

3. **Write a pipeline script** — use `src/pipeline/build-aic-db.js` as the template. Key things to adapt:
   - Set a unique `ID_OFFSET` large enough that it can't collide with existing IDs. Met IDs go up to ~900k; AIC IDs are offset by 2,000,000. Use 4,000,000 for the next museum, 6,000,000 for the one after that, and so on.
   - Set `MUSEUM_NAME` to the museum's display name — this is what appears in the UI on each artwork card.
   - Map the museum's API fields to the shared schema columns (`title`, `artist_name`, `artist_bio`, `artist_nationality`, `object_date`, `begin_date`, `end_date`, `medium`, `classification`, `department`, `culture`, `period`, `credit_line`, `link_resource`, `primary_image`, `primary_image_small`).
   - Construct `primary_image` and `primary_image_small` URLs at ingest time if the API provides an image ID (like AIC's IIIF `image_id`). This avoids a separate enrichment step.
   - Keep inserts idempotent (`INSERT OR REPLACE`) and add a polite delay between API pages.

4. **Add an npm script** to `package.json`:
   ```json
   "build-xyz": "node src/pipeline/build-xyz-db.js",
   "build-xyz:test": "node src/pipeline/build-xyz-db.js --test"
   ```

5. **Test first**:
   ```bash
   node src/pipeline/build-xyz-db.js --test
   ```
   The `--test` flag should fetch a small sample and report the count without writing to the database.

6. **Run the full pull**, then extract colors and deploy as normal.

No UI changes are needed — `ArtworkCard` already reads the `museum` field dynamically.

## Attribution

Every artwork card links back to its full record on the source museum's site. The moodboard export overlays each image with a gradient-backed credit line showing the title, artist name, and museum — rendered at export time so the attribution travels with the image. Museum name is determined from the `link_resource` URL (metmuseum.org → The Met, artic.edu → Art Institute of Chicago).

## Data sources

- **[Metropolitan Museum of Art](https://www.metmuseum.org/about-the-met/policies-and-documents/open-access)** — Open Access collection, CC0. ~248,000 public domain works from the bulk CSV. The Met asks that reproductions include a credit line linking back to the original object page — this site does so on every result card and in moodboard exports.
- **[Art Institute of Chicago](https://www.artic.edu/open-access)** — Open Access collection, CC0. ~60,000 public domain works sourced from the AIC public API. Images served via their IIIF API.

## Acknowledgments

Built as a portfolio project. Inspired by the idea that the world's greatest museums have already made extraordinary art freely available — it just needs better search.
