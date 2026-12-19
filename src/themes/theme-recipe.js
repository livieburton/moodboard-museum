/**
 * theme-recipe.js — the contract at the center of Moodboard Museum.
 *
 * A "theme recipe" is a structured description of what artworks match an
 * aesthetic. It is the COMMON LANGUAGE between three things:
 *
 *     hand-curated themes  ─┐
 *     LLM-generated themes ─┼──>  [ recipe ]  ──>  query engine  ──>  results
 *     (later) embeddings   ─┘
 *
 * Nothing queries the database directly. Everything produces a recipe, and
 * the query engine is the only thing that turns a recipe into SQL. That
 * separation is what lets you swap or stack approaches without rewrites.
 */

const KNOWN_CLASSIFICATIONS = [
  'Paintings', 'Drawings', 'Prints', 'Sculpture', 'Photographs',
  'Ceramics', 'Glass', 'Textiles', 'Metalwork', 'Furniture',
  'Arms and Armor', 'Jewelry', 'Costume',
];

const KNOWN_DEPARTMENTS = [
  // Met departments
  'European Paintings', 'The American Wing', 'Asian Art',
  'Egyptian Art', 'Greek and Roman Art', 'Drawings and Prints',
  'Modern and Contemporary Art', 'Medieval Art', 'Islamic Art',
  'Costume Institute', 'Photographs', 'The Cloisters',
  // Note: Arms and Armor (7,081 objects) and Musical Instruments (2,282 objects)
  // are intentionally excluded — neither department has been image-enriched,
  // so using them returns zero results.
  'European Sculpture and Decorative Arts',
  'Arts of Africa, Oceania, and the Americas',
  'Ancient Near Eastern Art',
  'Robert Lehman Collection',
  // Art Institute of Chicago departments
  'Prints and Drawings', 'Arts of Asia', 'Textiles',
  'Applied Arts of Europe', 'Photography and Media',
  'Arts of the Americas', 'Arts of Greece, Rome, and Byzantium',
  'Painting and Sculpture of Europe', 'Arts of Africa',
  'Architecture and Design', 'Modern Art',
  // National Gallery of Art departments (our own labels; see build-nga-db.js).
  // 'Prints and Drawings' and 'Photographs' above are shared with the NGA.
  'Paintings', 'Index of American Design', 'Sculpture and Decorative Arts',
];

// Works with any of these tags are `search_only`: left out of the homepage,
// themes, color search and ordinary searches, and shown only in searches
// about a difficult subject. See src/moderation/levels.js.
const GLOBAL_EXCLUDE_TAGS = [
  'Slavery', 'Slaves', 'Execution', 'Massacres', 'Prisoners',
  'Flagellation', 'Prostitutes', 'Corpses', 'Punishment',
  'American Civil War', 'Lynching', 'Torture', 'Abuse',
  'Concentration Camps', 'Spanish Civil War', 'World War II',
  'Battles', 'Wars', 'Suffering',
];

const EARLIEST_YEAR = -4000;
const LATEST_YEAR = new Date().getFullYear();

