const crypto = require('crypto');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 64 * 1024;

function encodeTextFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

/**
 * Minimale WebSocket-server (alleen server -> client berichten; ping/pong/close van de client worden afgehandeld).
 * Geeft null terug als de handshake ongeldig is; de socket is dan al gesloten.
 */
function acceptWebSocket(req, socket, head, { onClose } = {}) {
  socket.on('error', () => {});
  const upgradeHeader = String(req.headers.upgrade || '').toLowerCase();
  const wsKey = req.headers['sec-websocket-key'];
  if (upgradeHeader !== 'websocket' || !wsKey) {
    socket.destroy();
    return null;
  }

  const acceptKey = crypto.createHash('sha1').update(wsKey + WS_GUID).digest('base64');
  try {
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`
    );
    socket.setNoDelay(true);
  } catch (_) {
    socket.destroy();
    return null;
  }

  let closed = false;
  const client = {
    send(eventName, data) {
      if (closed) return;
      try {
        socket.write(encodeTextFrame(JSON.stringify({ event: eventName, data })));
      } catch (_) {}
    },
    ping() {
      if (closed) return;
      try {
        socket.write(Buffer.from([0x89, 0x00]));
      } catch (_) {}
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        socket.end(Buffer.from([0x88, 0x00]));
      } catch (_) {
        socket.destroy();
      }
    }
  };

  let rxBuf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
  function processFrames() {
    while (rxBuf.length >= 2) {
      const opcode = rxBuf[0] & 0x0f;
      const masked = (rxBuf[1] & 0x80) !== 0;
      let payloadLen = rxBuf[1] & 0x7f;
      let offset = 2;
      if (payloadLen === 126) {
        if (rxBuf.length < 4) return;
        payloadLen = rxBuf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (rxBuf.length < 10) return;
        const bigLen = rxBuf.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_FRAME_BYTES)) {
          socket.destroy();
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }
      if (payloadLen > MAX_FRAME_BYTES) {
        socket.destroy();
        return;
      }
      const maskBytes = masked ? 4 : 0;
      const frameEnd = offset + maskBytes + payloadLen;
      if (rxBuf.length < frameEnd) return;
      let payload = rxBuf.subarray(offset + maskBytes, frameEnd);
      if (masked && payloadLen > 0) {
        const mask = rxBuf.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) unmasked[i] = payload[i] ^ mask[i & 3];
        payload = unmasked;
      }
      rxBuf = rxBuf.subarray(frameEnd);
      if (opcode === 0x08) {
        client.close();
        return;
      }
      if (opcode === 0x09 && payload.length <= 125) {
        try {
          socket.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload]));
        } catch (_) {}
      }
    }
  }

  if (rxBuf.length > 0) processFrames();
  socket.on('data', (chunk) => {
    rxBuf = rxBuf.length > 0 ? Buffer.concat([rxBuf, chunk]) : chunk;
    processFrames();
  });
  socket.on('close', () => {
    closed = true;
    if (onClose) onClose();
  });

  return client;
}

function rejectUpgrade(socket, statusLine = '404 Not Found') {
  try {
    socket.write(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\n\r\n`);
  } catch (_) {}
  socket.destroy();
}

module.exports = { acceptWebSocket, rejectUpgrade };
