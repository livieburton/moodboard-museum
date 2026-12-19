/**
 * story-recipes.js — fixed recipes for the books, plays and films that
 * "Surprise me" can pick.
 *
 * An ordinary search matches subject tags only, so it misses works named for
 * a character. These recipes also search titles for character and place names.
 * They're served by /api/themes/:slug but left out of the collection list.
 *
 * Keys are slugs. The client list is in client/src/surpriseSearches.js.
 */

// Promotional cards of actresses and athletes match many names by accident.
const CARDS = ['Actresses', 'Baseball', 'Athletes'];

function story(label, description, tags, titleKeywords, extra = {}) {
  const { excludeTags = [], ...filters } = extra;
  return {
    label,
    description,
    filters: { tags, titleKeywords, excludeTags: [...CARDS, ...excludeTags], ...filters },
    rationale: [description],
    source: 'curated',
  };
}

const STORY_RECIPES = {
  'the-tempest': story('The Tempest', 'Prospero, Miranda and Caliban, with storms and shipwrecks.',
    ['Shipwrecks', 'Storms'], ['prospero', 'caliban', 'miranda', 'ferdinand miranda', 'shakespeare tempest', 'tempest', 'shipwreck']),
  'hamlet': story('Hamlet', 'The prince, the ghost and Ophelia.',
    ['Hamlet'], ['hamlet', 'ophelia'], { excludeTags: ['Landscapes', 'Houses', 'Villages', 'Trees', 'Rivers', 'Mountains', 'Hills'] }),
  'macbeth': story('Macbeth', 'The witches, the crown and Lady Macbeth.',
    ['Witches'], ['macbeth', 'witches', 'witch']),
  'don-quixote': story('Don Quixote', 'The knight, Sancho Panza and the windmills.',
    ['Don Quixote'], ['quixote', 'sancho']),
  'dantes-inferno': story("Dante's Inferno", 'Dante and Virgil on their way through hell.',
    ['Hell'], ['dante', 'inferno', 'paolo francesca', 'ugolino']),
  'faust': story('Faust', 'Faust, Marguerite and Mephistopheles.',
    ['Faust'], ['faust', 'mephistopheles']),
  'the-odyssey': story('The Odyssey', 'Odysseus, Circe, Penelope and the sirens.',
    ['Sirens'], ['odysseus', 'odyssey', 'ulysses', 'circe', 'calypso', 'penelope', 'polyphemus', 'sirens', 'nausicaa'], { excludeTags: ['Ulysses S. Grant', 'American Civil War', 'Generals'] }),
  'the-iliad': story('The Iliad', 'Achilles, Hector and the fall of Troy.',
    ['Achilles'], ['achilles', 'hector', 'iliad', 'trojan', 'trojans', 'troy']),
  'the-tale-of-genji': story('The Tale of Genji', 'Scenes of court life from the Japanese novel.',
    ['Genji'], ['genji', 'murasaki']),
  '47-ronin': story('47 Ronin', 'The loyal retainers, as staged in kabuki and printed in woodblock.',
    ['Ronin'], ['chushingura', 'ronin', 'loyal retainers', 'faithful samurai']),
  'the-raven': story('The Raven', "Manet's illustrations for Poe, and ravens and crows.",
    ['Ravens', 'Crows'], ['raven', 'ravens', 'poe', 'midnight dreary', 'crow', 'crows']),
  'aesops-fables': story("Aesop's Fables", 'Foxes, crows, lions and their morals.',
    ['Foxes'], ['fable', 'fables', 'aesop', 'fox'], { excludeTags: ['Psyche', 'Hunting'] }),
  'ovids-metamorphoses': story("Ovid's Metamorphoses", 'Daphne, Icarus, Narcissus and other transformations.',
    ['Daphne'], ['metamorphoses', 'ovid', 'apollo daphne', 'narcissus', 'pygmalion', 'icarus', 'actaeon', 'europa', 'phaeton']),
  'moby-dick': story('Moby-Dick', 'Whales, whalers and the open sea.',
    ['Whales'], ['whale', 'whales', 'whaling', 'whaler', 'whalers']),
  'lord-of-the-rings': story('Lord of the Rings', 'Dragons, knights, castles and enchanted forests.',
    ['Dragons', 'Castles', 'Knights', 'Mythical Creatures', 'Forests', 'Monsters'],
    ['dragon', 'castle', 'knight', 'wizard', 'forest'], { excludeDepartments: ['Asian Art', 'Arts of Asia', 'Islamic Art', 'Egyptian Art'],
      excludeTags: ['Christ', 'Jesus', 'Virgin Mary', 'Saint John the Baptist', 'Saint Francis', 'Apocalypse', 'Coat of Arms'] }),
  'gladiator': story('Gladiator', 'The Colosseum, gladiators and imperial Rome.',
    ['Gladiators'], ['gladiator', 'gladiators', 'colosseum', 'amphitheater']),
  'moulin-rouge': story('Moulin Rouge', 'Toulouse-Lautrec and the Paris cabarets.',
    ['Cabaret'], ['moulin rouge', 'goulue', 'jane avril', 'quadrille', 'cabaret', 'chat noir', 'ambassadeurs']),
  'black-swan': story('Black Swan', 'Dancers at rehearsal, on stage and in the wings.',
    ['Ballet'], ['ballet', 'ballerina', 'dancer', 'dancers', 'swan'], { dateRange: { start: 1830, end: 1940 } }),
  'the-seventh-seal': story('The Seventh Seal', 'Death, knights and the dance of death.',
    ['Apocalypse'], ['dance death', 'knight death', 'danse macabre', 'apocalypse', 'triumph death']),
  'marie-antoinette': story('Marie Antoinette', 'The queen, Versailles and its gardens.',
    ['Marie Antoinette'], ['marie antoinette', 'versailles', 'trianon']),
  'pirates-of-the-caribbean': story('Pirates of the Caribbean', 'Pirates, shipwrecks and stormy seas.',
    ['Shipwrecks'], ['pirate', 'pirates', 'corsair', 'corsairs', 'shipwreck', 'buccaneer']),
  'phantom-of-the-opera': story('The Phantom of the Opera', 'The Paris Opera, its stage sets and masked balls.',
    ['Masquerades'], ['opera', 'masked ball', 'masquerade', 'stage set']),
};

module.exports = { STORY_RECIPES };