function validateRecipe(input) {
  const errors = [];
  if (input === null || typeof input !== 'object') {
    return { valid: false, errors: ['Recipe must be an object.'] };
  }
  let label = input.label;
  if (typeof label !== 'string' || label.trim() === '') {
    errors.push('Recipe must have a non-empty "label" string.');
    label = '(unlabeled)';
  }
  const toStringArray = (value, fieldName) => {
    if (value === undefined) return undefined;
    let arr = value;
    if (typeof value === 'string') arr = [value];
    if (!Array.isArray(arr)) {
      errors.push(`Filter "${fieldName}" must be a string or array of strings.`);
      return undefined;
    }
    const cleaned = arr.map((v) => (typeof v === 'string' ? v.trim() : '')).filter((v) => v !== '');
    return cleaned.length > 0 ? cleaned : undefined;
  };
  const constrainTo = (values, vocabulary, fieldName) => {
    if (values === undefined) return undefined;
    const known = [];
    for (const v of values) {
      const match = vocabulary.find((k) => k.toLowerCase() === v.toLowerCase());
      if (match) { known.push(match); }
      else { errors.push(`Note: dropped unknown ${fieldName} "${v}".`); }
    }
    return known.length > 0 ? known : undefined;
  };
  const rawFilters = input.filters || {};
  if (typeof rawFilters !== 'object' || Array.isArray(rawFilters)) {
    return { valid: false, errors: ['Recipe "filters" must be an object.'] };
  }
  const filters = {};
  filters.classifications = constrainTo(toStringArray(rawFilters.classifications, 'classifications'), KNOWN_CLASSIFICATIONS, 'classification');
  filters.departments = constrainTo(toStringArray(rawFilters.departments, 'departments'), KNOWN_DEPARTMENTS, 'department');
  filters.excludeDepartments = constrainTo(toStringArray(rawFilters.excludeDepartments, 'excludeDepartments'), KNOWN_DEPARTMENTS, 'department');
  filters.tags = toStringArray(rawFilters.tags, 'tags');
  filters.cultures = toStringArray(rawFilters.cultures, 'cultures');
  filters.mediumKeywords = toStringArray(rawFilters.mediumKeywords, 'mediumKeywords');
  filters.excludeTags = toStringArray(rawFilters.excludeTags, 'excludeTags');
  filters.titleKeywords = toStringArray(rawFilters.titleKeywords, 'titleKeywords');
  if (rawFilters.dateRange !== undefined) {
    const dr = rawFilters.dateRange;
    if (typeof dr !== 'object' || dr === null) {
      errors.push('Filter "dateRange" must be an object with start and end.');
    } else {
      const start = Number(dr.start);
      const end = Number(dr.end);
      if (!Number.isFinite(start) || !Number.isFinite(end)) {
        errors.push('dateRange.start and dateRange.end must be numbers.');
      } else if (start > end) {
        errors.push(`dateRange.start (${start}) is after end (${end}).`);
      } else {
        filters.dateRange = { start, end };
      }
    }
  }
  if (rawFilters.isHighlight !== undefined) {
    if (typeof rawFilters.isHighlight !== 'boolean') {
      errors.push('Filter "isHighlight" must be true or false.');
    } else {
      filters.isHighlight = rawFilters.isHighlight;
    }
  }
  for (const key of Object.keys(filters)) {
    if (filters[key] === undefined) delete filters[key];
  }
  if (Object.keys(filters).length === 0) {
    errors.push('Recipe has no usable filters — it would match the entire collection.');
  }
  let rationale = input.rationale;
  if (!Array.isArray(rationale) || rationale.length === 0) {
    rationale = describeFilters(filters);
  } else {
    rationale = rationale.map((r) => (typeof r === 'string' ? r.trim() : '')).filter((r) => r !== '');
  }
  const validSources = ['curated', 'llm', 'embedding'];
  const source = validSources.includes(input.source) ? input.source : 'unknown';
  let colorHex;
  if (typeof input.colorHex === 'string' && /^#[0-9A-Fa-f]{6}$/i.test(input.colorHex.trim())) {
    colorHex = input.colorHex.trim().toUpperCase();
  }

  const hardErrors = errors.filter((e) => !e.startsWith('Note:'));
  if (hardErrors.length > 0) { return { valid: false, errors }; }
  return {
    valid: true,
    recipe: {
      label: label.trim(),
      description: typeof input.description === 'string' ? input.description.trim() : undefined,
      filters,
      rationale,
      source,
      ...(colorHex ? { colorHex } : {}),
      // Only a literal `true` counts: anything else means an ordinary search.
      // Curated themes never set it. See src/moderation/levels.js.
      sensitiveTopic: input.sensitiveTopic === true,
    },
    warnings: errors.filter((e) => e.startsWith('Note:')),
  };
}

function describeFilters(filters) {
  const reasons = [];
  if (filters.classifications) reasons.push(joinNicely(filters.classifications));
  if (filters.departments) reasons.push(`From the ${joinNicely(filters.departments)} department${filters.departments.length > 1 ? 's' : ''}`);
  if (filters.excludeDepartments) reasons.push(`Excluding ${joinNicely(filters.excludeDepartments)}`);
  if (filters.dateRange) reasons.push(formatDateRange(filters.dateRange));
  if (filters.tags) reasons.push(`Tagged with ${joinNicely(filters.tags)}`);
  if (filters.cultures) reasons.push(`${joinNicely(filters.cultures)} in origin`);
  if (filters.mediumKeywords) reasons.push(`Made with ${joinNicely(filters.mediumKeywords)}`);
  if (filters.isHighlight) reasons.push('Curator-designated highlights');
  if (filters.excludeTags) reasons.push(`Excluding works tagged ${joinNicely(filters.excludeTags)}`);
  if (filters.titleKeywords) reasons.push(`Title keywords: ${joinNicely(filters.titleKeywords)}`);
  return reasons;
}

