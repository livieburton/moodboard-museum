import { useState, useEffect, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import ThemePicker from '../components/ThemePicker';
import ArtworkCard from '../components/ArtworkCard';
import { listThemes, queryTheme, searchFreeText, searchByColor, searchByMultipleColors } from '../api';
import useIsMobile from '../hooks/useIsMobile';
import { SURPRISE_SEARCHES, SURPRISE_STORIES } from '../surpriseSearches';

const COLOR_DEBOUNCE_MS = 400;

const CURATED_COLORS = [
  { label: 'Espresso',        hex: '#4B2F27' },
  { label: 'Burgundy',        hex: '#800020' },
  { label: 'Terracotta',      hex: '#E2725B' },
  { label: 'Marigold',        hex: '#FFC83D' },
  { label: 'Matcha',          hex: '#93B85A' },
  { label: 'Emerald',         hex: '#00674F' },
  { label: 'Turquoise',       hex: '#40E0D0' },
  { label: 'Cobalt',          hex: '#0047AB' },
  { label: 'Eggplant',        hex: '#614051' },
  { label: 'Lavender',        hex: '#B57EDC' },
  { label: 'Millennial Pink', hex: '#F4C2C2' },
  { label: 'Cream',           hex: '#F5EBD8' },
];

const SEARCH_EXAMPLES = [
  'Rainy day', 'Summer picnic', 'Hamlet', 'Cozy interiors',
  'Big city', 'Steampunk', 'Art nouveau', 'Cottagecore',
  'Dark academia', 'Moonlit', 'Overgrown', 'Autumnal',
];

const IN_THE_AIR = [
  { slug: 'cottagecore',   label: 'Cottagecore',   sub: 'Pastoral calm — landscapes, flowers, rural life.' },
  { slug: 'dark-academia', label: 'Dark Academia',  sub: 'Moody scholarship — old portraits, books, shadowed interiors.' },
  { slug: 'witchy',        label: 'Witchy',         sub: 'Candles, herbs, moons, and the occult.' },
];

function getTextColor(hex) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.55 ? '#3d2b1f' : '#fff';
}

