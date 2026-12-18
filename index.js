'use strict';
// Minimal VLESS-over-WebSocket server, zero dependencies, tuned for 128MB RAM.
// Auth UUID comes from env NODE_UUID only (never baked into image/repo).
const http = require('http');
const crypto = require('crypto');
const net = require('net');

const PORT = Number(process.env.PORT || 3000);
const UUID = String(process.env.NODE_UUID || '').toLowerCase();
const WS_PATH = process.env.WS_PATH || '/ws';
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(UUID)) {
  console.error('NODE_UUID env missing/invalid'); process.exit(1);
}

function frame(data) {
  const len = data.length; let head;
  if (len < 126) { head = Buffer.alloc(2); head[1] = len; }
  else if (len < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  head[0] = 0x82; return Buffer.concat([head, data]);
}

// Incremental WS frame parser with a hard cap on buffered bytes (128MB host).
function makeParser(cb, onError) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    if (buf.length > 1048576) return onError();
    for (;;) {
      if (buf.length < 2) return;
      const op = buf[0] & 0x0f; let len = buf[1] & 0x7f; let pos = 2;
      const masked = buf[1] & 0x80;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); pos = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); pos = 10; }
      if (len > 524288) return onError();
      let mask = null;
      if (masked) { if (buf.length < pos + 4) return; mask = buf.subarray(pos, pos + 4); pos += 4; }
      if (buf.length < pos + len) return;
      const payload = Buffer.from(buf.subarray(pos, pos + len));
      if (mask) for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
      buf = buf.subarray(pos + len);
      cb(op, payload);
    }
  };
}

function parseVless(buf) {
  if (buf.length < 24) return null;
  const version = buf[0];
  const uuid = [...buf.subarray(1, 17)].map(b => b.toString(16).padStart(2, '0')).join('')
    .replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');
  if (uuid !== UUID) return null;
  let pos = 17; pos += 1 + buf[pos];           // addons
  if (buf[pos++] !== 1) return null;           // command: TCP only
  const port = (buf[pos] << 8) | buf[pos + 1]; pos += 2;
  const atyp = buf[pos++]; let host;
  if (atyp === 1) { host = [...buf.subarray(pos, pos + 4)].join('.'); pos += 4; }
  else if (atyp === 2) { const l = buf[pos++]; host = buf.subarray(pos, pos + l).toString(); pos += l; }
  else if (atyp === 3) {
    host = [...Array(8)].map((_, i) => ((buf[pos + i * 2] << 8) | buf[pos + i * 2 + 1]).toString(16)).join(':');
    pos += 16;
  } else return null;
  if (!host || !port) return null;
  return { version, port, host, rest: buf.subarray(pos) };
}

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('ok\n');
});
server.headersTimeout = 15000;
server.requestTimeout = 30000;

server.on('upgrade', (req, socket, head) => {
  if ((req.url || '').split('?')[0] !== WS_PATH || !req.headers['sec-websocket-key']) {
    socket.destroy(); return;
  }
  const accept = crypto.createHash('sha1')
    .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  try { socket.setNoDelay(true); } catch {}

  let tcp = null, headerDone = false;
  const queue = []; let queueBytes = 0;
  const kill = () => { if (tcp) tcp.destroy(); socket.destroy(); };

  const parser = makeParser((op, payload) => {
    if (op === 8) return kill();
    if (op === 9) { socket.write(Buffer.from([0x8a, 0])); return; }
    if (op !== 2 && op !== 1) return;
    if (!headerDone) {
      headerDone = true;
      const p = parseVless(payload);
      if (!p) return kill();
      socket.write(frame(Buffer.from([p.version, 0])));
      tcp = net.connect(p.port, p.host, () => {
        if (p.rest.length) tcp.write(p.rest);
        for (const q of queue) tcp.write(q);
        queue.length = 0; queueBytes = 0;
      });
      try { tcp.setNoDelay(true); } catch {}
      tcp.setTimeout(120000, kill);
      let out = [], outBytes = 0, writing = false, tcpEnded = false;
      const maybeEnd = () => {
        if (tcpEnded && !out.length && !writing) setTimeout(() => { try { socket.end(); } catch {} }, 200);
      };
      const pump = () => {
        if (writing) return; writing = true;
        const step = () => {
          if (!out.length) { writing = false; if (tcp.isPaused()) tcp.resume(); maybeEnd(); return; }
          const chunk = out.shift(); outBytes -= chunk.length;
          if (outBytes < 262144 && tcp.isPaused()) tcp.resume();
          if (!socket.write(frame(chunk))) { socket.once('drain', step); return; }
          step();
        };
        step();
      };
      tcp.on('data', (d) => {
        for (let i = 0; i < d.length; i += 16384) {
          const c = d.subarray(i, i + 16384); out.push(c); outBytes += c.length;
        }
        if (outBytes > 1048576) tcp.pause();   // cap ~1MB in flight on 128MB host
        pump();
      });
      const onEnd = () => { tcpEnded = true; maybeEnd(); };
      tcp.on('error', onEnd); tcp.on('end', onEnd); tcp.on('close', onEnd);
    } else if (tcp && !tcp.destroyed) {
      if (!tcp.write(payload)) { socket.pause(); tcp.once('drain', () => socket.resume()); }
    } else {
      queue.push(payload); queueBytes += payload.length;
      if (queueBytes > 1048576) kill();
    }
  }, kill);

  socket.on('data', parser);
  socket.on('error', kill);
  if (head && head.length) parser(head);
});

server.listen(PORT, () => console.log('listening', PORT));
