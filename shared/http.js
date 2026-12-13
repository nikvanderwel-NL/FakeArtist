const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

function getLocalLanIp() {
  const nets = os.networkInterfaces();
  let fallback = null;
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      const isV4 = net.family === 'IPv4' || net.family === 4;
      if (isV4 && !net.internal) {
        if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(net.address)) {
          return net.address;
        }
        if (!fallback) fallback = net.address;
      }
    }
  }
  return fallback;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        const sizeErr = new Error('Verzoek is te groot.');
        sizeErr.statusCode = 413;
        reject(sizeErr);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch (err) {
        const parseErr = new Error('Ongeldige JSON-invoer.');
        parseErr.statusCode = 400;
        reject(parseErr);
      }
    });
    req.on('error', reject);
  });
}

function isLocalAddress(remoteAddress) {
  if (!remoteAddress) return false;
  return (
    remoteAddress === '127.0.0.1' ||
    remoteAddress === '::1' ||
    remoteAddress === '::ffff:127.0.0.1'
  );
}

const IS_CLOUD_RUN = Boolean(process.env.K_SERVICE);

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getClientIp(req, trustProxy) {
  if (trustProxy) {
    // Cloud Run voegt het echte client-IP als laatste toe aan X-Forwarded-For
    const forwarded = String(req.headers['x-forwarded-for'] || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (forwarded.length > 0) return forwarded[forwarded.length - 1];
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

/**
 * Eenvoudige in-memory rate limiter (vaste tijdvensters per sleutel).
 * Genoeg voor één serverinstantie; let op dat spelers op hetzelfde wifi hetzelfde publieke IP delen.
 */
class RateLimiter {
  constructor() {
    this.buckets = new Map();
  }

  _bucket(key, windowMs) {
    const now = Date.now();
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      this.buckets.set(key, bucket);
    }
    return bucket;
  }

  isLimited(key, limit, windowMs) {
    return this._bucket(key, windowMs).count >= limit;
  }

  hit(key, windowMs) {
    this._bucket(key, windowMs).count++;
  }

  /** Telt de hit mee en geeft true terug als de limiet daarmee overschreden is. */
  consume(key, limit, windowMs) {
    const bucket = this._bucket(key, windowMs);
    bucket.count++;
    return bucket.count > limit;
  }

  cleanup() {
    const now = Date.now();
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
  }
}

function buildSecurityHeaders(req, isHttps) {
  const rawHost = String(req.headers.host || '').toLowerCase();
  const host = /^[a-z0-9.\-:[\]]+$/.test(rawHost) ? rawHost : '';
  const wsSources = host ? ` wss://${host} ws://${host}` : '';
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
      `img-src 'self' data:; connect-src 'self'${wsSources}; font-src 'self'; ` +
      "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
  };
  if (isHttps) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }
  return headers;
}

function isHttpsRequest(req, trustProxy) {
  return Boolean(trustProxy) && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function serveStaticFile(res, filePath) {
  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Niet gevonden');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': ext === '.html' || ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=3600'
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

/** Zet een URL-pad om naar een bestand binnen baseDir; null als het pad erbuiten zou vallen. */
function resolveInside(baseDir, relPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(relPath);
  } catch (_) {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const root = path.resolve(baseDir);
  const resolved = path.resolve(root, '.' + path.posix.normalize('/' + decoded.replace(/\\/g, '/')));
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return null;
  return resolved;
}

module.exports = {
  MIME_TYPES,
  IS_CLOUD_RUN,
  getLocalLanIp,
  sendJson,
  readJsonBody,
  isLocalAddress,
  safeEqual,
  getClientIp,
  RateLimiter,
  buildSecurityHeaders,
  isHttpsRequest,
  serveStaticFile,
  resolveInside
};
