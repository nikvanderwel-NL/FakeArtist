(function () {
  'use strict';

  const STORAGE_TOKEN_KEY = 'fa_player_token';
  const STORAGE_NAME_KEY = 'fa_player_name';
  const STORAGE_ROOM_KEY = 'fa_last_room';
  const TAB_CHANNEL_NAME = 'fa_active_tab_tokens';

  function generateToken() {
    const bytes = new Uint8Array(16);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  const tabInstanceId = generateToken();
  let hadInitialSessionToken = false;
  let tabChannel = null;

  function loadOrCreateSessionToken() {
    // Verwijder eventueel oud gedeeld localStorage-token zodat tabbladen/incognito-vensters elkaar niet overschrijven
    try {
      localStorage.removeItem(STORAGE_TOKEN_KEY);
    } catch (_) {}

    try {
      let tok = sessionStorage.getItem(STORAGE_TOKEN_KEY);
      if (tok && tok.length >= 16) {
        hadInitialSessionToken = true;
        return tok;
      }
      tok = generateToken();
      sessionStorage.setItem(STORAGE_TOKEN_KEY, tok);
      return tok;
    } catch (_) {
      return generateToken();
    }
  }

  function assignFreshSessionToken() {
    const tok = generateToken();
    state.token = tok;
    try {
      sessionStorage.setItem(STORAGE_TOKEN_KEY, tok);
      sessionStorage.removeItem(STORAGE_NAME_KEY);
      sessionStorage.removeItem(STORAGE_ROOM_KEY);
    } catch (_) {}
    return tok;
  }

  /**
   * Voorkomt dat "Tabblad dupliceren" (waarbij de browser sessionStorage kopieert)
   * dezelfde speler-sessie deelt met het originele open tabblad.
   * Bij F5 / verversen is het oude tabblad al gesloten en blijft het eigen token behouden.
   */
  function ensureUniqueTabToken() {
    return new Promise((resolve) => {
      if (typeof BroadcastChannel === 'undefined') {
        resolve();
        return;
      }

      let channel;
      try {
        channel = new BroadcastChannel(TAB_CHANNEL_NAME);
      } catch (_) {
        resolve();
        return;
      }
      tabChannel = channel;

      function startAnsweringClaims() {
        channel.onmessage = (ev) => {
          const msg = ev && ev.data;
          if (!msg || typeof msg !== 'object') return;
          if (
            msg.type === 'whois' &&
            msg.token === state.token &&
            msg.requesterId &&
            msg.requesterId !== tabInstanceId
          ) {
            try {
              channel.postMessage({
                type: 'claimed',
                token: state.token,
                requesterId: msg.requesterId,
                ownerId: tabInstanceId
              });
            } catch (_) {}
          }
        };
      }

      // Nieuw tabblad of nieuw incognito-venster had nog geen sessionStorage-token -> direct klaar
      if (!hadInitialSessionToken) {
        startAnsweringClaims();
        resolve();
        return;
      }

      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        startAnsweringClaims();
        resolve();
      }, 50);

      channel.onmessage = (ev) => {
        const msg = ev && ev.data;
        if (!msg || typeof msg !== 'object' || settled) return;
        if (
          msg.type === 'claimed' &&
          msg.token === state.token &&
          msg.requesterId === tabInstanceId &&
          msg.ownerId !== tabInstanceId
        ) {
          settled = true;
          clearTimeout(timer);
          assignFreshSessionToken();
          startAnsweringClaims();
          resolve();
        }
      };

      try {
        channel.postMessage({
          type: 'whois',
          token: state.token,
          requesterId: tabInstanceId
        });
      } catch (_) {
        settled = true;
        clearTimeout(timer);
        startAnsweringClaims();
        resolve();
      }
    });
  }

  function getSavedName() {
    try {
      return sessionStorage.getItem(STORAGE_NAME_KEY) || '';
    } catch (_) {
      return '';
    }
  }

  function savePlayerName(name) {
    try {
      if (name) sessionStorage.setItem(STORAGE_NAME_KEY, name);
    } catch (_) {}
  }

  function saveLastRoom(code) {
    try {
      if (code) sessionStorage.setItem(STORAGE_ROOM_KEY, code);
      else sessionStorage.removeItem(STORAGE_ROOM_KEY);
    } catch (_) {}
  }

  const state = {
    token: loadOrCreateSessionToken(),
    config: { categories: [], lanOrigin: null },
    currentView: 'start', // 'start' | 'create' | 'join' | 'lobby' | 'game'
    room: null,
    activeResumeRoom: null,
    roleHidden: false,
    lastRoundRendered: null,
    lastTransferSeenAt: null,
    eventSource: null,
    ws: null,
    wsUnsupported: false,
    reconnectTimer: null,
    pendingSettingsPushes: 0,
    scoreDraft: null,
    autoHiddenRound: null,
    selectedRating: null
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  let toastTimeout = null;
  function showToast(msg, durationMs = 3000) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    if (toastTimeout) clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => {
      el.classList.add('hidden');
    }, durationMs);
  }

  function setBoxError(id, msg) {
    const el = $(id);
    if (!el) return;
    if (!msg) {
      el.textContent = '';
      el.classList.add('hidden');
    } else {
      el.textContent = msg;
      el.classList.remove('hidden');
    }
  }

  async function apiRequest(url, options = {}) {
    const opts = {
      method: options.method || 'GET',
      headers: { 'Content-Type': 'application/json' }
    };
    if (options.body !== undefined) {
      opts.body = JSON.stringify(options.body);
    }
    const res = await fetch(url, opts);
    let data = {};
    try {
      data = await res.json();
    } catch (_) {}
    return { ok: res.ok, status: res.status, data };
  }

  function setUrlRoomCode(code) {
    if (!window.history || !window.history.replaceState) return;
    const target = code ? `/${code}` : '/fake-artist';
    if (window.location.pathname !== target && window.location.pathname !== `${target}/`) {
      window.history.replaceState(null, '', target);
    }
  }

  function getShareableRoomUrl(accessCode) {
    const host = window.location.hostname;
    const isLocalhost = host === 'localhost' || host === '127.0.0.1';
    if (isLocalhost && state.config.lanOrigin) {
      return `${state.config.lanOrigin}/${accessCode}`;
    }
    return `${window.location.origin}/${accessCode}`;
  }

  function updateConnectionBadge(mode) {
    const badge = $('connection-badge');
    const txt = $('connection-text');
    if (!state.room || mode === 'hidden') {
      badge.classList.add('hidden');
      return;
    }
    badge.classList.remove('hidden');
    if (mode === 'reconnecting') {
      badge.classList.add('reconnecting');
      txt.textContent = 'Verbinding herstellen...';
    } else {
      badge.classList.remove('reconnecting');
      txt.textContent = 'Verbonden';
    }
  }

  function showView(viewName) {
    state.currentView = viewName;
    if (viewName !== 'game') {
      document.body.classList.remove('has-action-bar');
    }
    const views = ['start', 'create', 'join', 'lobby', 'game'];
    for (const v of views) {
      const section = $(`view-${v}`);
      if (section) {
        section.classList.toggle('hidden', v !== viewName);
      }
    }

    if (viewName === 'start') {
      updateConnectionBadge('hidden');
      renderResumeBanner();
    } else if (viewName === 'create') {
      updateConnectionBadge('hidden');
      setBoxError('create-error', null);
      const inp = $('create-player-name');
      if (!inp.value) inp.value = getSavedName();
      inp.focus();
    } else if (viewName === 'join') {
      updateConnectionBadge('hidden');
      setBoxError('join-error', null);
      $('reclaim-prompt').classList.add('hidden');
      $('join-submit-row').classList.remove('hidden');
      const nameInp = $('join-player-name');
      if (!nameInp.value) nameInp.value = getSavedName();
      const codeInp = $('join-access-code');
      if (codeInp.value) nameInp.focus();
      else codeInp.focus();
    }
  }

  function renderResumeBanner() {
    const banner = $('resume-banner');
    if (!state.activeResumeRoom) {
      banner.classList.add('hidden');
      return;
    }
    const { accessCode, playerName, state: roomState } = state.activeResumeRoom;
    const statusLabel = roomState === 'inProgress' ? 'ronde bezig' : 'in wachtkamer';
    $('resume-details').textContent = `Je zit nog in kamer ${accessCode} als "${playerName}" (${statusLabel}).`;
    banner.classList.remove('hidden');
  }

  // Realtime verbinding (WebSocket met automatische SSE-fallback) + automatisch herstel
  function isRealtimeConnected() {
    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
      return true;
    }
    if (state.eventSource && state.eventSource.readyState !== EventSource.CLOSED) {
      return true;
    }
    return false;
  }

  function closeEventStream() {
    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }
    if (state.ws) {
      const sock = state.ws;
      state.ws = null;
      try {
        sock.onopen = null;
        sock.onmessage = null;
        sock.onerror = null;
        sock.onclose = null;
        sock.close();
      } catch (_) {}
    }
    if (state.eventSource) {
      try {
        state.eventSource.close();
      } catch (_) {}
      state.eventSource = null;
    }
  }

  function handleRealtimeEvent(eventName, payload) {
    if (eventName === 'state') {
      if (payload && payload.room) {
        applyRoomState(payload.room);
        updateConnectionBadge('connected');
      }
      return;
    }

    if (eventName === 'evicted') {
      closeEventStream();
      state.room = null;
      setUrlRoomCode(null);
      const msg =
        (payload && payload.message) || 'Je hebt deze speler op een ander scherm overgenomen.';
      showToast(msg, 4500);
      showView('start');
      return;
    }

    if (eventName === 'kicked') {
      closeEventStream();
      state.room = null;
      state.activeResumeRoom = null;
      saveLastRoom(null);
      setUrlRoomCode(null);
      showToast('Je bent uit de kamer verwijderd.', 4000);
      showView('start');
      return;
    }

    if (eventName === 'roomClosed') {
      closeEventStream();
      state.room = null;
      state.activeResumeRoom = null;
      saveLastRoom(null);
      setUrlRoomCode(null);
      showToast('De kamer is gesloten.', 3500);
      showView('start');
    }
  }

  function scheduleRealtimeReconnect() {
    if (!state.room) return;
    updateConnectionBadge('reconnecting');
    if (!state.reconnectTimer) {
      state.reconnectTimer = setTimeout(() => {
        state.reconnectTimer = null;
        resyncActiveRoom();
      }, 2000);
    }
  }

  function connectSseStream(accessCode) {
    const url = `/api/events?accessCode=${encodeURIComponent(accessCode)}&token=${encodeURIComponent(state.token)}`;
    const es = new EventSource(url);
    state.eventSource = es;

    es.onopen = () => {
      updateConnectionBadge('connected');
    };

    ['state', 'evicted', 'kicked', 'roomClosed'].forEach((evtName) => {
      es.addEventListener(evtName, (ev) => {
        let data = {};
        try {
          data = JSON.parse(ev.data);
        } catch (_) {}
        handleRealtimeEvent(evtName, data);
      });
    });

    es.onerror = () => {
      if (!state.room) return;
      updateConnectionBadge('reconnecting');
      if (es.readyState === EventSource.CLOSED) {
        scheduleRealtimeReconnect();
      }
    };
  }

  function connectEventStream(accessCode) {
    closeEventStream();

    // Gebruik bij voorkeur WebSocket (voorkomt de browserlimiet van 6 HTTP/1.1-verbindingen bij 6+ tabbladen)
    if (typeof WebSocket !== 'undefined' && !state.wsUnsupported) {
      try {
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${proto}//${window.location.host}/api/ws?accessCode=${encodeURIComponent(accessCode)}&token=${encodeURIComponent(state.token)}`;
        const ws = new WebSocket(wsUrl);
        state.ws = ws;
        let opened = false;

        ws.onopen = () => {
          opened = true;
          updateConnectionBadge('connected');
        };

        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (msg && msg.event) {
              handleRealtimeEvent(msg.event, msg.data);
            }
          } catch (_) {}
        };

        ws.onerror = () => {};

        ws.onclose = () => {
          if (state.ws !== ws) return;
          state.ws = null;
          if (!state.room) return;
          if (!opened) {
            // Fallback naar SSE (bijv. als een oudere serverinstantie of proxy geen WS ondersteunt)
            state.wsUnsupported = true;
            connectSseStream(accessCode);
            return;
          }
          scheduleRealtimeReconnect();
        };
        return;
      } catch (_) {
        state.wsUnsupported = true;
      }
    }

    connectSseStream(accessCode);
  }

  async function resyncActiveRoom() {
    if (!state.room) return;
    const code = state.room.accessCode;
    try {
      const { ok, data } = await apiRequest(
        `/api/session?token=${encodeURIComponent(state.token)}&accessCode=${encodeURIComponent(code)}`
      );
      if (ok && data.foundInUrlRoom && data.room) {
        applyRoomState(data.room);
        if (!isRealtimeConnected()) {
          connectEventStream(code);
        } else {
          updateConnectionBadge('connected');
        }
      } else if (ok && !data.urlRoomExists) {
        closeEventStream();
        state.room = null;
        saveLastRoom(null);
        setUrlRoomCode(null);
        showToast('Deze kamer bestaat niet meer.', 3500);
        showView('start');
      }
    } catch (_) {
      updateConnectionBadge('reconnecting');
    }
  }

  function enterRoom(room) {
    const isNewRoom = !state.room || state.room.accessCode !== room.accessCode;
    applyRoomState(room);
    saveLastRoom(room.accessCode);
    if (room.me && room.me.name) {
      savePlayerName(room.me.name);
    }
    setUrlRoomCode(room.accessCode);
    if (isNewRoom || !isRealtimeConnected()) {
      connectEventStream(room.accessCode);
    }
  }

  function applyRoomState(room) {
    state.room = room;
    state.activeResumeRoom = room.me
      ? { accessCode: room.accessCode, playerName: room.me.name, state: room.state }
      : null;

    if (room.state === 'inProgress') {
      const isNewRound = state.lastRoundRendered !== room.roundNumber;
      if (isNewRound) {
        // Rol zichtbaar bij start van de ronde; na de eerste beurt (ook na herladen) verborgen
        const ts = room.turnState;
        const pastFirstTurn = Boolean(ts && (ts.finished || (ts.turnNumber || 1) > 1));
        state.roleHidden = pastFirstTurn;
        state.autoHiddenRound = pastFirstTurn ? room.roundNumber : null;
        state.lastRoundRendered = room.roundNumber;
        state.lastTransferSeenAt =
          (room.turnState && room.turnState.lastTransfer && room.turnState.lastTransfer.at) || null;
      } else if (
        room.turnState &&
        room.turnState.lastTransfer &&
        room.turnState.lastTransfer.at &&
        room.turnState.lastTransfer.at !== state.lastTransferSeenAt
      ) {
        const tr = room.turnState.lastTransfer;
        state.lastTransferSeenAt = tr.at;
        if (state.autoHiddenRound !== room.roundNumber) {
          state.roleHidden = true;
          state.autoHiddenRound = room.roundNumber;
        }
        let msg;
        if (!tr.toPlayerName) {
          msg = 'Iedereen heeft 2× getekend — 3, 2, 1… Wijs!';
        } else if (tr.passedById === tr.fromPlayerId) {
          msg = `${tr.passedByName} gaf de beurt door aan ${tr.toPlayerName}`;
        } else {
          msg = `${tr.passedByName} gaf de beurt van ${tr.fromPlayerName} door aan ${tr.toPlayerName}`;
        }
        showToast(msg, 3200);
        const trackerCard = $(tr.toPlayerName ? 'turn-tracker-card' : 'turn-finished-card');
        if (trackerCard) {
          trackerCard.classList.add('turn-flash');
          setTimeout(() => trackerCard.classList.remove('turn-flash'), 750);
        }
      }
      renderGameView(room);
      if (state.currentView !== 'game') {
        showView('game');
      }
    } else {
      renderLobbyView(room);
      if (state.currentView !== 'lobby') {
        showView('lobby');
      }
    }
  }

  // Rendering: Lobby
  let loadedQrForUrl = null;
  async function refreshQrIfOpen() {
    if (!state.room) return;
    const panel = $('qr-panel');
    if (panel.classList.contains('hidden')) return;

    const shareUrl = getShareableRoomUrl(state.room.accessCode);
    $('qr-direct-link').href = shareUrl;
    $('qr-direct-link').textContent = shareUrl;

    if (loadedQrForUrl === shareUrl) return;
    try {
      const res = await fetch(`/api/qrcode?text=${encodeURIComponent(shareUrl)}`);
      if (res.ok) {
        $('qr-svg-holder').innerHTML = await res.text();
        loadedQrForUrl = shareUrl;
      }
    } catch (_) {}
  }

  /** Standaard ranking (1, 1, 3, …) op basis van een scorefunctie; gelijke score = gedeelde plek. */
  function computeRanks(players, scoreFn) {
    const sorted = players
      .map((p, idx) => ({ p, idx, s: scoreFn(p) }))
      .sort((a, b) => b.s - a.s || a.idx - b.idx);
    const ranks = new Map();
    let prevScore = null;
    let prevRank = 0;
    sorted.forEach((entry, pos) => {
      const rank = entry.s === prevScore ? prevRank : pos + 1;
      ranks.set(entry.p.id, rank);
      prevScore = entry.s;
      prevRank = rank;
    });
    return ranks;
  }

  function createScorePill(score) {
    const pill = document.createElement('span');
    const pts = Number(score) || 0;
    pill.className = `score-pill${pts > 0 ? ' has-points' : ''}`;
    pill.textContent = `${pts} pt`;
    pill.title = `${pts} ${pts === 1 ? 'punt' : 'punten'}`;
    return pill;
  }

  function namesList(refs) {
    const names = refs.map((r) => r.name);
    if (names.length <= 1) return names.join('');
    return `${names.slice(0, -1).join(', ')} en ${names[names.length - 1]}`;
  }

  // Puntentelling na een ronde (optioneel). De keuzes blijven lokaal bewaard zodat
  // realtime updates van andere spelers het formulier niet leegmaken.
  function renderScorePanel(room) {
    const panel = $('score-panel');
    const resultEl = $('score-result');
    const lr = room.lastRound;

    if (!lr || lr.scored) {
      panel.classList.add('hidden');
      state.scoreDraft = null;
      resultEl.textContent = '';
      if (lr && lr.scored && !lr.skipped) {
        const awards = lr.awards || [];
        const strong = document.createElement('strong');
        strong.textContent = `Punten ronde ${lr.roundNumber}: `;
        resultEl.appendChild(strong);
        resultEl.appendChild(
          document.createTextNode(
            awards.length > 0
              ? awards.map((a) => `${a.name} +${a.points}`).join(', ')
              : 'niemand kreeg punten.'
          )
        );
        resultEl.classList.remove('hidden');
      } else {
        resultEl.classList.add('hidden');
      }
      return;
    }

    resultEl.classList.add('hidden');
    panel.classList.remove('hidden');

    const noFake = lr.fakeArtists.length === 0;
    if (!state.scoreDraft || state.scoreDraft.roundNumber !== lr.roundNumber) {
      state.scoreDraft = {
        roundNumber: lr.roundNumber,
        outcome: noFake ? 'caught' : null,
        correct: new Set()
      };
    }
    const draft = state.scoreDraft;

    $('score-round-number').textContent = String(lr.roundNumber);

    const isHost = Boolean(room.me && room.me.isHost);
    $('score-host-form').classList.toggle('hidden', !isHost);
    const waitInfo = $('score-wait-info');
    waitInfo.classList.toggle('hidden', isHost);
    if (!isHost) {
      const host = room.players.find((p) => p.isHost);
      waitInfo.textContent = host
        ? `${host.name} (host) vult de punten in…`
        : 'De host vult de punten in…';
    }

    const reveal = $('score-reveal');
    reveal.textContent = '';
    const wordStrong = document.createElement('strong');
    wordStrong.textContent = lr.word;
    reveal.appendChild(document.createTextNode('Het woord was '));
    reveal.appendChild(wordStrong);
    reveal.appendChild(document.createTextNode(` (${lr.category}). `));
    const fakeStrong = document.createElement('strong');
    if (noFake) {
      reveal.appendChild(document.createTextNode('Er was deze ronde géén Fake Artist!'));
    } else {
      fakeStrong.textContent = namesList(lr.fakeArtists);
      reveal.appendChild(
        document.createTextNode(lr.fakeArtists.length === 1 ? 'De Fake Artist was ' : 'De Fake Artists waren ')
      );
      reveal.appendChild(fakeStrong);
      reveal.appendChild(document.createTextNode('.'));
    }

    $('score-outcome-group').classList.toggle('hidden', noFake);
    $('score-question').textContent =
      lr.fakeArtists.length > 1 ? 'De Fake Artists hebben…' : 'De Fake Artist heeft…';
    document.querySelectorAll('.score-outcome-btn').forEach((btn) => {
      const selected = btn.dataset.outcome === draft.outcome;
      btn.classList.toggle('is-selected', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });

    const caughtBox = $('score-caught-options');
    caughtBox.classList.toggle('hidden', draft.outcome !== 'caught');
    $('score-correct-label').textContent = noFake
      ? 'Wie had het goed? (+1 punt)'
      : 'Wie wees de Fake Artist goed aan? (+1 punt)';

    const checks = $('score-player-checks');
    checks.innerHTML = '';
    lr.candidates.forEach((c) => {
      const lbl = document.createElement('label');
      lbl.className = 'score-check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = draft.correct.has(c.id);
      cb.addEventListener('change', () => {
        if (cb.checked) draft.correct.add(c.id);
        else draft.correct.delete(c.id);
      });
      const img = document.createElement('img');
      img.className = 'player-avatar-xs';
      img.src = c.avatar;
      img.alt = '';
      const txt = document.createElement('span');
      txt.textContent = c.name;
      lbl.appendChild(cb);
      lbl.appendChild(img);
      lbl.appendChild(txt);
      checks.appendChild(lbl);
    });

    const escapedInfo = $('score-escaped-info');
    escapedInfo.classList.toggle('hidden', draft.outcome !== 'escaped');
    if (!noFake) {
      let txt = `${namesList(lr.fakeArtists)} ${lr.fakeArtists.length === 1 ? 'krijgt' : 'krijgen'} 2 punten`;
      if (lr.questionMaster) txt += ` en Quiz Master ${lr.questionMaster.name} krijgt ook 2 punten`;
      escapedInfo.textContent = `${txt}. De andere spelers krijgen niets.`;
    }

    $('btn-score-submit').disabled = !draft.outcome;
  }

  function renderLobbyView(room) {
    $('lobby-access-code').textContent = room.accessCode;
    $('lobby-player-count').textContent = String(room.players.length);
    $('btn-reset-scores').classList.toggle(
      'hidden',
      !(room.me && room.me.isHost) || !room.players.some((p) => p.score > 0)
    );
    renderScorePanel(room);

    const hint = $('lobby-player-hint');
    if (room.players.length < 3) {
      hint.textContent =
        'Tip: aan tafel speel je normaal met 3 tot 10 spelers (je kunt het spel nu al gerust testen).';
    } else {
      hint.textContent = 'Klaar om te spelen! Iedereen opent deze kamer op zijn eigen telefoon.';
    }

    // Spelerslijst: gesorteerd op punten (hoogste eerst) zodra er punten zijn; gelijke stand = gedeelde plek
    const hasScores = room.players.some((p) => (p.score || 0) > 0);
    const rankOf = computeRanks(room.players, (p) => p.score || 0);
    const ranked = room.players
      .map((p, idx) => ({ p, idx, rank: rankOf.get(p.id) }))
      .sort((a, b) => (hasScores ? (b.p.score || 0) - (a.p.score || 0) : 0) || a.idx - b.idx);

    // Punten van de laatst gescoorde ronde + stijging/daling in de stand t.o.v. vóór die ronde
    const lr = room.lastRound;
    const awardById = new Map(
      lr && lr.scored && !lr.skipped ? (lr.awards || []).map((a) => [a.playerId, a.points]) : []
    );
    const scoreBefore = (p) => Math.max(0, (p.score || 0) - (awardById.get(p.id) || 0));
    const hadScoresBefore = room.players.some((p) => scoreBefore(p) > 0);
    const prevRankOf =
      awardById.size > 0 && hadScoresBefore ? computeRanks(room.players, scoreBefore) : null;

    $('lobby-list-title').textContent = hasScores ? 'Stand' : 'Spelers in kamer';
    const list = $('lobby-player-list');
    list.classList.toggle('is-ranking', hasScores);
    list.innerHTML = '';
    ranked.forEach(({ p, idx, rank }) => {
      const li = document.createElement('li');
      li.className = 'player-row';

      const left = document.createElement('div');
      left.className = 'player-left';

      const num = document.createElement('span');
      num.className = 'seat-num';
      if (hasScores) {
        num.textContent = `${rank}e`;
        num.title = `${rank}e plaats`;
        if (rank <= 3 && (p.score || 0) > 0) num.classList.add(`rank-${rank}`);
      } else {
        num.textContent = String(idx + 1);
      }

      const avatarImg = document.createElement('img');
      avatarImg.className = 'player-avatar-sm';
      avatarImg.src = p.avatar || '/img/real-artist.png';
      avatarImg.alt = '';

      const dot = document.createElement('span');
      dot.className = `status-dot ${p.connected ? 'online' : 'offline'}`;
      dot.title = p.connected ? 'Verbonden' : 'Even offline (wacht op herverbinden)';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'player-name-label';
      nameSpan.textContent = p.name;

      left.appendChild(num);
      left.appendChild(avatarImg);
      left.appendChild(dot);
      left.appendChild(nameSpan);

      if (p.isHost) {
        const hostBadge = document.createElement('span');
        hostBadge.className = 'badge-host';
        hostBadge.textContent = 'host';
        hostBadge.title = 'De host vult na elke ronde de punten in';
        left.appendChild(hostBadge);
      }

      if (p.isMe) {
        const meBadge = document.createElement('span');
        meBadge.className = 'badge-me';
        meBadge.textContent = 'jij';
        left.appendChild(meBadge);
      } else if (!p.connected) {
        const offBadge = document.createElement('span');
        offBadge.className = 'badge-offline';
        offBadge.textContent = 'offline';
        left.appendChild(offBadge);
      }

      const right = document.createElement('div');
      right.className = 'player-right';
      if (prevRankOf && prevRankOf.has(p.id)) {
        const delta = prevRankOf.get(p.id) - rank;
        if (delta !== 0) {
          const arrow = document.createElement('span');
          arrow.className = `rank-change ${delta > 0 ? 'up' : 'down'}`;
          arrow.textContent = delta > 0 ? '▲' : '▼';
          const n = Math.abs(delta);
          arrow.title = `${n} ${n === 1 ? 'plek' : 'plekken'} ${delta > 0 ? 'gestegen' : 'gezakt'}`;
          arrow.setAttribute('aria-label', arrow.title);
          right.appendChild(arrow);
        }
      }
      if (awardById.get(p.id)) {
        const award = document.createElement('span');
        award.className = 'award-badge';
        award.textContent = `+${awardById.get(p.id)}`;
        award.title = `+${awardById.get(p.id)} in ronde ${lr.roundNumber}`;
        right.appendChild(award);
      }
      right.appendChild(createScorePill(p.score));
      if (p.isMe) {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'icon-btn';
        editBtn.title = 'Jouw naam aanpassen';
        editBtn.innerHTML = '<img src="/icons/pencil-alt.svg" alt="Naam wijzigen">';
        editBtn.addEventListener('click', () => {
          const form = $('form-rename');
          $('rename-input').value = p.name;
          form.classList.remove('hidden');
          $('rename-input').focus();
        });
        right.appendChild(editBtn);
      } else if (room.me && room.me.isHost) {
        const kickBtn = document.createElement('button');
        kickBtn.type = 'button';
        kickBtn.className = 'icon-btn';
        kickBtn.title = `Verwijder ${p.name} uit kamer`;
        kickBtn.innerHTML = '<img src="/icons/window-close.svg" alt="Verwijderen">';
        kickBtn.addEventListener('click', async () => {
          if (p.connected && !window.confirm(`Weet je zeker dat je "${p.name}" uit de kamer wilt verwijderen?`)) {
            return;
          }
          const res = await apiRequest('/api/rooms/kick', {
            method: 'POST',
            body: { accessCode: room.accessCode, token: state.token, targetPlayerId: p.id }
          });
          if (!res.ok) showToast((res.data && res.data.error) || 'Kon speler niet verwijderen.');
        });
        right.appendChild(kickBtn);
      }

      li.appendChild(left);
      li.appendChild(right);
      list.appendChild(li);
    });

    // Varianten & categorieën niet overschrijven zolang een eigen wijziging nog onderweg is
    if (state.pendingSettingsPushes > 0) {
      refreshQrIfOpen();
      return;
    }

    // Varianten & opties synchroniseren
    $('var-only-start-player').checked = Boolean(room.variants && room.variants.onlyStartPlayer);
    $('var-all-fake').checked = Boolean(room.variants && room.variants.allFakeArtists);
    $('var-no-fake').checked = Boolean(room.variants && room.variants.noFakeArtist);
    $('var-better-start').checked = Boolean(room.variants && room.variants.betterStart);

    // Categorieën opbouwen
    const allCats = room.allCategories || state.config.categories || [];
    const activeSet = new Set(room.selectedCategories || allCats);
    const summaryEl = $('category-summary');
    if (activeSet.size === allCats.length) {
      summaryEl.textContent = `alle ${allCats.length} actief`;
    } else {
      summaryEl.textContent = `${activeSet.size} van ${allCats.length} actief`;
    }

    const grid = $('category-grid');
    grid.innerHTML = '';
    allCats.forEach((cat) => {
      const lbl = document.createElement('label');
      lbl.className = 'category-chip';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.name = 'lobby-category';
      cb.value = cat;
      cb.checked = activeSet.has(cat);
      cb.addEventListener('change', pushLobbySettings);
      const txt = document.createElement('span');
      txt.textContent = cat;
      lbl.appendChild(cb);
      lbl.appendChild(txt);
      grid.appendChild(lbl);
    });

    refreshQrIfOpen();
  }

  function collectLobbySettingsFromDom() {
    const variants = {
      onlyStartPlayer: $('var-only-start-player').checked,
      allFakeArtists: $('var-all-fake').checked,
      noFakeArtist: $('var-no-fake').checked,
      betterStart: $('var-better-start').checked
    };
    const checkedBoxes = document.querySelectorAll('input[name="lobby-category"]:checked');
    const selectedCategories = Array.from(checkedBoxes).map((el) => el.value);
    return { variants, selectedCategories };
  }

  async function pushLobbySettings() {
    if (!state.room) return;
    const { variants, selectedCategories } = collectLobbySettingsFromDom();
    state.pendingSettingsPushes++;
    let response = null;
    try {
      response = await apiRequest('/api/rooms/settings', {
        method: 'POST',
        body: {
          accessCode: state.room.accessCode,
          token: state.token,
          variants,
          selectedCategories
        }
      });
    } catch (_) {
    } finally {
      state.pendingSettingsPushes = Math.max(0, state.pendingSettingsPushes - 1);
    }
    if (state.pendingSettingsPushes === 0 && response && response.ok && response.data.room) {
      applyRoomState(response.data.room);
    }
  }

  // Rendering: GameView
  function renderGameView(room) {
    $('game-round-number').textContent = String(room.roundNumber || 1);

    const me = room.me;
    const headline = $('role-headline');
    const icon = $('role-icon');
    const catEl = $('role-category');
    const wordBox = $('role-word-box');
    const wordEl = $('role-word');
    const tipEl = $('role-tip');
    const myRandomAvatar = (me && me.avatar) || '/img/real-artist.png';

    catEl.textContent = (me && me.category) || '-';
    headline.className = 'role-headline';

    if (me && me.role === 'fakeArtist') {
      icon.src = '/img/fake-artist.png';
      headline.textContent = 'Jij bent de Fake Artist';
      wordBox.classList.add('hidden');
      tipEl.textContent = 'Bluf mee! Kijk goed naar de lijnen van anderen en probeer niet op te vallen.';
    } else if (me && me.role === 'questionMaster') {
      icon.src = myRandomAvatar;
      headline.textContent = 'Jij bent de Quiz Master';
      wordBox.classList.remove('hidden');
      wordEl.textContent = me.word || '-';
      tipEl.textContent = 'Jij hebt dit woord gekozen en tekent deze ronde niet mee.';
    } else if (me && me.role === 'spectator') {
      icon.src = myRandomAvatar;
      headline.textContent = 'Toeschouwer (deze ronde)';
      wordBox.classList.add('hidden');
      tipEl.textContent = 'Je bent tijdens een lopende ronde binnengekomen. De volgende ronde teken je automatisch mee!';
    } else {
      icon.src = myRandomAvatar;
      headline.textContent = 'Jij bent géén Fake Artist';
      wordBox.classList.remove('hidden');
      wordEl.textContent = (me && me.word) || '-';
      tipEl.textContent = 'Teken niet té duidelijk, anders raadt de Fake Artist het geheime woord!';
    }

    syncRoleVisibilityDom();

    const onlyStartPlayer = Boolean(room.onlyStartPlayer || (room.variants && room.variants.onlyStartPlayer));
    const trackerCard = $('turn-tracker-card');
    const finishedCard = $('turn-finished-card');
    const actionBar = $('turn-action-bar');
    const startOnlyBanner = $('start-player-only-banner');
    const ts = !onlyStartPlayer ? room.turnState : null;
    const turnsActive = Boolean(ts && !ts.finished);

    trackerCard.classList.toggle('hidden', !turnsActive);
    actionBar.classList.toggle('hidden', !turnsActive);
    document.body.classList.toggle('has-action-bar', turnsActive);
    finishedCard.classList.toggle('hidden', !(ts && ts.finished));
    startOnlyBanner.classList.add('hidden');

    if (turnsActive) {
      $('turn-current-avatar').src = ts.currentPlayerAvatar || '/img/real-artist.png';
      const isMeNow = Boolean(me && ts.currentPlayerId === me.id);
      $('turn-current-name').textContent = isMeNow
        ? `${ts.currentPlayerName} (jij!)`
        : ts.currentPlayerName;
      trackerCard.classList.toggle('is-my-turn', isMeNow);

      const totalLaps = ts.totalLaps || 2;
      $('turn-lap-badge').textContent = `Tekenronde ${ts.lap || 1} van ${totalLaps}`;
      if (ts.totalTurns) {
        $('turn-progress-text').textContent = `Lijn ${ts.turnNumber} van ${ts.totalTurns}`;
        const pct = Math.round(((ts.turnNumber - 1) / ts.totalTurns) * 100);
        $('turn-progress-fill').style.width = `${pct}%`;
      }

      const nextBtn = $('btn-next-turn');
      const nextInfo = $('turn-next-info');
      if (ts.nextPlayerName) {
        nextBtn.textContent = `Klaar! Beurt naar ${ts.nextPlayerName} \u2192`;
        nextInfo.textContent = `Daarna: ${ts.nextPlayerName}`;
      } else {
        nextBtn.textContent = 'Klaar! Laatste lijn getekend \u2713';
        nextInfo.textContent = 'Dit is de laatste lijn — daarna wijzen!';
      }

      const transferEl = $('turn-transfer-info');
      transferEl.textContent = '';
      if (ts.lastTransfer && ts.lastTransfer.passedByName && ts.lastTransfer.toPlayerName) {
        const tr = ts.lastTransfer;
        const strongActor = document.createElement('strong');
        strongActor.textContent = tr.passedByName;
        const strongTarget = document.createElement('strong');
        strongTarget.textContent = tr.toPlayerName;

        transferEl.appendChild(document.createTextNode('Laatste wissel: '));
        transferEl.appendChild(strongActor);
        if (tr.passedById === tr.fromPlayerId) {
          transferEl.appendChild(document.createTextNode(' gaf de beurt door aan '));
        } else {
          transferEl.appendChild(
            document.createTextNode(` gaf de beurt van ${tr.fromPlayerName} door aan `)
          );
        }
        transferEl.appendChild(strongTarget);
        transferEl.appendChild(document.createTextNode('.'));
      } else {
        transferEl.textContent = 'Teken één lijn en tik daarna onderaan op de roze knop.';
      }
    } else if (onlyStartPlayer) {
      const starter = room.players.find((p) => p.turnOrder === 1);
      startOnlyBanner.textContent = '';
      if (starter) {
        const strongStarter = document.createElement('strong');
        strongStarter.textContent = starter.isMe ? `${starter.name} (jij)` : starter.name;
        startOnlyBanner.appendChild(strongStarter);
        startOnlyBanner.appendChild(
          document.createTextNode(
            ' begint met tekenen — ga daarna op volgorde aan tafel (bijv. met de klok mee) verder. Iedereen zet 2 lijnen.'
          )
        );
        startOnlyBanner.classList.remove('hidden');
      }
    }

    // Tekenvolgorde sorteren: eerst tekenaars op turnOrder 1..N (of startspeler), daarna overige tekenaars / Quiz Master / toeschouwers
    const sorted = room.players.slice().sort((a, b) => {
      const rank = (p) => {
        if (typeof p.turnOrder === 'number') return p.turnOrder;
        if (!p.isQuestionMaster && !p.isSpectator) return 500;
        if (p.isQuestionMaster) return 900;
        return 999;
      };
      return rank(a) - rank(b);
    });

    $('game-list-title').textContent = onlyStartPlayer ? 'Spelers' : 'Tekenvolgorde';
    $('game-list-hint').textContent = onlyStartPlayer
      ? 'De startspeler begint; daarna gaat de beurt aan tafel rond (2×).'
      : 'Van boven naar beneden: zo gaat de beurt rond (2×).';

    const ul = $('game-player-list');
    ul.innerHTML = '';
    sorted.forEach((p) => {
      const li = document.createElement('li');
      li.className = 'turn-item';
      if (!onlyStartPlayer && p.isCurrentTurn) {
        li.classList.add('is-active-turn');
        li.setAttribute('aria-current', 'step');
      }

      const left = document.createElement('div');
      left.className = 'player-left';

      const orderEl = document.createElement('span');
      orderEl.className = 'order-num';
      if (!onlyStartPlayer && typeof p.turnOrder === 'number') {
        orderEl.textContent = `${p.turnOrder}e`;
      } else {
        orderEl.classList.add('is-empty');
        orderEl.textContent = '–';
      }

      const avatarImg = document.createElement('img');
      avatarImg.className = 'player-avatar-sm';
      avatarImg.src = p.avatar || '/img/real-artist.png';
      avatarImg.alt = '';

      const dot = document.createElement('span');
      dot.className = `status-dot ${p.connected ? 'online' : 'offline'}`;
      dot.title = p.connected ? 'Verbonden' : 'Even offline';

      const nameEl = document.createElement('span');
      nameEl.className = 'player-name-label';
      nameEl.textContent = p.name;

      let badgeText = null;
      let badgeClass = 'turn-badge';
      if (p.isQuestionMaster) {
        badgeText = 'Quiz Master';
        badgeClass += ' qm';
      } else if (p.isSpectator) {
        badgeText = 'Kijkt mee';
        badgeClass += ' spectator';
      } else if (onlyStartPlayer && p.turnOrder === 1) {
        badgeText = 'Startspeler';
        badgeClass += ' starter';
      }

      // Naam + rol-label; op mobiel staat het label onder de naam (zie CSS .name-stack)
      const nameStack = document.createElement('div');
      nameStack.className = 'name-stack';
      nameStack.appendChild(nameEl);
      if (badgeText) {
        const badge = document.createElement('span');
        badge.className = badgeClass;
        badge.textContent = badgeText;
        nameStack.appendChild(badge);
      }

      left.appendChild(orderEl);
      left.appendChild(avatarImg);
      left.appendChild(dot);
      left.appendChild(nameStack);

      if (p.isMe) {
        const meB = document.createElement('span');
        meB.className = 'badge-me';
        meB.textContent = 'jij';
        left.appendChild(meB);
      }

      const right = document.createElement('div');
      right.className = 'player-right';
      right.appendChild(createScorePill(p.score));

      li.appendChild(left);
      li.appendChild(right);
      ul.appendChild(li);
    });
  }

  function syncRoleVisibilityDom() {
    const card = document.querySelector('.role-card');
    const isFake = Boolean(state.room && state.room.me && state.room.me.role === 'fakeArtist');
    card.classList.toggle('is-fake', Boolean(isFake && !state.roleHidden));
    card.classList.toggle('is-role-hidden', Boolean(state.roleHidden));
    $('role-secret-content').classList.toggle('hidden', state.roleHidden);
    $('role-hidden-label').classList.toggle('hidden', !state.roleHidden);
    $('btn-toggle-role').textContent = state.roleHidden ? 'Toon mijn rol' : 'Verberg mijn rol';
  }


  // Acties en Event Listeners
  function bindEvents() {
    $('btn-go-create').addEventListener('click', () => showView('create'));
    $('btn-go-join').addEventListener('click', () => {
      $('join-code-group').classList.remove('hidden');
      $('join-access-code').value = '';
      showView('join');
    });

    document.querySelectorAll('.btn-back-start').forEach((btn) => {
      btn.addEventListener('click', () => {
        setUrlRoomCode(null);
        showView('start');
      });
    });

    // Hervat-banner op startscherm
    $('btn-resume-room').addEventListener('click', async () => {
      if (!state.activeResumeRoom) return;
      const code = state.activeResumeRoom.accessCode;
      const { ok, data } = await apiRequest(
        `/api/session?token=${encodeURIComponent(state.token)}&accessCode=${encodeURIComponent(code)}`
      );
      if (ok && data.foundInUrlRoom && data.room) {
        enterRoom(data.room);
      } else {
        state.activeResumeRoom = null;
        saveLastRoom(null);
        renderResumeBanner();
        showToast('Die kamer is inmiddels verlopen.');
      }
    });

    $('btn-abandon-room').addEventListener('click', async () => {
      if (!state.activeResumeRoom) return;
      await apiRequest('/api/rooms/leave', {
        method: 'POST',
        body: { accessCode: state.activeResumeRoom.accessCode, token: state.token }
      });
      state.activeResumeRoom = null;
      saveLastRoom(null);
      renderResumeBanner();
      showToast('Je hebt de vorige kamer verlaten.');
    });

    // Kamer aanmaken
    $('form-create').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      setBoxError('create-error', null);
      const playerName = $('create-player-name').value.trim();
      if (!playerName) {
        setBoxError('create-error', 'Vul eerst je naam in.');
        return;
      }
      const { ok, data } = await apiRequest('/api/rooms/create', {
        method: 'POST',
        body: { playerName, token: state.token }
      });
      if (!ok) {
        setBoxError('create-error', data.error || 'Kon kamer niet aanmaken.');
        return;
      }
      enterRoom(data.room);
    });

    // Kamer binnengaan + slimme duplicaat-herkenning
    async function submitJoin(forceReclaim = false) {
      setBoxError('join-error', null);
      const accessCode = $('join-access-code').value.trim();
      const playerName = $('join-player-name').value.trim();
      if (!accessCode || !playerName) {
        setBoxError('join-error', 'Vul zowel de 5-cijferige kamercode als je naam in.');
        return;
      }

      const { ok, status, data } = await apiRequest('/api/rooms/join', {
        method: 'POST',
        body: { accessCode, playerName, token: state.token, forceReclaim }
      });

      if (status === 409 && data.code === 'NAME_EXISTS') {
        $('reclaim-message').textContent =
          `Er zit al een speler "${data.existingName}" in kamer ${accessCode}. ` +
          `Ben jij dat zelf (bijvoorbeeld nadat je verbinding wegviel)?`;
        $('reclaim-prompt').classList.remove('hidden');
        $('join-submit-row').classList.add('hidden');
        return;
      }

      if (!ok) {
        setBoxError('join-error', data.error || 'Kon niet deelnemen aan deze kamer.');
        return;
      }

      $('reclaim-prompt').classList.add('hidden');
      $('join-submit-row').classList.remove('hidden');
      if (data.reclaimed) {
        showToast(`Welkom terug, ${data.room.me.name}! Je zit weer op je eigen plek.`);
      }
      enterRoom(data.room);
    }

    $('form-join').addEventListener('submit', (ev) => {
      ev.preventDefault();
      submitJoin(false);
    });

    $('btn-confirm-reclaim').addEventListener('click', () => {
      submitJoin(true);
    });

    $('btn-cancel-reclaim').addEventListener('click', () => {
      $('reclaim-prompt').classList.add('hidden');
      $('join-submit-row').classList.remove('hidden');
      $('join-player-name').select();
      $('join-player-name').focus();
    });

    // Lobby: link kopiëren, QR & delen
    $('btn-copy-link').addEventListener('click', async () => {
      if (!state.room) return;
      const url = getShareableRoomUrl(state.room.accessCode);
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(url);
        } else {
          const ta = document.createElement('textarea');
          ta.value = url;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
        }
        showToast('Uitnodigingslink gekopieerd!');
      } catch (_) {
        showToast(`Kamerlink: ${url}`, 4500);
      }
    });

    $('btn-toggle-qr').addEventListener('click', () => {
      const panel = $('qr-panel');
      panel.classList.toggle('hidden');
      refreshQrIfOpen();
    });

    // Lobby: naam in-place aanpassen
    $('form-rename').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (!state.room) return;
      const newName = $('rename-input').value.trim();
      if (!newName) return;
      const { ok, data } = await apiRequest('/api/rooms/rename', {
        method: 'POST',
        body: { accessCode: state.room.accessCode, token: state.token, newName }
      });
      if (!ok) {
        setBoxError('lobby-error', data.error || 'Kon naam niet wijzigen.');
        return;
      }
      setBoxError('lobby-error', null);
      savePlayerName(newName);
      $('form-rename').classList.add('hidden');
      applyRoomState(data.room);
      showToast('Naam aangepast!');
    });

    $('btn-cancel-rename').addEventListener('click', () => {
      $('form-rename').classList.add('hidden');
    });

    // Lobby: varianten & categorieën
    ['var-only-start-player', 'var-all-fake', 'var-no-fake', 'var-better-start'].forEach((id) => {
      $(id).addEventListener('change', pushLobbySettings);
    });

    $('btn-toggle-categories').addEventListener('click', () => {
      $('category-drawer').classList.toggle('hidden');
    });

    $('btn-cat-all').addEventListener('click', () => {
      document.querySelectorAll('input[name="lobby-category"]').forEach((cb) => {
        cb.checked = true;
      });
      pushLobbySettings();
    });

    $('btn-cat-none').addEventListener('click', () => {
      document.querySelectorAll('input[name="lobby-category"]').forEach((cb) => {
        cb.checked = false;
      });
      pushLobbySettings();
    });

    // Lobby: start spel
    $('btn-start-round').addEventListener('click', async () => {
      if (!state.room) return;
      setBoxError('lobby-error', null);
      const { variants, selectedCategories } = collectLobbySettingsFromDom();
      const { ok, data } = await apiRequest('/api/rooms/start', {
        method: 'POST',
        body: {
          accessCode: state.room.accessCode,
          token: state.token,
          variants,
          selectedCategories
        }
      });
      if (!ok) {
        setBoxError('lobby-error', data.error || 'Kon ronde niet starten.');
        return;
      }
      applyRoomState(data.room);
    });

    $('btn-start-custom').addEventListener('click', async () => {
      if (!state.room) return;
      setBoxError('lobby-error', null);
      const word = $('custom-word-input').value.trim();
      const category = $('custom-category-input').value.trim();
      const { variants } = collectLobbySettingsFromDom();
      const { ok, data } = await apiRequest('/api/rooms/start-custom', {
        method: 'POST',
        body: {
          accessCode: state.room.accessCode,
          token: state.token,
          word,
          category,
          variants
        }
      });
      if (!ok) {
        setBoxError('lobby-error', data.error || 'Kon ronde niet starten.');
        return;
      }
      $('custom-word-input').value = '';
      $('custom-category-input').value = '';
      applyRoomState(data.room);
    });

    // Game: beurt doorgeven, toon/verberg rol, ronde beëindigen
    $('btn-next-turn').addEventListener('click', async () => {
      if (!state.room || !state.room.turnState || state.room.turnState.finished) return;
      const btn = $('btn-next-turn');
      btn.disabled = true;
      try {
        const { ok, data } = await apiRequest('/api/rooms/next-turn', {
          method: 'POST',
          body: {
            accessCode: state.room.accessCode,
            token: state.token,
            expectedCurrentPlayerId: state.room.turnState.currentPlayerId
          }
        });
        if (ok && data.room) {
          applyRoomState(data.room);
        }
      } finally {
        btn.disabled = false;
      }
    });

    $('btn-toggle-role').addEventListener('click', () => {
      state.roleHidden = !state.roleHidden;
      syncRoleVisibilityDom();
    });

    async function endRound(askConfirm) {
      if (!state.room) return;
      const ts = state.room.turnState;
      if (askConfirm && ts && !ts.finished && !window.confirm('Er wordt nog getekend. Ronde echt beëindigen?')) {
        return;
      }
      const { ok, data } = await apiRequest('/api/rooms/end', {
        method: 'POST',
        body: { accessCode: state.room.accessCode, token: state.token }
      });
      if (ok && data.room) applyRoomState(data.room);
    }

    $('btn-end-round').addEventListener('click', () => endRound(true));
    $('btn-finished-end-round').addEventListener('click', () => endRound(false));

    // Lobby: puntentelling na de ronde
    document.querySelectorAll('.score-outcome-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!state.scoreDraft) return;
        state.scoreDraft.outcome = btn.dataset.outcome;
        if (state.room) renderScorePanel(state.room);
      });
    });

    async function postScoreAction(path, extraBody, successMsg) {
      if (!state.room) return;
      const btns = [$('btn-score-submit'), $('btn-score-skip')];
      btns.forEach((b) => {
        b.disabled = true;
      });
      try {
        const { ok, data } = await apiRequest(path, {
          method: 'POST',
          body: { accessCode: state.room.accessCode, token: state.token, ...extraBody }
        });
        if (!ok) {
          setBoxError('lobby-error', data.error || 'Kon punten niet opslaan.');
          return;
        }
        setBoxError('lobby-error', null);
        if (data.status === 'already_scored') {
          showToast('Iemand anders heeft de punten al ingevuld.');
        } else if (successMsg) {
          showToast(successMsg);
        }
        if (data.room) applyRoomState(data.room);
      } finally {
        $('btn-score-skip').disabled = false;
        if (state.room && state.room.state !== 'inProgress') renderScorePanel(state.room);
      }
    }

    $('btn-score-submit').addEventListener('click', () => {
      const draft = state.scoreDraft;
      if (!draft || !draft.outcome) return;
      postScoreAction(
        '/api/rooms/score',
        {
          roundNumber: draft.roundNumber,
          fakeCaught: draft.outcome === 'caught',
          correctPlayerIds: Array.from(draft.correct)
        },
        'Punten toegekend!'
      );
    });

    $('btn-score-skip').addEventListener('click', () => {
      const draft = state.scoreDraft;
      postScoreAction('/api/rooms/score-skip', { roundNumber: draft ? draft.roundNumber : null }, null);
    });

    $('btn-reset-scores').addEventListener('click', () => {
      if (!window.confirm('Alle punten in deze kamer op 0 zetten?')) return;
      postScoreAction('/api/rooms/score-reset', {}, 'Punten staan weer op 0.');
    });

    // Kamer verlaten
    document.querySelectorAll('.btn-leave-room').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!state.room) return;
        const code = state.room.accessCode;
        closeEventStream();
        await apiRequest('/api/rooms/leave', {
          method: 'POST',
          body: { accessCode: code, token: state.token }
        });
        state.room = null;
        state.activeResumeRoom = null;
        saveLastRoom(null);
        setUrlRoomCode(null);
        showView('start');
      });
    });

    // Modals: Spelregels
    const openRules = () => $('modal-rules').classList.remove('hidden');
    const closeRules = () => $('modal-rules').classList.add('hidden');
    $('btn-open-rules').addEventListener('click', openRules);
    $('btn-close-rules').addEventListener('click', closeRules);
    $('modal-rules').addEventListener('click', (ev) => {
      if (ev.target === $('modal-rules')) closeRules();
    });

    // Modals: Feedback
    function openFeedbackModal(defaultType = 'suggestie') {
      $('fb-type').value = defaultType;
      if (!$('fb-name').value) {
        $('fb-name').value = (state.room && state.room.me && state.room.me.name) || getSavedName();
      }
      setBoxError('fb-error', null);
      $('fb-success').classList.add('hidden');
      $('modal-feedback').classList.remove('hidden');
      $('fb-message').focus();
    }

    function closeFeedbackModal() {
      $('modal-feedback').classList.add('hidden');
    }

    $('btn-open-feedback').addEventListener('click', () => openFeedbackModal('suggestie'));
    $('btn-footer-feedback').addEventListener('click', () => openFeedbackModal('suggestie'));
    $('btn-report-word').addEventListener('click', () => openFeedbackModal('woord'));
    $('btn-close-feedback').addEventListener('click', closeFeedbackModal);
    $('btn-cancel-feedback').addEventListener('click', closeFeedbackModal);
    $('modal-feedback').addEventListener('click', (ev) => {
      if (ev.target === $('modal-feedback')) closeFeedbackModal();
    });

    document.querySelectorAll('.star-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = Number(btn.dataset.rating);
        state.selectedRating = state.selectedRating === val ? null : val;
        document.querySelectorAll('.star-btn').forEach((b) => {
          b.classList.toggle(
            'active',
            state.selectedRating !== null && Number(b.dataset.rating) <= state.selectedRating
          );
        });
      });
    });

    $('form-feedback').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      setBoxError('fb-error', null);
      $('fb-success').classList.add('hidden');
      const submitBtn = $('btn-submit-feedback');
      submitBtn.disabled = true;

      const { ok, data } = await apiRequest('/api/feedback', {
        method: 'POST',
        body: {
          type: $('fb-type').value,
          rating: state.selectedRating,
          message: $('fb-message').value,
          playerName: $('fb-name').value,
          view: state.currentView,
          accessCode: state.room ? state.room.accessCode : null
        }
      });

      submitBtn.disabled = false;
      if (!ok) {
        setBoxError('fb-error', data.error || 'Kon feedback niet opslaan.');
        return;
      }

      $('fb-message').value = '';
      state.selectedRating = null;
      document.querySelectorAll('.star-btn').forEach((b) => b.classList.remove('active'));
      $('fb-success').classList.remove('hidden');
      showToast('Bedankt voor je feedback!');
      setTimeout(() => {
        closeFeedbackModal();
      }, 1100);
    });

    // Automatisch resyncen zodra telefoon weer ontgrendeld wordt of internet terugkomt
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.room) {
        resyncActiveRoom();
      }
    });

    window.addEventListener('online', () => {
      if (state.room) {
        resyncActiveRoom();
      }
    });
  }

  // iOS Safari negeert user-scalable=no: blokkeer pinch- en dubbeltik-zoom expliciet
  function preventZoom() {
    const block = (ev) => ev.preventDefault();
    ['gesturestart', 'gesturechange', 'gestureend'].forEach((name) => {
      document.addEventListener(name, block, { passive: false });
    });
    document.addEventListener(
      'touchmove',
      (ev) => {
        if (ev.touches && ev.touches.length > 1) ev.preventDefault();
      },
      { passive: false }
    );
    let lastTouchEnd = 0;
    document.addEventListener(
      'touchend',
      (ev) => {
        const now = Date.now();
        if (now - lastTouchEnd < 300) ev.preventDefault();
        lastTouchEnd = now;
      },
      { passive: false }
    );
  }

  async function init() {
    preventZoom();
    bindEvents();
    await ensureUniqueTabToken();

    // Haal serverconfig op
    try {
      const { ok, data } = await apiRequest('/api/config');
      if (ok) state.config = data;
    } catch (_) {}

    // Kijk of URL al een 5-cijferige kamercode bevat (bijv. /48291)
    const match = window.location.pathname.match(/^\/(\d{5})\/?$/);
    const urlCode = match ? match[1] : '';

    try {
      const query = urlCode
        ? `/api/session?token=${encodeURIComponent(state.token)}&accessCode=${encodeURIComponent(urlCode)}`
        : `/api/session?token=${encodeURIComponent(state.token)}`;

      const { ok, data } = await apiRequest(query);
      if (ok) {
        if (data.foundInUrlRoom && data.room) {
          enterRoom(data.room);
          return;
        }

        if (urlCode && data.urlRoomExists) {
          $('join-access-code').value = urlCode;
          $('join-code-group').classList.add('hidden');
          showView('join');
          return;
        }

        if (urlCode && !data.urlRoomExists) {
          setUrlRoomCode(null);
          showToast(`Kamer ${urlCode} is niet gevonden of verlopen.`, 4000);
        }

        if (data.activeRoom) {
          state.activeResumeRoom = data.activeRoom;
        }
      }
    } catch (_) {}

    showView('start');
  }

  init();
})();
