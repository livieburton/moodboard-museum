# Moodboard Museum

CC0 art from the world's great museums, organized by aesthetic.

**[Live demo](https://moodboardmuseum.com)** · Built with Node.js, React, SQLite, and the Anthropic API

---

## What it is

Moodboard Museum bridges internet aesthetics and art history. Type "dark academia" or "cottagecore" and it surfaces real, human-made artwork from the Metropolitan Museum of Art, the Art Institute of Chicago and the National Gallery of Art. Every image is CC0-licensed and links back to its full record on the source museum's site.

## Why Moodboard Museum?

Ask an AI image generator to make a "cottagecore moodboard" and you'll get thatched cottages, wildflowers in ceramic jugs, a woman reading by a window with a cat. It's technically what you asked for, but too literal to inspire you. That's how generative AI works: it learns to produce the statistical average of what the internet already agrees an aesthetic looks like. The result is consensus — polished, coherent, and unsurprising.

Moodboard Museum runs in the opposite direction.

Search "cottagecore" and you don't get a generated image that looks generically correct. You get Frederic Church's Hudson River landscapes. Martin Johnson Heade's hummingbird over apple blossoms. A Winslow Homer watercolor of a Bermuda garden. Real paintings by real artists — and not the obvious ones. Instead of generating, you're discovering.

Every result has a name, a date, and a story. You can cite it, research it, follow the thread from a TikTok aesthetic back through 200 years of art history. The feelings we associate with "cottagecore" or "dark academia" didn't just fall out of a coconut tree — they have roots in real artistic traditions, and Moodboard Museum makes that lineage visible.

Currently sourcing from the Metropolitan Museum of Art, the Art Institute of Chicago and the National Gallery of Art, with more to come.

## Why it's different

Most art archive search tools rely on exact keyword matching, but they fail with vibe-based queries. Moodboard Museum uses an LLM to translate aesthetic language (think "plant mom" or "brat summer") into structured metadata filters, then searches 370,000+ CC0-licensed works.

Each result includes a plain-language explanation of why it matched — "Oil paintings and drawings · From 1600 to 1900 · Tagged with Portraits, Books, or Architecture" — so the tool feels curatorial rather than algorithmic.

## Features

- **Curated themes** — preset aesthetics including Dark Academia, Cottagecore, Goblincore, Hygge, Cats, and Celestial
- **Free-text search** — type any aesthetic and the LLM interprets it into a recipe
- **Match explanations** — every result tells you why it matched
- **Color Matching** — identify works by specific colors or color pairings
- **CC0 guaranteed** — only public domain works, filtered at ingest
- **Museum linkbacks** — every image links to its full record on the source museum's site

## How it works

1. **Data pipeline** — three sources, same idea:
   - **Met** — bulk CSV (~470k objects) filtered to ~248k public domain works via the `isPublicDomain` flag, loaded into SQLite, then enriched with image URLs via the Met API (one call per object, disk-cached and resumable)
   - **AIC** — AIC public API (~130k objects) filtered to ~60k public domain works via the `is_public_domain` flag; IIIF image URLs are constructed directly from the `image_id` field at ingest, so no separate enrichment step is needed
   - **NGA** — the National Gallery of Art's [open data CSVs](https://github.com/NationalGalleryOfArt/opendata) (refreshed daily, ~240 MB, no API calls), filtered to ~64k works whose primary image is marked `openaccess`; IIIF image URLs come straight from the data, and NGA subject terms are translated into the Met's tag vocabulary at ingest so every theme works across all three museums
   - All three flags serve the same role: the CC0 gate applied at ingest so non-public-domain works never enter the database
2. **Theme recipes** — structured filter objects that map aesthetics to metadata (classifications, tags, date ranges, medium keywords)
3. **LLM translator** — for free-text queries, Claude interprets the aesthetic and returns a validated recipe in the same format as curated themes
4. **Query engine** — turns recipes into ranked SQL queries, returning results with match explanations

## Tech stack

- **Backend** — Node.js, Express, SQLite (sql.js)
- **Frontend** — React, Vite
- **AI** — Anthropic Claude API (theme interpretation only)
- **Data** — Open Access collections (CC0) from the Met, the Art Institute of Chicago and the National Gallery of Art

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

# --- NGA pipeline ---
npm run build-nga:test  # downloads the CSVs (~240 MB, cached outside the project) and reports counts, no writes
npm run build-nga       # loads ~64k CC0 works

# Start the dev server
npm run dev
```

All three pipelines write into the same SQLite database. Each object has a `museum` column that tracks its source (`"The Met"`, `"Art Institute of Chicago"` or `"National Gallery of Art"`), which the UI uses for per-card attribution.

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

The database is not in git: `.gitignore` excludes `data/*.sqlite` and the snapshot files. The deployed server downloads the snapshot from the URL in its `DATABASE_URL` environment variable (a GitHub Release asset).

1. **Stop enrichment** — if `npm run enrich` or `npm run extract-colors` is running, kill it so the DB isn't mid-write
2. **Regenerate the snapshot** — `npm run compress-db` (overwrites `data/moodboard.sqlite.snapshot.gz`)
3. **Upload it** — replace the `moodboard.sqlite.snapshot.gz` asset on the `db-snapshot` GitHub Release (or attach it to a new release), and make sure `DATABASE_URL` points to that asset's download URL
4. **Make the server pick it up** — on startup the server only downloads the snapshot when it has no usable database: it keeps any `data/moodboard.sqlite` over 50 MB, and any `data/moodboard.sqlite.snapshot.gz` over 10 MB, that it already has. A fresh deploy without persistent storage starts empty and downloads the new snapshot; a deployment that keeps `data/` between deploys must have those files removed first
5. **Restart enrichment** — resume `npm run enrich` or `npm run extract-colors` locally

## Managing museum data

### Updating an existing museum

Re-run the museum's pipeline script at any time. Existing records are updated and new ones are added — nothing is duplicated.

> Art Institute rows loaded before December 2026 store each tag several times, because earlier versions of `build-aic` added every tag again on each run. The script is fixed, and the query engine counts each tag once, so this doesn't affect results.

**Met** — rebuild from the bulk CSV, then re-enrich image URLs:
```bash
npm run build-db -- path/to/MetObjects.csv
npm run enrich
```

**Art Institute of Chicago** — pull the latest from their API:
```bash
npm run build-aic
```

**National Gallery of Art** — the CSVs are cached in `%LOCALAPPDATA%\moodboard-museum-cache\nga`, so `--refresh` is needed to pick up the NGA's latest data. The script replaces all NGA rows in one transaction and never touches Met or AIC rows:
```bash
node src/pipeline/build-nga-db.js --refresh
```

After any update, re-run `npm run extract-colors` to process any newly added images, then follow the steps in "Deploying database updates".

### Adding a new museum

1. **Check licensing** — the museum's images must be CC0 (or equivalent). Good candidates: Rijksmuseum, Smithsonian, Cleveland Museum of Art.

2. **Add the `museum` column** if this is the first addition to an existing database:
   ```bash
   npm run migrate-museum
   ```
   Safe to run multiple times — skips if the column already exists.

3. **Write a pipeline script** — use `src/pipeline/build-aic-db.js` as the template. Key things to adapt:
   - Set a unique `ID_OFFSET` large enough that it can't collide with existing IDs. Met IDs go up to ~900k; AIC IDs are offset by 2,000,000 and NGA IDs by 4,000,000. Use 6,000,000 for the next museum, 8,000,000 for the one after that, and so on.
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

7. **Let the app reach the new museum** — add its image host to `ALLOWED_HOSTS` in `server/routes/image-proxy.js` (or moodboard exports fail), add its departments to `KNOWN_DEPARTMENTS` in `src/themes/theme-recipe.js`, and name it in the prompt in `src/themes/generate-recipe.js`. The query engine reads the list of museums from the database, and `ArtworkCard` reads the `museum` field, so neither needs changes.

## Attribution

Every artwork card links back to its full record on the source museum's site. The moodboard export overlays each image with a gradient-backed credit line showing the title, artist name, and museum — rendered at export time so the attribution travels with the image. The museum name comes from each object's `museum` column.

## Analytics

The site counts page views and searches with [GoatCounter](https://www.goatcounter.com), without cookies.

## Data sources

- **[Metropolitan Museum of Art](https://www.metmuseum.org/about-the-met/policies-and-documents/open-access)** — Open Access collection, CC0. ~248,000 public domain works from the bulk CSV. The Met asks that reproductions include a credit line linking back to the original object page — this site does so on every result card and in moodboard exports.
- **[Art Institute of Chicago](https://www.artic.edu/open-access)** — Open Access collection, CC0. ~60,000 public domain works sourced from the AIC public API. Images served via their IIIF API.
- **[National Gallery of Art](https://github.com/NationalGalleryOfArt/opendata)** — Open Access, CC0. ~64,000 works whose primary image is open access, from the NGA's open data repository on GitHub. Images served via their IIIF API.

## Acknowledgments

Built as a portfolio project. Inspired by the idea that the world's greatest museums have already made extraordinary art freely available — they just need better search.
