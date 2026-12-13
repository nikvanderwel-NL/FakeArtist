const fs = require('fs');
const path = require('path');

const KAARTEN_DIR = path.join(__dirname, '..', 'kaarten');

const DECKS = {
  standaard: { id: 'standaard', label: 'Standaardkaarten', file: 'standaard.txt' },
  kinderen: { id: 'kinderen', label: 'Kinderkaarten', file: 'kinderen.txt' }
};

// Welke stapels meedoen per keuze bij het aanmaken van een spel
const DECK_MODES = {
  standaard: ['standaard'],
  mix: ['standaard', 'kinderen'],
  kinderen: ['kinderen']
};

/**
 * Leest een kaartenbestand: "# Categorie: Naam" start een categorie, elke andere niet-lege regel
 * (die niet met # begint) is een begrip. Dubbele begrippen (hoofdletterongevoelig) worden overgeslagen.
 */
function parseDeckText(text, deckId) {
  const terms = [];
  const seen = new Set();
  let category = 'Algemeen';
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const match = line.match(/^#\s*Categorie\s*:\s*(.+)$/i);
      if (match) category = match[1].trim();
      continue;
    }
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push({ text: line.slice(0, 60), category, deck: deckId });
  }
  return terms;
}

function loadDecks(dir = KAARTEN_DIR) {
  const result = {};
  for (const deck of Object.values(DECKS)) {
    const filePath = path.join(dir, deck.file);
    let text = '';
    try {
      text = fs.readFileSync(filePath, 'utf8');
    } catch (err) {
      console.error(`[30 Seconds] Kon kaartenbestand niet lezen: ${filePath}`, err.message);
    }
    result[deck.id] = parseDeckText(text, deck.id);
    if (result[deck.id].length < 5) {
      console.warn(`[30 Seconds] Let op: stapel "${deck.id}" heeft minder dan 5 begrippen.`);
    }
  }
  return result;
}

module.exports = { DECKS, DECK_MODES, parseDeckText, loadDecks };
