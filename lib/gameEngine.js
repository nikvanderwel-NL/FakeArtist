const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOM_TTL_MS = 6 * 60 * 60 * 1000; // Verwijder inactieve kamers na 6 uur
const TURN_LAPS = 2; // Iedere tekenaar zet 2 lijnen
const MAX_ROOMS = 1000; // Bescherming tegen massaal kamers aanmaken
const MAX_PLAYERS_PER_ROOM = 20;

const PLAYER_AVATARS = [
  'dino',
  'ghost',
  'pizza',
  'frog',
  'avocado',
  'monster',
  'unicorn',
  'penguin',
  'cactus',
  'donut',
  'toast',
  'shark',
  'owl',
  'critic',
  'alien-trio',
  'sun'
].map((name) => `/img/avatars/${name}.svg`);
const AVATAR_SET = new Set(PLAYER_AVATARS);

function randomInt(maxExclusive) {
  if (maxExclusive <= 1) return 0;
  return crypto.randomInt(0, maxExclusive);
}

function shuffleArray(items) {
  const arr = items.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function normalizeName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').slice(0, 24);
}

class GameEngine {
  constructor({ wordsList, snapshotPath = null }) {
    this.wordsList = Array.isArray(wordsList) ? wordsList : [];
    this.categories = [...new Set(this.wordsList.map((w) => w.category))];
    this.snapshotPath = snapshotPath;
    this.rooms = new Map(); // accessCode -> room

    if (this.snapshotPath) {
      this._loadSnapshot();
    }
  }

  _generateAccessCode() {
    for (let attempt = 0; attempt < 1000; attempt++) {
      const code = String(crypto.randomInt(10000, 100000));
      if (!this.rooms.has(code)) {
        return code;
      }
    }
    throw new Error('Kon geen unieke kamercode genereren.');
  }

  _generatePlayerId() {
    return 'p_' + crypto.randomBytes(6).toString('hex');
  }

  _pickRandomAvatar(existingPlayers = []) {
    const used = new Set((existingPlayers || []).map((p) => p && p.avatar).filter(Boolean));
    const unused = PLAYER_AVATARS.filter((av) => !used.has(av));
    const pool = unused.length > 0 ? unused : PLAYER_AVATARS;
    return pool[randomInt(pool.length)];
  }

  _touchRoom(room) {
    room.updatedAt = Date.now();
    this._saveSnapshot();
  }

  _saveSnapshot() {
    if (!this.snapshotPath) return;
    try {
      const dir = path.dirname(this.snapshotPath);
      fs.mkdirSync(dir, { recursive: true });
      const serializable = Array.from(this.rooms.values());
      const json = JSON.stringify(serializable, null, 2);
      const tmpFile = `${this.snapshotPath}.tmp`;
      fs.writeFileSync(tmpFile, json, 'utf8');
      try {
        fs.renameSync(tmpFile, this.snapshotPath);
      } catch (renameErr) {
        // Windows: doelbestand kan kort vergrendeld zijn (virusscanner/editor) -> direct overschrijven
        if (renameErr.code !== 'EPERM' && renameErr.code !== 'EBUSY' && renameErr.code !== 'EACCES') throw renameErr;
        fs.writeFileSync(this.snapshotPath, json, 'utf8');
        try {
          fs.unlinkSync(tmpFile);
        } catch (_) {}
      }
    } catch (err) {
      console.error('[GameEngine] Kon kamersnapshot niet opslaan:', err.message);
    }
  }