function joinNicely(arr) {
  if (arr.length === 1) return arr[0];
  if (arr.length === 2) return `${arr[0]} or ${arr[1]}`;
  return `${arr.slice(0, -1).join(', ')}, or ${arr[arr.length - 1]}`;
}

function formatDateRange({ start, end }) {
  const fmt = (y) => (y < 0 ? `${Math.abs(y)} BC` : `${y}`);
  if (start === end) return `From ${fmt(start)}`;
  return `From ${fmt(start)} to ${fmt(end)}`;
}

// Active themes — served by the API and displayed as theme pills.
const EXAMPLE_RECIPES = {
  'dark-academia': {
    label: 'Dark Academia',
    description: 'Moody scholarship — old portraits, books, shadowed interiors.',
    colorHex: '#6B4423',
    filters: {
      classifications: ['Paintings', 'Drawings'],
      tags: ['Portraits', 'Books', 'Reading', 'Writing'],
      mediumKeywords: ['oil', 'ink'],
      dateRange: { start: 1600, end: 1900 },
      excludeTags: ['Animals', 'Landscapes', 'Cattle', 'Pastoral', 'Children',
        'Infants', 'Mothers', 'Family', 'Family Groups', 'Mother and Child',
        'American Civil War', 'George Washington', 'Soldiers', 'Military',
        'Columns', 'Ornament'],
      titleKeywords: ['library', 'reading', 'reader', 'scholar',
        'manuscript', 'book', 'candlelight'],
    },
    rationale: ['Oil paintings and drawings', 'From 1600 to 1900', 'Tagged with Portraits, Books, Reading, or Writing', 'Excluding architectural studies, pastoral, and military scenes'],
    source: 'curated',
  },

  'cottagecore': {
    label: 'Cottagecore',
    description: 'Pastoral calm — landscapes, flowers, rural life.',
    colorHex: '#87AE73',
    filters: {
      classifications: ['Paintings', 'Prints'],
      tags: ['Landscapes', 'Flowers', 'Gardens', 'Animals', 'Farms', 'Sheep', 'Birds'],
      mediumKeywords: ['oil', 'watercolor', 'woodblock'],
      dateRange: { start: 1700, end: 1920 },
      excludeDepartments: ['Asian Art', 'Arts of Asia'],
      excludeTags: ['Nudes', 'Mythology', 'Venus', 'Cupid', 'Battle', 'Military', 'American Civil War'],
      titleKeywords: ['cottage', 'garden', 'meadow', 'farm', 'pastoral', 'rural', 'wildflower', 'herbs'],
    },
    rationale: ['Paintings and prints', 'From 1700 to 1920', 'Tagged with Landscapes, Flowers, Gardens, or Animals', 'Excluding Asian Art'],
    source: 'curated',
  },

  'true-love': {
    label: 'True Love',
    description: 'Love letters, courtship, stolen kisses, and valentines.',
    filters: {
      tags: ['Lovers', 'Courtship', 'Valentine', 'Hearts', 'Kissing'],
      excludeTags: ['Female Nudes', 'Male Nudes', 'Nudes', 'Death', 'Satire', 'Caricature', 'Politics',
        'Suffering', 'Adam', 'Eve', 'Christ', 'Virgin Mary', 'Saints', 'Satyrs', 'Actresses', 'Baseball', 'Prostitutes', 'Dwarfs'],
      titleKeywords: ['valentine', 'lovers', 'kiss', 'love letter', 'courtship',
        'serenade', 'garden love', 'pledge love', 'romeo juliet', 'cupid psyche'],
    },
    rationale: ['Tagged with Lovers, Courtship, or Valentine', 'Titles that mention lovers, kisses, love letters, or valentines'],
    source: 'curated',
  },

  'yuletide': {
    label: 'Yuletide',
    description: 'Christmas trees, Santa Claus, the Nativity, and the Magi.',
    filters: {
      tags: ['Christmas', 'Nativity', 'Adoration of the Magi', 'Santa Claus'],
      excludeTags: ['Crucifixion', 'Death', 'Lamentation', 'Entombment', 'Satire', 'Caricature', 'Actresses', 'Baseball'],
      // Christmas works match several of these, so they rank above the many Nativity scenes.
      titleKeywords: ['christmas', 'merry christmas', 'christmas tree', 'christmas eve', 'santa claus', 'mistletoe'],
    },
    rationale: ['Christmas trees, cards, and Santa Claus', 'Scenes of the Nativity, the Magi, and the Shepherds'],
    source: 'curated',
  },

  'new-years': {
    label: "New Year's",
    description: 'New Year greetings, fireworks, and banquets.',
    filters: {
      tags: ['Fireworks', 'Banquets'],
      excludeTags: ['Last Supper', 'Christ', 'Death', 'Satire', 'Caricature', 'Politics', 'Baseball', 'Battles', 'Military', 'Weapons', 'lithograph'],
      titleKeywords: ['new year', 'happy new year', 'new year greeting', 'new year eve', 'fireworks', 'firework', 'surimono'],
    },
    rationale: ['New Year cards and Japanese New Year prints', 'Fireworks and banquets'],
    source: 'curated',
  },

  'first-snow': {
    label: 'First Snow',
    description: 'Snowfall, frozen rivers, skaters, and winter light.',
    colorHex: '#C9D6DF',
    filters: {
      classifications: ['Paintings', 'Prints', 'Drawings', 'Photographs'],
      tags: ['Snow', 'Winter', 'Ice Skating'],
      excludeTags: ['American Civil War', 'Battles', 'Soldiers', 'Military', 'Death', 'Satire', 'Caricature', 'Actresses', 'Baseball'],
      titleKeywords: ['snow', 'snowy', 'winter', 'skating', 'skaters', 'sleigh', 'frost', 'frozen'],
    },
    rationale: ['Tagged with Snow, Winter, or Ice Skating', 'Titles that mention snow, frost, or skating'],
    source: 'curated',
  },

  'goblincore': {
    label: 'Goblincore',
    description: 'Mossy, fungal, feral — the beauty of overlooked natural things.',
    colorHex: '#4A5E3A',
    filters: {
      classifications: ['Drawings', 'Prints'],
      tags: ['Insects', 'Plants', 'Animals', 'Flowers', 'Birds', 'Snails',
        'Frogs', 'Spiders', 'Dragonflies', 'Butterflies', 'Lizards', 'Forests'],
      mediumKeywords: ['ink', 'engraving', 'etching', 'woodblock'],
      dateRange: { start: 1500, end: 1900 },
      excludeTags: ['Battle', 'Military', 'Portraits', 'Mythology', 'Documents', 'Calligraphy'],
      titleKeywords: ['forest', 'woods', 'mushroom', 'fungi', 'toad', 'frog', 'moss', 'root', 'undergrowth'],
    },
    rationale: ['Drawings and prints', 'From 1500 to 1900', 'Tagged with Insects, Plants, Forests, Frogs, or Snails', 'Made with ink, engraving, or etching'],
    source: 'curated',
  },

  'old-money': {
    label: 'Old Money',
    description: 'Understated inherited wealth — equestrian, nautical, quiet luxury.',
    filters: {
      classifications: ['Paintings', 'Prints'],
      tags: ['Portraits', 'Landscapes', 'Horses', 'Ships', 'Hunting', 'Dogs'],
      mediumKeywords: ['oil', 'engraving'],
      dateRange: { start: 1700, end: 1900 },
      excludeTags: ['American Civil War', 'Battle', 'Soldiers', 'Children',
        'Infants', 'Mythology', 'Nudes'],
    },
    rationale: ['Paintings and prints', 'From 1700 to 1900', 'Tagged with Portraits, Landscapes, Horses, or Ships'],
    source: 'curated',
  },

  'witchy': {
    label: 'Witchy',
    description: 'Candles, herbs, moons, and the occult — magic as aesthetic.',
    colorHex: '#4A0E4E',
    filters: {
      classifications: ['Drawings', 'Prints'],
      tags: ['Witches', 'Skulls', 'Demons', 'Devil', 'Magic', 'Serpents',
        'Owls', 'Bats', 'Moon', 'Night', 'Alchemy', 'Death'],
      mediumKeywords: ['ink', 'engraving', 'etching'],
      dateRange: { start: 1400, end: 1800 },
      excludeTags: ['Battle', 'Military', 'Portraits'],
      titleKeywords: ['moon', 'night', 'witch', 'spell', 'ritual', 'occult', 'tarot', 'magic', 'incantation'],
    },
    rationale: ['Drawings and prints', 'From 1400 to 1800', 'Tagged with Witches, Skulls, Demons, Moon, or Owls', 'Made with ink, engraving, or etching'],
    source: 'curated',
  },

  'coastal-grandmother': {
    label: 'Coastal Grandmother',
    description: 'Linen, shells, soft blues — the quiet poetry of life by the sea.',
    colorHex: '#7698B3',
    filters: {
      classifications: ['Paintings', 'Prints'],
      tags: ['Seascapes', 'Ships', 'Waves', 'Fishing', 'Beaches', 'Boats', 'Sailors'],
      mediumKeywords: ['oil', 'watercolor', 'woodblock'],
      excludeDepartments: ['Asian Art', 'Arts of Asia'],
      excludeTags: ['Battle', 'Military', 'Soldiers', 'Nudes', 'Mythology',
        'Shipwrecks', 'Storms', 'Fire'],
      titleKeywords: ['cottage', 'shore', 'beach', 'harbor', 'sea', 'coast',
        'lighthouse', 'garden', 'lemon', 'porch', 'seaside'],
    },
    rationale: ['Paintings and prints', 'Tagged with Seascapes, Ships, Waves, or Fishing', 'Excluding storms, shipwrecks, and Asian Art'],
    source: 'curated',
  },

  'hygge': {
    label: 'Hygge',
    description: 'Warmth, candlelight, and quiet interiors — the art of cozy.',
    colorHex: '#C68642',
    filters: {
      classifications: ['Paintings'],
      tags: ['Interiors', 'Fireplaces', 'Candles', 'Tea', 'Tea Drinking',
        'Reading', 'Sleeping', 'Dining'],
      mediumKeywords: ['oil'],
      dateRange: { start: 1600, end: 1900 },
      excludeTags: ['Battle', 'Military', 'American Civil War', 'Nudes',
        'Mythology', 'Death'],
    },
    rationale: ['Oil paintings only', 'From 1600 to 1900', 'Tagged with Interiors, Fireplaces, Candles, or Tea'],
    source: 'curated',
  },

  'plant-mom': {
    label: 'Plant Mom',
    description: 'Lush botanical life — scientific illustration, specimen drawings, garden abundance.',
    colorHex: '#4A7C3F',
    filters: {
      classifications: ['Drawings', 'Prints'],
      tags: ['Plants', 'Flowers', 'Gardens', 'Trees', 'Botany', 'Leaves'],
      mediumKeywords: ['ink', 'engraving', 'etching', 'watercolor'],
      dateRange: { start: 1500, end: 1920 },
      excludeTags: ['Battle', 'Military', 'Portraits', 'Figures'],
      titleKeywords: ['botanical', 'flower', 'plant', 'orchid', 'lily', 'rose', 'fern', 'leaf', 'vine'],
    },
    rationale: ['Botanical drawings and prints', 'From 1500 to 1920', 'Tagged with Plants, Flowers, Gardens, or Botany'],
    source: 'curated',
  },

  'cats': {
    label: 'Cats',
    description: 'Cats throughout art history — from Egyptian gods to Japanese woodblocks.',
    filters: {
      tags: ['Cats'],
    },
    rationale: ['Tagged with Cats', 'Across all departments and eras'],
    source: 'curated',
  },

  'celestial': {
    label: 'Celestial',
    description: 'Stars, moons, and the cosmos — astronomical illustration and mythological skies.',
    colorHex: '#1A237E',
    filters: {
      classifications: ['Drawings', 'Prints'],
      tags: ['Moon', 'Stars', 'Astronomy', 'Astrology', 'Zodiac', 'Sky',
        'Planets', 'Sun'],
      mediumKeywords: ['ink', 'engraving', 'etching'],
      dateRange: { start: 1400, end: 1900 },
      excludeTags: ['Battle', 'Military', 'Portraits'],
      titleKeywords: ['moon', 'star', 'night sky', 'comet', 'eclipse', 'constellation', 'celestial', 'heavens'],
    },
    rationale: ['Drawings and prints', 'From 1400 to 1900', 'Tagged with Moon, Stars, Astronomy, or Zodiac'],
    source: 'curated',
  },

  'mermaidcore': {
    label: 'Mermaidcore',
    description: 'Ocean depths and mythological seas — waves, sea creatures, and aquatic gods.',
    colorHex: '#006994',
    filters: {
      tags: ['Mermaids', 'Mermen', 'Waves', 'Fish', 'Seahorses', 'Dolphins',
        'Octopus', 'Seascapes', 'Neptune', 'Poseidon', 'Triton', 'Shells', 'Oceans'],
      dateRange: { start: 1400, end: 1920 },
      excludeTags: ['Battle', 'Military', 'Portraits', 'Ships', 'Harbors', 'Sailors', 'Navy'],
    },
    rationale: ['Across all classifications', 'From 1400 to 1920', 'Tagged with Mermaids, Waves, Fish, or Neptune', 'Excluding nautical and military subjects'],
    source: 'curated',
  },

  'grandmacore': {
    label: 'Grandmacore',
    description: 'Lace, florals, and cozy clutter — the maximalist warmth of a Victorian parlor.',
    filters: {
      classifications: ['Paintings', 'Drawings'],
      tags: ['Interiors', 'Flowers', 'Still Life', 'Tea',
        'Tea Drinking', 'Sewing', 'Needlework', 'Dining Rooms', 'Living Rooms'],
      mediumKeywords: ['oil', 'watercolor'],
      dateRange: { start: 1750, end: 1920 },
      excludeTags: ['Battle', 'Military', 'Nudes', 'Mythology',
        'American Civil War', 'Men', 'Farming', 'Agriculture', 'Working',
        'Gardens', 'Farm Workers', 'Fish', 'Fishing', 'Fish Market'],
    },
    rationale: ['Paintings and drawings', 'From 1750 to 1920', 'Tagged with Interiors, Flowers, Still Life, or Tea'],
    source: 'curated',
  },

  'clean-girl': {
    label: 'Clean Girl',
    description: 'Minimal, luminous, effortless — spare compositions, natural subjects, and soft light.',
    filters: {
      classifications: ['Drawings', 'Prints', 'Photographs'],
      tags: ['Women', 'Flowers', 'Still Life', 'Portraits'],
      mediumKeywords: ['watercolor', 'pencil', 'chalk', 'pastel'],
      dateRange: { start: 1850, end: 1970 },
      excludeTags: ['Battle', 'Military', 'Architecture', 'Death', 'Mythology', 'Nudes'],
      titleKeywords: ['toilette', 'mirror', 'morning', 'bath', 'reader', 'letter', 'window', 'repose'],
    },
    rationale: ['Drawings, prints, and photographs', 'From 1850 to 1970', 'Tagged with Women, Flowers, Still Life, or Portraits', 'Spare, luminous compositions'],
    source: 'curated',
  },

  'cabincore': {
    label: 'Cabincore',
    description: 'Fireside wilderness — forests, hunting, mountains, and the warmth of a wood cabin.',
    filters: {
      classifications: ['Paintings', 'Prints', 'Drawings'],
      tags: ['Forests', 'Hunting', 'Fireplaces', 'Bears', 'Deer', 'Mountains',
        'Fishing', 'Axes', 'Rivers', 'Trees', 'Interiors'],
      mediumKeywords: ['oil', 'watercolor'],
      dateRange: { start: 1700, end: 1920 },
      excludeTags: ['Battle', 'Military', 'Nudes', 'Mythology', 'Portraits',
        'Seascapes', 'Ships'],
      titleKeywords: ['cabin', 'lodge', 'wilderness', 'forest', 'mountain',
        'creek', 'river', 'hunt', 'camp', 'wood', 'timber', 'pine', 'birch'],
    },
    rationale: ['Paintings, prints, and drawings', 'From 1700 to 1920', 'Tagged with Forests, Hunting, Fireplaces, Bears, or Mountains'],
    source: 'curated',
  },

  'goth': {
    label: 'Goth',
    description: 'Ruins, skulls, and shadows — the dark sublime from medieval memento mori to Victorian gloom.',
    colorHex: '#2D2D2D',
    filters: {
      classifications: ['Drawings', 'Prints', 'Paintings'],
      tags: ['Skulls', 'Death', 'Ruins', 'Skeletons', 'Bats', 'Demons',
        'Coffins', 'Tombs', 'Night', 'Cemeteries'],
      dateRange: { start: 1400, end: 1900 },
      excludeTags: ['Battle', 'Military', 'Soldiers', 'Children', 'Portraits',
        'Flowers', 'Gardens', 'Animals'],
      titleKeywords: ['death', 'grave', 'tomb', 'ruin', 'shadow', 'dark',
        'skull', 'night', 'macabre', 'melancholy', 'lament', 'mourning'],
    },
    rationale: ['Drawings, prints, and paintings', 'From 1400 to 1900', 'Tagged with Skulls, Death, Ruins, Skeletons, or Demons'],
    source: 'curated',
  },

  'dogs': {
    label: 'Dogs',
    description: 'Dogs throughout art history — loyal companions, hunting hounds, and pampered pets.',
    filters: {
      tags: ['Dogs'],
    },
    rationale: ['Tagged with Dogs', 'Across all departments and eras'],
    source: 'curated',
  },

  'dinner-party': {
    label: 'Dinner Party',
    description: 'Abundant tables and gilded feasts — Dutch still lifes, banquet scenes, and the art of the meal.',
    filters: {
      classifications: ['Paintings', 'Prints'],
      tags: ['Still Life', 'Food', 'Fruit', 'Dining', 'Banquets', 'Wine',
        'Candlesticks', 'Tables', 'Bowls', 'Cups', 'Pitchers', 'Bread',
        'Vegetables', 'Fish'],
      mediumKeywords: ['oil', 'watercolor'],
      dateRange: { start: 1600, end: 1920 },
      excludeTags: ['Battle', 'Military', 'Portraits', 'Landscapes', 'Fishing',
        'Nudes', 'Mythology', 'Fish Market', 'Markets'],
      titleKeywords: ['feast', 'banquet', 'dinner', 'supper', 'meal', 'table',
        'fruit', 'wine', 'still life', 'spread', 'abundance', 'larder'],
    },
    rationale: ['Paintings and prints', 'From 1600 to 1920', 'Tagged with Still Life, Food, Fruit, Dining, or Banquets'],
    source: 'curated',
  },

  'night-out': {
    label: 'Night Out',
    description: 'Belle époque revelry — cabaret posters, dancers, jazz musicians, and the electric city after dark.',
    colorHex: '#C5973A',
    filters: {
      classifications: ['Paintings', 'Prints', 'Drawings'],
      tags: ['Dancing', 'Dancers', 'Dance', 'Musicians', 'Music', 'Drinking',
        'Opera', 'Taverns', 'Circus', 'Restaurants'],
      mediumKeywords: ['oil', 'lithograph', 'pastel'],
      dateRange: { start: 1850, end: 1940 },
      excludeTags: ['Battle', 'Military', 'Landscapes', 'Still Life',
        'Mythology', 'Nudes', 'Death'],
      titleKeywords: ['party', 'dance', 'night', 'cabaret', 'ball', 'fête',
        'champagne', 'bar', 'café', 'music hall', 'revue', 'soirée',
        'masquerade', 'concert', 'carnival'],
    },
    rationale: ['Paintings, prints, and drawings', 'From 1850 to 1940', 'Tagged with Dancing, Dancers, Musicians, or Drinking'],
    source: 'curated',
  },

  'girlboss': {
    label: 'Girlboss',
    description: 'Female power and confidence — portraits of women who commanded rooms.',
    filters: {
      classifications: ['Paintings', 'Prints'],
      // 'Portraits' intentionally excluded — it matches male portraits too.
      // Women-specific tags cover both Met (Title Case) and AIC (lowercase).
      tags: ['Women', 'Queens', 'Goddesses', 'Girls',
             'Female figures', 'Females', 'Female',
             'Portraits: female subject'],
      mediumKeywords: ['oil', 'engraving'],
      dateRange: { start: 1400, end: 1920 },
      excludeTags: ['Battle', 'Military', 'Nudes', 'Children', 'Infants',
        'Mother and Child', 'Mothers', 'Men', 'Boys', 'Male', 'Soldiers',
        'Warriors', 'Knights', 'Hunting', 'Portraits: male subject'],
    },
    rationale: ['Paintings and prints', 'From 1400 to 1920', 'Tagged with Women, Queens, Goddesses, or Female figures', 'Excluding male subjects and military scenes'],
    source: 'curated',
  },

};

