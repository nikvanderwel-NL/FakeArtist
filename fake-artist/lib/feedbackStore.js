const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const VALID_TYPES = new Set(['suggestie', 'bug', 'woord', 'algemeen']);
const VALID_STATUSES = new Set(['nieuw', 'verwerkt']);
const VALID_GAMES = new Set(['fake-artist', '30-seconds']);
const MAX_ITEMS = 5000; // Oudste feedback valt eraf zodat het bestand niet onbeperkt groeit

class FeedbackStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.items = [];
    this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.filePath)) {
        this._save();
        return;
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.items = parsed;
      }
    } catch (err) {
      console.error('[FeedbackStore] Fout bij lezen van feedbackbestand:', err.message);
      this.items = [];
    }
  }

  _save() {
    try {
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmpFile = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpFile, JSON.stringify(this.items, null, 2), 'utf8');
      fs.renameSync(tmpFile, this.filePath);
    } catch (err) {
      console.error('[FeedbackStore] Fout bij opslaan van feedbackbestand:', err.message);
    }
  }

  addFeedback({ type, rating, message, playerName, game, context = {} }) {
    const cleanMessage = String(message || '').trim().slice(0, 1500);
    if (!cleanMessage) {
      return { error: 'Schrijf een kort bericht voordat je de feedback verstuurt.' };
    }

    const cleanType = VALID_TYPES.has(type) ? type : 'algemeen';
    let cleanRating = null;
    if (rating !== null && rating !== undefined && rating !== '') {
      const num = Number(rating);
      if (Number.isInteger(num) && num >= 1 && num <= 5) {
        cleanRating = num;
      }
    }

    const entry = {
      id: 'fb_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex'),
      createdAt: new Date().toISOString(),
      status: 'nieuw',
      game: VALID_GAMES.has(game) ? game : 'fake-artist',
      type: cleanType,
      rating: cleanRating,
      message: cleanMessage,
      playerName: String(playerName || '').trim().slice(0, 40) || null,
      context: {
        view: context.view ? String(context.view).slice(0, 30) : null,
        accessCode: context.accessCode ? String(context.accessCode).slice(0, 10) : null,
        roundNumber: typeof context.roundNumber === 'number' ? context.roundNumber : null,
        category: context.category ? String(context.category).slice(0, 60) : null,
        word: context.word ? String(context.word).slice(0, 60) : null
      },
      processedAt: null
    };

    this.items.unshift(entry);
    if (this.items.length > MAX_ITEMS) {
      this.items.length = MAX_ITEMS;
    }
    this._save();
    return { status: 'ok', item: entry };
  }

  listFeedback({ status = null } = {}) {
    if (status && VALID_STATUSES.has(status)) {
      return this.items.filter((item) => item.status === status);
    }
    return this.items.slice();
  }

  updateStatus(id, status) {
    if (!VALID_STATUSES.has(status)) {
      return { error: 'Ongeldige status.' };
    }
    const item = this.items.find((entry) => entry.id === id);
    if (!item) {
      return { error: 'Feedback-item niet gevonden.' };
    }
    item.status = status;
    item.processedAt = status === 'verwerkt' ? new Date().toISOString() : null;
    this._save();
    return { status: 'ok', item };
  }

  deleteFeedback(id) {
    const idx = this.items.findIndex((entry) => entry.id === id);
    if (idx === -1) {
      return { error: 'Feedback-item niet gevonden.' };
    }
    this.items.splice(idx, 1);
    this._save();
    return { status: 'ok' };
  }

  toCsv() {
    const escapeCsv = (val) => {
      if (val === null || val === undefined) return '';
      let str = String(val);
      // Voorkom dat Excel spelersinvoer als formule uitvoert (CSV/formula injection)
      if (/^[=+\-@\t\r]/.test(str)) {
        str = `'${str}`;
      }
      if (/[",\r\n;]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const headers = [
      'id',
      'createdAt',
      'status',
      'game',
      'type',
      'rating',
      'playerName',
      'message',
      'accessCode',
      'category',
      'word',
      'processedAt'
    ];

    const lines = [headers.join(';')];
    for (const item of this.items) {
      const ctx = item.context || {};
      lines.push(
        [
          item.id,
          item.createdAt,
          item.status,
          item.game || 'fake-artist',
          item.type,
          item.rating,
          item.playerName,
          item.message,
          ctx.accessCode,
          ctx.category,
          ctx.word,
          item.processedAt
        ]
          .map(escapeCsv)
          .join(';')
      );
    }
    // UTF-8 BOM zodat Excel in Nederland de puntkomma-CSV en trema's direct goed opent
    return '\uFEFF' + lines.join('\r\n');
  }
}

module.exports = { FeedbackStore };
