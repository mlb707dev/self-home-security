// In-app live view: asks Scrypted for the camera's stream and repackages it as HLS
// (plays natively on iPhone/Safari) in a private temp folder. The stream starts when
// someone opens it and stops 25 seconds after the last viewer leaves, so battery
// cameras are only awake while watched. No Scrypted login is needed on the phone.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const IDLE = 25e3, MAX = 10 * 60e3;
const sessions = new Map();   // id -> { dir, proc, last, started }
const starting = new Map();

function stop(id) {
  const s = sessions.get(id); if (!s) return;
  sessions.delete(id);
  try { s.proc.kill('SIGTERM'); } catch {}
  setTimeout(() => fs.rmSync(s.dir, { recursive: true, force: true }), 2000);
}
setInterval(() => {
  for (const [id, s] of sessions) if (Date.now() - s.last > IDLE || Date.now() - s.started > MAX) stop(id);
}, 5e3);

async function start(connect, id) {
  const c = await connect();
  const dev = c.systemManager.getDeviceById(id);
  if (!dev || !(dev.interfaces || []).includes('VideoCamera')) throw new Error('not a camera');
  const mo = await dev.getVideoStream({ video: { codec: 'h264' } });
  const input = await c.mediaManager.convertMediaObjectToJSON(mo, 'x-scrypted/x-ffmpeg-input');
  const ffmpeg = await c.mediaManager.getFFmpegPath();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-live-'));
  const args = ['-hide_banner', '-loglevel', 'error', ...(input.inputArguments || []),
    '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'copy', '-bsf:v', 'h264_mp4toannexb', '-c:a', 'aac', '-b:a', '64k', '-ac', '1',
    '-f', 'hls', '-hls_time', '2', '-hls_list_size', '8', '-hls_flags', 'delete_segments+omit_endlist+independent_segments',
    '-hls_segment_filename', path.join(dir, 's%05d.ts'), path.join(dir, 'index.m3u8')];
  const proc = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  proc.stderr.on('data', d => { err = (err + d).slice(-400); });
  const s = { dir, proc, last: Date.now(), started: Date.now(), err: () => err };
  proc.on('exit', () => { if (sessions.get(id) === s) { sessions.delete(id); fs.rmSync(dir, { recursive: true, force: true }); } });
  sessions.set(id, s);
  return s;
}

// Returns a file path to serve, or throws.
async function file(connect, id, name) {
  let s = sessions.get(id);
  if (!s) {
    if (name !== 'index.m3u8') throw new Error('not live');
    if (!starting.has(id)) starting.set(id, start(connect, id).finally(() => starting.delete(id)));
    s = await starting.get(id);
  }
  s.last = Date.now();
  const f = path.join(s.dir, name);
  if (name === 'index.m3u8') {
    // wait for the first segments (cloud and battery cameras can take a few seconds to wake)
    for (let i = 0; i < 60 && !fs.existsSync(f); i++) {
      if (!sessions.has(id)) throw new Error('stream ended: ' + s.err());
      await new Promise(r => setTimeout(r, 500));
    }
  }
  if (!fs.existsSync(f)) throw new Error('not ready');
  return f;
}

// Low-latency path: fragmented MP4 straight from ffmpeg to the page as it arrives
// (~200 ms fragments). The page plays it with Media Source Extensions; well under a
// second behind the camera once the camera is awake. Stops when the viewer disconnects.
const direct = new Set();
async function pipe(connect, id, res, onEnd) {
  const c = await connect();
  const dev = c.systemManager.getDeviceById(id);
  if (!dev || !(dev.interfaces || []).includes('VideoCamera')) throw new Error('not a camera');
  const mo = await dev.getVideoStream({ video: { codec: 'h264' } });
  const input = await c.mediaManager.convertMediaObjectToJSON(mo, 'x-scrypted/x-ffmpeg-input');
  const ffmpeg = await c.mediaManager.getFFmpegPath();
  // Frames damaged on the camera's Wi-Fi link (missing pieces show as green blocks) are
  // dropped rather than shown: the picture holds the last good frame for a moment instead.
  const args = ['-hide_banner', '-loglevel', 'error', '-fflags', '+nobuffer+discardcorrupt', '-flags', 'low_delay',
    // one decoder thread: the decoder can only spot and drop damaged frames when it isn't frame-threaded
    '-threads', '1', '-ec', 'guess_mvs+deblock+favor_inter', '-discard_damaged_percentage', '2', ...(input.inputArguments || []),
    // Re-encode to clean 720p with the Mac's hardware encoder: cameras on lossy links send
    // damaged frames that phone hardware decoders refuse; this also loads faster on mobile data.
    '-map', '0:v:0', '-map', '0:a:0?',
    '-vf', 'scale=1280:-2', '-c:v', process.env.HOMECAM_LIVE_ENCODER || 'h264_videotoolbox', '-realtime', '1', '-b:v', '2000k', '-maxrate', '2500k',
    '-g', '40', '-bf', '0', '-profile:v', 'main',
    '-c:a', 'aac', '-b:a', '64k', '-ac', '1', '-ar', '48000',
    '-f', 'mp4', '-movflags', 'empty_moov+default_base_moof+frag_keyframe', '-frag_duration', '200000', '-flush_packets', '1', 'pipe:1'];
  const proc = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  direct.add(proc);
  let err = ''; proc.stderr.on('data', d => { err = (err + d).slice(-300); });
  const kill = () => { try { proc.kill('SIGTERM'); } catch {} };
  const cap = setTimeout(kill, MAX);
  res.on('close', kill);
  // A viewer that hangs up through a proxy may only half-close the connection: treat that as gone too.
  if (res.socket) res.socket.once('end', kill);
  proc.stdout.on('error', kill);
  proc.on('exit', () => { clearTimeout(cap); direct.delete(proc); if (onEnd) onEnd(err); try { res.end(); } catch {} });
  res.writeHead(200, { 'content-type': 'video/mp4', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
  if (res.socket) res.socket.setNoDelay(true);
  proc.stdout.pipe(res);
}

module.exports = { file, pipe, stop, active: () => [...sessions.keys()] };
