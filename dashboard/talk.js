// Talk through a camera: the page sends microphone audio (16 kHz mono 16-bit PCM) in small
// chunks; this hands it to the camera's Intercom (two-way audio) via a local-only socket
// that ffmpeg reads. Off unless someone turns it on; stops on its own after 8 s without audio
// or 3 minutes in total.
const net = require('net');
const crypto = require('crypto');

const IDLE = 8e3, MAX = 3 * 60e3;
const sessions = new Map();   // token -> { id, dev, server, socket, pending, last, started }

async function stopSession(token) {
  const s = sessions.get(token); if (!s) return;
  sessions.delete(token);
  try { s.socket && s.socket.end(); } catch {}
  try { s.server.close(); } catch {}
  try { await s.dev.stopIntercom(); } catch {}
}
setInterval(() => { for (const [t, s] of sessions) if (Date.now() - s.last > IDLE || Date.now() - s.started > MAX) stopSession(t); }, 2e3);

async function start(connect, id) {
  const c = await connect();
  const dev = c.systemManager.getDeviceById(id);
  if (!dev || !(dev.interfaces || []).includes('Intercom')) throw new Error('this camera has no speaker');
  for (const [t, s] of sessions) if (s.id === id) await stopSession(t);   // one talker per camera
  const token = crypto.randomBytes(16).toString('hex');
  const s = { id, dev, socket: null, pending: [], last: Date.now(), started: Date.now() };
  s.server = net.createServer(sock => {
    s.socket = sock; sock.on('error', () => {});
    for (const b of s.pending) sock.write(b); s.pending = [];
  });
  await new Promise(r => s.server.listen(0, '127.0.0.1', r));
  const port = s.server.address().port;
  const mo = await c.mediaManager.createFFmpegMediaObject({
    inputArguments: ['-f', 's16le', '-ar', '16000', '-ac', '1', '-i', `tcp://127.0.0.1:${port}`],
  });
  sessions.set(token, s);
  try { await dev.startIntercom(mo); } catch (e) { await stopSession(token); throw e; }
  return token;
}

function chunk(token, buf) {
  const s = sessions.get(token); if (!s) return false;
  s.last = Date.now();
  if (s.socket) s.socket.write(buf); else if (s.pending.length < 50) s.pending.push(buf);
  return true;
}

module.exports = { start, chunk, stop: stopSession, active: () => [...sessions.values()].map(s => s.id) };