export default function SearchView({ onAddToMoodboard, moodboard = [], onTitleChange }) {
  const isMobile = useIsMobile();
  const navigate = useNavigate();

  const [themes, setThemes] = useState([]);
  const [activeSlug, setActiveSlug] = useState(null);
  const [results, setResults] = useState(null);
  const [matchReason, setMatchReason] = useState('');
  // Set only by keyword search, when the server says some results are works
  // that appear only in searches about a difficult subject.
  const [showNotice, setShowNotice] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [searchInput, setSearchInput] = useState('');
  const [colorMode, setColorMode] = useState(false);
  const [pickedColor, setPickedColor] = useState('#c97b3a');
  const [colorTextInput, setColorTextInput] = useState('');
  const [selectedColors, setSelectedColors] = useState([]); // [{hex, label}], max 4
  const [colorMatchMode, setColorMatchMode] = useState('any');
  const [resultColorHexes, setResultColorHexes] = useState([]); // [{hex,label}]
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const [hexInput, setHexInput] = useState('');
  const [hexError, setHexError] = useState(false);
  const [displayCount, setDisplayCount] = useState(48);
  const [featuredImages, setFeaturedImages] = useState({}); // slug -> [{object_id, image}]
  const [exampleIdx, setExampleIdx] = useState(0);
  const [exampleVisible, setExampleVisible] = useState(true);

  const inputRef = useRef(null);
  const nativeColorRef = useRef(null);
  const searchInFlight = useRef(false);
  const lastSurprise = useRef(null);
  const colorDebounceRef = useRef(null);
  const colorSearchInFlight = useRef(false);

  useEffect(() => {
    listThemes()
      .then(setThemes)
      .catch((err) => console.error('Failed to load themes:', err));
  }, []);

  // Pictures beside the featured collections (mobile), drawn from each collection
  useEffect(() => {
    if (!isMobile) return;
    IN_THE_AIR.forEach(({ slug }) => {
      fetch(`/api/themes/${slug}/preview`)
        .then((r) => r.json())
        .then((data) => setFeaturedImages((prev) => ({ ...prev, [slug]: data.results || [] })))
        .catch(() => {});
    });
  }, [isMobile]);

  // Cycle through placeholder examples on mobile
  useEffect(() => {
    if (!isMobile) return;
    const interval = setInterval(() => {
      setExampleVisible(false);
      setTimeout(() => {
        setExampleIdx((i) => (i + 1) % SEARCH_EXAMPLES.length);
        setExampleVisible(true);
      }, 350);
    }, 2800);
    return () => clearInterval(interval);
  }, [isMobile]);

  async function handleSelectTheme(slug) {
    const theme = [...themes, ...SURPRISE_STORIES].find((t) => t.slug === slug);
    if (theme && onTitleChange) onTitleChange(theme.label);
    setActiveSlug(slug);
    setSearchInput('');
    setLoading(true);
    setError(null);
    setResults(null);
    setShowNotice(false);
    setDisplayCount(48);
    try {
      const data = await queryTheme(slug);
      setResults(data.results);
      setMatchReason(data.matchReason);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleSearch(e, directQuery) {
    if (e && e.preventDefault) e.preventDefault();
    const q = (directQuery !== undefined ? directQuery : searchInput).trim();
    if (!q || loading || searchInFlight.current) return;
    searchInFlight.current = true;
    if (onTitleChange) onTitleChange(q);
    setActiveSlug(null);
    setLoading(true);
    setError(null);
    setResults(null);
    setShowNotice(false);
    setMatchReason('');
    setResultColorHexes([]);
    setDisplayCount(48);
    try {
      const data = await searchFreeText(q);
      setResults(data.results);
      setMatchReason(data.matchReason);
      setShowNotice(data.showNotice === true);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
      searchInFlight.current = false;
    }
  }

  // Pick a curated collection or a hand-picked search, never the same one twice in a row.
  function handleSurprise() {
    if (loading) return;
    const options = [
      ...[...themes, ...SURPRISE_STORIES].map((t) => ({ key: t.label, slug: t.slug })),
      ...SURPRISE_SEARCHES.map((q) => ({ key: q })),
    ].filter((o) => o.key !== lastSurprise.current);
    const pick = options[Math.floor(Math.random() * options.length)];
    lastSurprise.current = pick.key;
    if (pick.slug) {
      handleSelectTheme(pick.slug);
    } else {
      setSearchInput(pick.key);
      handleSearch(null, pick.key);
    }
  }

  async function runColorSearch(colors, mode) {
    colorSearchInFlight.current = true;
    const label = colors.length === 1 ? colors[0].label : `${colors.length} colors`;
    if (onTitleChange) onTitleChange(label);
    setActiveSlug(null);
    setLoading(true);
    setError(null);
    setResults(null);
    setShowNotice(false);
    setMatchReason('');
    setDisplayCount(48);
    try {
      const hexes = colors.map(c => c.hex);
      const data = hexes.length === 1
        ? await searchByColor(hexes[0])
        : await searchByMultipleColors(hexes, mode);
      setResults(data.results);
      setMatchReason(data.matchReason);
      setResultColorHexes(colors);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
      colorSearchInFlight.current = false;
    }
  }

  async function toggleColor(hex, label) {
    const exists = selectedColors.find(c => c.hex === hex);
    let updated;
    if (exists) {
      updated = selectedColors.filter(c => c.hex !== hex);
    } else {
      if (selectedColors.length >= 3) return;
      updated = [...selectedColors, { hex, label }];
    }
    setSelectedColors(updated);
    setColorTextInput('');
    if (updated.length === 0) {
      setResults(null);
      setShowNotice(false);
      setResultColorHexes([]);
      return;
    }
    await runColorSearch(updated, colorMatchMode);
  }

  async function handleToggleMatchMode() {
    const newMode = colorMatchMode === 'any' ? 'all' : 'any';
    setColorMatchMode(newMode);
    if (selectedColors.length > 1) {
      await runColorSearch(selectedColors, newMode);
    }
  }

  async function handleColorTextSearch(e) {
    e.preventDefault();
    const q = colorTextInput.trim();
    if (!q || loading) return;
    if (onTitleChange) onTitleChange(q);
    setActiveSlug(null);
    setLoading(true);
    setError(null);
    setResults(null);
    setShowNotice(false);
    setMatchReason('');
    setResultColorHexes([]);
    setSelectedColors([]);
    setPickedColor('#c97b3a');
    try {
      const data = await searchFreeText(q, { colorMode: true });
      setResults(data.results);
      setMatchReason(data.matchReason);
      if (data.colorHex) {
        setPickedColor(data.colorHex);
        setResultColorHexes([{ hex: data.colorHex, label: q }]);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  function handleNativeColorChange(e) {
    const hex = e.target.value;
    setHexInput(hex);
    setHexError(false);
    setPickedColor(hex);
    clearTimeout(colorDebounceRef.current);
    // Just update the preview; user clicks Add to commit
  }

  function handleHexInput(e) {
    const raw = e.target.value;
    setHexInput(raw);
    const normalized = raw.startsWith('#') ? raw : `#${raw}`;
    if (/^#[0-9A-Fa-f]{6}$/.test(normalized)) {
      setHexError(false);
      setPickedColor(normalized);
    } else {
      setHexError(raw.length > 0);
    }
  }

  async function handleAddCustomColor() {
    const hex = pickedColor;
    if (!hex || !/^#[0-9A-Fa-f]{6}$/.test(hex)) return;
    const label = hexInput || hex.toUpperCase();
    setColorPickerOpen(false);
    await toggleColor(hex, label);
  }

  function handleClear() {
    setResults(null);
    setShowNotice(false);
    setMatchReason('');
    setError(null);
    setActiveSlug(null);
    setResultColorHexes([]);
    setSelectedColors([]);
    setSearchInput('');
    setColorTextInput('');
    setDisplayCount(48);
  }

  function handleToggleColorMode() {
    const next = !colorMode;
    setColorMode(next);
    setResults(null);
    setShowNotice(false);
    setError(null);
    setMatchReason('');
    setActiveSlug(null);
    setResultColorHexes([]);
    setSelectedColors([]);
    setColorTextInput('');
    setColorPickerOpen(false);
    setHexInput('');
    setHexError(false);
    setColorMatchMode('any');
  }

  const activeLabel = [...themes, ...SURPRISE_STORIES].find((t) => t.slug === activeSlug)?.label;
  const isIdle = !loading && results === null && !error;

  return (
    <main className="search-view" id="search">

      {/* ── Mobile results header (back + query chip) ── */}
      {isMobile && results !== null && !loading && (
        <div className="mobile-results-bar">
          <button className="mobile-results-bar__back" onClick={handleClear} aria-label="Back">
            ←
          </button>
          <div className="mobile-results-bar__chip">
            <span className="mobile-results-bar__icon">⌕</span>
            <span className="mobile-results-bar__query">
              {activeSlug ? activeLabel : searchInput || colorTextInput || selectedColors.map(c => c.label).join(' + ')}
            </span>
            <button className="mobile-results-bar__clear" onClick={handleClear} aria-label="Clear search">×</button>
          </div>
        </div>
      )}

      {/* ── Mode toggle + search inputs ── */}
      {(!isMobile || results === null) && (
        <>
          <div className="search-top-bar">
            <div className="search-mode-toggle">
              <button
                className={`search-mode-btn${!colorMode ? ' active' : ''}`}
                onClick={() => colorMode && handleToggleColorMode()}
                aria-pressed={!colorMode}
              >
                By keyword
              </button>
              <button
                className={`search-mode-btn${colorMode ? ' active' : ''}`}
                onClick={() => !colorMode && handleToggleColorMode()}
                aria-pressed={colorMode}
              >
                By color
              </button>
            </div>
          </div>

          {!colorMode ? (
            <>
            <form className="search-row" onSubmit={handleSearch}>
              {isMobile && searchInput === '' && (
                <span className={`search-row__example${exampleVisible ? ' search-row__example--visible' : ''}`}>
                  {SEARCH_EXAMPLES[exampleIdx]}
                </span>
              )}
              <input
                ref={inputRef}
                className="search-row__input"
                type="text"
                placeholder={isMobile ? '' : 'Rainy day, Hamlet, summer picnic, cozy interiors, big city, steampunk, art nouveau...'}
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                maxLength={200}
                disabled={loading}
              />
              <button className="search-row__button" type="submit" disabled={loading} aria-label={loading && !activeSlug ? 'Searching' : 'Search'}>
                {loading && !activeSlug ? 'Searching…' : 'Search'}
              </button>
            </form>
            <button className="surprise-btn" type="button" onClick={handleSurprise} disabled={loading}>
              Surprise me
            </button>
            </>
          ) : (
            <div className="color-search-section">
              {/* Hint + selection count — above search bar */}
              <p className="color-select-hint">
                {selectedColors.length === 0
                  ? 'Select up to 3 colors to combine'
                  : selectedColors.length === 3
                  ? '3 of 3 selected — deselect one to swap'
                  : `${selectedColors.length} of 3 selected — add more to combine`}
              </p>

              <form className="search-row" onSubmit={handleColorTextSearch}>
                <input
                  className="search-row__input"
                  type="text"
                  placeholder="Marigold, charcoal, lavender, taupe, chartreuse, periwinkle…"
                  value={colorTextInput}
                  onChange={(e) => setColorTextInput(e.target.value)}
                  maxLength={100}
                  disabled={loading}
                />
                <button className="search-row__button" type="submit" disabled={loading} aria-label="Search by color name">
                  {loading ? 'Searching…' : 'Search'}
                </button>
              </form>
              <div className="color-swatches">
                {CURATED_COLORS.map(({ label, hex }) => {
                  const isSelected = selectedColors.some(c => c.hex === hex);
                  const isDisabled = !isSelected && selectedColors.length >= 3;
                  return (
                    <button
                      key={hex}
                      className={`color-swatch${isSelected ? ' is-active' : ''}${isDisabled ? ' is-disabled' : ''}`}
                      onClick={() => !isDisabled && toggleColor(hex, label)}
                      title={isDisabled ? 'Max 3 colors' : label}
                    >
                      <span className="color-swatch__disc" style={{ background: hex }}>
                        {isSelected && <span className="color-swatch__remove" aria-hidden="true">✕</span>}
                      </span>
                      <span className="color-swatch__label">{label}</span>
                    </button>
                  );
                })}
                {/* Custom swatch button — picker opens below the row */}
                <button className="color-swatch color-swatch--custom" onClick={() => setColorPickerOpen(!colorPickerOpen)}>
                  <span className="color-swatch__disc color-swatch__disc--rainbow" />
                  <span className="mm-smallcaps">{colorPickerOpen ? '×' : 'Custom'}</span>
                </button>
              </div>

              {/* Custom picker — full row below swatches */}
              {colorPickerOpen && (
                <div className="color-picker-below">
                  <div className="color-picker-swatch-wrapper">
                    <div
                      className="color-picker-swatch"
                      style={{ background: hexInput === '' ? '#B5A48C' : pickedColor }}
                    />
                    <svg className="color-picker-eyedropper" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
                      <path d="M13.5 2.5a2.121 2.121 0 0 1 3 3l-1.5 1.5-3-3 1.5-1.5ZM11 6 4.5 12.5l-.5 3.5 3.5-.5L14 9l-3-3Z" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
                      <circle cx="4.5" cy="15.5" r="1" fill="currentColor"/>
                    </svg>
                    <input
                      ref={nativeColorRef}
                      type="color"
                      className="color-picker-native"
                      value={hexInput === '' ? '#B5A48C' : pickedColor}
                      onChange={handleNativeColorChange}
                      disabled={loading}
                      aria-label="Pick a color"
                    />
                  </div>
                  <input
                    type="text"
                    className={`color-picker-hex-input${hexError ? ' error' : ''}`}
                    placeholder="#B5A48C"
                    value={hexInput}
                    onChange={handleHexInput}
                    maxLength={7}
                    spellCheck={false}
                    autoFocus
                    disabled={loading}
                  />
                  <button
                    className="color-picker-add-btn"
                    onClick={handleAddCustomColor}
                    disabled={loading || hexError || !pickedColor}
                  >
                    Add color
                  </button>
                </div>
              )}

              {/* AND/OR toggle — shown when 2+ colors selected */}
              {selectedColors.length >= 2 && (
                <div className="color-match-row">
                  <span className="color-match-row__dots" aria-hidden="true">
                    {selectedColors.map(({ hex }) => (
                      <span key={hex} className="color-match-row__dot" style={{ background: hex }} />
                    ))}
                  </span>
                  <div className="color-match-toggle">
                    <button
                      className={`color-match-toggle__btn${colorMatchMode === 'any' ? ' is-active' : ''}`}
                      onClick={() => colorMatchMode !== 'any' && handleToggleMatchMode()}
                    >
                      Match any
                    </button>
                    <button
                      className={`color-match-toggle__btn${colorMatchMode === 'all' ? ' is-active' : ''}`}
                      onClick={() => colorMatchMode !== 'all' && handleToggleMatchMode()}
                    >
                      Match all
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* ── Desktop clear button ── */}
      {!isMobile && (results !== null || error) && !loading && (
        <button className="clear-search" onClick={handleClear}>
          ← Browse curated collections
        </button>
      )}

      {/* ── Loading state ── */}
      {loading && (
        <>
          <div className="loading-bar">
            <span className="loading-bar__pulse" />
            <span className="mm-smallcaps mm-smallcaps--accent">Reading the archive…</span>
            <p className="loading-bar__sub">translating your aesthetic into filters — classifications, tags, date ranges.</p>
          </div>
          <div className="results-grid">
            {[0.7, 1.1, 0.85, 0.9, 1.2, 0.75, 1.0, 0.95, 0.7, 1.15, 0.8, 0.9].map((r, i) => (
              <div key={i} className="artwork-card artwork-card--skeleton">
                <div className="mm-shimmer" style={{ aspectRatio: `1/${r}` }} />
                <div className="artwork-card__rule" />
                <div className="artwork-card__body">
                  <div className="mm-shimmer mm-shimmer--text" style={{ width: '78%' }} />
                  <div className="mm-shimmer mm-shimmer--text" style={{ width: '52%', marginTop: 10, height: 9 }} />
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {error && <p className="state-message error">Something went wrong: {error}</p>}

      {/* ── Results ── */}
      {!loading && results !== null && (
        <>
          {activeSlug && (
            <h2 className="results-theme-heading">
              {activeLabel}
            </h2>
          )}
          {matchReason && (
            <div className="match-reason">
              {resultColorHexes.length > 0 && (
                <span className="match-reason-swatches" aria-hidden="true">
                  {resultColorHexes.map(({ hex }) => (
                    <span
                      key={hex}
                      className="match-reason-swatch"
                      style={{ background: hex }}
                    />
                  ))}
                </span>
              )}
              <span className="mm-smallcaps mm-smallcaps--wide mm-smallcaps--accent">Matched on ·</span>
              <p className="match-reason__text">{matchReason}</p>
              {!resultColorHexes.length && (
                <span className="match-reason__count">
                  {displayCount < results.length
                    ? `Showing ${displayCount} of ${results.length} artworks`
                    : `${results.length} artworks`}
                </span>
              )}
            </div>
          )}
          {/* Shown only when a search about a difficult subject returned works
              that are otherwise left out of browsing. Placed before the grid
              so screen readers reach it first; never dismissable. */}
          {showNotice && results.length > 0 && (
            <p className="results-notice" role="note">
              Some results may contain harmful stereotypes or violence. Works come from
              museum collections and are shown here as part of the historical record.
              Each one links to its museum page.
            </p>
          )}
          {results.length === 0 ? (
            <div className="empty-state">
              <div className="empty-state__mark">—</div>
              <h2 className="empty-state__title">No artworks match yet.</h2>
              <p className="empty-state__body">
                The archive is wide but not infinite. Try a softer word, an era, or a feeling —
                <em> "autumnal," "moonlit," "overgrown."</em>
              </p>
              <div className="empty-state__chips">
                {['autumnal', 'moonlit', 'overgrown', 'candlelit'].map((s) => (
                  <button key={s} className="empty-chip" onClick={() => { setSearchInput(s); handleSearch(null, s); }}>
                    "{s}"
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              <div className="results-grid">
                {results.slice(0, displayCount).map((artwork) => (
                  <ArtworkCard
                    key={artwork.object_id}
                    artwork={artwork}
                    onAdd={onAddToMoodboard}
                    isAdded={moodboard.some((a) => a.object_id === artwork.object_id)}
                  />
                ))}
              </div>
              {displayCount < results.length && (
                <div className="show-more">
                  <button className="show-more__btn" onClick={() => setDisplayCount((n) => n + 48)}>
                    Show more — {results.length - displayCount} remaining
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}

      {/* ── Idle state ── */}
      {isIdle && !colorMode && (
        <div className="explore-idle">
          <div className="explore-idle__main">
            <span className="mm-smallcaps">Curated collections</span>
            <ThemePicker themes={themes} activeSlug={activeSlug} onSelect={handleSelectTheme} />
          </div>
          <div className="explore-idle__tagline">
            Search an aesthetic. Build a moodboard. Get inspired.
          </div>
        </div>
      )}

      {/* ── Color idle state ── */}
      {isIdle && colorMode && (
        <div className="explore-idle explore-idle--color">
          <div className="explore-idle__tagline">
            Search a color. Build a moodboard. Get inspired.
          </div>
        </div>
      )}

      {/* ── Mobile idle: curated collections ── */}
      {isIdle && !colorMode && (
        <div className="explore-mobile-idle">
          <div className="explore-mobile-idle__section-head">
            <span className="mm-smallcaps mm-smallcaps--wide mm-smallcaps--accent">Curated Collections</span>
          </div>
          <div className="in-the-air">
            {IN_THE_AIR.map((item, i) => (
              <div key={item.slug}>
                <button
                  className="in-the-air__row"
                  onClick={() => handleSelectTheme(item.slug) || handleSearch(null, item.label)}
                >
                  <div className="in-the-air__mosaic">
                    {(featuredImages[item.slug] || []).map((artwork) => (
                      <div key={artwork.object_id} className="in-the-air__mosaic-cell">
                        <img
                          src={artwork.image}
                          alt=""
                          className="in-the-air__mosaic-img"
                        />
                      </div>
                    ))}
                  </div>
                  <div className="in-the-air__text">
                    <div className="in-the-air__label">{item.label}</div>
                    <p className="in-the-air__sub">{item.sub}</p>
                  </div>
                  <span className="in-the-air__arrow">→</span>
                </button>
                {i < IN_THE_AIR.length - 1 && <div className="in-the-air__divider" />}
              </div>
            ))}
          </div>
          {themes.length > 0 && (
            <div className="more-collections">
              <span className="mm-smallcaps mm-smallcaps--wide mm-smallcaps--accent">More Collections</span>
              <div className="more-collections__grid">
                {themes
                  .filter((t) => !IN_THE_AIR.some((f) => f.slug === t.slug))
                  .map((t) => (
                    <button key={t.slug} className="more-collections__item" onClick={() => handleSelectTheme(t.slug)}>
                      {t.label}
                    </button>
                  ))}
              </div>
            </div>
          )}
        </div>
      )}
    </main>
  );
}