  _loadSnapshot() {
    try {
      if (!fs.existsSync(this.snapshotPath)) return;
      const raw = fs.readFileSync(this.snapshotPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      const cutoff = Date.now() - ROOM_TTL_MS;
      for (const room of parsed) {
        if (room && room.accessCode && (room.updatedAt || room.createdAt || 0) >= cutoff) {
          // Bij herstart van de server staat iedereen initieel op disconnected totdat hun SSE/WS-verbinding herstelt
          for (const p of room.players || []) {
            p.connected = false;
            p.score = Number.isFinite(p.score) ? p.score : 0;
            if (!AVATAR_SET.has(p.avatar)) {
              p.avatar = this._pickRandomAvatar(room.players);
            }
          }
          room.lastRound = room.lastRound || null;
          this._ensureHost(room);
          delete room.lengthInMinutes;
          delete room.endTime;
          delete room.paused;
          delete room.pausedRemainingMs;
          if (room.variants && typeof room.variants === 'object') {
            room.variants.onlyStartPlayer = Boolean(room.variants.onlyStartPlayer);
          }
          room.selectedCategories = this._sanitizeCategories(room.selectedCategories);
          this.rooms.set(room.accessCode, room);
        }
      }
    } catch (err) {
      console.error('[GameEngine] Kon kamersnapshot niet laden:', err.message);
    }
  }

  /**
   * Filtert onbekende (bijv. hernoemde) categorieën weg. Bleven er geen geldige over terwijl er wel
   * iets geselecteerd was, dan vallen we terug op alle categorieën.
   */
  _sanitizeCategories(selected) {
    if (!Array.isArray(selected)) return this.categories.slice();
    const validSet = new Set(this.categories);
    const filtered = selected.filter((c) => validSet.has(c));
    if (filtered.length === 0 && selected.length > 0) return this.categories.slice();
    return filtered;
  }

  cleanupExpiredRooms() {
    const cutoff = Date.now() - ROOM_TTL_MS;
    let removed = 0;
    for (const [code, room] of this.rooms.entries()) {
      const lastActivity = room.updatedAt || room.createdAt || 0;
      const anyConnected = room.players.some((p) => p.connected);
      if (!anyConnected && lastActivity < cutoff) {
        this.rooms.delete(code);
        removed++;
      }
    }
    if (removed > 0) {
      this._saveSnapshot();
    }
    return removed;
  }

  getCategories() {
    return this.categories;
  }

  getRoom(accessCode) {
    if (!accessCode) return null;
    return this.rooms.get(String(accessCode).trim()) || null;
  }

  findSessionByToken(token, preferredAccessCode = null) {
    if (!token) return null;

    if (preferredAccessCode) {
      const room = this.getRoom(preferredAccessCode);
      if (room) {
        const player = room.players.find((p) => p.token === token);
        if (player) return { room, player };
      }
    }

    // Zoek meest recent bijgewerkte kamer waar dit token in zit
    let bestMatch = null;
    for (const room of this.rooms.values()) {
      const player = room.players.find((p) => p.token === token);
      if (player) {
        if (!bestMatch || (room.updatedAt || 0) > (bestMatch.room.updatedAt || 0)) {
          bestMatch = { room, player };
        }
      }
    }
    return bestMatch;
  }

  createRoom({ playerName, token }) {
    const cleanName = normalizeName(playerName);
    if (!cleanName) {
      return { error: 'Vul eerst je naam in.' };
    }
    if (!token) {
      return { error: 'Ongeldige sessie-token.' };
    }
    if (this.rooms.size >= MAX_ROOMS) {
      this.cleanupExpiredRooms();
      if (this.rooms.size >= MAX_ROOMS) {
        return { error: 'Er zijn op dit moment te veel actieve kamers. Probeer het later opnieuw.' };
      }
    }

    const now = Date.now();
    const accessCode = this._generateAccessCode();
    const hostPlayer = {
      id: this._generatePlayerId(),
      token,
      name: cleanName,
      avatar: this._pickRandomAvatar([]),
      connected: true,
      lastSeenAt: now,
      joinedAt: now,
      isQuestionMaster: false,
      isFakeArtist: false,
      isSpectator: false,
      turnOrder: null,
      score: 0
    };

    const room = {
      accessCode,
      createdAt: now,
      updatedAt: now,
      state: 'waitingForPlayers',
      roundNumber: 0,
      word: null, // { text, category }
      variants: {
        onlyStartPlayer: false,
        allFakeArtists: false,
        noFakeArtist: false,
        betterStart: false
      },
      selectedCategories: this.categories.slice(),
      usedWords: [],
      turnState: null,
      lastRound: null,
      players: [hostPlayer],
      hostId: hostPlayer.id
    };

    this.rooms.set(accessCode, room);
    this._saveSnapshot();
    return { status: 'created', room, player: hostPlayer };
  }

  /**
   * 3-laags verbindings- en duplicaatbeheer bij deelnemen aan een kamer:
   * 1. Zelfde browser-token zit al in deze kamer -> herstel direct bestaande speler.
   * 2. Zelfde naam zit al in deze kamer en is offline -> claim automatisch die speler terug (behoudt rol & beurt).
   * 3. Zelfde naam zit al in deze kamer en is nog online -> vraag bevestiging (tenzij forceReclaim=true),
   *    zodat een vastgelopen verbinding netjes overgenomen kan worden zonder een spookkopie achter te laten.
   */
  joinRoom({ accessCode, playerName, token, forceReclaim = false }) {
    const cleanCode = String(accessCode || '').trim();
    const cleanName = normalizeName(playerName);

    if (!cleanCode) {
      return { error: 'Vul een geldige 5-cijferige kamercode in.' };
    }
    if (!cleanName) {
      return { error: 'Vul je naam in.' };
    }
    if (!token) {
      return { error: 'Ongeldige sessie-token.' };
    }

    const room = this.getRoom(cleanCode);
    if (!room) {
      return { error: 'Geen kamer gevonden met deze kamercode. Controleer de 5 cijfers.' };
    }

    const now = Date.now();

    // Laag 1: Token zit al in deze kamer
    const existingByToken = room.players.find((p) => p.token === token);
    if (existingByToken) {
      const nameConflict = room.players.find(
        (p) => p.id !== existingByToken.id && p.name.toLowerCase() === cleanName.toLowerCase()
      );
      if (!nameConflict) {
        existingByToken.name = cleanName;
      }
      existingByToken.connected = true;
      existingByToken.lastSeenAt = now;
      this._touchRoom(room);
      return { status: 'joined', reclaimed: true, room, player: existingByToken };
    }

    // Laag 2 & 3: Zelfde naam bestaat al in deze kamer
    const existingByName = room.players.find(
      (p) => p.name.toLowerCase() === cleanName.toLowerCase()
    );

    if (existingByName) {
      if (!existingByName.connected || forceReclaim) {
        const evictedToken = existingByName.token;
        existingByName.token = token;
        existingByName.name = cleanName;
        existingByName.connected = true;
        existingByName.lastSeenAt = now;
        this._touchRoom(room);
        return {
          status: 'joined',
          reclaimed: true,
          evictedToken: evictedToken !== token ? evictedToken : null,
          room,
          player: existingByName
        };
      }

      return {
        status: 'conflict',
        code: 'NAME_EXISTS',
        existingName: existingByName.name,
        error: `Er zit al een speler met de naam "${existingByName.name}" in deze kamer.`
      };
    }

    // Nieuwe speler toevoegen
    if (room.players.length >= MAX_PLAYERS_PER_ROOM) {
      return { error: `Deze kamer is vol (maximaal ${MAX_PLAYERS_PER_ROOM} spelers).` };
    }
    const isMidGame = room.state === 'inProgress';
    const newPlayer = {
      id: this._generatePlayerId(),
      token,
      name: cleanName,
      avatar: this._pickRandomAvatar(room.players),
      connected: true,
      lastSeenAt: now,
      joinedAt: now,
      isQuestionMaster: false,
      isFakeArtist: false,
      isSpectator: isMidGame,
      turnOrder: null,
      score: this._takeArchivedScore(room, cleanName)
    };

    room.players.push(newPlayer);
    this._touchRoom(room);
    return { status: 'joined', reclaimed: false, room, player: newPlayer };
  }

  setPlayerConnected(accessCode, token, connected) {
    const room = this.getRoom(accessCode);
    if (!room) return null;
    const player = room.players.find((p) => p.token === token);
    if (!player) return null;

    player.connected = Boolean(connected);
    player.lastSeenAt = Date.now();
    this._touchRoom(room);
    return { room, player };
  }

  /** Bewaar de punten van een vertrekkende speler zodat ze terugkomen als hij met dezelfde naam terugkeert. */
  _archiveScore(room, player) {
    if (!room || !player || !(player.score > 0)) return;
    room.scoreArchive = room.scoreArchive || {};
    room.scoreArchive[player.name.toLowerCase()] = player.score;
  }

  _takeArchivedScore(room, name) {
    const key = String(name || '').toLowerCase();
    if (!room.scoreArchive || !(key in room.scoreArchive)) return 0;
    const score = Number(room.scoreArchive[key]) || 0;
    delete room.scoreArchive[key];
    return score;
  }

  renamePlayer({ accessCode, token, newName }) {
    const room = this.getRoom(accessCode);
    if (!room) return { error: 'Kamer niet gevonden.' };
    const player = room.players.find((p) => p.token === token);
    if (!player) return { error: 'Speler niet gevonden in deze kamer.' };

    const cleanName = normalizeName(newName);
    if (!cleanName) return { error: 'Naam mag niet leeg zijn.' };

    const duplicate = room.players.find(
      (p) => p.id !== player.id && p.name.toLowerCase() === cleanName.toLowerCase()
    );
    if (duplicate) {
      return { error: `De naam "${duplicate.name}" is al in gebruik in deze kamer.` };
    }

    player.name = cleanName;
    player.lastSeenAt = Date.now();
    this._touchRoom(room);
    return { status: 'ok', room, player };
  }

  _getOrderedDrawers(room) {
    return (room.players || [])
      .filter((p) => typeof p.turnOrder === 'number' && !p.isQuestionMaster && !p.isSpectator)
      .sort((a, b) => a.turnOrder - b.turnOrder);
  }

  _repairTurnStateAfterPlayerRemoval(room, removedPlayer) {
    if (!room || room.state !== 'inProgress' || !room.turnState || !removedPlayer) return;
    if (room.turnState.finished) return;
    if (room.turnState.currentPlayerId !== removedPlayer.id) return;

    const drawers = this._getOrderedDrawers(room);
    if (drawers.length === 0) {
      room.turnState.currentPlayerId = null;
      return;
    }

    const removedOrder = typeof removedPlayer.turnOrder === 'number' ? removedPlayer.turnOrder : 0;
    const nextInSameLap = drawers.find((p) => p.turnOrder > removedOrder);
    if (nextInSameLap) {
      room.turnState.currentPlayerId = nextInSameLap.id;
    } else if ((room.turnState.lap || 1) >= TURN_LAPS) {
      room.turnState.currentPlayerId = null;
      room.turnState.finished = true;
    } else {
      room.turnState.currentPlayerId = drawers[0].id;
      room.turnState.lap = (room.turnState.lap || 1) + 1;
    }
  }

  leaveRoom({ accessCode, token }) {
    const room = this.getRoom(accessCode);
    if (!room) return { status: 'ok', deletedRoom: false };
    const idx = room.players.findIndex((p) => p.token === token);
    if (idx === -1) return { status: 'ok', deletedRoom: false, room };

    const [removedPlayer] = room.players.splice(idx, 1);
    this._archiveScore(room, removedPlayer);

    if (room.players.length === 0) {
      this.rooms.delete(room.accessCode);
      this._saveSnapshot();
      return { status: 'ok', deletedRoom: true, removedPlayer };
    }

    this._repairTurnStateAfterPlayerRemoval(room, removedPlayer);
    this._ensureHost(room);
    this._touchRoom(room);
    return { status: 'ok', deletedRoom: false, room, removedPlayer };
  }

  removePlayerById({ accessCode, token, targetPlayerId }) {
    const room = this.getRoom(accessCode);
    if (!room) return { error: 'Kamer niet gevonden.' };
    const actor = room.players.find((p) => p.token === token);
    if (!actor) return { error: 'Geen toegang tot deze kamer.' };
    this._ensureHost(room);
    if (room.hostId !== actor.id) return { error: 'Alleen de host kan spelers verwijderen.' };

    const idx = room.players.findIndex((p) => p.id === targetPlayerId);
    if (idx === -1) return { error: 'Speler niet gevonden.' };

    const [removed] = room.players.splice(idx, 1);
    this._archiveScore(room, removed);
    if (room.players.length === 0) {
      this.rooms.delete(room.accessCode);
      this._saveSnapshot();
      return { status: 'ok', deletedRoom: true, removedPlayer: removed };
    }

    this._repairTurnStateAfterPlayerRemoval(room, removed);
    this._ensureHost(room);
    this._touchRoom(room);
    return { status: 'ok', deletedRoom: false, room, removedPlayer: removed };
  }

  updateLobbySettings({ accessCode, token, variants, selectedCategories }) {
    const room = this.getRoom(accessCode);
    if (!room) return { error: 'Kamer niet gevonden.' };
    const actor = room.players.find((p) => p.token === token);
    if (!actor) return { error: 'Geen toegang tot deze kamer.' };

    if (variants && typeof variants === 'object') {
      room.variants = {
        onlyStartPlayer:
          variants.onlyStartPlayer !== undefined
            ? Boolean(variants.onlyStartPlayer)
            : Boolean(room.variants && room.variants.onlyStartPlayer),
        allFakeArtists: Boolean(variants.allFakeArtists),
        noFakeArtist: Boolean(variants.noFakeArtist),
        betterStart: Boolean(variants.betterStart)
      };
    }

    if (Array.isArray(selectedCategories)) {
      const validSet = new Set(this.categories);
      room.selectedCategories = selectedCategories.filter((c) => validSet.has(c));
    }

    this._touchRoom(room);
    return { status: 'ok', room };
  }

  _assignRolesAndStart(room, wordObj, questionMasterId = null) {
    const drawers = [];
    for (const p of room.players) {
      p.isSpectator = false;
      if (questionMasterId && p.id === questionMasterId) {
        p.isQuestionMaster = true;
        p.isFakeArtist = false;
        p.turnOrder = null;
      } else {
        p.isQuestionMaster = false;
        p.isFakeArtist = false;
        p.turnOrder = null;
        drawers.push(p);
      }
    }

    if (drawers.length === 0) {
      return {
        error:
          'Er is minstens één andere tekenaar nodig als jij zelf een woord kiest als Quiz Master. Gebruik "Start spel" om automatisch een woord te laten kiezen.'
      };
    }

    // Willekeurige tekenvolgorde 1..N
    const shuffledOrders = shuffleArray(drawers.map((_, idx) => idx + 1));
    let fakeArtistIndex = randomInt(drawers.length);

    drawers.forEach((p, idx) => {
      p.turnOrder = shuffledOrders[idx];
      p.isFakeArtist = idx === fakeArtistIndex;
    });

    // 10%-varianten (onderling uitsluitend via één trekking van 0..99)
    const roll = randomInt(100);
    let allFakeActive = false;
    let noFakeActive = false;

    if (room.variants.allFakeArtists && room.variants.noFakeArtist) {
      if (roll < 10) allFakeActive = true;
      else if (roll < 20) noFakeActive = true;
    } else if (room.variants.allFakeArtists && roll < 10) {
      allFakeActive = true;
    } else if (room.variants.noFakeArtist && roll < 10) {
      noFakeActive = true;
    }

    if (allFakeActive) {
      drawers.forEach((p) => {
        p.isFakeArtist = true;
      });
    } else if (noFakeActive) {
      drawers.forEach((p) => {
        p.isFakeArtist = false;
      });
    } else if (room.variants.betterStart && drawers.length >= 2) {
      // Betere start: als de Fake Artist als 1e moet beginnen, 90% kans om te wisselen met een andere tekenaar
      const fakePlayer = drawers[fakeArtistIndex];
      if (fakePlayer.turnOrder === 1 && randomInt(100) < 90) {
        const others = drawers.filter((p) => p.id !== fakePlayer.id);
        const swapPartner = others[randomInt(others.length)];
        fakePlayer.turnOrder = swapPartner.turnOrder;
        swapPartner.turnOrder = 1;
      }
    }

    const onlyStartPlayer = Boolean(room.variants && room.variants.onlyStartPlayer);
    if (onlyStartPlayer) {
      // Wijs alleen de startspeler (turnOrder === 1) aan; de rest volgt de fysieke volgorde aan tafel
      drawers.forEach((p) => {
        p.turnOrder = p.turnOrder === 1 ? 1 : null;
      });
      room.turnState = null;
    } else {
      const starter = drawers.find((p) => p.turnOrder === 1) || drawers[0];
      room.turnState = {
        currentPlayerId: starter ? starter.id : null,
        lap: 1,
        finished: false,
        lastTransfer: null
      };
    }

    room.word = {
      text: wordObj.text,
      category: wordObj.category
    };
    room.state = 'inProgress';
    room.roundNumber = (room.roundNumber || 0) + 1;
    room.lastRound = null;

    this._touchRoom(room);
    return { status: 'ok', room };
  }

  startRound({ accessCode, token, variants, selectedCategories }) {
    const room = this.getRoom(accessCode);
    if (!room) return { error: 'Kamer niet gevonden.' };
    const actor = room.players.find((p) => p.token === token);
    if (!actor) return { error: 'Geen toegang tot deze kamer.' };

    if (variants || selectedCategories) {
      this.updateLobbySettings({ accessCode, token, variants, selectedCategories });
    }

    room.selectedCategories = this._sanitizeCategories(room.selectedCategories);
    const activeCategories = room.selectedCategories;

    if (activeCategories.length === 0) {
      return { error: 'Selecteer minstens één categorie om het spel te starten.' };
    }

    const categorySet = new Set(activeCategories);
    const pool = this.wordsList.filter((w) => categorySet.has(w.category));
    if (pool.length === 0) {
      return { error: 'Geen woorden beschikbaar in de geselecteerde categorieën.' };
    }

    const usedSet = new Set(room.usedWords || []);
    let available = pool.filter((w) => !usedSet.has(`${w.category}::${w.text}`));
    if (available.length === 0) {
      room.usedWords = [];
      available = pool;
    }

    const chosen = available[randomInt(available.length)];
    room.usedWords.push(`${chosen.category}::${chosen.text}`);
    if (room.usedWords.length > 150) {
      room.usedWords.shift();
    }

    return this._assignRolesAndStart(room, chosen, null);
  }

  startCustomWordRound({ accessCode, token, word, category, variants }) {
    const room = this.getRoom(accessCode);
    if (!room) return { error: 'Kamer niet gevonden.' };
    const actor = room.players.find((p) => p.token === token);
    if (!actor) return { error: 'Geen toegang tot deze kamer.' };

    const cleanWord = String(word || '').trim().slice(0, 60);
    const cleanCategory = String(category || '').trim().slice(0, 60);
    if (!cleanWord || !cleanCategory) {
      return { error: 'Vul zowel een eigen woord als een categorie in.' };
    }

    if (variants) {
      this.updateLobbySettings({ accessCode, token, variants });
    }

    return this._assignRolesAndStart(
      room,
      { text: cleanWord, category: cleanCategory },
      actor.id
    );
  }

  advanceTurn({ accessCode, token, expectedCurrentPlayerId = null }) {
    const room = this.getRoom(accessCode);
    if (!room) return { error: 'Kamer niet gevonden.' };
    const actor = room.players.find((p) => p.token === token);
    if (!actor) return { error: 'Geen toegang tot deze kamer.' };
    if (room.state !== 'inProgress') return { error: 'Het spel is niet bezig.' };
    if (room.variants && room.variants.onlyStartPlayer) {
      return { error: 'In de modus "Alleen startspeler" worden beurten aan tafel bepaald.' };
    }

    const drawers = this._getOrderedDrawers(room);
    if (drawers.length === 0) {
      return { error: 'Geen actieve tekenaars gevonden.' };
    }

    if (room.turnState && room.turnState.finished) {
      return { status: 'already_finished', room };
    }

    if (!room.turnState || !room.turnState.currentPlayerId) {
      room.turnState = {
        currentPlayerId: drawers[0].id,
        lap: 1,
        finished: false,
        lastTransfer: null
      };
    }

    if (
      expectedCurrentPlayerId &&
      room.turnState.currentPlayerId &&
      expectedCurrentPlayerId !== room.turnState.currentPlayerId
    ) {
      return { status: 'already_advanced', room };
    }

    const currentLap = room.turnState.lap || 1;
    const currentIdx = drawers.findIndex((p) => p.id === room.turnState.currentPlayerId);
    const fromPlayer = currentIdx >= 0 ? drawers[currentIdx] : drawers[0];
    const nextIdx = currentIdx >= 0 ? (currentIdx + 1) % drawers.length : 0;
    const wrapsAround = currentIdx >= 0 && nextIdx === 0;
    const finished = wrapsAround && currentLap >= TURN_LAPS;
    const toPlayer = finished ? null : drawers[nextIdx];

    room.turnState = {
      currentPlayerId: toPlayer ? toPlayer.id : null,
      lap: wrapsAround && !finished ? currentLap + 1 : currentLap,
      finished,
      lastTransfer: {
        passedById: actor.id,
        passedByName: actor.name,
        fromPlayerId: fromPlayer.id,
        fromPlayerName: fromPlayer.name,
        toPlayerId: toPlayer ? toPlayer.id : null,
        toPlayerName: toPlayer ? toPlayer.name : null,
        at: Date.now()
      }
    };

    this._touchRoom(room);
    return { status: 'ok', room };
  }

  endRound({ accessCode, token }) {
    const room = this.getRoom(accessCode);
    if (!room) return { error: 'Kamer niet gevonden.' };
    const actor = room.players.find((p) => p.token === token);
    if (!actor) return { error: 'Geen toegang tot deze kamer.' };

    if (room.state === 'inProgress' && room.word) {
      const qm = room.players.find((p) => p.isQuestionMaster) || null;
      room.lastRound = {
        roundNumber: room.roundNumber || 0,
        word: room.word.text,
        category: room.word.category,
        fakeArtistIds: room.players.filter((p) => p.isFakeArtist && !p.isSpectator).map((p) => p.id),
        drawerIds: room.players
          .filter((p) => !p.isQuestionMaster && !p.isSpectator)
          .map((p) => p.id),
        questionMasterId: qm ? qm.id : null,
        scored: false,
        skipped: false,
        awards: []
      };
    }

    room.state = 'waitingForPlayers';
    room.turnState = null;
    for (const p of room.players) {
      p.isSpectator = false;
    }

    this._touchRoom(room);
    return { status: 'ok', room };
  }

  _getPendingLastRound(room, roundNumber) {
    const lr = room.lastRound;
    if (!lr) return { error: 'Er is geen afgeronde ronde om punten voor te geven.' };
    if (roundNumber !== undefined && roundNumber !== null && Number(roundNumber) !== lr.roundNumber) {
      return { error: 'Deze ronde is al voorbij.' };
    }
    if (lr.scored) return { alreadyScored: true, lastRound: lr };
    return { lastRound: lr };
  }

  /**
   * Puntentelling na een ronde:
   * - Fake Artist niet geraden óf raadt na ontmaskering het woord: elke Fake Artist +2 en (indien aanwezig) de Quiz Master +2.
   * - Ontmaskerd en woord niet geraden: elke echte kunstenaar die goed wees +1.
   */
  scoreRound({ accessCode, token, roundNumber, fakeCaught, correctPlayerIds }) {
    const auth = this._getHostActor(accessCode, token);
    if (auth.error) return { error: auth.error };
    const { room } = auth;

    const pending = this._getPendingLastRound(room, roundNumber);
    if (pending.error) return { error: pending.error };
    if (pending.alreadyScored) return { status: 'already_scored', room };
    const lr = pending.lastRound;

    const fakeIds = new Set(lr.fakeArtistIds || []);
    const drawerIds = new Set(lr.drawerIds || []);
    const pointsById = new Map();
    const give = (id, pts) => pointsById.set(id, (pointsById.get(id) || 0) + pts);

    if (!fakeCaught && fakeIds.size > 0) {
      fakeIds.forEach((id) => give(id, 2));
      if (lr.questionMasterId) give(lr.questionMasterId, 2);
    } else {
      const correct = new Set(Array.isArray(correctPlayerIds) ? correctPlayerIds : []);
      correct.forEach((id) => {
        if (drawerIds.has(id) && !fakeIds.has(id)) give(id, 1);
      });
    }

    const awards = [];
    for (const [id, points] of pointsById) {
      const player = room.players.find((p) => p.id === id);
      if (!player) continue;
      player.score = (player.score || 0) + points;
      awards.push({ playerId: id, name: player.name, points });
    }

    lr.scored = true;
    lr.awards = awards;
    this._touchRoom(room);
    return { status: 'ok', room };
  }

  skipScoring({ accessCode, token, roundNumber }) {
    const auth = this._getHostActor(accessCode, token);
    if (auth.error) return { error: auth.error };
    const { room } = auth;

    const pending = this._getPendingLastRound(room, roundNumber);
    if (pending.error) return { error: pending.error };
    if (pending.alreadyScored) return { status: 'already_scored', room };

    pending.lastRound.scored = true;
    pending.lastRound.skipped = true;
    this._touchRoom(room);
    return { status: 'ok', room };
  }

  resetScores({ accessCode, token }) {
    const auth = this._getHostActor(accessCode, token);
    if (auth.error) return { error: auth.error };
    const { room } = auth;

    for (const p of room.players) p.score = 0;
    room.scoreArchive = {};
    if (room.lastRound) room.lastRound.awards = [];
    this._touchRoom(room);
    return { status: 'ok', room };
  }

  _getHostActor(accessCode, token) {
    const room = this.getRoom(accessCode);
    if (!room) return { error: 'Kamer niet gevonden.' };
    const actor = room.players.find((p) => p.token === token);
    if (!actor) return { error: 'Geen toegang tot deze kamer.' };
    this._ensureHost(room);
    if (room.hostId !== actor.id) return { error: 'Alleen de host kan de punten invullen.' };
    return { room, actor };
  }

  /**
   * Zorgt dat de kamer altijd een host heeft: de maker, of (als die vertrok) de langst aanwezige speler.
   */
  _ensureHost(room) {
    if (!room || !Array.isArray(room.players) || room.players.length === 0) return;
    if (room.hostId && room.players.some((p) => p.id === room.hostId)) return;
    const oldest = room.players.slice().sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0))[0];
    room.hostId = oldest.id;
  }

  /**
   * Na afloop van een ronde mogen woord en Fake Artist(s) onthuld worden voor de puntentelling.
   */
  _serializeLastRound(room) {
    const lr = room.lastRound;
    if (!lr) return null;
    const byId = new Map(room.players.map((p) => [p.id, p]));
    const toRef = (id) => {
      const p = byId.get(id);
      return p ? { id: p.id, name: p.name, avatar: p.avatar || PLAYER_AVATARS[0] } : null;
    };
    const fakeIds = new Set(lr.fakeArtistIds || []);
    return {
      roundNumber: lr.roundNumber,
      word: lr.word,
      category: lr.category,
      fakeArtists: (lr.fakeArtistIds || []).map(toRef).filter(Boolean),
      questionMaster: lr.questionMasterId ? toRef(lr.questionMasterId) : null,
      candidates: (lr.drawerIds || []).filter((id) => !fakeIds.has(id)).map(toRef).filter(Boolean),
      scored: Boolean(lr.scored),
      skipped: Boolean(lr.skipped),
      awards: lr.awards || []
    };
  }

  /**
   * Bouwt een gepersonaliseerde state voor één specifieke speler.
   * Anti-cheat: de Fake Artist en toeschouwers ontvangen NOOIT het geheime woord over het netwerk,
   * en niemand ontvangt de `isFakeArtist`-vlag of `token` van andere spelers.
   */
  serializeRoomForPlayer(room, viewerToken) {
    if (!room) return null;
    const me = room.players.find((p) => p.token === viewerToken) || null;

    let myRole = null;
    let visibleWord = null;
    const visibleCategory = room.word ? room.word.category : null;

    if (me && room.state === 'inProgress') {
      if (me.isSpectator) {
        myRole = 'spectator';
      } else if (me.isQuestionMaster) {
        myRole = 'questionMaster';
        visibleWord = room.word ? room.word.text : null;
      } else if (me.isFakeArtist) {
        myRole = 'fakeArtist';
        visibleWord = null; // Geheimhouden voor de Fake Artist!
      } else {
        myRole = 'realArtist';
        visibleWord = room.word ? room.word.text : null;
      }
    }

    const onlyStartPlayer = Boolean(room.variants && room.variants.onlyStartPlayer);
    let serializedTurnState = null;
    if (room.state === 'inProgress' && !onlyStartPlayer) {
      const drawers = this._getOrderedDrawers(room);
      const ts = room.turnState || {};
      const lap = ts.lap || 1;
      const totalTurns = drawers.length * TURN_LAPS;
      const lastTransfer = ts.lastTransfer || null;

      if (ts.finished) {
        serializedTurnState = {
          finished: true,
          currentPlayerId: null,
          currentPlayerName: null,
          currentPlayerAvatar: null,
          nextPlayerId: null,
          nextPlayerName: null,
          lap,
          totalLaps: TURN_LAPS,
          turnNumber: totalTurns,
          totalTurns,
          lastTransfer
        };
      } else {
        const currentId = ts.currentPlayerId || (drawers[0] ? drawers[0].id : null);
        const foundIdx = drawers.findIndex((p) => p.id === currentId);
        const currentIdx = foundIdx >= 0 ? foundIdx : 0;
        const currentDrawer = drawers[currentIdx] || null;
        const isLastTurn = lap >= TURN_LAPS && currentIdx === drawers.length - 1;
        const nextDrawer =
          drawers.length > 0 && !isLastTurn ? drawers[(currentIdx + 1) % drawers.length] : null;

        if (currentDrawer) {
          serializedTurnState = {
            finished: false,
            currentPlayerId: currentDrawer.id,
            currentPlayerName: currentDrawer.name,
            currentPlayerAvatar: currentDrawer.avatar || PLAYER_AVATARS[0],
            nextPlayerId: nextDrawer ? nextDrawer.id : null,
            nextPlayerName: nextDrawer ? nextDrawer.name : null,
            lap,
            totalLaps: TURN_LAPS,
            turnNumber: (lap - 1) * drawers.length + currentIdx + 1,
            totalTurns,
            lastTransfer
          };
        }
      }
    }

    const publicPlayers = room.players.map((p) => ({
      id: p.id,
      name: p.name,
      avatar: p.avatar || PLAYER_AVATARS[0],
      connected: Boolean(p.connected),
      isMe: Boolean(me && p.id === me.id),
      isHost: p.id === room.hostId,
      isQuestionMaster: room.state === 'inProgress' ? Boolean(p.isQuestionMaster) : false,
      isSpectator: room.state === 'inProgress' ? Boolean(p.isSpectator) : false,
      turnOrder: room.state === 'inProgress' ? p.turnOrder : null,
      score: p.score || 0,
      isCurrentTurn: Boolean(
        serializedTurnState && serializedTurnState.currentPlayerId === p.id
      )
    }));

    return {
      accessCode: room.accessCode,
      state: room.state,
      roundNumber: room.roundNumber || 0,
      onlyStartPlayer,
      variants: room.variants,
      selectedCategories: room.selectedCategories,
      allCategories: this.categories,
      turnState: serializedTurnState,
      lastRound: room.state !== 'inProgress' ? this._serializeLastRound(room) : null,
      me: me
        ? {
            id: me.id,
            name: me.name,
            avatar: me.avatar || PLAYER_AVATARS[0],
            role: myRole,
            category: visibleCategory,
            word: visibleWord,
            turnOrder: me.turnOrder,
            isHost: me.id === room.hostId
          }
        : null,
      players: publicPlayers
    };
  }
}

module.exports = {
  GameEngine,
  PLAYER_AVATARS,
  MAX_PLAYERS_PER_ROOM,
  normalizeName
};