// Inactive themes — either data-sparse (mid-century modern) or color themes
// needing pixel-level extraction (Phase 2). Preserved for later activation.
const INACTIVE_RECIPES = {
  'mid-century-modern': {
    label: 'Mid-Century Modern',
    description: 'Clean lines and organic forms — American and modern design objects from the postwar decades.',
    filters: {
      departments: ['The American Wing', 'Modern and Contemporary Art'],
      tags: ['Furniture', 'Chairs', 'Tables', 'Ceramics', 'Glass', 'Textiles',
        'Lamps', 'Desks', 'Sofas', 'Clocks', 'Vases'],
      mediumKeywords: ['teak', 'walnut', 'fiberglass', 'aluminum', 'chrome',
        'plywood', 'birch', 'wool', 'foam', 'plastic', 'rosewood', 'maple'],
      dateRange: { start: 1940, end: 1975 },
      excludeTags: ['Battle', 'Military', 'Portraits', 'Nudes', 'Mythology', 'Landscapes'],
    },
    rationale: ['The American Wing and Modern & Contemporary Art', 'From 1940 to 1975', 'Furniture, ceramics, glass, and textiles', 'Made with teak, walnut, fiberglass, or aluminum'],
    source: 'curated',
  },

  'earthy-tones': {
    label: 'Earthy Tones',
    description: 'Terracotta, ochre, and warm browns — still lifes, harvest scenes, and ceramics.',
    filters: {
      classifications: ['Paintings', 'Ceramics', 'Prints'],
      tags: ['Still Life', 'Pottery', 'Autumn', 'Harvest', 'Farms', 'Fields', 'Earth', 'Flowers'],
      mediumKeywords: ['oil', 'watercolor', 'terracotta', 'earthenware', 'stoneware', 'bronze', 'copper'],
      dateRange: { start: 1400, end: 1920 },
      excludeTags: ['Battle', 'Military', 'Nudes', 'Mythology', 'Death',
        'Snow', 'Winter', 'Night', 'Water', 'Seascapes', 'Waves', 'Rain'],
    },
    rationale: ['Paintings, ceramics, and prints', 'Tagged with Still Life, Autumn, Harvest, or Pottery', 'Made with oil, terracotta, earthenware, bronze, or copper', 'Excluding cool-toned scenes'],
    source: 'curated',
  },

  'millennial-pink': {
    label: 'Millennial Pink',
    description: 'Soft pink and rose tones — roses, peonies, feminine subjects, and soft interiors.',
    filters: {
      classifications: ['Paintings', 'Prints', 'Drawings'],
      tags: ['Roses', 'Peonies', 'Poppies', 'Flowers', 'Women', 'Interiors', 'Still Life', 'Gardens'],
      mediumKeywords: ['oil', 'watercolor', 'pastel'],
      dateRange: { start: 1750, end: 1920 },
      excludeTags: ['Battle', 'Military', 'Death', 'Nudes', 'Men', 'Boys',
        'Soldiers', 'Mythology', 'Architecture',
        'Night', 'Storms', 'Water', 'Seascapes', 'Winter', 'Snow', 'Rain'],
    },
    rationale: ['Paintings, prints, and drawings', 'From 1750 to 1920', 'Tagged with Roses, Peonies, Poppies, or Flowers', 'Excluding cool-toned and dark scenes'],
    source: 'curated',
  },

  'moody-blues': {
    label: 'Moody Blues',
    description: 'Deep blues and night tones — seascapes, moonlit skies, atmospheric ink landscapes.',
    filters: {
      classifications: ['Paintings', 'Prints', 'Ceramics'],
      tags: ['Water', 'Sky', 'Night', 'Seascapes', 'Waves', 'Rain', 'Storms',
        'Moonlight', 'Moon', 'Mountains', 'Snow', 'Winter'],
      mediumKeywords: ['oil', 'woodblock', 'engraving', 'blue', 'ink'],
      dateRange: { start: 1600, end: 1920 },
      excludeTags: ['Battle', 'Military', 'Portraits', 'Nudes', 'Mythology',
        'Autumn', 'Harvest', 'Flowers', 'Gardens'],
    },
    rationale: ['Paintings, prints, and ceramics', 'From 1600 to 1920', 'Tagged with Water, Night, Moon, Mountains, or Seascapes', 'Including blue-and-white ceramics and Japanese woodblocks'],
    source: 'curated',
  },
};

module.exports = {
  validateRecipe,
  describeFilters,
  EXAMPLE_RECIPES,
  INACTIVE_RECIPES,
  GLOBAL_EXCLUDE_TAGS,
  KNOWN_CLASSIFICATIONS,
  KNOWN_DEPARTMENTS,
};
