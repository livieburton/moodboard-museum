const express = require('express');
const router = express.Router();

const ALLOWED_HOSTS = new Set([
  'images.metmuseum.org', // The Met image CDN
  'www.artic.edu',        // Art Institute of Chicago IIIF server
  'api.nga.gov',          // National Gallery of Art IIIF server
]);

router.get('/', async (req, res) => {
  const { url } = req.query;

  if (!url) {
    return res.status(400).json({ error: 'url parameter required' });
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return res.status(400).json({ error: 'invalid url' });
  }

  if (!ALLOWED_HOSTS.has(parsed.hostname)) {
    return res.status(403).json({ error: 'url not allowed' });
  }

  try {
    const upstream = await fetch(url, {
      headers: { 'User-Agent': 'MoodboardMuseum/1.0 (moodboardmuseum.com)' },
    });
    if (!upstream.ok) {
      return res.status(upstream.status).end();
    }
    const contentType = upstream.headers.get('content-type');
    if (contentType) res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    const buffer = await upstream.arrayBuffer();
    res.send(Buffer.from(buffer));
  } catch (err) {
    res.status(502).json({ error: 'upstream fetch failed' });
  }
});

module.exports = router;
