const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

const { createHostServer } = require('../server');

async function startHost() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spellen-host-'));
  const host = createHostServer({
    fakeArtist: { dataDir: tmpDir, snapshotPath: null },
    thirtySeconds: { snapshotPath: null, exposeLanOrigin: false }
  });
  await new Promise((r) => host.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${host.server.address().port}`;
  return {
    ...host,
    base,
    async stop() {
      host.server.closeAllConnections();
      await new Promise((r) => host.server.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

function rawGet(port, rawPath) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(`GET ${rawPath} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`);
    });
    let data = '';
    socket.on('data', (c) => (data += c));
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
  });
}

test('Hoofdserver: spelkeuze op /, Fake Artist-links blijven werken en 30 Seconds staat onder /30-seconds', async () => {
  const host = await startHost();
  try {
    const home = await fetch(`${host.base}/`);
    const homeHtml = await home.text();
    assert.equal(home.status, 200);
    assert.ok(homeHtml.includes('href="/fake-artist"') && homeHtml.includes('href="/30-seconds"'));
    assert.ok(home.headers.get('content-security-policy').includes("script-src 'self'"));
    assert.equal(home.headers.get('x-frame-options'), 'DENY');

    for (const p of ['/fake-artist', '/12345']) {
      const html = await (await fetch(host.base + p)).text();
      assert.ok(html.includes('<title>Fake Artist</title>'), `${p} toont Fake Artist`);
    }
    for (const p of ['/30-seconds', '/30-seconds/', '/30-seconds/54321']) {
      const html = await (await fetch(host.base + p)).text();
      assert.ok(html.includes('<title>30 Seconds</title>'), `${p} toont 30 Seconds`);
    }
    assert.equal((await fetch(`${host.base}/css/styles.css`)).status, 200);
    assert.equal((await fetch(`${host.base}/30-seconds/css/thirty.css`)).status, 200);
    assert.equal((await fetch(`${host.base}/hub/hub.css`)).status, 200);

    const faConfig = await (await fetch(`${host.base}/api/config`)).json();
    assert.ok(Array.isArray(faConfig.categories));
    const tsConfig = await (await fetch(`${host.base}/30-seconds/api/config`)).json();
    assert.ok(tsConfig.deckSizes.kinderen > 0 && tsConfig.deckSizes.standaard > 0);

    const port = host.server.address().port;
    for (const evil of ['/hub/..%2f..%2fserver.js', '/30-seconds/..%2f..%2fserver.js', '/30-seconds/%2e%2e/server.js']) {
      const raw = await rawGet(port, evil);
      assert.ok(!raw.includes('createHostServer') && !raw.includes('createThirtySecondsApp'), `${evil} lekt broncode`);
    }
  } finally {
    await host.stop();
  }
});

test('Hoofdserver: WebSockets van beide spellen en feedback van 30 Seconds in de gedeelde opslag', async () => {
  const host = await startHost();
  const sockets = [];
  try {
    const post = (p, body) =>
      fetch(host.base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(
        async (r) => ({ status: r.status, json: await r.json() })
      );
    const wsUrl = host.base.replace('http', 'ws');
    const openWs = (url) =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(url);
        sockets.push(ws);
        ws.onmessage = (ev) => resolve(JSON.parse(ev.data));
        ws.onerror = () => reject(new Error(`WebSocket mislukt: ${url}`));
      });

    const fa = await post('/api/rooms/create', { playerName: 'Anna', token: 'fa_token_anna_123456' });
    assert.equal(fa.status, 200);
    const faMsg = await openWs(`${wsUrl}/api/ws?accessCode=${fa.json.room.accessCode}&token=fa_token_anna_123456`);
    assert.equal(faMsg.event, 'state');
    assert.equal(faMsg.data.room.accessCode, fa.json.room.accessCode);

    const ts = await post('/30-seconds/api/rooms/create', { playerName: 'Bram', token: 'ts_token_bram_123456', deckMode: 'kinderen' });
    assert.equal(ts.status, 200);
    const tsMsg = await openWs(`${wsUrl}/30-seconds/api/ws?accessCode=${ts.json.room.accessCode}&token=ts_token_bram_123456`);
    assert.equal(tsMsg.event, 'state');
    assert.equal(tsMsg.data.room.settings.deckMode, 'kinderen');

    const fb = await post('/30-seconds/api/feedback', { type: 'woord', message: 'Kaart klopt niet', accessCode: ts.json.room.accessCode });
    assert.equal(fb.status, 201);
    const items = host.fakeArtist.feedbackStore.listFeedback();
    assert.equal(items[0].game, '30-seconds');
    assert.equal(items[0].context.accessCode, ts.json.room.accessCode);
    assert.ok(host.fakeArtist.feedbackStore.toCsv().includes(';30-seconds;'));
  } finally {
    for (const ws of sockets) ws.close();
    await host.stop();
  }
});
