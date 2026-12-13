const http = require('http');
const path = require('path');
const { URL } = require('url');

const { createAppServer: createFakeArtist } = require('./fake-artist/server');
const { createThirtySecondsApp } = require('./30-seconds/server');
const {
  IS_CLOUD_RUN,
  getLocalLanIp,
  sendJson,
  buildSecurityHeaders,
  isHttpsRequest,
  serveStaticFile,
  resolveInside
} = require('./shared/http');

const PUBLIC_DIR = path.join(__dirname, 'public');

/**
 * Eén server voor alle spellen:
 *   /                -> spelkeuze
 *   /hub/...         -> bestanden van de spelkeuzepagina
 *   /30-seconds/...  -> 30 Seconds
 *   alle andere paden -> Fake Artist (zo blijven bestaande links zoals /12345 werken)
 */
function createHostServer(options = {}) {
  const trustProxy =
    options.trustProxy !== undefined ? Boolean(options.trustProxy) : IS_CLOUD_RUN || process.env.TRUST_PROXY === 'true';

  let server = null;
  const getPort = () => {
    const addr = server && server.address();
    return addr && typeof addr === 'object' ? addr.port : 3000;
  };

  const handleRequest = (req, res) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch (_) {
      sendJson(res, 400, { error: 'Ongeldige URL.' });
      return;
    }
    const pathname = parsedUrl.pathname;
    const method = req.method || 'GET';

    const headers = buildSecurityHeaders(req, isHttpsRequest(req, trustProxy));
    for (const name of Object.keys(headers)) res.setHeader(name, headers[name]);

    if ((method === 'GET' || method === 'HEAD') && (pathname === '/' || pathname === '/index.html')) {
      serveStaticFile(res, path.join(PUBLIC_DIR, 'index.html'));
      return;
    }

    if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/hub/')) {
      const filePath = resolveInside(path.join(PUBLIC_DIR, 'hub'), pathname.slice('/hub'.length));
      if (!filePath) {
        res.writeHead(403);
        res.end('Verboden');
        return;
      }
      serveStaticFile(res, filePath);
      return;
    }

    if (pathname === thirty.basePath || pathname.startsWith(thirty.basePath + '/')) {
      thirty.handleRequest(req, res, parsedUrl);
      return;
    }

    fakeArtist.handleRequest(req, res);
  };

  const handleUpgrade = (req, socket, head) => {
    socket.on('error', () => {});
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch (_) {
      socket.destroy();
      return;
    }
    if (thirty.handleUpgrade(req, socket, head, parsedUrl)) return;
    fakeArtist.handleUpgrade(req, socket, head);
  };

  server = http.createServer(handleRequest);

  const fakeArtist = createFakeArtist({ ...(options.fakeArtist || {}), listeningServer: server });
  const thirty = createThirtySecondsApp({
    getPort,
    feedbackStore: fakeArtist.feedbackStore,
    ...(options.thirtySeconds || {})
  });

  server.on('upgrade', handleUpgrade);
  server.on('close', () => {
    fakeArtist.shutdown();
    thirty.shutdown();
  });

  return { server, fakeArtist, thirtySeconds: thirty };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const { server } = createHostServer();
  server.listen(port, host, () => {
    const lanIp = getLocalLanIp();
    console.log('');
    console.log('====================================================');
    console.log('  Spellen draaien!');
    console.log('====================================================');
    console.log(`  Spelkeuze op deze pc:    http://localhost:${port}`);
    if (lanIp) console.log(`  Telefoons op je wifi:    http://${lanIp}:${port}`);
    console.log(`  Fake Artist:             http://localhost:${port}/fake-artist`);
    console.log(`  30 Seconds:              http://localhost:${port}/30-seconds`);
    console.log(`  Feedback beheren:        http://localhost:${port}/feedback`);
    console.log('====================================================');
    console.log('');
  });
}

module.exports = { createHostServer };
