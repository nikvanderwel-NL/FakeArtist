(function () {
  let allItems = [];
  let currentFilter = '';
  const KEY_STORAGE = 'fa_admin_key';

  function getAdminKey() {
    try {
      return sessionStorage.getItem(KEY_STORAGE) || '';
    } catch (_) {
      return '';
    }
  }

  function setAdminKey(value) {
    try {
      if (value) sessionStorage.setItem(KEY_STORAGE, value);
      else sessionStorage.removeItem(KEY_STORAGE);
    } catch (_) {}
  }

  // De sleutel gaat mee als header (niet in de URL), zodat hij niet in serverlogs of geschiedenis belandt
  function adminFetch(url, options = {}) {
    const headers = Object.assign({}, options.headers || {});
    const key = getAdminKey();
    if (key) headers['X-Admin-Key'] = key;
    return fetch(url, Object.assign({}, options, { headers }));
  }

  function askForKey(message) {
    const entered = window.prompt(message || 'Vul de beheerderssleutel (ADMIN_KEY) in:');
    if (entered === null) return false;
    setAdminKey(entered.trim());
    return true;
  }

  async function downloadCsv() {
    const res = await adminFetch('/api/admin/feedback.csv');
    if (!res.ok) {
      if (res.status === 401 && askForKey()) downloadCsv();
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'fake-artist-feedback.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function loadFeedback() {
    const errBox = document.getElementById('admin-error');
    errBox.classList.add('hidden');
    try {
      const res = await adminFetch('/api/admin/feedback');
      const data = await res.json();
      if (res.status === 401 && askForKey(data.error)) {
        loadFeedback();
        return;
      }
      if (!res.ok) {
        errBox.textContent = data.error || 'Geen toegang tot feedbackbeheer.';
        errBox.classList.remove('hidden');
        return;
      }
      allItems = data.items || [];
      render();
    } catch (err) {
      errBox.textContent = 'Kon feedback niet ophalen.';
      errBox.classList.remove('hidden');
    }
  }

  function render() {
    document.getElementById('count-all').textContent = allItems.length;
    document.getElementById('count-new').textContent = allItems.filter((i) => i.status === 'nieuw').length;
    document.getElementById('count-done').textContent = allItems.filter((i) => i.status === 'verwerkt').length;

    const filtered = currentFilter
      ? allItems.filter((i) => i.status === currentFilter)
      : allItems;

    const container = document.getElementById('fb-list');
    container.innerHTML = '';

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'fb-card';
      empty.textContent = 'Geen feedback gevonden voor dit filter.';
      container.appendChild(empty);
      return;
    }

    filtered.forEach((item) => {
      const card = document.createElement('div');
      card.className = `fb-card ${item.status}`;

      const meta = document.createElement('div');
      meta.className = 'fb-meta';

      const statusPill = document.createElement('span');
      statusPill.className = `pill pill-${item.status}`;
      statusPill.textContent = item.status;

      const typePill = document.createElement('span');
      typePill.className = 'pill pill-type';
      typePill.textContent = item.type;

      const gamePill = document.createElement('span');
      gamePill.className = 'pill pill-type';
      gamePill.textContent = item.game === '30-seconds' ? '30 Seconds' : 'Fake Artist';

      const dateSpan = document.createElement('span');
      dateSpan.textContent = new Date(item.createdAt).toLocaleString('nl-NL');

      meta.appendChild(statusPill);
      meta.appendChild(gamePill);
      meta.appendChild(typePill);
      meta.appendChild(dateSpan);

      if (item.playerName) {
        const author = document.createElement('span');
        author.textContent = `• Door: ${item.playerName}`;
        meta.appendChild(author);
      }

      if (item.rating) {
        const stars = document.createElement('span');
        stars.style.color = '#f59e0b';
        stars.textContent = '★'.repeat(item.rating) + '☆'.repeat(5 - item.rating);
        meta.appendChild(stars);
      }

      const msg = document.createElement('div');
      msg.className = 'fb-msg';
      msg.textContent = item.message;

      card.appendChild(meta);
      card.appendChild(msg);

      const ctx = item.context || {};
      if (ctx.accessCode || ctx.category || ctx.word) {
        const ctxDiv = document.createElement('div');
        ctxDiv.className = 'fb-context';
        const parts = [];
        if (ctx.accessCode) parts.push(`Kamer: ${ctx.accessCode}`);
        if (ctx.category) parts.push(`Categorie: ${ctx.category}`);
        if (ctx.word) parts.push(`Woord: ${ctx.word}`);
        ctxDiv.textContent = parts.join(' | ');
        card.appendChild(ctxDiv);
      }

      const actions = document.createElement('div');
      actions.className = 'fb-actions';

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = item.status === 'nieuw' ? 'btn-primary btn-xs' : 'btn-outline btn-xs';
      toggleBtn.textContent =
        item.status === 'nieuw' ? 'Markeer als verwerkt' : 'Zet terug op nieuw';
      toggleBtn.addEventListener('click', async () => {
        const nextStatus = item.status === 'nieuw' ? 'verwerkt' : 'nieuw';
        await adminFetch(`/api/admin/feedback/${item.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: nextStatus })
        });
        loadFeedback();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-outline btn-xs';
      delBtn.textContent = 'Verwijderen';
      delBtn.addEventListener('click', async () => {
        if (!window.confirm('Dit feedback-item definitief verwijderen?')) return;
        await adminFetch(`/api/admin/feedback/${item.id}`, { method: 'DELETE' });
        loadFeedback();
      });

      actions.appendChild(toggleBtn);
      actions.appendChild(delBtn);
      card.appendChild(actions);
      container.appendChild(card);
    });
  }

  document.querySelectorAll('.filter-pills button').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentFilter = btn.dataset.filter || '';
      document.querySelectorAll('.filter-pills button').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      render();
    });
  });

  document.getElementById('btn-refresh').addEventListener('click', loadFeedback);
  document.getElementById('btn-download-csv').addEventListener('click', downloadCsv);
  loadFeedback();
})();
