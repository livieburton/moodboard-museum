const BASE = '/api';

export async function listThemes() {
  const res = await fetch(`${BASE}/themes`);
  if (!res.ok) throw new Error(`Failed to load themes (${res.status})`);
  return res.json();
}

export async function queryTheme(slug) {
  const res = await fetch(`${BASE}/themes/${encodeURIComponent(slug)}`);
  if (!res.ok) throw new Error(`Failed to query theme "${slug}" (${res.status})`);
  return res.json();
}

export async function searchFreeText(query, { colorMode = false } = {}) {
  const res = await fetch(`${BASE}/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, colorMode }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Search failed (${res.status})`);
  return data;
}

export async function searchByColor(hex) {
  const clean = hex.replace(/^#/, '');
  const res = await fetch(`${BASE}/search/color?hex=${encodeURIComponent(clean)}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Color search failed (${res.status})`);
  return data;
}

export async function searchByMultipleColors(hexes, mode = 'any') {
  const clean = hexes.map(h => h.replace(/^#/, '')).join(',');
  const res = await fetch(`${BASE}/search/color?hexes=${encodeURIComponent(clean)}&mode=${mode}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Color search failed (${res.status})`);
  return data;
}
